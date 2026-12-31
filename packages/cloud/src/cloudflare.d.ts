// What of Cloudflare's runtime the cloud machine uses. Its whole set of types says of fetch and
// Response what Bun's says otherwise, and throne's code is written to Bun's.
import type * as cf from "@cloudflare/workers-types"

declare global {
  type SqlStorageValue = cf.SqlStorageValue
  type DurableObjectStorage = cf.DurableObjectStorage
  type DurableObjectState = Omit<
    cf.DurableObjectState,
    "waitUntil" | "facets" | "exports" | "acceptWebSocket" | "getWebSockets" | "getTags"
  > & {
    waitUntil(work: Promise<unknown>): void
    acceptWebSocket(socket: WebSocket, tags: string[]): void
    getWebSockets(tag: string): WebSocket[]
    getTags(socket: WebSocket): string[]
    readonly exports: OwnExports
    readonly facets: {
      get(
        name: string,
        start: () => { class: unknown },
      ): {
        fetch(request: Request): Promise<Response>
        tick(): Promise<void>
        everything(): Promise<Response>
        fleet(): Promise<string>
        endStreams(): Promise<void>
        shellSaid(
          offer: { page: string; browser: string; label: string },
          said: string,
        ): Promise<void>
        shellLeft(page: string): Promise<void>
        limited(reached: string): Promise<void>
        returned(): Promise<void>
        modelWaiting(id: string, queued: boolean, revision: number): Promise<void>
        browserBack(agent: string): Promise<void>
        ownSaid(page: string, said: string): Promise<void>
        ownLeft(page: string): Promise<void>
      }
      /** Ends it as it stands; the next `get` starts it anew. */
      abort(name: string, reason: Error): void
      /** The same, and what it kept goes with it. */
      delete(name: string): void
    }
  }
  /** This Worker's own entrypoints, as another isolate is given them. */
  interface OwnExports {
    Host(options: { props: { machine: string } }): unknown
    AgentHost(options: { props: { machine: string } }): unknown
    Net(options: object): unknown
    Measured(options: { props: { machine: string; isolate: string } }): unknown
    BoxNet(options: { props: { box: string; script: string } }): unknown
  }
  interface WorkerCode {
    compatibilityDate: string
    compatibilityFlags: string[]
    limits?: { cpuMs?: number; subRequests?: number }
    mainModule: string
    modules: Record<string, string | { js: string } | { json: unknown } | { text: string }>
    env: Record<string, unknown>
    globalOutbound?: unknown
    /** What hears how each use of it went. */
    tails?: unknown[]
  }
  interface WorkerLoader {
    get(
      id: string,
      code: () => WorkerCode | Promise<WorkerCode>,
    ): { getDurableObjectClass(name: string): unknown; getEntrypoint(): unknown }
  }
  interface DurableObjectNamespace<T> {
    getByName(name: string): T & { fetch(request: Request): Promise<Response> }
    idFromName(name: string): cf.DurableObjectId
    /** Throws for one that this namespace did not make. */
    idFromString(id: string): cf.DurableObjectId
    get(id: cf.DurableObjectId): T & { fetch(request: Request): Promise<Response> }
  }
  /** The container of an object whose class has one, by the `durable_object` scheduling policy. */
  /** Bytes in and the same out: a write is done once they were taken. */
  class IdentityTransformStream {
    readonly readable: ReadableStream<Uint8Array>
    readonly writable: WritableStream<Uint8Array>
  }
  interface Container {
    readonly running: boolean
    /** The deployment's images, by the names that it gave them. */
    readonly images?: Readonly<Record<string, string>>
    start(options: {
      image: string
      instance: { vcpu: number; memoryMib: number; diskMb: number }
      enableInternet: boolean
      entrypoint: string[]
    }): void
    monitor(): Promise<void>
    destroy(): Promise<void>
    setInactivityTimeout(ms: number): Promise<void>
    interceptAllOutboundHttp(by: unknown): Promise<void>
    interceptOutboundHttps(names: string, by: unknown): Promise<void>
    exec(
      argv: string[],
      options: {
        env: Record<string, string>
        stdin?: ReadableStream<Uint8Array>
        stdout?: "pipe" | "ignore"
        stderr?: "pipe" | "ignore"
      },
    ): Promise<ExecProcess>
  }
  interface ExecProcess {
    readonly stdout?: ReadableStream<Uint8Array>
    readonly stderr?: ReadableStream<Uint8Array>
    readonly exitCode: Promise<number>
  }
  /** Of Browser Run's binding, what is used here. */
  interface BrowserSocket {
    fetch(
      address: string,
      init: RequestInit,
    ): Promise<Response & { webSocket?: (WebSocket & { accept(): void }) | null }>
  }
  interface BrowserRun extends BrowserSocket {
    connectSession(id: string): Promise<{ webSocket: BrowserSocket }>
    acquire(options: { keepAlive: number }): Promise<{ sessionId: string }>
    closeSession(id: string): Promise<unknown>
  }
  const WebSocketPair: { new (): { 0: WebSocket; 1: WebSocket & { accept(): void } } }
  interface RewrittenElement {
    readonly tagName: string
    getAttribute(name: string): string | null
    onEndTag(then: () => void): void
  }
  interface ResponseInit {
    webSocket?: WebSocket
  }
}
