// throne/webhook: what a job's webhook.ts is written with, a check of who calls that throne runs before
// a run is begun. It is for strangers' requests, so it is small and runs apart: at once, without a
// network, a disk, a log, or anything of throne's but the secrets its trigger names. It imports nothing.

/** A request as it came, less what is not the caller's to say or not a job's to see. */
export interface WebhookRequest {
  readonly method: string
  /** By their names in small letters. */
  readonly headers: Readonly<Record<string, string>>
  readonly query: Readonly<Record<string, string>>
  /** The query as it was written, without its `?`. */
  readonly search: string
  /** The body as text, exactly as it came. */
  readonly body: string
  /** The same as bytes, which a body that is no text needs. */
  readonly bytes: Uint8Array
  /** Where the caller is, where that is known. */
  readonly address?: string
  /** Now, in milliseconds. */
  readonly at: number
}
export interface HookAnswer {
  /** 200 to 299, or 400 to 599. */
  readonly status?: number
  readonly headers?: Readonly<Record<string, string>>
  /** Text, or JSON. */
  readonly body?: unknown
}
export type Verdict =
  | { readonly kind: "accept"; readonly id?: string; readonly input?: unknown }
  | { readonly kind: "refuse"; readonly why?: string }
  | { readonly kind: "answer"; readonly answer: HookAnswer }
export type Check = (request: WebhookRequest, secrets: Readonly<Record<string, string>>) => Verdict

/** What throne gives it: an HMAC, in `encoding`. */
declare const __throneHmac: (
  algorithm: string,
  encoding: string,
  secret: Uint8Array,
  ...message: Uint8Array[]
) => string

export interface Signed {
  readonly secret: string | Uint8Array
  /** What the caller sent, less `prefix`. Of several, one that fits is enough. */
  readonly signature: string | ReadonlyArray<string> | undefined
  /** What is signed: the body, or the parts that the service puts together, `["v0:", time, ":", request.bytes]`. */
  readonly message: string | Uint8Array | ReadonlyArray<string | Uint8Array>
  readonly algorithm?: "sha256" | "sha1" | "sha512"
  readonly encoding?: "hex" | "base64"
  /** What stands before the signature, "v0=" or "sha256=". */
  readonly prefix?: string
  /** When the caller says it was sent, in seconds or milliseconds: older or newer than `within` seconds is refused. */
  readonly time?: string | number | undefined
  readonly within?: number
}

/** The signature that was found true, by which a request that is sent again is known. */
let proof: string | undefined

/**
 * Text as bytes. Here, and not where the HMAC is made: a text may be cut on its way there, at a zero in
 * it, and what stands after that would be signed by nobody.
 */
const bytesOf = (one: string | Uint8Array): Uint8Array => {
  if (typeof one !== "string") return one
  const all = new Uint8Array(one.length * 3)
  let n = 0
  for (const char of one) {
    const point = char.codePointAt(0)!
    const code = point >= 0xd800 && point <= 0xdfff ? 0xfffd : point
    if (code < 0x80) all[n++] = code
    else {
      const more = code < 0x800 ? 1 : code < 0x10000 ? 2 : 3
      all[n++] = [0xc0, 0xe0, 0xf0][more - 1]! | (code >> (6 * more))
      for (let left = more - 1; left >= 0; left--) all[n++] = 0x80 | ((code >> (6 * left)) & 0x3f)
    }
  }
  return all.slice(0, n)
}

/** Every character is looked at, wherever they differ. */
const same = (a: string, b: string): boolean => {
  let differ = a.length ^ b.length
  for (let n = 0; n < b.length; n++) differ |= (a.charCodeAt(n) | 0) ^ b.charCodeAt(n)
  return differ === 0
}

/** Whether the caller has the secret. With `time` in what is signed, and given here, none can be used later. */
export function signed(of: Signed): boolean {
  const { secret, signature, message, algorithm = "sha256", encoding = "hex", prefix = "" } = of
  if (secret === undefined || secret.length === 0) throw new Error("signed has no secret")
  if ("time" in of) {
    const said = typeof of.time === "string" && of.time.trim() === "" ? NaN : Number(of.time)
    const seconds = said > 1e11 ? said / 1000 : said
    if (!(Math.abs(Date.now() / 1000 - seconds) <= (of.within ?? 300))) return false
  }
  const parts = (Array.isArray(message) ? message : [message]) as Array<string | Uint8Array>
  const due = __throneHmac(algorithm, encoding, bytesOf(secret), ...parts.map(bytesOf))
  let fits: string | undefined
  for (const one of (Array.isArray(signature) ? signature : [signature]).slice(0, 10)) {
    if (typeof one !== "string" || !one.startsWith(prefix)) continue
    const given = one.slice(prefix.length).trim()
    const plain =
      encoding === "hex" ? given.toLowerCase() : given.replace(/-/g, "+").replace(/_/g, "/")
    if (same(plain.replace(/=+$/, ""), due.replace(/=+$/, ""))) fits = due
  }
  if (fits !== undefined) proof = fits
  return fits !== undefined
}

/**
 * It is let in: a run begins. A request that `signed` found true begins one once, for a week, by its
 * signature. `id` is the delivery's own beside that, for a service that signs a second try anew: only one
 * that is itself signed, in the body say. A header that the service doesn't sign is no id, as whoever saw
 * the request can write another there; and where neither a time nor an id is signed, two deliveries that
 * are the same are taken for one. `input`: the run's, in the place of the body.
 */
export const accept = (of: { readonly id?: string; readonly input?: unknown } = {}): Verdict => ({
  kind: "accept",
  ...of,
})
/** 401, and nothing of `why` to the caller: test_webhook and get_job say it. */
export const refuse = (why?: string): Verdict => ({
  kind: "refuse",
  ...(why === undefined ? {} : { why }),
})
/** The caller gets this and no run begins: what a service asks before it sends anything. */
export const answer = (given: HookAnswer): Verdict => ({ kind: "answer", answer: given })
export const check = (one: Check): Check => one
/** A body that should be JSON; undefined where it is none, as a stranger's may be. */
export const json = (body: string): unknown => {
  try {
    return JSON.parse(body)
  } catch {
    return undefined
  }
}

/** Runs a check, and answers the verdict as JSON. Throne's own to call. */
export function __judge(
  one: unknown,
  request: WebhookRequest,
  secrets: Readonly<Record<string, string>>,
): string {
  if (typeof one !== "function") throw new Error("webhook.ts has no check as its default export")
  proof = undefined
  const verdict = (one as Check)(request, secrets)
  if (typeof (verdict as { then?: unknown } | undefined)?.then === "function")
    throw new Error("a check answers at once: it can't be async")
  return JSON.stringify({ verdict, ...(proof === undefined ? {} : { proof }) }) ?? "{}"
}
