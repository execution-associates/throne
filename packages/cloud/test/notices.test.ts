// What a cloud machine is told from outside and tells the person: webhooks that start jobs,
// notifications in a browser, alerts on jobs and the calendar. The services are this test's own (door.ts).
import { expect, test } from "bun:test"
import {
  createDecipheriv,
  createECDH,
  createHmac,
  createPublicKey,
  hkdfSync,
  randomBytes,
  verify,
} from "node:crypto"
import { tellAt } from "../src/notices/notices.ts"
import { as, base, cut, hosts, printed, start, useMachines } from "./running.ts"

useMachines()
const ann = as("account-ann-1", true)
const bo = as("account-bo-22", true)
type Who = ReturnType<typeof as>
const until = async <A>(look: () => Promise<A | undefined | false>, ms = 45_000): Promise<A> => {
  for (const over = Date.now() + ms; ; await Bun.sleep(80)) {
    const found = await look()
    if (found) return found
    if (Date.now() > over) throw new Error(`not in time: ${printed().slice(-3000)}`)
  }
}
const did = async (who: Who, name: string, args: object = {}) => {
  const { isError, text } = await who.tool(name, args)
  if (isError) throw new Error(text)
  return JSON.parse(text)
}

interface Got {
  readonly text: any
  readonly key: string
}
/** A browser that takes notifications: its keys, and what its push service was handed for it. */
const browser = (host: string) => {
  const keys = createECDH("prime256v1")
  keys.generateKeys()
  const auth = randomBytes(16)
  const got: Got[] = []
  let answer = 201
  hosts.set(host, async (request) => {
    const body = Buffer.from(await request.arrayBuffer())
    const [, token = "", key = ""] =
      /^vapid t=([^,]+), k=(.+)$/.exec(request.headers.get("authorization") ?? "") ?? []
    const [head, claims, signature] = token.split(".")
    const point = Buffer.from(key, "base64url")
    const jwk = {
      kty: "EC",
      crv: "P-256",
      x: point.subarray(1, 33).toString("base64url"),
      y: point.subarray(33).toString("base64url"),
    }
    const signed = verify(
      "sha256",
      Buffer.from(`${head}.${claims}`),
      { key: createPublicKey({ key: jwk, format: "jwk" }), dsaEncoding: "ieee-p1363" },
      Buffer.from(signature ?? "", "base64url"),
    )
    if (!signed) return new Response("not signed", { status: 403 })
    // RFC 8291, from the browser's side.
    const salt = body.subarray(0, 16)
    const theirs = body.subarray(21, 21 + body[20]!)
    const info = Buffer.concat([Buffer.from("WebPush: info\0"), keys.getPublicKey(), theirs])
    const ikm = Buffer.from(hkdfSync("sha256", keys.computeSecret(theirs), auth, info, 32))
    const derived = (what: string, bytes: number) =>
      Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from(`Content-Encoding: ${what}\0`), bytes))
    const sealed = body.subarray(21 + body[20]!)
    const open = createDecipheriv("aes-128-gcm", derived("aes128gcm", 16), derived("nonce", 12))
    open.setAuthTag(sealed.subarray(-16))
    const plain = Buffer.concat([open.update(sealed.subarray(0, -16)), open.final()])
    got.push({ text: JSON.parse(plain.subarray(0, -1).toString()), key })
    return new Response(null, { status: answer })
  })
  return {
    got,
    gone: () => void (answer = 410),
    subscription: {
      endpoint: `https://${host}/send/${randomBytes(8).toString("hex")}`,
      keys: {
        p256dh: keys.getPublicKey().toString("base64url"),
        auth: auth.toString("base64url"),
      },
      name: "Firefox",
    },
  }
}

