// A job's webhook: `POST /hooks/jobs/<trigger>` starts its job with the
// request's body (JSON, else its text) as the run's input and answers
// `202 {run_id}`. Its trigger's auth kind says how a caller proves itself:
// `bearer`, the key in `authorization: Bearer`; `standard`, a Standard
// Webhooks signature (webhook-id, webhook-timestamp within five minutes,
// webhook-signature `v1,<base64 HMAC-SHA256 of "id.timestamp.body">`); or
// `github`, X-Hub-Signature-256 (`sha256=<hex HMAC-SHA256 of the body>`).
// A signed kind's delivery id (webhook-id, X-GitHub-Delivery) is kept a
// while in the database, so a replay is refused (409). Each trigger takes
// `hookRate` requests a minute, past a burst (429 with Retry-After), and
// a body up to `hookBodyCap` (413), cut off as it is read. A request that
// does not prove itself is counted apart, at the same rate: whoever only has
// the address cannot use up what the webhook's senders may send.
//
// Instead of a key, a job's own webhook.ts may say who calls (config.check): it is run on the request as
// it came, apart from everything (checks.ts), and lets it in, refuses it or answers it itself. No run is
// begun, nor counted, before it lets one in. It is run for strangers, so whoever knocks pays first, by
// where they are, and has it back once they are let in (`HookChecks.admits`); and those who were let in
// lately have room that strangers can't take. With config.answer_seconds the caller is kept waiting that
// long for what the run answers, and else hears 202. With config.get the check is asked by GET too, where
// it can only answer: whatever else opens such a link sees nothing.
import { createHmac, timingSafeEqual } from "node:crypto"
import { isIP } from "node:net"
import { sign } from "../gateway/events/signature.ts"
import {
  answered,
  Busy,
  type CheckCall,
  checkedRequest,
  nothing,
  type Judged,
  judged,
  waitingMost,
  type WebhookConfig,
} from "./hook-check.ts"
import type { JobRunner } from "./runner.ts"
import { JobError, type JobStore, type Trigger } from "./store.ts"

/** The most a webhook's body may be. */
export const hookBodyCap = 1 << 20

/** Requests a trigger takes: `perMinute` on average, `burst` at once. */
export const hookRate = { perMinute: 60, burst: 20 } as const

/** How far a Standard Webhooks timestamp may be from now. */
const toleranceSeconds = 5 * 60

/** How long a delivery's id is kept to refuse its replay. */
const keepDelivery = {
  // A replay past the timestamp's tolerance is refused for its timestamp.
  standard: 2 * toleranceSeconds * 1000,
  // GitHub's deliveries carry no time: their ids are kept a week.
  github: 7 * 86400_000,
} as const

/** What a webhook that started a run hands on: the run, and the body it was given. */
export interface HookStart {
  readonly trigger: Trigger
  readonly run_id: string
  readonly run_n: number
  /** The body as the run's input: its JSON, else its text, null when empty. */
  readonly input: unknown
  /** The signed delivery's id, when its kind has one. */
  readonly delivery: string | undefined
}

export interface HookDeps {
  readonly store: JobStore
  readonly runner: Pick<JobRunner, "ready" | "startRun"> &
    Partial<Pick<JobRunner, "checkCode" | "outcome">>
  readonly limiter: HookLimiter
  /** What runs jobs' own checks of who calls; without it a webhook with one lets nobody in. */
  readonly checks?: HookChecks
  /**
   * Told of each run a webhook started, after it started (its answer is not
   * held for it, and what it throws is only logged). A bot job needs none:
   * its run itself hands the bot the body (bot-target.ts).
   */
  readonly started?: (start: HookStart) => void | Promise<void>
  readonly log?: (line: string) => void
  /** How long a webhook waits for runs to start on a throne just started (`hookReadyMs`). */
  readonly readyMs?: number
}

/**
 * A webhook that reaches a throne still starting waits this long for its runs
 * to start before it answers 503: a deploy's restart is shorter, so a sender
 * that never retries (GitHub) loses nothing to one.
 */
export const hookReadyMs = 30_000

const refuse = (status: number, error: string, headers: Record<string, string> = {}) =>
  Response.json({ error }, { status, headers })

