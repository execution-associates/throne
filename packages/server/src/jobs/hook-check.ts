// What a job's own check (webhook.ts, sdk/webhook.ts) is given of a request, what it may say of it, and
// what of an answer, a check's or a run's, goes out from throne's address.
import { createHash } from "node:crypto"
import type { HookAnswer, WebhookRequest } from "./sdk/webhook.ts"

/** Says who may call the job's webhook, in the place of a key. */
export const checkFile = "webhook.ts"
/** The most its code may be, with all that it imports: it is loaded for strangers. */
export const checkCodeCap = 256 * 1024
/** How long it may compute. */
export const checkMs = 500
/** The most of an answer's body. */
export const answerCap = 64 * 1024
/** The longest a caller is kept waiting for the run's answer. */
export const answerSecondsMost = 10
/** How many callers of one webhook wait for their runs at once: past it they hear that it was taken. */
export const waitingMost = 20

/** What a webhook trigger's config says beside its kind of key. */
export interface WebhookConfig {
  /** Its job's webhook.ts says who may call, in the place of a key. */
  readonly check?: boolean
  /** Which of its job's secrets the check is given. */
  readonly secrets?: ReadonlyArray<string>
  /** Its check is asked by GET as well, and by HEAD: it may answer, and begins no run by it. */
  readonly get?: boolean
  /** How long the caller is kept waiting for the run's answer. */
  readonly answer_seconds?: number
}

/** What a check is run with, and what it runs on: here a QuickJS (check-worker.ts), in the cloud an isolate. */
export interface CheckCall {
  readonly code: string
  readonly request: Omit<WebhookRequest, "body" | "bytes">
  readonly bytes: Uint8Array
  readonly secrets: Readonly<Record<string, string>>
}

/** What came of a check: its words, or why there are none; and how long it computed. */
export type Ran = { readonly ms: number } & ({ readonly said: string } | { readonly error: string })

/** More checks are asked for than are run. */
export class Busy extends Error {}

export type Judged =
  | {
      readonly kind: "accept"
      /** What it is known by when it comes again: the id that the check names, and the signature. */
      readonly ids: ReadonlyArray<string>
      readonly input?: { readonly of: unknown }
    }
  | { readonly kind: "refuse"; readonly why: string }
  | { readonly kind: "answer"; readonly answer: HookAnswer }

const object = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined

/** What a check said, held to what one can say: anything else lets nobody in. */
export function judged(said: string): Judged {
  const read = object(JSON.parse(said))
  const verdict = object(read?.verdict)
  if (verdict?.kind === "accept") {
    const { id } = verdict
    if (id !== undefined && (typeof id !== "string" || id === ""))
      return { kind: "refuse", why: "the check's id is no text" }
    return {
      kind: "accept",
      // Both: an id that isn't signed is anybody's to change on a request that they saw. Of one length and
      // one alphabet, whatever the service calls its deliveries.
      ids: [read?.proof, id].flatMap((one, n) =>
        typeof one === "string" ? [createHash("sha256").update(`${n}\0${one}`).digest("hex")] : [],
      ),
      ...("input" in verdict ? { input: { of: verdict.input } } : {}),
    }
  }
  if (verdict?.kind === "answer") return { kind: "answer", answer: object(verdict.answer) ?? {} }
  if (verdict?.kind === "refuse")
    return { kind: "refuse", why: typeof verdict.why === "string" ? verdict.why : "refused" }
  return { kind: "refuse", why: "the check answered neither accept, refuse nor answer" }
}

/**
 * Headers that are not a job's to see. What signs the person in: cookies and all of Cloudflare Access.
 * What stands between a caller and throne, which it can write itself: whoever goes by it is deceived.
 */
const withheld =
  /^(cookie2?|proxy-.*|cf-.*|cdn-loop|x-forwarded.*|forwarded|x-real-ip|x-client-ip|x-cluster-client-ip|true-client-ip|fastly-client-ip|via|x-throne-.*|x-lasso-.*|throne-.*|sec-.*|connection|keep-alive|te|trailer|transfer-encoding|upgrade)$/ // former-name