test("a question is told in the person's browser once it has stayed, and taken away when answered", async () => {
  const mine = browser("push-ann.example")
  const theirs = browser("push-bo.example")
  const { device } = (await ann.ask("POST", "/api/push/devices", mine.subscription)).body
  expect((await bo.ask("POST", "/api/push/devices", theirs.subscription)).status).toBe(200)
  // A key pair for each machine, and no endpoint in any answer.
  const keys = await Promise.all(
    [ann, bo].map(async (who) => (await who.ask("GET", "/api/push")).body),
  )
  expect(keys[0].public_key).not.toBe(keys[1].public_key)
  expect(JSON.stringify(keys)).not.toContain("push-ann.example")
  expect((await ann.ask("POST", `/api/push/devices/${device.id}/test`)).body).toEqual({ sent: 1 })
  expect(mine.got).toMatchObject([{ key: keys[0].public_key, text: { title: "throne" } }])

  // One that is answered at once buzzes nobody.
  const quick = await did(ann, "ask_user", { question: "Quick?", options: [{ label: "Yes" }] })
  await ann.ask("POST", `/api/agent-asks/${quick.ask_id}/answer`, { choice: "yes" })
  const filed = await did(ann, "ask_user", { question: "Paint the buoy?" })
  // The machine is gone meanwhile: its alarm alone tells it.
  await cut()
  await start()
  const told = await until(
    async () => mine.got.find((one) => one.text.tag === `ask:${filed.ask_id}`),
    40_000,
  )
  expect(told.text).toMatchObject({ body: "Paint the buoy?" })
  expect(JSON.stringify(mine.got)).not.toContain("Quick?")
  const settled = await ann.ask("POST", `/api/agent-asks/${filed.ask_id}/answer`, { other: "Red" })
  expect(settled.status).toBe(200)
  await until(async () => mine.got.find((one) => one.text.close?.includes(`ask:${filed.ask_id}`)))
  expect(theirs.got).toEqual([])
  // Another account's device is not there to change or take away.
  for (const [method, path, body] of [
    ["PUT", `/api/push/devices/${device.id}`, { kinds: {} }],
    ["POST", `/api/push/devices/${device.id}/test`, undefined],
    ["DELETE", `/api/push/devices/${device.id}`, undefined],
  ] as const)
    expect((await bo.ask(method, path, body)).status).toBe(404)
  // One whose service says it is gone is forgotten.
  mine.gone()
  await ann.ask("POST", `/api/push/devices/${device.id}/test`)
  expect((await ann.ask("GET", "/api/push")).body.devices).toEqual([])
  // Where a machine would post unattended is somewhere public.
  for (const endpoint of [
    "https://127.0.0.1/x",
    "http://push-ann.example/x",
    "https://box.internal/x",
  ])
    expect(
      (await ann.ask("POST", "/api/push/devices", { ...mine.subscription, endpoint })).status,
    ).toBe(400)
  const phone = await ann.ask("POST", "/api/push/apns", { token: "ab".repeat(32) })
  expect(phone).toMatchObject({ status: 409 })
  expect(phone.body.error).toContain("iPhone")
}, 90_000)

test("in quiet hours nobody is told, and what still waits is told as they end", async () => {
  const at = (iso: string) => Date.parse(iso)
  const night = { from: "22:00", to: "07:00", zone: "America/Los_Angeles" }
  expect(tellAt(undefined, 5)).toBe(5)
  expect(tellAt(night, at("2026-12-29T20:00:00Z"))).toBe(at("2026-12-29T20:00:00Z"))
  expect(tellAt(night, at("2026-12-29T07:30:00Z"))).toBe(at("2026-12-29T15:00:00Z"))
  expect(tellAt(night, at("2026-12-29T14:59:30Z"))).toBe(at("2026-12-29T15:00:00Z"))
  const noon = { from: "12:00", to: "13:00", zone: "UTC" }
  expect(tellAt(noon, at("2026-12-29T12:15:00Z"))).toBe(at("2026-12-29T13:00:00Z"))
  expect(tellAt(noon, at("2026-12-29T13:00:00Z"))).toBe(at("2026-12-29T13:00:00Z"))

  const mine = browser("push-quiet.example")
  await ann.ask("POST", "/api/push/devices", mine.subscription)
  const hour = (n: number) =>
    `${String((new Date().getUTCHours() + n + 24) % 24).padStart(2, "0")}:00`
  const quiet = { from: hour(-1), to: hour(2), zone: "UTC" }
  expect((await ann.ask("PUT", "/api/push/quiet", { quiet })).body).toEqual({ quiet })
  const { ask_id } = await did(ann, "ask_user", { question: "In the night?" })
  await Bun.sleep(8000)
  expect(mine.got).toEqual([])
  expect(
    (await ann.ask("PUT", "/api/push/quiet", { quiet: { ...quiet, zone: "Mars" } })).status,
  ).toBe(400)
  await ann.ask("PUT", "/api/push/quiet", { quiet: null })
  await until(async () => mine.got.some((one) => one.text.tag === `ask:${ask_id}`))
}, 60_000)

