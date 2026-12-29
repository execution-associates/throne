// An agent's turns: what is said to it, the model's answers, the tools it uses, until it is done.
//
// Every agent runs in the machine's own object, and not in one of its own:
// - cost: Cloudflare bills an object for the time it is awake, whatever it does. An agent mostly waits
//   for its model, and while somebody watches it both objects would be awake for the same turn; each
//   tool call, and each look of the page's, would be one more request to the second one.
// - memory: the 128 MB are shared, so what an agent may take of them has a limit here (a result, a
//   page, a conversation, `mostAtOnce` answers under way). No program runs in this isolate: what a job
//   or run_code runs has an isolate, and 128 MB, to itself.
// - isolation: all of an account's agents have the same tools over the same docs. A wall between them
//   would keep nothing apart, and the wall that counts is between accounts, whose machines share no
//   isolate (guard.ts).
//
// Where a turn is, is in the database before it goes on, so a restart loses none of it:
// - an answer that was cut off as it came is asked for again, from what was said before it;
// - a tool call is `begun` before it is made and `done` with its result. One that was begun and not
//   done is made again only if it reads. Any other may have happened: it is not made twice, and the
//   agent is told that nobody knows.
// The conversation says so either way.
import type { Db } from "@throne/chat-server/pg"
import { type Mask, maskText } from "../../../server/src/mask.ts"
import type { AgentHost } from "./host.ts"
import type { ModelView } from "./model.ts"
import { SseReader } from "./sse.ts"
import {
  type AgentTool,
  addressesIn,
  atFirst,
  findTool,
  findTools,
  instructions,
  question,
} from "./tools.ts"

/** Answers under way at one time, of all agents together. */
const mostAtOnce = 6
/** Answers in one turn: past it, something goes round in circles. */
const mostSteps = 150
/** How often one answer is begun again after a restart. */
const mostTries = 5
/** What is kept of a tool's result. */
const mostResult = 80_000
/** Of all the results of one answer's calls together: a row holds 2 MB. */
const mostResults = 1_000_000
/** One message to it. */
const mostSaid = 400_000
/** A conversation is cut when it fills this much of what its model reads, and then to so much. */
const full = 0.8
const cutTo = 0.5
/** Characters a token stands for, on the careful side. */
const perToken = 3.5

type Block = Record<string, unknown> & { type: string }
interface Message {
  role: "user" | "assistant"
  content: Block[]
}
export interface Dialog {
  readonly title: string
  readonly body: string
  readonly question: string
}
export interface Status {
  readonly state: "idle" | "working" | "blocked" | "done" | "error"
  readonly msg: string
  readonly dialog?: Dialog
}
interface SessionRow {
  readonly id: string
  readonly model: string
  readonly effort: string
  readonly tools: string
  readonly allowed: string
  readonly going: number
  readonly steps: number
  readonly tries: number
  readonly cut_before: number
}
interface CallRow {
  readonly n: number
  readonly id: string
  readonly name: string
  readonly input: string
  readonly state: "waiting" | "allowed" | "denied" | "begun" | "done"
  readonly result: string | null
  readonly bad: number
}

/** What of an agent is only in memory: gone with a restart, and nothing is lost by it. */
interface Live {
  /** The answer under way as the page's stream has it, and the number its first event has. */
  events: unknown[]
  from: number
  /** What was written so far, should it be cut off. */
  text: string
  moving: boolean
  again: boolean
  /** Another number after each stop: what was under way then writes nothing any more. */
  epoch: number
  stop: AbortController | undefined
}

export interface TurnsDeps {
  readonly db: Db
  readonly net: Pick<AgentHost, "ask" | "left">
  readonly models: ReadonlyArray<ModelView>
  /** The agent a conversation is in now; undefined for one that was archived. */
  readonly agentOf: (session: string) => string | undefined
  readonly status: (session: string, status: Status, ended?: boolean) => Promise<void>
  readonly tools: (address: string) => Promise<ReadonlyMap<string, AgentTool>>
  /** The tools that the person said are always fine. */
  readonly allowed: () => Promise<ReadonlySet<string>>
  /** What no model may see; it throws when that is not known, and then nothing is sent. */
  readonly masks: () => Promise<ReadonlyArray<Mask>>
  /** The person's own key, when they set one. */
  readonly key: () => Promise<string | undefined>
  /** Runs work that must be gone on with if it is cut off, and keeps the machine meanwhile. */
  readonly under: (work: () => Promise<void>) => void
  readonly changed: () => void
}

