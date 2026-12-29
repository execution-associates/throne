// The ways to a bot from outside that need no program: Telegram and Slack, by their webhooks and HTTP
// alone. (What only brings something in, a mail service's webhook among them, is a push to the bot,
// notices/pushes.ts.)
//
// A request is believed for the secret or the signature that belongs to this one channel. Who wrote it
// is still nobody the machine knows. Such a caller gets no answer and costs no turn: the person is
// asked, once, whether to let them in. One who is let in is a person of the chat who doesn't own the
// bot, and has a conversation of their own with it (bots.ts): what they write is never the person's
// word, and nobody else's words are there to be told them.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import type { Chat } from "../../../server/src/chat.ts"
import type { Db } from "@throne/chat-server/pg"
import { Schema } from "effect"
import { action, ActionError, type ThroneAction } from "../../../server/src/actions.ts"
import type { AgentAsks, AgentAskView } from "../../../server/src/agent-asks.ts"
import { route } from "../../../server/src/http.ts"
import { HookLimiter, readCapped } from "../../../server/src/jobs/hook.ts"
import type { Sealer } from "../../../server/src/sealer.ts"
import { type Here, openPath } from "../address.ts"
import { type Caller, type Callers, mostText } from "./callers.ts"

type Kind = "telegram" | "slack"
interface Channel {
  readonly id: string
  readonly bot: string
  readonly kind: Kind
  readonly name: string
  readonly secret: string
  readonly enabled: number
  readonly created: number
  readonly problem: string | null
}
interface Keys {
  readonly token: string
  /** What its requests are known by. */
  readonly signing: string
}
/** One message from outside. */
interface Came {
  readonly outside: string
  readonly name: string
  readonly text: string
  readonly id: string
}

/** How many strangers of a channel the person is asked about at a time: a crowd is not let to ring forever. */
const mostAsked = 5
const mostTries = 8
const bodyCap = 256 * 1024

const same = (a: string, b: string): boolean => {
  const [x, y] = [Buffer.from(a), Buffer.from(b)]
  return x.length === y.length && timingSafeEqual(x, y)
}
const plain = (name: unknown): string =>
  String(name ?? "")
    .replaceAll(/[\s\p{C}]+/gu, " ")
    .trim()
    .slice(0, 60) || "someone"
const record = (value: unknown): Record<string, any> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? value : {}

/** What each service says and is told. `hear` answers what came, or the response to give at once. */
const services: Readonly<
  Record<
    Kind,
    {
      readonly limit: number
      proves(headers: Headers, body: string, keys: Keys, now: number): boolean
      hear(body: Record<string, any>): Came | Response | undefined
      send(keys: Keys, to: string, text: string): Promise<void>
      /** Looks whether the token is one, and answers what the channel is called. */
      begin(keys: Keys, url: string): Promise<string>
      end(keys: Keys): Promise<void>
    }
  >
