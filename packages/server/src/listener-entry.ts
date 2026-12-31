import { accessHeader, type AccessIdentity } from "./access.ts"
import { refuse } from "./guard.ts"
import { gateAccess, type Health, serveHealth } from "./healthz.ts"
import { serveClientMetadata } from "./gateway/metadata.ts"
import type { Registry } from "./gateway/registry.ts"
import { pageFilesPath, type PageTokens } from "./page-assets.ts"
import type { DocSocketData } from "./docs-socket.ts"
import { pushHookPath } from "./push/hook.ts"

// These POST paths need matching Cloudflare Access exceptions. Jobs verify
// their key or signature (jobs/hook.ts); MCP Events verify the signature over the raw body.
export const jobHookPath = /^\/hooks\/jobs\/(trg_[A-Za-z0-9]+)$/
/** A push source's webhook (push/hook.ts), which checks its key or signature. */
export { pushHookPath } from "./push/hook.ts"
export const eventHookPath = /^\/hooks\/mcp-events\/([A-Za-z0-9_-]{43})$/

/** Access's cookie, which reaches throne on a path Access bypasses, where it adds no assertion. */
const accessCookie = (request: Request) =>
  /(?:^|;\s*)CF_Authorization=([^;\s]+)/.exec(request.headers.get("cookie") ?? "")?.[1] ?? null

/** The role comes from the listener, never from a request header. A Doc
 * upgrade can only be returned after the same checks as an API request. */
export async function listenerEntry(
  request: Request,
  url: URL,
  role: "local" | "access" | "bots",
  deps: {
    verify: (token: string | null) => Promise<AccessIdentity | undefined>
    health: Health
    registry?: Registry
    assetTokens?: PageTokens
    /** Whether this job's webhook has a check of its own that is asked by GET too (jobs/hook.ts). */
    takesGet?: (trigger: string) => Promise<boolean>
  },
): Promise<
  | Response
  | { caller: AccessIdentity | undefined; socket?: DocSocketData; live?: { until?: number } }
> {
  const refusal = refuse(request, role === "local", deps.assetTokens)
  if (refusal) return refusal
  if (url.pathname === "/api/mic") {
    if (role !== "local") return new Response("not found", { status: 404 })
    // The guard covers cross-site GETs. Require a non-simple header and refuse
    // browser requests even from this origin. Only the recorder needs this.
    if (
      request.headers.get("x-throne-mic") !== "1" ||
      request.headers.has("origin") ||
      request.headers.has("sec-fetch-site")
    )
      return new Response("recorder only", { status: 403 })
  }
  let caller: AccessIdentity | undefined
  const eventHook = eventHookPath.test(url.pathname)
  if (eventHook && (role === "bots" || (role === "local" && request.method !== "POST")))
    return new Response("not found", { status: 404 })
  if (
    role === "access" &&
    request.method === "POST" &&
    (jobHookPath.test(url.pathname) || pushHookPath.test(url.pathname) || eventHook)
  ) {
    return { caller: undefined }
  }
  // By GET only a job's webhook whose own check takes it. To whoever asks for any other, or for one that
  // isn't there, all of them are what every address here is to a stranger.
  const asked = /^(GET|HEAD)$/.test(request.method)
    ? jobHookPath.exec(url.pathname)?.[1]
    : undefined
  if (role === "access" && asked !== undefined && (await deps.takesGet?.(asked)) === true)
    return { caller: undefined }
  // A page's own files, which its frame asks for without Access's cookie: the token in the path
  // opens them, and only a GET or HEAD of that page's files (page-assets.ts). A caller is named
  // only when the request proves one: the page's document needs it (main.ts).
  if (
    role === "access" &&
    url.pathname.startsWith(pageFilesPath) &&
    deps.assetTokens?.asset(request)
  )
    return { caller: await deps.verify(request.headers.get(accessHeader) ?? accessCookie(request)) }
  if (role === "access") {
    const gated = await gateAccess(
      request,
      url,
      deps.verify,
      deps.health,
      accessHeader,
      deps.registry,
    )
    if (gated instanceof Response) return gated
    caller = gated
  } else {
    const document =
      role === "local" && deps.registry && serveClientMetadata(request, url, deps.registry)
    if (document) return document
    const healthy = serveHealth(request, url, deps.health)
    if (healthy) return healthy
  }
  if (url.pathname.startsWith("/ws/docs/")) {
    const doc = /^\/ws\/docs\/([^/]+)$/.exec(url.pathname)?.[1]
    if (role === "bots" || !doc) return new Response("not found", { status: 404 })
    return { caller, socket: { doc, caller: caller?.email || "owner" } }
  }
  // The page's streams over one socket (live-socket.ts). Only throne's own page opens it, and a browser
  // always says whose page asks: `refuse` has held that to this address, and here it has to be said.
  if (url.pathname === "/ws/live") {
    if (role === "bots") return new Response("not found", { status: 404 })
    if (!request.headers.has("origin")) return new Response("cross-site request", { status: 403 })
    if (role === "local") return { caller, live: {} }
    // Whoever Access lets in no more loses it: at the end of what it said, or within the hour that the
    // chat's stream had. Not at once where that ends just now, or a page would open it over and over.
    const most = Date.now() + 55 * 60_000
    const until = Math.max(Date.now() + 30_000, Math.min(caller?.until ?? most, most))
    return { caller, live: { until } }
  }
  return { caller }
}