test("a webhook takes what proves itself, keeps it and starts a job with it, on its own machine alone", async () => {
  await did(ann, "create_job", {
    name: "taker",
    code: `import { Effect } from "effect"
import { Script } from "throne"
export default Script.make("taker", { run: Effect.fn(function* (input: any) { return input.items.map((one: any) => one.data) }) })
`,
  })
  const { source, secret } = await did(ann, "create_push", {
    name: "Deploys",
    from: { webhook: "github" },
    to: { job: "taker" },
    filter: [{ field: "kind", op: "is", value: "deploy" }],
  })
  expect(source.url).toMatch(
    new RegExp(`^${base}/hooks/in/src_[A-Za-z0-9]+/[0-9a-f]{64}-[0-9a-f]{20}$`),
  )
  const send = (
    body: string,
    key = secret,
    to: string = source.url,
    delivery: string = crypto.randomUUID(),
  ) =>
    fetch(to, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-github-delivery": delivery,
        "x-hub-signature-256": `sha256=${createHmac("sha256", key).update(body).digest("hex")}`,
      },
      body,
    })
  const body = JSON.stringify({ kind: "deploy", n: 1 })
  expect((await send(body, "wrong")).status).toBe(401)
  expect((await send(body, secret, source.url, "d-1")).status).toBe(202)
  // A sender's retry is taken once; what the filter leaves out is only kept.
  expect(await (await send(body, secret, source.url, "d-1")).json()).toMatchObject({
    duplicate: true,
  })
  expect((await send(JSON.stringify({ kind: "other" }))).status).toBe(202)
  const run = await until(
    async () =>
      (await ann.ask("GET", "/api/runs?job=taker")).body.runs.find((one: any) => one.ended_at),
    40_000,
  )
  expect((await ann.ask("GET", `/api/runs/${run.id}`)).body.output).toEqual([
    { kind: "deploy", n: 1 },
  ])
  expect((await ann.ask("GET", "/api/runs?job=taker")).body.runs).toHaveLength(1)
  const { entries } = await did(ann, "list_webhook_log", { id: source.id })
  expect(entries).toHaveLength(2)

  const other = await did(bo, "create_push", { name: "Deploys", from: { webhook: "bearer" } })
  const theirs = other.source.url.slice(-85, -21)
  for (const to of [
    source.url.replace(/[0-9a-f]{64}(?=-)/, theirs),
    source.url.replace(/\/[0-9a-f]{64}-[0-9a-f]{20}$/, ""),
    source.url.replace(/[0-9a-f]{64}(?=-)/, "ab".repeat(32)),
  ])
    expect((await send(body, secret, to)).status).toBe(404)
  expect((await bo.ask("DELETE", `/api/pushes/sources/${source.id}`)).status).toBe(404)
  for (const to of [{ duet: "Claude" }, { project: "x" }]) {
    const { isError, text } = await ann.tool("create_push", {
      name: "Out",
      from: { job: true },
      to,
    })
    expect({ isError, text }).toMatchObject({ isError: true })
    expect(text).toContain("machine of your own")
  }

  // A job pushes into a webhook of its own machine, which starts another.
  await did(ann, "create_job", {
    name: "giver",
    code: `import { Effect } from "effect"
import { Script, push } from "throne"
export default Script.make("giver", { run: Effect.fn(function* () { yield* push("out", { text: "from a job", data: { from: "giver" } }) }) })
`,
    settings: { hooks: { out: { name: "Handed on", to: { job: "taker" } } } },
  })
  await did(ann, "run_job", { job: "giver" })
  await until(async () => {
    const { runs } = (await ann.ask("GET", "/api/runs?job=taker")).body
    const last = runs[0]
    if (runs.length < 2 || !last.ended_at) return false
    return (await ann.ask("GET", `/api/runs/${last.id}`)).body.output[0]?.from === "giver"
  }, 40_000)
}, 120_000)

