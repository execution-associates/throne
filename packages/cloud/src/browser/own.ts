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

/** The guard's end. */
export class OwnLink {
  constructor(
    private readonly held: Held,
    private readonly machine: string,
  ) {}
  private fresh(): ReadonlyArray<readonly [WebSocket, Page]> {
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
    const page = url.searchParams.get("page") ?? ""
    if (!/^[\w-]{8,64}$/.test(page)) return new Response("which page?", { status: 400 })
    if (url.searchParams.get("machine") !== this.machine)
      return new Response("that is another machine's", { status: 409 })
    const { 0: client, 1: server } = new WebSocketPair()
    this.held.acceptWebSocket(server, [tag])
    ;(server as unknown as Attached).serializeAttachment({ page, opened: Date.now() })
    return new Response(null, { status: 101, webSocket: client })
  }
  /** The page that was let in last, which is asked. */
  page(): string | null {
    return this.fresh()[0]?.[1].page ?? null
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

/** The machine's end. */
export class Own {
  private readonly waiting = new Map<
    string,
    { page: string; done: (value: unknown) => void; fail: (error: Error) => void }
  >()
  constructor(
    private readonly deps: {
      readonly page: () => Promise<string | null>
      readonly say: (page: string, text: string) => Promise<boolean>
    },
  ) {}
  /** `alone`: neither the person nor their answer began what the agent is at. */
  async ask(
    agent: string,
    title: string,
    asked: OwnAsked & { readonly alone: boolean },
  ): Promise<unknown> {
    const page = await this.deps.page()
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
      if (!(await this.deps.say(page, JSON.stringify({ id, asked: { ...asked, agent, title } }))))
        throw new Error(missing)
      return await answer.promise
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
  /** What was asked went with the page. */
  left(page: string): void {
    for (const one of this.waiting.values())
      if (one.page === page) one.fail(new Error("The page of Throne in their Chrome was closed."))
  }
}