const note = (text: string) => ({
  type: "system",
  subtype: "local_command",
  content: `<local-command-stdout>${text}</local-command-stdout>`,
})
const text = (words: string): Block => ({ type: "text", text: words })
const words = (error: unknown) => (error instanceof Error ? error.message : String(error))
const cut = (one: string) =>
  one.length > mostResult ? `${one.slice(0, mostResult)}\n\n(cut here: it is longer)` : one
const stopped = "[Request interrupted by user]"
const unknown =
  "Throne restarted while this was being done, so nobody knows whether it happened. It was not done again. Look before you do."

export class Turns {
  private readonly live = new Map<string, Live>()
  private asking = 0
  private readonly queue: Array<() => void> = []

  constructor(private readonly deps: TurnsDeps) {}

  private of(session: string): Live {
    let live = this.live.get(session)
    if (!live)
      // Counted from the time, so that no number is given twice after a restart.
      this.live.set(
        session,
        (live = {
          events: [],
          from: Date.now(),
          text: "",
          moving: false,
          again: false,
          epoch: 0,
          stop: undefined,
        }),
      )
    return live
  }

  // ---- what is asked of it --------------------------------------------------------------------

  async make(id: string, model: string, effort: string): Promise<void> {
    await this.deps.db.run(
      "INSERT INTO cloud_sessions(id,model,effort) VALUES(?,?,?)",
      id,
      model,
      effort,
    )
  }
  session(id: string): Promise<SessionRow | undefined> {
    return this.deps.db.get<SessionRow>("SELECT * FROM cloud_sessions WHERE id=?", id)
  }

  /** Something is said to it: it reads it now, or at its next step. */
  async say(session: string, said: string): Promise<void> {
    const { db } = this.deps
    if (said.length > mostSaid)
      throw new Error("that is too long for one message: put it in a doc, and name the doc")
    await db.tx(async () => {
      await db.run("INSERT INTO cloud_inputs(session,text) VALUES(?,?)", session, said)
      await db.run("UPDATE cloud_sessions SET going=1, steps=0, tries=0 WHERE id=?", session)
    })
    this.drive(session)
  }

  /** Stops what it is doing, as Escape does. */
  async interrupt(session: string): Promise<void> {
    const { db } = this.deps
    const live = this.of(session)
    live.epoch++
    live.stop?.abort()
    const partial = live.text.trim()
    live.text = ""
    await db.tx(async () => {
      const calls = await this.calls(session)
      if (partial !== "")
        await this.add(session, this.answer(`cut-${crypto.randomUUID()}`, "", [text(partial)]))
      if (calls.length > 0)
        await this.closeCalls(
          session,
          calls.map((one) =>
            one.state === "done"
              ? one
              : {
                  ...one,
                  bad: 1,
                  result:
                    one.state === "begun"
                      ? "The person stopped this while it was being done. It may have happened."
                      : "The person stopped before this was done.",
                },
          ),
        )
      await this.add(session, this.user([text(stopped)]))
      await db.run("UPDATE cloud_sessions SET going=0, tries=0 WHERE id=?", session)
      // What was said meanwhile was for the turn that is over.
      const left = await this.takeInputs(session)
      for (const one of left) await this.add(session, this.user(one))
    })
    this.push(live, { type: "result", subtype: "error_during_execution" })
    await this.deps.status(session, { state: "idle", msg: "" })
    this.deps.changed()
  }

  /** The person's answer to the question it is stopped at. */
  async decide(session: string, yes: boolean, always = false): Promise<void> {
    const { db } = this.deps
    const done = await db.tx(async () => {
      const next = (await this.calls(session)).find((one) => one.state !== "done")
      if (next?.state !== "waiting") return false
      await db.run(
        "UPDATE cloud_calls SET state=? WHERE session=? AND n=?",
        yes ? "allowed" : "denied",
        session,
        next.n,
      )
      if (yes && always) {
        const row = (await this.session(session))!
        const allowed = new Set([...(JSON.parse(row.allowed) as string[]), next.name])
        await db.run(
          "UPDATE cloud_sessions SET allowed=? WHERE id=?",
          JSON.stringify([...allowed]),
          session,
        )
      }
      return true
    })
    if (!done) return
    await this.deps.status(session, { state: "working", msg: "" })
    this.drive(session)
  }