const headersCap = 32 * 1024

/** A request as a check has it. `address`: as whoever runs throne knows it, and never by the caller's word. */
export function checkedRequest(
  request: Request,
  address: string | undefined,
  at: number,
): Omit<WebhookRequest, "body" | "bytes"> | undefined {
  const url = new URL(request.url)
  const headers: Record<string, string> = {}
  let size = url.search.length
  for (const [name, value] of request.headers) {
    if (withheld.test(name)) continue
    size += name.length + value.length
    headers[name] = value
  }
  if (size > headersCap) return undefined
  return {
    method: request.method,
    headers,
    query: Object.fromEntries(url.searchParams),
    search: url.search.slice(1),
    ...(address === undefined ? {} : { address }),
    at,
  }
}

/**
 * The types an answer may have. A browser that was led to post here would run a page of ours: HTML, SVG
 * and whatever else is none of these goes out as plain text, and nothing of an answer runs (`shield`).
 */
const types = new Set([
  "text/plain",
  "application/json",
  "application/x-www-form-urlencoded",
  "text/xml",
  "application/xml",
])
/** A service's own headers, less those that a browser or a proxy on the way does something by. */
const ours =
  /^x-(?!accel|sendfile|frame|xss|content|dns|ua-|permitted|forwarded|real|original|rewrite|http|robots|throne|lasso|powered|download|webkit)[a-z0-9-]{1,60}$/ // former-name
const plainHeaders = new Set(["content-language", "retry-after"])
const shield = {
  "cache-control": "no-store",
  "content-security-policy":
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; sandbox",
  "cross-origin-resource-policy": "same-origin",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "x-robots-tag": "noindex",
} as const

/** What a GET sees that no check answers: a link that is opened, a preview, a crawler. */
export const nothing = (): Response =>
  new Response("not found", {
    status: 404,
    headers: { "content-type": "text/plain; charset=utf-8", ...shield },
  })

/** An answer as it goes out; why not, where it is none. Never a redirect, a cookie, or a page. */
export function answered(given: unknown): Response | { readonly why: string } {
  const from = object(given)
  if (!from) return { why: "it is not {status, headers, body}" }
  const unknown = Object.keys(from).filter((one) => !["status", "headers", "body"].includes(one))
  if (unknown.length > 0 || Object.keys(from).length === 0)
    return { why: "it is not {status, headers, body}" }
  const status = from.status ?? 200
  if (
    typeof status !== "number" ||
    !Number.isInteger(status) ||
    !((status >= 200 && status < 300) || (status >= 400 && status < 600))
  )
    return { why: `its status is ${String(status).slice(0, 20)}: 200 to 299 or 400 to 599` }
  const text = typeof from.body === "string"
  const body =
    from.body === undefined || from.body === null
      ? ""
      : text
        ? (from.body as string)
        : JSON.stringify(from.body)
  if (Buffer.byteLength(body) > answerCap) return { why: `its body is over ${answerCap} bytes` }
  const headers = new Headers()
  let type = text ? "text/plain" : "application/json"
  let n = 0
  for (const [name, value] of Object.entries(object(from.headers) ?? {})) {
    const key = name.toLowerCase()
    const said = typeof value === "number" ? String(value) : value
    if (typeof said !== "string" || said.length > 1024 || !/^[\x20-\x7e]*$/.test(said)) continue
    if (key === "content-type") {
      const asked = said.split(";")[0]!.trim().toLowerCase()
      type = types.has(asked) ? asked : "text/plain"
    } else if ((plainHeaders.has(key) || ours.test(key)) && n++ < 10) headers.set(key, said)
  }
  headers.set("content-type", `${type}; charset=utf-8`)
  for (const [name, value] of Object.entries(shield)) headers.set(name, value)
  return new Response([204, 205].includes(status) ? null : body, { status, headers })
}
