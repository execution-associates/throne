// The way to the person's own Chrome, where they have Throne's extension (extension/). Throne's page in
// that Chrome holds a socket here and hands on what an agent asks, {id, asked}, and what comes of it,
// {id, value} or {id, error}. The guard holds the socket, so that the machine sleeps meanwhile. What may
// be done there is the extension's to say, and nothing here can change it.
import { askerOf } from "../address.ts"

/** How long a page is taken for its person's without having been let in again: it opens anew before. */
const freshMs = 12 * 60_000
/** Longer than a page read whole. */
const mostSaid = 8 << 20
/** The person may be asked for a site first, in a window there. */
const answerMs = 120_000

interface Page {
  readonly page: string
  readonly opened: number
}
type Attached = WebSocket & {
  deserializeAttachment(): Page | null
  serializeAttachment(value: Page): void
}
interface Held {
  acceptWebSocket(socket: WebSocket, tags: string[]): void
  getWebSockets(tag: string): WebSocket[]
}
export const tag = "own-chrome"

const several =
  "More than one person uses this machine, and then agents don't use anybody's own Chrome here. Use your own browser."

/** The guard's end. */
export class OwnLink {
  constructor(
    private readonly held: Held,
    private readonly machine: string,
    /** What the guard keeps of who is let in beside the owner: `{others: […]}`. */
    private readonly people: () => unknown,
  ) {}
  /**
   * Whether more than one person uses the machine: then no Chrome is anybody's, as nothing here says
   * whose it is, and one person's agent must not act in another's.
   */
  shared(): boolean {
    return Boolean(
      (this.people() as { others?: ReadonlyArray<unknown> } | undefined)?.others?.length,
    )
  }
  private fresh(): ReadonlyArray<readonly [WebSocket, Page]> {
    if (this.shared()) return []
    return this.held
      .getWebSockets(tag)
      .flatMap((socket) => {
        const page = (socket as Attached).deserializeAttachment()
        return page && Date.now() - page.opened < freshMs ? [[socket, page] as const] : []
      })
      .toSorted(([, a], [, b]) => b.opened - a.opened)
  }
  /** The page's socket, or undefined for what is none. */
  join(request: Request): Response | undefined {
    const url = new URL(request.url)
    if (url.pathname !== "/ws/own-chrome" || askerOf(url) !== "person") return undefined
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket")
      return new Response("expected a websocket", { status: 400 })
    if (this.shared()) return new Response(several, { status: 409 })
    const page = url.searchParams.get("page") ?? ""
    if (!/^[\w-]{8,64}$/.test(page)) return new Response("which page?", { status: 400 })
    if (url.searchParams.get("machine") !== this.machine)
      return new Response("that is another machine's", { status: 409 })
    const { 0: client, 1: server } = new WebSocketPair()
    this.held.acceptWebSocket(server, [tag])
    ;(server as unknown as Attached).serializeAttachment({ page, opened: Date.now() })
    return new Response(null, { status: 101, webSocket: client })
  }
  /** The page that was let in last, which is asked; or this one, where it is still there. */
  page(wanted?: string): string | null {
    const all = this.fresh().map(([, one]) => one.page)
    return (wanted === undefined ? all[0] : all.find((one) => one === wanted)) ?? null
  }
  say(page: string, text: string): boolean {
    const [socket] = this.fresh().find(([, one]) => one.page === page) ?? []
    try {
      socket?.send(text)
      return socket !== undefined
    } catch {
      return false
    }
  }
  /** What a socket said: the page that it is of, where that is for the machine to hear. */
  heard(socket: WebSocket, said: unknown, tags: ReadonlyArray<string>): string | undefined {
    if (!tags.includes(tag)) return undefined
    const page = (socket as Attached).deserializeAttachment()
    if (!page || typeof said !== "string" || said.length > mostSaid) return undefined
    return Date.now() - page.opened < freshMs ? page.page : undefined
  }
  /** Whether that page is gone, now that this socket of it is: it opens a new one before it closes an old. */
  left(socket: WebSocket): string | undefined {
    const page = (socket as Attached).deserializeAttachment()?.page
    const still = this.held
      .getWebSockets(tag)
      .some((one) => one !== socket && (one as Attached).deserializeAttachment()?.page === page)
    return still ? undefined : page
  }
  end(): void {
    for (const one of this.held.getWebSockets(tag))
      try {
        one.close(4401, "over")
      } catch {
        // It is closed.
      }
  }
}