  /** The answer under way, from event `after` on. */
  events(session: string, after: number) {
    const { events, from } = this.of(session)
    return { events: events.slice(Math.max(0, after - from)), next: from + events.length }
  }

  /** Lines of a conversation by their numbers, the first is 1. */
  async lines(session: string, offset: number, limit: number) {
    const { db } = this.deps
    const last =
      (await db.get<{ n: number | null }>(
        "SELECT max(n) AS n FROM cloud_lines WHERE session=?",
        session,
      ))!.n ?? 0
    const first = Math.max(1, offset)
    const rows = await db.all<{ record: string }>(
      "SELECT record FROM cloud_lines WHERE session=? AND n>=? ORDER BY n LIMIT ?",
      session,
      first,
      Math.min(limit, 500),
    )
    const records = rows.map((row) => `${row.record}\n`)
    return { text: records.join(""), first, last: first + records.length - 1, lines: last }
  }

  /** As the machine starts: goes on with what was cut off. */
  async begin(): Promise<void> {
    const going = await this.going()
    // A call to a model from before is nobody's now.
    if (going.length > 0) await this.deps.net.left()
    for (const { id, tries } of going) {
      const calls = await this.calls(id)
      if (calls.some((one) => one.state === "begun") || (calls.length === 0 && tries > 0))
        await this.add(id, note("Throne restarted during this turn, and it goes on from here."))
      this.drive(id)
    }
  }
  private going(): Promise<SessionRow[]> {
    return this.deps.db.all<SessionRow>("SELECT * FROM cloud_sessions WHERE going=1")
  }
  /** Goes on with every turn that is not over and nothing moves. */
  async goOn(): Promise<void> {
    for (const { id } of await this.going()) if (!this.of(id).moving) this.drive(id)
  }

  /** Forgets it whole. */
  async forget(session: string): Promise<void> {
    const { db } = this.deps
    const live = this.of(session)
    live.epoch++
    live.stop?.abort()
    this.live.delete(session)
    await db.tx(async () => {
      for (const [table, name] of [
        ["cloud_lines", "session"],
        ["cloud_inputs", "session"],
        ["cloud_calls", "session"],
        ["cloud_sessions", "id"],
      ])
        await db.run(`DELETE FROM ${table} WHERE ${name}=?`, session)
    })
  }

  // ---- one turn -------------------------------------------------------------------------------

  private drive(session: string): void {
    const live = this.of(session)
    if (live.moving) {
      live.again = true
      return
    }
    live.moving = true
    this.deps.under(async () => {
      try {
        do {
          live.again = false
          while (await this.step(session, live));
        } while (live.again)
      } catch (error) {
        console.error("an agent's turn stumbled:", String(error))
        await this.fail(
          session,
          live.epoch,
          "Something went wrong in Throne. Say it again to go on.",
        )
      } finally {
        live.moving = false
      }
      // Said between the last step and here.
      if (live.again) this.drive(session)
    })
  }

  /** The next thing there is to do; false when there is none for now. */
  private async step(session: string, live: Live): Promise<boolean> {
    const { db } = this.deps
    const { epoch } = live
    const row = await this.session(session)
    const address = this.deps.agentOf(session)
    if (!row || row.going !== 1 || address === undefined || live.epoch !== epoch) return false
    const calls = await this.calls(session)
    const next = calls.find((one) => one.state !== "done")
    if (next) return this.call(row, address, live, epoch, next)
    await db.tx(async () => {
      if (live.epoch !== epoch) return
      if (calls.length > 0) await this.closeCalls(session, calls)
      for (const one of await this.takeInputs(session)) await this.add(session, this.user(one))
    })
    if (live.epoch !== epoch) return false
    if (row.steps >= mostSteps)
      return this.fail(
        session,
        epoch,
        `It took ${mostSteps} steps without an end, and was stopped.`,
      )
    if (row.tries >= mostTries)
      return this.fail(
        session,
        epoch,
        "It was cut off again and again at the same place, and was stopped.",
      )
    await this.deps.status(session, { state: "working", msg: "" })
    this.deps.changed()
    return this.think(row, address, live, epoch)
  }