test("a job's failure goes to the channel its rule names, whose secret nobody reads back", async () => {
  const got: Array<{ body: any; signed: boolean }> = []
  hosts.set("alerts.example", async (request) => {
    const body = await request.text()
    const at = request.headers.get("x-lasso-timestamp") // former-name
    const mac = createHmac("sha256", "signing-secret-1").update(`${at}.${body}`).digest("hex")
    got.push({
      body: JSON.parse(body),
      signed: request.headers.get("x-lasso-signature") === `sha256=${mac}`, // former-name
    })
    return new Response("ok")
  })
  const made = await ann.ask("POST", "/api/alerts/channels", {
    kind: "webhook",
    name: "Ops",
    enabled: true,
    secrets: { url: "https://alerts.example/in/hidden-path", signing_secret: "signing-secret-1" },
  })
  expect(made.status).toBe(200)
  expect(JSON.stringify(made.body)).not.toMatch(/hidden-path|signing-secret-1/)
  const { id } = made.body.channel
  expect((await ann.ask("POST", `/api/alerts/channels/${id}/test`)).body).toEqual({ ok: true })
  await did(ann, "create_job", {
    name: "breaks",
    code: `import { Effect } from "effect"
import { Script } from "throne"
export default Script.make("breaks", { run: Effect.fn(function* () { return yield* Effect.fail(new Error("the pump stopped")) }) })
`,
  })
  await did(ann, "add_job_alert", { job: "breaks", rule: { when: "failed" }, channel_ids: [id] })
  await did(ann, "run_job", { job: "breaks" })
  const alert = await until(async () => got.find((one) => one.body.type === "job_failed"))
  expect(alert).toMatchObject({ signed: true, body: { job: "breaks" } })
  expect(alert.body.reason).toContain("the pump stopped")
  // One that leads where only the machine might reach is sent nowhere.
  const inner = await ann.ask("POST", "/api/alerts/channels/test", {
    kind: "webhook",
    name: "In",
    secrets: { url: "https://throne.internal/api/secrets" },
  })
  expect(inner.body.ok ?? false).toBe(false)
  expect((await bo.ask("GET", "/api/alerts/channels")).body.channels).toEqual([])
  expect((await bo.ask("DELETE", `/api/alerts/channels/${id}`)).status).toBe(404)
  expect(printed()).not.toMatch(/hidden-path|signing-secret-1/)
}, 60_000)

test("the next meeting is read from the person's calendar", async () => {
  const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]|\.\d{3}/g, "")
  const soon = Date.now() + 3600_000
  hosts.set("calendar.example", (request) => {
    if (request.method !== "REPORT") return new Response("no", { status: 405 })
    if (request.headers.get("authorization") !== `Basic ${btoa("ann:cal-pass-1")}`)
      return new Response("no", { status: 401 })
    return new Response(
      `<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:response><c:calendar-data>BEGIN:VCALENDAR
BEGIN:VEVENT
SUMMARY:Harbour walk
DTSTART:${stamp(soon)}
DTEND:${stamp(soon + 1800_000)}
LOCATION:https://meet.example/walk
END:VEVENT
END:VCALENDAR</c:calendar-data></d:response></d:multistatus>`,
      { status: 207, headers: { "content-type": "application/xml" } },
    )
  })
  const saved = await ann.ask("PUT", "/api/calendar", {
    url: "https://calendar.example/ann/",
    user: "ann",
    password: "cal-pass-1",
  })
  expect(saved.body).toMatchObject({ user: "ann", passwordSet: true })
  expect((await ann.ask("GET", "/api/calendar/next")).body.meeting).toMatchObject({
    title: "Harbour walk",
    link: "https://meet.example/walk",
  })
  expect((await bo.ask("GET", "/api/calendar/next")).status).toBe(404)
  await ann.ask("PUT", "/api/calendar", { url: "https://10.0.0.1/ann/" })
  expect((await ann.ask("GET", "/api/calendar/next")).status).toBe(502)
})