/** A token bucket for each trigger, in this process. */
export class HookLimiter {
  private readonly buckets = new Map<string, { tokens: number; at: number }>()

  constructor(
    private readonly rate: { perMinute: number; burst: number } = hookRate,
    private readonly now: () => number = Date.now,
  ) {}

  /** Gives back what was taken for `id`. */
  give(id: string): void {
    const was = this.buckets.get(id)
    if (was) was.tokens = Math.min(this.rate.burst, was.tokens + 1)
  }

  /** Takes one request for `id`: 0 when it may go, else the seconds until one may. */
  take(id: string): number {
    const now = this.now()
    const perMs = this.rate.perMinute / 60_000
    const was = this.buckets.get(id) ?? { tokens: this.rate.burst, at: now }
    const tokens = Math.min(this.rate.burst, was.tokens + (now - was.at) * perMs)
    if (tokens < 1) {
      this.buckets.set(id, { tokens, at: now })
      return Math.max(1, Math.ceil((1 - tokens) / perMs / 1000))
    }
    this.buckets.set(id, { tokens: tokens - 1, at: now })
    if (this.buckets.size > 10_000) this.forgetFull(now, perMs)
    return 0
  }

  private forgetFull(now: number, perMs: number) {
    for (const [id, one] of this.buckets) {
      if (one.tokens + (now - one.at) * perMs >= this.rate.burst) this.buckets.delete(id)
    }
  }
}

/** What a check came to, for whoever writes it: a caller hears nothing of it. */
export interface Checked {
  readonly at: number
  readonly outcome: "accepted" | "refused" | "answered" | "failed"
  readonly why?: string
}

/**
 * What may be asked of one webhook's check in a minute. `stranger`: by each network that nobody was let in
 * from lately; `strangers`: by all of those together; `known`: by each that somebody was. More than that
 * is not looked at. A service is known by its own requests, also where its address is shared with others
 * who try theirs: so there is room for theirs beside.
 */
const checkRates = {
  stranger: hookRate,
  strangers: { perMinute: 120, burst: 60 },
  known: { perMinute: 600, burst: 200 },
} as const
/** How long a network is known after its last request that was let in. */
const knownMs = 7 * 86400_000
/** How long a stranger has to send the body. */
const bodyMs = 10_000
/** How long what the check is given of the secrets is kept, so that a stranger's knock reads none. */
const secretsMs = 60_000

/** Jobs' own checks of who calls, on this throne. */
export class HookChecks {
  private readonly rates = {
    stranger: new HookLimiter(checkRates.stranger),
    strangers: new HookLimiter(checkRates.strangers),
    known: new HookLimiter(checkRates.known),
  }
  /** The last of each webhook, since this throne started. */
  readonly last = new Map<string, Checked>()
  /** How many callers wait for an answer, by the webhook. */
  readonly waiting = new Map<string, number>()
  private readonly kept = new Map<
    string,
    { until: number; readonly values: Promise<Readonly<Record<string, string>>> }
  >()
  /** Until when networks are known, as the store has it. */
  private readonly known = new Map<string, number>()

  constructor(
    private readonly deps: {
      /** `turn`: whose turn it is among all that wait for a check. */
      readonly run: (call: CheckCall, turn: string) => Promise<string>
      readonly secrets: (
        names: ReadonlyArray<string>,
        by: string,
      ) => Promise<{
        readonly values: Readonly<Record<string, string>>
        readonly missing: Readonly<Record<string, string>>
      }>
    },
  ) {}

