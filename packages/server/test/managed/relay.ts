// A relay for tests, on this machine: the wire of packages/link/src/wire.ts, with no account and
// no database. It keeps every byte it carried, and can be told to do what a relay in somebody
// else's hands could: change frames, repeat them, answer for a machine, or call one by itself.
import { frameClose, frameData, frameOpen, packFrame, ping, pong, readFrame } from "@throne/link"

type Socket = Bun.ServerWebSocket<Side>
interface Side {
  readonly room: string
  readonly machine: boolean
  channel: number
}

export class TestRelay {
  readonly server: Bun.Server<Side>
  /** Every payload that passed, with who sent it. */
  readonly passed: Array<{ from: "machine" | "app"; channel: number; payload: Uint8Array }> = []
  private readonly machines = new Map<string, Socket>()
  private readonly apps = new Map<number, Socket>()
  private readonly fakes = new Map<number, (payload: Uint8Array | null) => void>()
  private next = 1
  /** What each payload becomes on its way; undefined leaves it out. */
  tamper: (payload: Uint8Array, from: "machine" | "app") => Uint8Array | undefined = (one) => one
  /** Whether machines are turned away, as by a site that is down. Pairings go on. */
  down = false
  /** Machines by their rooms that can't be reached: off, as far as anybody here can tell. */
  readonly away = new Set<string>()
  /** Tokens the machines showed. */
  readonly tokens: string[] = []
  /** And what each said of itself beside it (mark.ts). */
  readonly marks: Array<string | null> = []
  readonly left: string[] = []

  /** `serve` answers what else a site has at its address, its pages and accounts. */
  constructor(serve?: (request: Request, url: URL) => Promise<Response | undefined>) {
    this.server = Bun.serve<Side>({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request, server) => {
        const url = new URL(request.url)
        const page = await serve?.(request, url)
        if (page) return page
        // Its people's passkeys are its own.
        if (url.pathname === "/.well-known/throne") return new Response("", { status: 404 })
        const bearer = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1] ?? ""
        if (url.pathname === "/api/link/machine/leave") {
          this.left.push(bearer)
          return Response.json({})
        }
        const pairing = url.pathname.endsWith("/pair")
        const machine = !url.pathname.includes("/app/")
        const room = pairing
          ? `pair:${url.searchParams.get("room")}`
          : machine
            ? bearer.split(".")[0]!
            : url.searchParams.get("machine")!
        if (machine && !pairing) {
          this.tokens.push(bearer)
          if (url.pathname.endsWith("/machine"))
            this.marks.push(request.headers.get("x-throne-machine"))
        }
        if (machine && !pairing && (this.down || this.away.has(room)))
          return new Response("down", { status: 503 })
        if (!machine && !this.machines.has(room)) return new Response("offline", { status: 503 })
        // A page can show its token only as a protocol, and is answered with the other one.
        const spoken = request.headers.get("sec-websocket-protocol")?.split(",")[0]
        const headers = spoken ? { "sec-websocket-protocol": spoken } : {}
        return server.upgrade(request, { data: { room, machine, channel: 0 }, headers })
          ? undefined
          : new Response("expected a websocket", { status: 400 })
      },
      websocket: {
        open: (socket) => {
          if (socket.data.machine) return void this.machines.set(socket.data.room, socket)
          socket.data.channel = this.next++
          this.apps.set(socket.data.channel, socket)
          this.machines.get(socket.data.room)?.send(packFrame(socket.data.channel, frameOpen))
        },
        message: (socket, message) => {
          if (typeof message === "string") return void (message === ping && socket.send(pong))
          const bytes = new Uint8Array(message)
          if (!socket.data.machine)
            return this.toMachine(socket.data.room, socket.data.channel, bytes)
          const frame = readFrame(bytes)
          if (!frame) return
          if (frame.kind === frameClose) {
            this.fakes.get(frame.channel)?.(null)
            this.apps
              .get(frame.channel)
              ?.close(new DataView(bytes.buffer, bytes.byteOffset + 5, 2).getUint16(0))
            return
          }
          const payload = frame.payload.slice()
          this.passed.push({ from: "machine", channel: frame.channel, payload })
          const sent = this.tamper(payload, "machine")
          if (!sent) return
          this.fakes.get(frame.channel)?.(sent)
          this.apps.get(frame.channel)?.send(sent)
        },
        close: (socket) => {
          const { room, machine, channel } = socket.data
          if (machine) {
            if (this.machines.get(room) !== socket) return
            this.machines.delete(room)
            for (const app of this.apps.values()) if (app.data.room === room) app.close(4001)
          } else {
            this.apps.delete(channel)
            this.machines.get(room)?.send(packFrame(channel, frameClose))
          }
        },
      },
    })
  }

  private toMachine(room: string, channel: number, bytes: Uint8Array) {
    const payload = bytes.slice()
    this.passed.push({ from: "app", channel, payload })
    const sent = this.tamper(payload, "app")
    if (sent) this.machines.get(room)?.send(packFrame(channel, frameData, sent))
  }

  /** Rooms with a machine in them: what anybody at the site can see. */
  rooms(): string[] {
    return [...this.machines.keys()]
  }

  /** The relay calls a machine itself, as if an app had come. */
  call(room: string, heard: (payload: Uint8Array | null) => void) {
    const channel = this.next++
    this.fakes.set(channel, heard)
    this.machines.get(room)?.send(packFrame(channel, frameOpen))
    return {
      say: (payload: Uint8Array) => this.toMachine(room, channel, payload),
      close: () => this.machines.get(room)?.send(packFrame(channel, frameClose)),
    }
  }

  get site(): string {
    return `http://127.0.0.1:${this.server.port}`
  }

  /** Cuts every socket, as a lost network does. */
  cut() {
    for (const one of [...this.machines.values(), ...this.apps.values()]) one.terminate()
  }

  stop() {
    void this.server.stop(true)
  }
}
