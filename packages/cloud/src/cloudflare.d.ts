// What of Cloudflare's runtime the cloud machine uses. Its whole set of types says of fetch and
// Response what Bun's says otherwise, and throne's code is written to Bun's.
import type * as cf from "@cloudflare/workers-types"

declare global {
  type SqlStorageValue = cf.SqlStorageValue
  type DurableObjectStorage = cf.DurableObjectStorage
  type DurableObjectState = Omit<cf.DurableObjectState, "waitUntil" | "facets"> & {
    waitUntil(work: Promise<unknown>): void
    readonly facets: {
      get(
        name: string,
        start: () => { class: unknown },
      ): { fetch(request: Request): Promise<Response> }
    }
  }
  interface WorkerLoader {
    get(
      id: string,
      code: () => {
        compatibilityDate: string
        compatibilityFlags: string[]
        mainModule: string
        modules: Record<string, string>
        env: Record<string, unknown>
      },
    ): { getDurableObjectClass(name: string): unknown }
  }
  interface DurableObjectNamespace<T> {
    getByName(name: string): T & { fetch(request: Request): Promise<Response> }
  }
  const WebSocketPair: { new (): { 0: WebSocket; 1: WebSocket & { accept(): void } } }
  interface ResponseInit {
    webSocket?: WebSocket
  }
}