export type OwnAsked =
  | { readonly do: "open"; readonly url: string }
  | { readonly do: "read" }
  | { readonly do: "press"; readonly ref: number }
  | { readonly do: "type"; readonly ref: number; readonly text: string; readonly enter: boolean }

const missing =
  "The person's own Chrome isn't there: it takes Throne open in Chrome on their computer, with Throne's extension in it and turned on. Tell them so in one sentence, or use your own browser."

const elsewhere =
  "The page that you read last isn't in reach any more: the person has Throne in more than one Chrome, or loaded it again. Read it again with browser_read, and take the numbers from there."

/** The machine's end. */
export class Own {
  /** Which page answered each agent's last look: the numbers on it are of that Chrome alone. */
  private readonly looked = new Map<string, string>()
  private readonly waiting = new Map<
    string,
    { page: string; done: (value: unknown) => void; fail: (error: Error) => void }
  >()
  constructor(
    private readonly deps: {
      /** Whether more than one person uses the machine (OwnLink). */
      readonly shared: () => Promise<boolean>
      /** The page that is asked, the newest first; `wanted` alone, where one is named and is there. */
      readonly page: (wanted?: string) => Promise<string | null>
      readonly say: (page: string, text: string) => Promise<boolean>
      /**
       * The first number that nothing on any page has yet, in whichever Chrome: one that an agent read on a
       * page before would else press something on the next.
       */
      readonly next: () => Promise<number>
      readonly take: (next: number) => Promise<void>
    },
  ) {}
  /** `alone`: neither the person nor their answer began what the agent is at. */
  async ask(
    agent: string,
    title: string,
    asked: OwnAsked & { readonly alone: boolean },
  ): Promise<unknown> {
    if (await this.deps.shared()) throw new Error(several)
    const had = this.looked.get(agent)
    const there = had === undefined ? null : await this.deps.page(had)
    // A press goes where what is pressed was read, or nowhere.
    const pressing = asked.do === "press" || asked.do === "type"
    if (pressing && there === null)
      throw new Error((await this.deps.page()) === null ? missing : elsewhere)
    const page = asked.do === "open" ? await this.deps.page() : (there ?? (await this.deps.page()))
    if (page === null) throw new Error(missing)
    const id = crypto.randomUUID()
    const answer = Promise.withResolvers<unknown>()
    answer.promise.catch(() => undefined)
    this.waiting.set(id, { page, done: answer.resolve, fail: answer.reject })
    const late = setTimeout(
      () => answer.reject(new Error("The person's own Chrome did not answer.")),
      answerMs,
    )
    try {
      const from = await this.deps.next()
      const what = JSON.stringify({ id, asked: { ...asked, agent, title, from } })
      if (!(await this.deps.say(page, what))) throw new Error(missing)
      const got = await answer.promise
      const next = Number((got as { next?: unknown } | null)?.next)
      if (Number.isSafeInteger(next) && next > from) await this.deps.take(next)
      this.looked.delete(agent)
      this.looked.set(agent, page)
      if (this.looked.size > 200) this.looked.delete(this.looked.keys().next().value!)
      return got
    } finally {
      clearTimeout(late)
      this.waiting.delete(id)
    }
  }
  heard(page: string, said: string): void {
    let message: { id?: unknown; value?: unknown; error?: unknown }
    try {
      message = JSON.parse(said)
    } catch {
      return
    }
    const one = this.waiting.get(String(message.id))
    // Each is answered by the page that was asked.
    if (!one || one.page !== page) return
    if (typeof message.error === "string") one.fail(new Error(message.error.slice(0, 1000)))
    else one.done(message.value)
  }
  waits(id: string): boolean {
    return this.waiting.has(id)
  }
  /** What was asked went with the page. */
  left(page: string): void {
    for (const one of this.waiting.values())
      if (one.page === page) one.fail(new Error("The page of Throne in their Chrome was closed."))
  }
}