  /** One tool call, as far as it can go now. */
  private async call(
    row: SessionRow,
    address: string,
    live: Live,
    epoch: number,
    call: CallRow,
  ): Promise<boolean> {
    const { db } = this.deps
    const session = row.id
    const input = JSON.parse(call.input) as Record<string, unknown>
    const tools = await this.deps.tools(address)
    const tool = tools.get(call.name)
    const set = (state: CallRow["state"], result: string | null = null, bad = false) =>
      db.run(
        "UPDATE cloud_calls SET state=?, result=?, bad=? WHERE session=? AND n=? AND id=?",
        state,
        result,
        Number(bad),
        session,
        call.n,
        call.id,
      )
    if (call.state === "denied") {
      await set("done", "The person said no. Leave it as it is.", true)
      return true
    }
    if (call.name === findTool.name) {
      const found = findTools(tools, String(input.words ?? ""))
      const names = new Set([
        ...(JSON.parse(row.tools) as string[]),
        ...found.map((one) => one.name),
      ])
      await db.run(
        "UPDATE cloud_sessions SET tools=? WHERE id=?",
        JSON.stringify([...names]),
        session,
      )
      await set(
        "done",
        found.map(({ name, description }) => `${name}: ${description}`).join("\n\n") ||
          "Throne has no tool for that here.",
      )
      return true
    }
    if (!tool) {
      await set("done", `There is no tool ${call.name} here.`, true)
      return true
    }
    // Nothing here leaves one so: whoever began it is gone.
    if (call.state === "begun" && !tool.reads) {
      await set("done", unknown, true)
      return true
    }
    if (call.state === "waiting") {
      const yes =
        !(await tool.asks(input, (url) => this.given(session, url))) ||
        (JSON.parse(row.allowed) as string[]).includes(call.name) ||
        (await this.deps.allowed()).has(call.name)
      if (!yes) {
        await this.deps.status(session, {
          state: "blocked",
          msg: `approve ${call.name}(${JSON.stringify(input).slice(0, 200)})`,
          dialog: question(call.name, input),
        })
        this.deps.changed()
        return false
      }
    }
    await set("begun")
    if (live.epoch !== epoch) return false
    let result: string
    let bad = false
    try {
      result = await tool.run(input)
    } catch (error) {
      result = words(error)
      bad = true
    }
    // No value of a secret's is kept in a conversation, whatever a tool answered.
    const kept = await this.deps.masks().then(
      (masks) => maskText(cut(result), masks),
      () => "(It was done. Its result is not shown: Throne could not tell which secrets to hide.)",
    )
    await db.tx(async () => {
      if (live.epoch === epoch) await set("done", kept, bad)
    })
    this.deps.changed()
    return live.epoch === epoch
  }

  /**
   * Whether an address stands in what the person said or in what a tool found, word for word. What
   * the agent wrote itself is no such place, nor what its own program printed or a refusal repeats.
   */
  private async given(session: string, address: string): Promise<boolean> {
    const url = URL.parse(address)?.href
    if (url === undefined) return true
    const rows = await this.deps.db.all<{ record: string }>(
      "SELECT record FROM cloud_lines WHERE session=? ORDER BY n",
      session,
    )
    const own = new Set<unknown>()
    for (const { record } of rows) {
      const { type, message } = JSON.parse(record) as {
        type: string
        message?: { content: string | Block[] }
      }
      const blocks =
        typeof message?.content === "string" ? [text(message.content)] : (message?.content ?? [])
      for (const one of blocks)
        if (type === "assistant") {
          if (one.type === "tool_use" && one.name === "run_code") own.add(one.id)
        } else if (type === "user" && one.is_error !== true && !own.has(one.tool_use_id))
          if (addressesIn(String(one.text ?? one.content ?? "")).has(url)) return true
    }
    return false
  }