  secrets(trigger: string, names: ReadonlyArray<string>, by: string) {
    const key = JSON.stringify([trigger, names])
    const had = this.kept.get(key)
    if (had && Date.now() < had.until) return had.values
    const values = (async () => {
      if (names.length === 0) return {}
      const got = await this.deps.secrets(names, by)
      const [missing] = Object.entries(got.missing)
      if (missing) throw new Error(`secret ${missing[0]}: ${missing[1]}`)
      return got.values
    })()
    const mine = { until: Date.now() + secretsMs, values }
    this.kept.set(key, mine)
    // One that is missing is asked for again after a while, and not at each knock: a vault answers only
    // so often, whoever asks.
    values.catch(() => void (mine.until = Date.now() + secretsMs))
    if (this.kept.size > 1000) this.kept.delete(this.kept.keys().next().value!)
    return values
  }
  run(call: CheckCall, turn: string): Promise<string> {
    return this.deps.run(call, turn)
  }
  /**
   * Whether somebody's request is looked at, paid for before anything of it is read: `wait`, the seconds
   * until one may be, or what to do once it was let in.
   */
  async admits(
    trigger: string,
    from: HookFrom,
    store: Pick<JobStore, "knowsCaller" | "keepCaller">,
  ): Promise<
    { readonly wait: number } | { readonly known: boolean; readonly letIn: () => Promise<void> }
  > {
    const { rates } = this
    // Throne's own listeners on this machine: whoever is there is no stranger, and has no address to go by.
    if (from.listener === "own") {
      const own = `${trigger}:own`
      const wait = rates.known.take(own)
      return wait > 0 ? { wait } : { known: true, letIn: async () => rates.known.give(own) }
    }
    const network = from.address === undefined ? undefined : networkOf(from.address)
    const key = `${trigger}:${network ?? ""}`
    const now = Date.now()
    let until = this.known.get(key) ?? 0
    if (network !== undefined && until <= now && (await store.knowsCaller(trigger, network))) {
      until = now + 3600_000
      this.keep(key, until)
    }
    const known = network !== undefined && until > now
    const taken: Array<readonly [HookLimiter, string]> = []
    const take = (of: HookLimiter, id: string): number => {
      const wait = of.take(id)
      if (wait === 0) taken.push([of, id])
      return wait
    }
    const wait = known
      ? take(rates.known, key)
      : (network === undefined ? 0 : take(rates.stranger, key)) || take(rates.strangers, trigger)
    if (wait > 0) return { wait }
    return {
      known,
      letIn: async () => {
        for (const [of, id] of taken) of.give(id)
        if (network === undefined || (known && until - now > 1800_000 && this.told.has(key))) return
        this.keep(key, now + 3600_000)
        this.told.add(key)
        await store.keepCaller(trigger, network, knownMs)
      },
    }
  }
  /** Those whose last request the store has heard of since this throne started. */
  private readonly told = new Set<string>()
  private keep(key: string, until: number) {
    this.known.delete(key)
    this.known.set(key, until)
    if (this.known.size <= 5000) return
    const oldest = this.known.keys().next().value!
    this.known.delete(oldest)
    this.told.delete(oldest)
  }
  note(trigger: string, outcome: Checked["outcome"], why?: string) {
    this.last.delete(trigger)
    this.last.set(trigger, {
      at: Date.now(),
      outcome,
      ...(why === undefined ? {} : { why: why.slice(0, 300) }),
    })
    if (this.last.size > 1000) this.last.delete(this.last.keys().next().value!)
  }
}

/** Where a request came in, and by whose word from where. */
export interface HookFrom {
  /**
   * `outside`: through Cloudflare, whose word the address is. `own`: at a listener that only this machine
   * reaches, where the same header would be the caller's own word, and is not looked at.
   */
  readonly listener: "outside" | "own"
  readonly address?: string | undefined
}
/** What came through Cloudflare, with the address that it says. */
export const fromOutside = (request: Request): HookFrom => {
  const address = request.headers.get("cf-connecting-ip")
  return { listener: "outside", address: address && isIP(address) ? address : undefined }
}
/** A caller by its network: whoever has an IPv6 address has all of its /64 to call from. */
export const networkOf = (address: string): string => {
  if (isIP(address) !== 6) return address
  const [head = "", tail] = address.toLowerCase().split("%")[0]!.split("::")
  const parts = head === "" ? [] : head.split(":")
  // An IPv4 address written as one of IPv6: it is that.
  const four = /^(?:.*:)?((?:\d{1,3}\.){3}\d{1,3})$/.exec(address)?.[1]
  if (four && /^(?:0*:)*:?(?:0*:)*ffff:/i.test(address)) return four
  if (tail !== undefined) {
    const after =
      tail === "" ? 0 : tail.split(":").reduce((n, one) => n + (one.includes(".") ? 2 : 1), 0)
    while (parts.length + after < 8) parts.push("0")
    if (tail !== "") parts.push(...tail.split(":"))
  }
  return `${parts
    .slice(0, 4)
    .map((one) => Number.parseInt(one, 16).toString(16))
    .join(":")}::/64`
}