> = {
  telegram: {
    limit: 4096,
    proves: (headers, _body, { signing }) =>
      same(headers.get("x-telegram-bot-api-secret-token") ?? "", signing),
    hear: ({ update_id, message }) => {
      const one = record(message)
      const from = record(one.from)
      // A group's talk is not somebody writing to the bot.
      if (record(one.chat).type !== "private" || from.is_bot || from.id === undefined)
        return undefined
      const text = typeof one.text === "string" ? one.text : one.caption
      return {
        outside: String(from.id),
        name: [from.first_name, from.last_name].filter(Boolean).join(" ") || from.username,
        text:
          typeof text === "string" && text !== ""
            ? text
            : "(They sent something that is no text, which isn't taken here. Ask them to write it.)",
        id: String(update_id),
      }
    },
    send: async (keys, to, text) => {
      await telegram(keys.token, "sendMessage", {
        chat_id: to,
        text,
        link_preview_options: { is_disabled: true },
      })
    },
    begin: async (keys, url) => {
      const me = await telegram(keys.token, "getMe", {})
      await telegram(keys.token, "setWebhook", {
        url,
        secret_token: keys.signing,
        allowed_updates: ["message"],
        max_connections: 5,
      })
      return `@${plain(me.username)}`
    },
    end: async (keys) => void (await telegram(keys.token, "deleteWebhook", {})),
  },
  slack: {
    limit: 12_000,
    proves: (headers, body, { signing }, now) => {
      const at = headers.get("x-slack-request-timestamp") ?? ""
      // An old one that somebody kept is no new one.
      if (!/^\d{1,12}$/.test(at) || Math.abs(now / 1000 - Number(at)) > 300) return false
      const mac = createHmac("sha256", signing).update(`v0:${at}:${body}`).digest("hex")
      return same(headers.get("x-slack-signature") ?? "", `v0=${mac}`)
    },
    hear: ({ type, challenge, event_id, event }) => {
      if (type === "url_verification")
        return Response.json({ challenge: String(challenge).slice(0, 500) })
      const one = record(event)
      if (
        one.type !== "message" ||
        one.channel_type !== "im" ||
        one.subtype ||
        one.bot_id ||
        !one.user
      )
        return undefined
      return {
        // Its answer goes to the direct channel, and who they are is the member.
        outside: `${one.user}/${one.channel}`,
        name: `Slack ${one.user}`,
        text: String(one.text ?? ""),
        id: String(event_id ?? one.ts),
      }
    },
    send: async (keys, to, text) => {
      await slack(keys.token, "chat.postMessage", {
        channel: to.split("/")[1],
        text,
        unfurl_links: false,
        unfurl_media: false,
      })
    },
    begin: async (keys) => {
      const me = await slack(keys.token, "auth.test", {})
      return `${plain(me.user)} in ${plain(me.team)}`
    },
    end: async () => {},
  },
}
/** Asked with the token, which is in no error that comes of it. */
async function telegram(token: string, method: string, body: object): Promise<Record<string, any>> {
  if (!/^\d{1,20}:[\w-]{20,100}$/.test(token)) throw new Error("that is no token of Telegram's")
  const got = await call(`https://api.telegram.org/bot${token}/${method}`, {}, body, "Telegram")
  if (got.ok !== true) throw new Error(`Telegram: ${plain(got.description)}`)
  return record(got.result)
}
async function slack(token: string, method: string, body: object): Promise<Record<string, any>> {
  if (!/^xoxb-[\w-]{10,200}$/.test(token))
    throw new Error("that is no bot token of Slack's (xoxb-…)")
  const got = await call(
    `https://slack.com/api/${method}`,
    { authorization: `Bearer ${token}` },
    body,
    "Slack",
  )
  if (got.ok !== true) throw new Error(`Slack: ${plain(got.error)}`)
  return got
}
async function call(url: string, headers: Record<string, string>, body: object, who: string) {
  try {
    const got = await fetch(url, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/json; charset=utf-8", ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    })
    return record(await got.json())
  } catch {
    // Its own words would name the address, and the token in it.
    throw new Error(`${who} did not answer`)
  }
}

export interface ChannelsDeps {
  readonly db: Db
  readonly sealer: Sealer
  readonly chat: Chat
  readonly callers: Callers
  readonly asks: () => AgentAsks
  /** An ask was filed: the person's devices are told. */
  readonly filed: (ask: string) => void
  readonly site: string
  readonly here: Here
  readonly changing: <A>(work: () => Promise<A>) => Promise<A>
  readonly hold: (work: Promise<unknown>) => void
  /** Throws unless what runs now is the person's own doing, on their own page. */
  readonly onlyThem: () => void
}

const throneItself = { address: "", title: "Throne" }
const askKey = (channel: string, outside: string) => `caller:${channel}:${outside}`

export function cloudChannels(deps: ChannelsDeps) {
  const { db, sealer, chat, callers, changing } = deps
  const door = new HookLimiter({ perMinute: 600, burst: 100 })

  const all = (where: string, ...given: string[]) =>
    db.all<Channel>(`SELECT * FROM cloud_channels WHERE ${where} ORDER BY created`, ...given)
  const channelOf = async (id: string) => (await all("id=?", id))[0]
  const keysOf = (one: Channel) => JSON.parse(sealer.open(one.secret)) as Keys
  const callerOf = callers.get
  const pass = (channel: Channel, caller: Caller, { text, id }: Pick<Came, "text" | "id">) =>
    callers.pass(channel.bot, caller, text, `${channel.kind}:${id}`)
  const urlOf = (one: Pick<Channel, "id">) =>
    deps.site + openPath(`/hooks/channels/${one.id}`, deps.here)

  /** Somebody nobody knows wrote: the person is asked, and until they say so nothing comes of it. */
  const knock = async (channel: Channel, came: Came) => {
    const open = await db.get<{ n: number }>(
      "SELECT count(*) AS n FROM cloud_callers WHERE channel=? AND state='asked'",
      channel.id,
    )
    if ((open?.n ?? 0) >= mostAsked) return
    const name = plain(came.name)
    await db.run(
      "INSERT INTO cloud_callers(channel,outside,name,state,said,asked) VALUES(?,?,?,'asked',?,?) ON CONFLICT(channel,outside) DO NOTHING",
      channel.id,
      came.outside,
      name,
      JSON.stringify({ text: came.text.slice(0, mostText), id: came.id }),
      Date.now(),
    )
    const { ask, created } = await deps.asks().create(throneItself, {
      question: `Let ${JSON.stringify(name)} talk to ${channel.bot} on ${channel.kind === "slack" ? "Slack" : "Telegram"}?`,
      why: `They wrote to ${channel.name}. The name is what they call themselves there, and anybody can call themselves that. ${channel.bot} answers them only if you say yes, in a conversation of their own: it sees nothing of yours there, and goes by what is in its folder for-others.\n\nThey wrote:\n\n${quoted(came.text)}`,
      options: [
        { id: "in", label: "Let them in" },
        { id: "out", label: "No" },
      ],
      allow_other: false,
      dedupe_key: askKey(channel.id, came.outside),
    })
    await db.run(
      "UPDATE cloud_callers SET ask=? WHERE channel=? AND outside=?",
      ask.id,
      channel.id,
      came.outside,
    )
    if (created) deps.filed(ask.id)
  }

  const admit = async (channel: Channel, caller: Caller) => {
    if (caller.state === "in") return
    const now = await callers.admit(channel.bot, caller)
    if (caller.said) await pass(channel, now, JSON.parse(caller.said) as Came)
  }
  /** What a service sends. It is told no more than that it was taken, or not. */
  const hear = async (request: Request, id: string): Promise<Response> => {
    const no = (status: number) => new Response(null, { status })
    if (door.take(id) > 0) return no(429)
    const channel = await channelOf(id)
    if (!channel) return no(404)
    const bytes = await readCapped(request, bodyCap)
    if (bytes === "too big") return no(413)
    const body = new TextDecoder().decode(bytes)
    const service = services[channel.kind]
    if (!service.proves(request.headers, body, keysOf(channel), Date.now())) return no(401)
    let said: Record<string, any>
    try {
      said = record(JSON.parse(body))
    } catch {
      return no(400)
    }
    const came = service.hear(said)
    if (came instanceof Response) return came
    if (!came || channel.enabled !== 1 || came.text.trim() === "") return no(200)
    // Taken, as far as the service knows: one that is told of a limit sends it again and again.
    if (!callers.mayWrite(id, came.outside)) return no(200)
    await changing(async () => {
      const caller = await callerOf(id, came.outside)
      if (!caller) await knock(channel, came)
      else if (caller.state === "in") await pass(channel, caller, came)
    })
    return no(200)
  }

  // ---- what the bot answers goes out again ------------------------------------------------------

  let sending: Promise<void> | undefined
  const sendAll = async () => {
    const due = await db.all<Caller>(
      "SELECT * FROM cloud_callers WHERE state='in' AND (retry IS NULL OR retry<=?)",
      Date.now(),
    )
    for (const caller of due) {
      const channel = await channelOf(caller.channel)
      if (!channel || channel.enabled !== 1) continue
      const messages = await db.all<{ seq: number; text: string }>(
        "SELECT m.seq, m.text FROM chat_messages m JOIN chat_threads t ON t.id=m.thread_id JOIN chat_bots b ON b.id=t.bot_id WHERE t.person_id=? AND b.name=? AND m.role='bot' AND m.seq>? ORDER BY m.seq LIMIT 20",
        caller.person!,
        channel.bot,
        caller.sent,
      )
      const { limit, send } = services[channel.kind]
      for (const { seq, text } of messages) {
        const where = [channel.id, caller.outside] as const
        try {
          for (let at = 0; at < text.length; at += limit)
            await send(keysOf(channel), caller.outside, text.slice(at, at + limit))
          await db.run(
            "UPDATE cloud_callers SET sent=?, retry=NULL, tries=0 WHERE channel=? AND outside=?",
            seq,
            ...where,
          )
          if (channel.problem !== null)
            await db.run("UPDATE cloud_channels SET problem=NULL WHERE id=?", channel.id)
        } catch (error) {
          const why = error instanceof Error ? error.message : "it was not taken"
          const tries = caller.tries + 1
          await db.run("UPDATE cloud_channels SET problem=? WHERE id=?", why, channel.id)
          // Given up in the end, or one that nobody takes would stand before all that follow.
          await db.run(
            "UPDATE cloud_callers SET retry=?, tries=?, sent=CASE WHEN ? THEN ? ELSE sent END WHERE channel=? AND outside=?",
            tries >= mostTries ? null : Date.now() + Math.min(600_000, 2000 * 2 ** tries),
            tries >= mostTries ? 0 : tries,
            Number(tries >= mostTries),
            seq,
            ...where,
          )
          break
        }
      }
    }
  }
  /** Sends what is to go out. One round at a time, or an answer would go twice. */
  const send = (): Promise<void> =>
    (sending ??= sendAll().finally(() => {
      sending = undefined
    }))
  const toSend = `SELECT 1 AS n FROM cloud_callers c JOIN cloud_channels h ON h.id=c.channel JOIN chat_threads t ON t.person_id=c.person
    JOIN chat_bots b ON b.id=t.bot_id AND b.name=h.bot JOIN chat_messages m ON m.thread_id=t.id
    WHERE c.state='in' AND h.enabled=1 AND m.role='bot' AND m.seq>c.sent`

  // ---- what the person does with them -----------------------------------------------------------

  const { onlyThem } = deps
  const must = async (id: string) => {
    const found = await channelOf(id)
    if (!found) throw new ActionError("no such channel", 404)
    return found
  }
  const shown = async (one: Channel) => ({
    id: one.id,
    bot: one.bot,
    kind: one.kind,
    name: one.name,
    enabled: one.enabled === 1,
    problem: one.problem,
    // What Slack is told to send its events to. Telegram was told already.
    url: one.kind === "slack" ? urlOf(one) : null,
    callers: (await callers.all(one.id)).map(({ outside, name, state }) => ({
      id: outside,
      name,
      state,
    })),
  })
  const S = Schema
  const actions: ReadonlyArray<ThroneAction> = [
    action({
      name: "list_bot_channels",
      description:
        "The ways to a bot from outside, Telegram and Slack, each with who wrote there and whether they were let in. Its token is never shown.",
      method: "GET",
      path: "bots/:name/channels",
      input: S.Struct({ name: S.String }),
      run: async ({ name }) => ({
        channels: await Promise.all((await all("bot=?", name)).map(shown)),
      }),
    }),
    action({
      name: "add_bot_channel",
      description:
        "Connect a bot to Telegram (token: what BotFather gave) or Slack (token: the app's bot token, xoxb-…; signing_secret: the app's). Only the person does it, on throne's page. Slack is then told the answered url, for its event message.im. Whoever writes there gets no answer until the person lets them in.",
      method: "POST",
      path: "bots/:name/channels",
      input: S.Struct({
        name: S.String,
        kind: S.Literals(["telegram", "slack"]),
        token: S.String,
        signing_secret: S.optionalKey(S.String),
      }),
      run: async ({ name, kind, token, signing_secret }) => {
        onlyThem()
        await chat.store.botByName(name)
        const signing =
          kind === "slack" ? (signing_secret ?? "").trim() : randomBytes(32).toString("hex")
        if (kind === "slack" && !/^[0-9a-f]{16,128}$/i.test(signing))
          throw new ActionError(
            "Slack's signing secret is needed: it is under the app's Basic Information",
          )
        const keys: Keys = { token: token.trim(), signing }
        const id = `ch_${randomBytes(12).toString("hex")}`
        let called: string
        try {
          called = await services[kind].begin(keys, urlOf({ id }))
        } catch (error) {
          throw new ActionError(error instanceof Error ? error.message : "it was not taken", 422)
        }
        await db.run(
          "INSERT INTO cloud_channels(id,bot,kind,name,secret,created) VALUES(?,?,?,?,?,?)",
          id,
          name,
          kind,
          called,
          sealer.seal(JSON.stringify(keys)),
          Date.now(),
        )
        return { channel: await shown(await must(id)) }
      },
    }),
    action({
      name: "remove_bot_channel",
      description:
        "Take a channel from a bot: nobody reaches it that way any more, and its token is forgotten. Only the person does it, on throne's page.",
      method: "DELETE",
      path: "bots/:name/channels/:channel",
      input: S.Struct({ name: S.String, channel: S.String }),
      run: async ({ name, channel }) => {
        onlyThem()
        const one = await must(channel)
        if (one.bot !== name) throw new ActionError("no such channel", 404)
        await remove(one)
        return { removed: channel }
      },
    }),
    action({
      name: "let_in_caller",
      description:
        "Let somebody who wrote to a bot from outside talk to it, or not (in: false), by the channel's id and theirs (list_bot_channels). Only the person does it, on throne's page.",
      method: "PUT",
      path: "bots/:name/channels/:channel/callers",
      input: S.Struct({ name: S.String, channel: S.String, caller: S.String, in: S.Boolean }),
      run: async ({ name, channel, caller, in: may }) => {
        onlyThem()
        const one = await must(channel)
        const who = await callerOf(channel, caller)
        if (one.bot !== name || !who) throw new ActionError("nobody of that name wrote there", 404)
        await changing(() => (may ? admit(one, who) : callers.refuse(who)))
        return { channel: await shown(one) }
      },
    }),
  ]
  const remove = async (one: Channel) => {
    await services[one.kind].end(keysOf(one)).catch(() => undefined)
    await callers.forget(one.id)
    await db.run("DELETE FROM cloud_channels WHERE id=?", one.id)
  }

  return {
    actions,
    routes: [
      route("/hooks/channels/:channel", ({ request }, { channel }) => hear(request, channel ?? "")),
    ],
    /** The person answered throne's question about somebody, or dismissed it. */
    settled: async (ask: Pick<AgentAskView, "id" | "state" | "answer">) => {
      if (ask.state === "open") return
      const caller = await db.get<Caller>("SELECT * FROM cloud_callers WHERE ask=?", ask.id)
      const channel = caller && (await channelOf(caller.channel))
      if (!channel) return
      const may = ask.state === "answered" && ask.answer?.choice === "in"
      if (may) await changing(() => admit(channel, caller))
      else if (caller.state === "asked") await changing(() => callers.refuse(caller))
    },
    /** Something in the chat changed: an answer may be on its way out. */
    moved: () =>
      deps.hold(
        (async () => {
          if (await db.get(`${toSend} LIMIT 1`)) await changing(send)
        })(),
      ),
    forget: async (bot: string) => {
      for (const one of await all("bot=?", bot)) await remove(one)
    },
    next: async (): Promise<number | undefined> => {
      const row = await db.get<{ at: number | null }>(
        `SELECT min(at) AS at FROM (${toSend.replace("1 AS n", "coalesce(c.retry,0) AS at")})`,
      )
      return row?.at === null || row?.at === undefined ? undefined : Math.max(row.at, Date.now())
    },
    send,
  }
}
/** What a stranger wrote, as the person is shown it: marked line by line, and never as throne's own words. */
const quoted = (text: string): string =>
  text
    .slice(0, 500)
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n")