  /** One answer of the model's. */
  private async think(
    row: SessionRow,
    address: string,
    live: Live,
    epoch: number,
  ): Promise<boolean> {
    const { db } = this.deps
    const session = row.id
    const model = this.deps.models.find((one) => one.id === row.model)
    if (!model) return this.fail(session, epoch, `The model ${row.model} is not here any more.`)
    let body: string
    let key: string | undefined
    try {
      const tools = await this.deps.tools(address)
      const added = new Set(JSON.parse(row.tools) as string[])
      const offered = [
        ...[...tools.values()].filter(({ name }) => atFirst(name)),
        // After the others, so that what comes before them stays cached.
        ...[...added].flatMap((name) => tools.get(name) ?? []),
      ]
      const request = {
        system: [{ ...text(instructions(new Date())), cache_control: { type: "ephemeral" } }],
        tools: [
          findTool,
          ...offered.map(({ name, description, inputSchema }) => ({
            name,
            description,
            inputSchema,
          })),
        ].map(({ name, description, inputSchema }) => ({
          name,
          description,
          input_schema: inputSchema,
        })),
        messages: await this.messages(row, model),
      }
      body = maskText(JSON.stringify(request), await this.deps.masks())
      key = await this.deps.key()
    } catch (error) {
      if (error instanceof Full) return this.fail(session, epoch, error.message)
      console.error("an agent's request was not made:", String(error))
      return this.fail(
        session,
        epoch,
        "Throne could not tell which secrets to hide, so it did not ask the model. Try again.",
      )
    }
    await db.run("UPDATE cloud_sessions SET tries=tries+1, steps=steps+1 WHERE id=?", session)
    for (let tries = 0; ; tries++) {
      if (live.epoch !== epoch) return false
      const stop = (live.stop = new AbortController())
      const id = crypto.randomUUID()
      let said: Said
      await this.turnToAsk()
      try {
        said = await this.read(
          live,
          stop.signal,
          await this.deps.net.ask({
            id,
            agent: address,
            model: model.id,
            effort: row.effort,
            ...(key === undefined ? {} : { key }),
            body,
          }),
        )
      } catch (error) {
        if (live.epoch !== epoch) return false
        await this.deps.net.left(id)
        said = { error: "the answer broke off", status: 502, why: words(error) }
      } finally {
        live.stop = undefined
        this.asked()
      }
      if (live.epoch !== epoch) return false
      if ("error" in said) {
        if (said.why) console.error("a model's answer broke off:", said.why)
        const wait = said.after ?? 2 ** tries
        if (tries < 4 && wait <= 60 && (said.status === 429 || said.status >= 500)) {
          await new Promise((done) => setTimeout(done, wait * 1000))
          continue
        }
        return this.fail(session, epoch, said.error)
      }
      return this.keep(session, live, epoch, said)
    }
  }

  /** An answer that came whole: it is in the conversation, and its calls are to be made. */
  private async keep(
    session: string,
    live: Live,
    epoch: number,
    { id, model, content, stop, usage }: Whole,
  ): Promise<boolean> {
    const { db } = this.deps
    const calls = stop === "tool_use" ? content.filter((one) => one.type === "tool_use") : []
    const blocks = content.filter((one) => one.type !== "tool_use" || calls.includes(one))
    let over = false
    await db.tx(async () => {
      over = false
      if (live.epoch !== epoch) return
      if (blocks.length > 0) await this.add(session, this.answer(id, model, blocks, stop, usage))
      for (const [n, one] of calls.entries())
        await db.run(
          "INSERT INTO cloud_calls(session,n,id,name,input,state) VALUES(?,?,?,?,?,'waiting')",
          session,
          n,
          String(one.id),
          String(one.name),
          JSON.stringify(one.input ?? {}),
        )
      if (stop === "max_tokens")
        await this.add(session, note("The answer was as long as this model writes, and ends here."))
      const more = await db.get("SELECT 1 FROM cloud_inputs WHERE session=?", session)
      over = calls.length === 0 && more === undefined
      await db.run("UPDATE cloud_sessions SET tries=0, going=? WHERE id=?", Number(!over), session)
    })
    if (live.epoch !== epoch) return false
    live.text = ""
    this.push(live, { type: "assistant", message: { id } })
    if (over) {
      this.push(live, { type: "result", subtype: "success" })
      const last = blocks.findLast((one) => one.type === "text")?.text
      const line = String(last ?? "")
        .trim()
        .split("\n")[0]!
        .slice(0, 200)
      await this.deps.status(session, { state: "done", msg: line }, true)
    }
    this.deps.changed()
    return !over
  }