/** The body of a stranger's request, who has so long to send it. */
async function readSoon(
  request: Request,
  ms: number,
): Promise<Uint8Array | "too big" | "too slow"> {
  const late = Promise.withResolvers<"too slow">()
  const timer = setTimeout(() => late.resolve("too slow"), ms)
  try {
    const body = readCapped(request, hookBodyCap, late.promise)
    return await Promise.race([body, late.promise])
  } finally {
    clearTimeout(timer)
  }
}

/** The body, read up to `cap` bytes; "too big" as soon as it is past it. It is left once `stop` comes. */
export async function readCapped(
  request: Request,
  cap = hookBodyCap,
  stop?: Promise<unknown>,
): Promise<Uint8Array | "too big"> {
  const length = request.headers.get("content-length")
  if (length !== null && Number(length) > cap) return "too big"
  if (!request.body) return new Uint8Array()
  const reader = request.body.getReader()
  void stop?.then(() => reader.cancel().catch(() => undefined))
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > cap) {
      await reader.cancel().catch(() => undefined)
      return "too big"
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

export type Verdict =
  | { readonly ok: true; readonly delivery: string }
  | { readonly ok: false; readonly why: string }

/** A Standard Webhooks request's signature checked against `secret` (whsec_…). */
export function verifyStandard(
  secret: string,
  headers: Headers,
  bytes: Uint8Array,
  now: number = Date.now(),
): Verdict {
  const id = headers.get("webhook-id") ?? ""
  const timestamp = headers.get("webhook-timestamp") ?? ""
  const signatures = headers.get("webhook-signature") ?? ""
  if (!/^[\x21-\x7e]{1,256}$/.test(id) || !/^\d{1,12}$/.test(timestamp) || signatures === "") {
    return { ok: false, why: "webhook-id, webhook-timestamp and webhook-signature are needed" }
  }
  if (Math.abs(Math.floor(now / 1000) - Number(timestamp)) > toleranceSeconds) {
    return { ok: false, why: "webhook-timestamp is more than five minutes from now" }
  }
  const expected = Buffer.from(sign(secret, id, timestamp, bytes))
  for (const one of signatures.split(" ")) {
    const given = Buffer.from(one)
    if (given.length === expected.length && timingSafeEqual(given, expected)) {
      return { ok: true, delivery: id }
    }
  }
  return { ok: false, why: "no webhook-signature matches" }
}

/** A GitHub delivery's X-Hub-Signature-256 checked against its webhook's secret. */
export function verifyGithub(secret: string, headers: Headers, bytes: Uint8Array): Verdict {
  const given = headers.get("x-hub-signature-256") ?? ""
  if (!given.startsWith("sha256=")) return { ok: false, why: "X-Hub-Signature-256 is needed" }
  const expected = Buffer.from(`sha256=${createHmac("sha256", secret).update(bytes).digest("hex")}`)
  const got = Buffer.from(given.toLowerCase())
  if (got.length !== expected.length || !timingSafeEqual(got, expected)) {
    return { ok: false, why: "X-Hub-Signature-256 does not match" }
  }
  return { ok: true, delivery: headers.get("x-github-delivery") ?? "" }
}

/** Signs a request as a webhook of `auth`'s kind would be sent: test_webhook's. */
export function signedHeaders(
  auth: "standard" | "github",
  secret: string,
  bytes: Uint8Array,
  delivery: string,
  now: number = Date.now(),
): Record<string, string> {
  if (auth === "github") {
    return {
      "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(bytes).digest("hex")}`,
      "x-github-delivery": delivery,
      "x-github-event": "ping",
    }
  }
  const timestamp = String(Math.floor(now / 1000))
  return {
    "webhook-id": delivery,
    "webhook-timestamp": timestamp,
    "webhook-signature": sign(secret, delivery, timestamp, bytes),
  }
}

const bearerOf = (request: Request) => {
  const header = request.headers.get("authorization") ?? ""
  return header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : ""
}

/** Whether a webhook's own check is asked by GET as well: what the Access listener lets such a request in by. */
export const takesGet = async (id: string, store: Pick<JobStore, "hook">): Promise<boolean> => {
  const config = (await store.hook(id))?.trigger.config as WebhookConfig | undefined
  return config?.check === true && config.get === true
}

/**
 * `POST /hooks/jobs/<trigger>`: checked as its trigger's auth kind says.
 * `vouched` is throne's own test send of a bearer webhook (test_webhook),
 * whose key throne keeps only as a hash: it goes the whole way but the key.
 */
export async function serveJobHook(
  request: Request,
  triggerId: string,
  deps: HookDeps,
  { vouched = false, from = { listener: "own" } }: { vouched?: boolean; from?: HookFrom } = {},
): Promise<Response> {
  const { method } = request
  // By GET only a check that takes it is asked. Any other, and one that isn't there, are refused alike.
  if (
    method !== "POST" &&
    !((method === "GET" || method === "HEAD") && (await takesGet(triggerId, deps.store)))
  )
    return refuse(405, "POST only")
  const found = await deps.store.hook(triggerId)
  if (!found) return refuse(404, "no such webhook")
  const { trigger } = found
  if ((trigger.config as WebhookConfig | undefined)?.check === true)
    return serveChecked(request, trigger, deps, from)
  const limited = (id: string) => {
    const wait = deps.limiter.take(id)
    return wait > 0
      ? refuse(429, "too many requests to this webhook", { "retry-after": String(wait) })
      : undefined
  }
  const unproven = (why: string) => limited(`unproven:${triggerId}`) ?? refuse(401, why)
  const needsKey = "authorization: Bearer <key> is needed, with this webhook's key"
  // A bearer key is checked before a byte of the body is read.
  if (trigger.auth === "bearer" && !vouched && !deps.store.opens(found, bearerOf(request))) {
    return unproven(needsKey)
  }
  const bytes = await readCapped(request)
  if (bytes === "too big") return refuse(413, `a body is at most ${hookBodyCap} bytes`)
  let delivery: string | undefined
  let verified: Verdict | undefined
  if (trigger.auth !== "bearer") {
    const secret = await deps.store.hookSecret(trigger.id)
    if (secret === undefined) return refuse(503, "this webhook's secret cannot be read")
    verified =
      trigger.auth === "standard"
        ? verifyStandard(secret, request.headers, bytes)
        : verifyGithub(secret, request.headers, bytes)
    if (!verified.ok) return unproven(verified.why)
  }
  const over = limited(triggerId)
  if (over) return over
  if (trigger.auth !== "bearer" && verified?.ok && verified.delivery !== "") {
    delivery = verified.delivery
    if (!(await deps.store.claimDelivery(trigger.id, delivery, keepDelivery[trigger.auth]))) {
      return refuse(409, `delivery ${delivery} was already taken: a replay`)
    }
  }
  return startFromHook(bytes, trigger, deps, delivery === undefined ? [] : [delivery])
}

/** How long the id of a delivery that a check let in is kept, to begin no second run for it. */
const keepChecked = 7 * 86400_000

/** A webhook whose job's own check says who may call. */
async function serveChecked(
  request: Request,
  trigger: Trigger,
  deps: HookDeps,
  from: HookFrom,
): Promise<Response> {
  const asks = request.method !== "POST"
  const answer = await checkedAnswer(request, trigger, deps, from, asks)
  if (!asks) return answer.response
  // Whoever opens the address hears nothing, but where the check has something to say to them.
  const { response } = answer.said ? answer : { response: nothing() }
  return request.method === "HEAD"
    ? new Response(null, { status: response.status, headers: response.headers })
    : response
}
async function checkedAnswer(
  request: Request,
  trigger: Trigger,
  deps: HookDeps,
  from: HookFrom,
  /** It is asked by GET: nothing is begun by it. */
  asks: boolean,
): Promise<{ readonly response: Response; readonly said?: true }> {
  const { checks, runner, store } = deps
  const { id } = trigger
  const no = (...given: Parameters<typeof refuse>) => ({ response: refuse(...given) })
  if (!checks || !runner.checkCode)
    return no(503, "this throne runs no checks of a job's own yet", { "retry-after": "60" })
  const admitted = await checks.admits(id, from, store)
  if ("wait" in admitted)
    return no(429, "too many requests to this webhook", { "retry-after": String(admitted.wait) })
  const bytes = asks ? new Uint8Array() : await readSoon(request, bodyMs)
  if (bytes === "too big") return no(413, `a body is at most ${hookBodyCap} bytes`)
  if (bytes === "too slow") return no(408, "the body did not come in time")
  const given = checkedRequest(request, from.address, Date.now())
  if (!given) return no(431, "the headers are too long")
  let verdict: Judged
  let values: Readonly<Record<string, string>> = {}
  try {
    const job = await store.must(trigger.job_id)
    if (!job.enabled) return no(409, "this webhook is turned off")
    const code = await runner.checkCode(job)
    if (code === undefined) throw new Error("its job's webhook.ts isn't ready: save the job again")
    // What the settings no longer name is not the check's either.
    const names = (trigger.config as WebhookConfig).secrets ?? []
    const gone = names.find((one) => !job.spec.settings?.secrets?.includes(one))
    if (gone !== undefined) throw new Error(`secret ${gone}: the job's settings no longer name it`)
    values = await checks.secrets(id, names, `job ${job.name}'s webhook check`)
    verdict = judged(
      await checks.run(
        { code, request: given, bytes, secrets: values },
        // Those who were let in before wait behind no stranger.
        `${id}:${admitted.known ? "known" : "strangers"}`,
      ),
    )
    if (
      verdict.kind === "accept" &&
      Buffer.byteLength(JSON.stringify(verdict.input?.of) ?? "") > hookBodyCap
    )
      throw new Error(`the input it gives the run is over ${hookBodyCap} bytes`)
  } catch (error) {
    if (error instanceof Busy) return no(503, "too many callers at once", { "retry-after": "5" })
    const why = without(error instanceof Error ? error.message : String(error), values)
    checks.note(id, "failed", why)
    // It says nothing of what is wrong with it, and a service that sent in good faith tries again.
    return no(503, "this webhook could not check the request", { "retry-after": "60" })
  }
  if (verdict.kind === "refuse") {
    checks.note(id, "refused", without(verdict.why, values))
    return no(401, "refused")
  }
  if (verdict.kind === "answer") {
    // Nobody has proved anything by it: it is paid for as a refusal is.
    const answer = answered(verdict.answer)
    if (answer instanceof Response) {
      checks.note(id, "answered")
      return { response: answer, said: true }
    }
    checks.note(id, "failed", `its answer can't be sent: ${answer.why}`)
    return no(500, "this webhook has no answer")
  }
  if (asks) {
    checks.note(id, "refused", "a GET begins no run: the check can only answer it")
    return no(401, "refused")
  }
  await admitted.letIn()
  const over = deps.limiter.take(id)
  if (over > 0) return no(429, "too many requests to this webhook", { "retry-after": String(over) })
  checks.note(id, "accepted")
  const claimed: string[] = []
  for (const one of verdict.ids) {
    if (await store.claimDelivery(id, one, keepChecked)) {
      claimed.push(one)
      continue
    }
    // A service that sends again until it hears that it was taken hears so.
    return { response: Response.json({ already: true }) }
  }
  return { response: await startFromHook(bytes, trigger, deps, claimed, verdict.input) }
}
/** Words that a job's author reads, with none of its secrets in them. */
const without = (text: string, values: Readonly<Record<string, string>>): string =>
  Object.values(values).reduce(
    (said, one) => (one.length >= 4 ? said.replaceAll(one, "••••") : said),
    text,
  )

/** What the run answers the caller who waits for it, if it does in time and it may go out. */
async function awaited(
  run: string,
  trigger: Trigger,
  { checks, runner, log = console.log }: HookDeps,
): Promise<Response | undefined> {
  const seconds = (trigger.config as WebhookConfig | undefined)?.answer_seconds
  if (seconds === undefined || !runner.outcome || !checks) return undefined
  const now = checks.waiting.get(trigger.id) ?? 0
  if (now >= waitingMost) return undefined
  checks.waiting.set(trigger.id, now + 1)
  try {
    const got = await runner.outcome(run, seconds * 1000)
    if (got?.status !== "succeeded") return undefined
    const answer = answered(got.output)
    if (answer instanceof Response) return answer
    log(`jobs: run ${run}'s answer was not sent to its webhook's caller: ${answer.why}`)
    return undefined
  } finally {
    const left = checks.waiting.get(trigger.id)! - 1
    if (left > 0) checks.waiting.set(trigger.id, left)
    else checks.waiting.delete(trigger.id)
  }
}

const botHookPath = /^\/hooks\/bots\/[A-Za-z0-9._-]{1,64}\/[A-Za-z0-9._-]{1,64}$/
const chatHookPath = /^\/hooks\/jobs\/j_[A-Za-z0-9_-]{1,64}$/

/**
 * A bot job's earlier address, kept by a webhook trigger with config
 * `{legacy_path}` (store.legacyWebhook): `POST /hooks/bots/<bot>/<job>`,
 * keyed as its callers always sent it, a bearer token or `?key=`, or
 * `POST /hooks/jobs/<j_id>`, a bearer token. Answers nothing (undefined) when
 * no trigger answers that address with that key: chat answers it, 401.
 */
export async function serveBotJobHook(
  request: Request,
  url: URL,
  deps: HookDeps,
): Promise<Response | undefined> {
  if (request.method !== "POST") return undefined
  const legacy = botHookPath.test(url.pathname)
  if (!legacy && !chatHookPath.test(url.pathname)) return undefined
  const key = bearerOf(request) || (legacy ? (url.searchParams.get("key") ?? "") : "")
  if (key === "") return undefined
  const trigger = await deps.store.botWebhook(url.pathname, key)
  if (!trigger) return undefined
  // No rate limit: chat set none on these addresses.
  const bytes = await readCapped(request)
  if (bytes === "too big") return refuse(413, `a body is at most ${hookBodyCap} bytes`)
  return startFromHook(bytes, trigger, deps, [])
}

/** The body as a run's input: its JSON, else its text; null when empty. */
export function hookInput(bytes: Uint8Array): unknown {
  const text = new TextDecoder().decode(bytes)
  if (text === "") return null
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

async function startFromHook(
  bytes: Uint8Array,
  trigger: Trigger,
  deps: HookDeps,
  /** What it is known by when it comes again: let go if nothing begins. */
  claimed: ReadonlyArray<string>,
  /** The run's input, where the check gave it another than the body. */
  instead?: { readonly of: unknown },
): Promise<Response> {
  const input = instead ? instead.of : hookInput(bytes)
  const [delivery] = claimed
  const letGo = async () => {
    for (const one of claimed) await deps.store.releaseDelivery(trigger.id, one)
  }
  if (!(await deps.runner.ready(deps.readyMs ?? hookReadyMs))) {
    await letGo()
    return refuse(503, "jobs are not running on this throne yet", { "retry-after": "30" })
  }
  let run
  try {
    run = await deps.runner.startRun(trigger.job_id, {
      trigger_kind: "webhook",
      trigger_id: trigger.id,
      input,
    })
  } catch (error) {
    // Not started: the sender's retry of this delivery is no replay.
    await letGo()
    if (error instanceof JobError) return refuse(error.status, error.message)
    throw error
  }
  await deps.store.fired(trigger.id, Date.now())
  if (deps.started) {
    const log = deps.log ?? console.log
    void Promise.resolve()
      .then(() => deps.started!({ trigger, run_id: run.id, run_n: run.n, input, delivery }))
      .catch((error: unknown) =>
        log(`jobs: ${trigger.id}'s run ${run.id} was not handed on: ${error}`),
      )
  }
  return (
    (await awaited(run.id, trigger, deps)) ??
    Response.json({ run_id: run.id, run: run.id, n: run.n }, { status: 202 })
  )
}