  /** The turn ends here, and says why. */
  private async fail(session: string, epoch: number, why: string): Promise<false> {
    const { db } = this.deps
    const live = this.of(session)
    if (live.epoch !== epoch) return false
    live.text = ""
    await db.tx(async () => {
      const calls = await this.calls(session)
      if (calls.length > 0)
        await this.closeCalls(
          session,
          calls.map((one) =>
            one.state === "done" ? one : { ...one, bad: 1, result: "The turn ended before this." },
          ),
        )
      await this.add(session, note(why))
      await db.run("UPDATE cloud_sessions SET going=0, tries=0 WHERE id=?", session)
    })
    this.push(live, { type: "result", subtype: "error_during_execution" })
    await this.deps.status(session, { state: "error", msg: why }, true)
    this.deps.changed()
    return false
  }

  // ---- the model's answer ---------------------------------------------------------------------

  /** Waits for one of the few places there are. */
  private async turnToAsk(): Promise<void> {
    if (this.asking >= mostAtOnce) await new Promise<void>((go) => this.queue.push(go))
    this.asking++
  }
  private asked(): void {
    this.asking--
    this.queue.shift()?.()
  }

  private push(live: Live, event: unknown): void {
    live.events.push(event)
  }

  private async read(live: Live, stop: AbortSignal, answer: Response): Promise<Said> {
    if (!answer.ok || !answer.body) {
      const { error } = (await answer.json().catch(() => ({}))) as { error?: string }
      const after = Number(answer.headers.get("retry-after") ?? Number.NaN)
      return {
        error: error ?? `the model answered ${answer.status}`,
        status: answer.status,
        ...(Number.isFinite(after) && after > 0 ? { after } : {}),
      }
    }
    const reader = answer.body.getReader()
    const quit = () => void reader.cancel().catch(() => undefined)
    stop.addEventListener("abort", quit)
    if (stop.aborted) quit()
    const events = new SseReader()
    const blocks: Block[] = []
    const json: string[] = []
    const whole = { id: "", model: "", stop: "", usage: {} as Record<string, unknown> }
    let over = false
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        for (const raw of events.feed(value)) {
          const one = raw as {
            type: string
            index?: number
            message?: { id: string; model: string; usage?: Record<string, unknown> }
            content_block?: Block
            delta?: Record<string, unknown>
            usage?: Record<string, unknown>
            error?: { type?: string; message?: string }
          }
          const at = one.index ?? 0
          switch (one.type) {
            case "message_start":
              Object.assign(whole, {
                id: one.message!.id,
                model: one.message!.model,
                usage: { ...one.message!.usage },
              })
              live.text = ""
              // Only the message under way is kept: the ones before it are in the conversation.
              live.from += live.events.length
              live.events = []
              break
            case "content_block_start":
              blocks[at] = { ...one.content_block! }
              json[at] = ""
              break
            case "content_block_delta": {
              const block = blocks[at]
              if (!block) break
              const { type, ...delta } = one.delta as Record<string, string>
              if (type === "input_json_delta")
                json[at] = `${json[at] ?? ""}${delta.partial_json ?? ""}`
              else
                for (const [name, more] of Object.entries(delta))
                  if (typeof more === "string") block[name] = String(block[name] ?? "") + more
              if (type === "text_delta") live.text += delta.text
              break
            }
            case "message_delta":
              whole.stop = String(one.delta?.stop_reason ?? "")
              Object.assign(whole.usage, one.usage)
              break
            case "message_stop":
              over = true
              break
            case "error":
              return {
                error: one.error?.message ?? "the model broke off",
                status: one.error?.type === "overloaded_error" ? 529 : 500,
              }
            default:
              continue
          }
          if (one.type !== "message_delta")
            this.push(live, { type: "stream_event", event: raw, parent_tool_use_id: null })
        }
        if (over) break
      }
    } finally {
      stop.removeEventListener("abort", quit)
      quit()
    }
    if (!over) throw new Error("it ended before it was whole")
    for (const [at, block] of blocks.entries())
      if (block?.type === "tool_use" && json[at])
        try {
          block.input = JSON.parse(json[at]) as unknown
        } catch (error) {
          // One that the answer's length cut through is not made (keep).
          if (whole.stop === "tool_use") throw error
        }
    return { ...whole, content: blocks.filter(Boolean) }
  }

  // ---- the conversation -----------------------------------------------------------------------

  private calls(session: string): Promise<CallRow[]> {
    return this.deps.db.all<CallRow>(
      "SELECT * FROM cloud_calls WHERE session=? ORDER BY n",
      session,
    )
  }
  /** Its results are said, all in one: the model takes no less. */
  private async closeCalls(session: string, calls: ReadonlyArray<CallRow>): Promise<void> {
    const each = Math.floor(mostResults / calls.length)
    await this.add(
      session,
      this.user(
        calls.map((one) => ({
          type: "tool_result",
          tool_use_id: one.id,
          content: (one.result ?? "").slice(0, each),
          ...(one.bad ? { is_error: true } : {}),
        })),
      ),
    )
    await this.deps.db.run("DELETE FROM cloud_calls WHERE session=?", session)
  }
  private async takeInputs(session: string): Promise<string[]> {
    const { db } = this.deps
    const rows = await db.all<{ id: number; text: string }>(
      "SELECT id, text FROM cloud_inputs WHERE session=? ORDER BY id",
      session,
    )
    for (const { id } of rows) await db.run("DELETE FROM cloud_inputs WHERE id=?", id)
    return rows.map((row) => row.text)
  }
  private add(session: string, record: object): Promise<unknown> {
    return this.deps.db.run(
      "INSERT INTO cloud_lines(session,n,record) VALUES(?,(SELECT coalesce(max(n),0)+1 FROM cloud_lines WHERE session=?),?)",
      session,
      session,
      JSON.stringify({
        uuid: crypto.randomUUID(),
        timestamp: new Date().toISOString(),
        sessionId: session,
        ...record,
      }),
    )
  }
  private user(content: string | Block[]) {
    return { type: "user", message: { role: "user", content } }
  }
  private answer(id: string, model: string, content: Block[], stop?: string, usage?: object) {
    return {
      type: "assistant",
      message: {
        id,
        role: "assistant",
        model,
        content,
        ...(stop ? { stop_reason: stop } : {}),
        ...(usage ? { usage } : {}),
      },
    }
  }

  /**
   * The conversation as the model is sent it. One that no longer fits loses the results of its
   * oldest tool calls, from a line that stays the same until it is full again, as what is cached
   * ends where a request differs from the last one.
   */
  private async messages(row: SessionRow, model: ModelView): Promise<Message[]> {
    const { db } = this.deps
    const rows = await db.all<{ n: number; record: string }>(
      "SELECT n, record FROM cloud_lines WHERE session=? ORDER BY n",
      row.id,
    )
    const most = model.context * perToken
    const size = (before: number) =>
      rows.reduce((sum, { n, record }) => sum + (n < before ? shorn(record) : record.length), 0)
    let before = row.cut_before
    if (size(before) > most * full) {
      for (const { n } of rows) {
        // The last few are what it is at work on.
        if (n > rows.at(-1)!.n - 4 || size(before) <= most * cutTo) break
        before = n + 1
      }
      if (size(before) > most * full)
        throw new Full(
          "This conversation is as long as its model can read. Start a new agent, and tell it what it needs from here.",
        )
      await db.run("UPDATE cloud_sessions SET cut_before=? WHERE id=?", before, row.id)
    }
    const out: Message[] = []
    for (const { n, record } of rows) {
      const { type, message } = JSON.parse(record) as {
        type: string
        message?: { role: Message["role"]; content: string | Block[] }
      }
      if ((type !== "user" && type !== "assistant") || !message) continue
      const content = (
        typeof message.content === "string" ? [text(message.content)] : message.content
      )
        // The provider takes no empty text.
        .filter((one) => one.type !== "text" || String(one.text).trim() !== "")
        .map((one) =>
          n < before && one.type === "tool_result"
            ? { ...one, content: "(left out: it is long ago)" }
            : one,
        )
      if (content.length === 0) continue
      const last = out.at(-1)
      if (last?.role === message.role) last.content.push(...content)
      else out.push({ role: message.role, content: [...content] })
    }
    // What was sent up to here is read from the provider's cache the next time.
    const last = out.at(-1)?.content
    if (last) last.push({ ...last.pop()!, cache_control: { type: "ephemeral" } })
    return out
  }
}

class Full extends Error {}
/** About what a line is when its results are left out. */
const shorn = (record: string): number =>
  record.includes('"tool_result"') ? Math.min(record.length, 400) : record.length

interface Whole {
  readonly id: string
  readonly model: string
  readonly content: Block[]
  readonly stop: string
  readonly usage: object
}
type Said =
  | Whole
  | {
      readonly error: string
      readonly status: number
      readonly after?: number
      readonly why?: string
    }
