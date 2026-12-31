// A browser that was let in: its key and its person's passkey, both, over one channel at a time.
import { afterEach, expect, test } from "bun:test"
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto"
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  assistantMessageLimit,
  challengeElsewhere,
  defaultTimes,
  newKeyPair,
  type SessionProve,
  toBase64url,
  tokenHash,
} from "@throne/link"
import { passkeysOf, runLinkCli } from "../../src/managed/cli.ts"
import { gatewayRelay } from "../../src/llm/relay.ts"
import { IdentityFile } from "../../src/managed/identity.ts"
import { provesPasskey } from "../../src/managed/passkey.ts"
import { pairWith, type PinnedMachine, TestApp } from "./app.ts"
import { clean, cleanups, type Machine, machineAt, relayFor, until } from "./machine.ts"
import { TestRelay } from "./relay.ts"
import { type Asked, TestPasskey } from "./passkey.ts"

const { idle: idleMs, longest: sessionMs } = defaultTimes

afterEach(clean)

const browserOf = (site: string, passkey = new TestPasskey()) => {
  const signs = (asked: { challenge: string }, how: Partial<Asked> = {}) =>
    passkey.prove({ challenge: asked.challenge, origin: site, ...how })
  return {
    passkey,
    signs,
    pairing: (challenge: string) => ({ passkey: passkey.passkey, proof: signs({ challenge }) }),
    /** Opens with the passkey, as the page does. */
    open: (pinned: PinnedMachine, how: Partial<Asked> = {}) =>
      TestApp.open(site, pinned, {
        prove: (asked) => ({ t: "proof", proof: signs(asked, how) }),
      }),
  }
}

const letIn = async (machine: Machine, site: string, browser = browserOf(site)) => {
  const { code, ended } = machine.join((meeting) => meeting.kind === "browser")
  const pinned = await pairWith(site, await code, { browser: browser.pairing })
  await ended
  await until(() => machine.link.status().connected)
  return { pinned, browser }
}
const ticketOf = (app: TestApp) => String(app.said.find((one) => one.t === "opened")!.ticket)
const why = async (app: Promise<TestApp>) => {
  try {
    ;(await app).close()
    return "opened"
  } catch (error) {
    return (error as Error).message
  }
}

test("a browser is let in with the passkey, and opens with it", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  const { pinned, browser } = await letIn(machine, relay.site)
  expect(machine.file.read()!.devices).toMatchObject([
    { kind: "browser", passkey: browser.passkey.passkey },
  ])
  const app = await browser.open(pinned)
  expect((await app.request("GET", "/api/docs")).status).toBe(200)
  app.close()
})

test("the passkey signs the pairing itself: another key, site or challenge lets nothing in", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  const own = browserOf(relay.site)
  const other = new TestPasskey()
  for (const wrong of [
    // The site's database says that another key is the person's.
    (challenge: string) => ({ passkey: other.passkey, proof: own.signs({ challenge }) }),
    (challenge: string) => ({
      passkey: { ...other.passkey, id: own.passkey.id },
      proof: own.signs({ challenge }),
    }),
    (challenge: string) => ({
      passkey: own.passkey.passkey,
      proof: own.signs({ challenge }, { origin: "https://elsewhere.example" }),
    }),
    () => ({ passkey: own.passkey.passkey, proof: own.signs({ challenge: "AAAA" }) }),
  ]) {
    const { code, ended } = machine.join()
    const pairing = pairWith(relay.site, await code, { browser: wrong })
    await expect(pairing).rejects.toThrow("refused")
    await expect(ended).rejects.toThrow("did not check out")
    expect(machine.file.read()).toBeUndefined()
  }
})

test("the browser's key alone opens nothing, and nothing is served before the passkey", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  const { pinned, browser } = await letIn(machine, relay.site)
  // Whoever copied the browser's files asks anyway.
  let stolen: TestApp | undefined
  const opening = TestApp.open(relay.site, pinned, {
    prove: (_asked, app) => {
      stolen = app
      app.control({ t: "request", id: 1, method: "GET", path: "/api/docs" })
      return undefined
    },
  })
  await expect(opening).rejects.toThrow("refused")
  expect(stolen!.said.map((one) => one.t)).toEqual(["prove"])
  expect(machine.served).toEqual([])
  // Or waits, and is not waited for.
  const waiting = TestApp.open(relay.site, pinned)
  await Bun.sleep(300)
  machine.pass(3 * 60_000)
  await expect(waiting).rejects.toThrow("refused")
  expect(machine.link.status().sessions).toEqual([])
  expect(await why(browser.open(pinned))).toBe("opened")
})

test("a passkey's word from another site, channel, challenge or person is refused", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  const { pinned, browser } = await letIn(machine, relay.site)
  const refused = "refused: unproved"
  for (const how of [
    { origin: "https://elsewhere.example" },
    { origin: relay.site.replace("http:", "https:") },
    { origin: "https://elsewhere.example", rpId: new URL(relay.site).hostname },
    { rpId: "elsewhere.example" },
    { crossOrigin: true },
    { verified: false },
    { type: "webauthn.create" },
    { challenge: "AAAA" },
  ] satisfies Array<Partial<Asked>>)
    expect({ how, why: await why(browser.open(pinned, how)) }).toEqual({ how, why: refused })
  const somebody = browserOf(relay.site)
  expect(await why(somebody.open(pinned))).toBe(refused)

  // Asked on one channel and shown on another, by a relay or a page that has both.
  let first: SessionProve | undefined
  const held = TestApp.open(relay.site, pinned, {
    prove: (asked) => ((first = asked), undefined),
  })
  held.catch(() => undefined)
  await until(() => first)
  const crossed = TestApp.open(relay.site, pinned, {
    prove: () => ({ t: "proof", proof: browser.signs(first!) }),
  })
  expect(await why(crossed)).toBe(refused)
  // One that opened, shown again on a new channel.
  let used: ReturnType<typeof browser.signs> | undefined
  const app = await TestApp.open(relay.site, pinned, {
    prove: (asked) => ({ t: "proof", proof: (used = browser.signs(asked)) }),
  })
  app.close()
  const again = TestApp.open(relay.site, pinned, { prove: () => ({ t: "proof", proof: used! }) })
  expect(await why(again)).toBe(refused)
  expect(machine.served).toEqual([])
}, 15_000)

/** Shows a ticket: the session it opens, or undefined when the passkey is asked for all the same. */
const back = async (site: string, pinned: PinnedMachine, ticket: string) => {
  let asked = 0
  try {
    return await TestApp.open(site, pinned, {
      prove: (_asked, one) => {
        if (++asked === 1) return { t: "resume", ticket }
        one.control({ t: "nothing" })
        return undefined
      },
    })
  } catch {
    return undefined
  }
}
const openedOf = (app: TestApp) =>
  app.said.find((one) => one.t === "opened") as unknown as {
    ticket: string
    spare: string
    lasts: number
    idle: number
  }

test("one unlock lasts through lost connections, new pages and a restart, within its times", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  const { pinned, browser } = await letIn(machine, relay.site)
  const hour = 60 * 60_000
  const first = await browser.open(pinned)
  expect(openedOf(first)).toMatchObject({ idle: idleMs })
  machine.pass(5 * hour)
  first.control({ t: "active", since: 5 * hour })
  await first.request("GET", "/api/docs")
  first.close()
  // The page itself comes back, and a page loaded anew by the ticket the browser kept.
  const second = (await back(relay.site, pinned, openedOf(first).ticket))!
  const tab = (await back(relay.site, pinned, openedOf(first).spare))!
  expect((await tab.request("GET", "/api/docs")).status).toBe(200)
  // The limits are the unlock's, whoever comes back by it.
  expect(openedOf(tab).lasts).toBeLessThanOrEqual(sessionMs - 5 * hour)
  // Throne starts again, and knows them still; it keeps no ticket, only hashes.
  const kept = openedOf(tab).spare
  machine.restart()
  expect(readFileSync(join(machine.dir, "sessions.json"), "utf8")).not.toContain(kept)
  expect(statSync(join(machine.dir, "sessions.json")).mode & 0o777).toBe(0o600)
  await until(() => machine.link.status().connected)
  const third = (await back(relay.site, pinned, kept))!
  // Untouched for as long as it may be: the passkey, however it is asked.
  machine.pass(idleMs)
  await third.closed
  expect(third.said.at(-1)).toEqual({ t: "ended", why: "idle" })
  expect(await back(relay.site, pinned, openedOf(third).ticket)).toBeUndefined()
  second.close()

  // And at the longest, however busy.
  const long = await browser.open(pinned)
  let since = 0
  // By less than it may lie idle: the link looks at its sessions by itself, also before the touch is there.
  for (let step = 0; step < 121; step++) {
    machine.pass(sessionMs / 120)
    since += sessionMs / 120
    if (step < 118) {
      long.control({ t: "active", since })
      await long.request("GET", "/api/docs")
    }
  }
  await long.closed
  expect(long.said.at(-1)).toEqual({ t: "ended", why: "expired" })
}, 25_000)

test("a ticket shown twice, or by another browser, opens nothing, and locking ends every tab", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  const { pinned, browser } = await letIn(machine, relay.site)
  const first = await browser.open(pinned)
  const other = await letIn(machine, relay.site, browser)
  expect(await back(relay.site, other.pinned, openedOf(first).ticket)).toBeUndefined()
  // Whoever copied it was first: when the browser shows it too, both are out.
  const thief = (await back(relay.site, pinned, openedOf(first).ticket))!
  expect(await back(relay.site, pinned, openedOf(first).ticket)).toBeUndefined()
  await thief.closed
  await first.closed
  expect(await back(relay.site, pinned, openedOf(thief).ticket)).toBeUndefined()

  const one = await browser.open(pinned)
  const two = (await back(relay.site, pinned, openedOf(one).spare))!
  one.control({ t: "lock" })
  await Promise.all([one.closed, two.closed])
  expect(await back(relay.site, pinned, openedOf(two).spare)).toBeUndefined()
  // One that was taken away has nothing left to come back by.
  const gone = await browser.open(pinned)
  machine.file.change((now) => ({ ...now!, devices: [] }))
  await gone.closed
  expect(JSON.parse(readFileSync(join(machine.dir, "sessions.json"), "utf8"))).toEqual([])
}, 25_000)

test("this machine keeps its own times: shorter at once, longer only by the passkey for just those", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  const { pinned, browser } = await letIn(machine, relay.site)
  const page = await browser.open(pinned)
  const hour = 60 * 60_000
  const told = async (says: Record<string, unknown>) => {
    const from = page.said.length
    page.control(says as never)
    return until(() => page.said.slice(from).find((one) => one.t.startsWith("times-")))
  }
  const kept = () => machine.file.read()!.times
  expect(await told({ t: "times", idle: hour, longest: 24 * hour })).toMatchObject({
    t: "times-set",
  })
  expect(kept()).toEqual({ idle: hour, longest: 24 * hour })
  for (const bad of [
    { idle: 0, longest: hour },
    { idle: 2 * hour, longest: hour },
    { idle: hour, longest: 366 * 24 * hour },
    { idle: "1", longest: hour },
  ])
    expect(await told({ t: "times", ...bad })).toEqual({ t: "times-refused", why: "bad" })

  const longer = { idle: 24 * hour, longest: 90 * 24 * hour }
  const asked = (await told({ t: "times", ...longer })) as unknown as SessionProve
  expect(asked).toMatchObject({ t: "times-prove" })
  expect(kept()).toEqual({ idle: hour, longest: 24 * hour })
  // A signature for something else, or for the times before.
  const wrong = browser.signs({ challenge: "AAAA" })
  expect(await told({ t: "times-proof", proof: wrong })).toEqual({
    t: "times-refused",
    why: "passkey",
  })
  const again = (await told({ t: "times", ...longer })) as unknown as SessionProve
  page.control({ t: "times-proof", proof: browser.signs(asked) } as never)
  await Bun.sleep(100)
  expect(kept()).toEqual({ idle: hour, longest: 24 * hour })
  void again
  const last = (await told({ t: "times", ...longer })) as unknown as SessionProve
  expect(await told({ t: "times-proof", proof: browser.signs(last) })).toMatchObject({
    t: "times-set",
    times: longer,
  })
  expect(kept()).toEqual(longer)
  // An app has no passkey to show for longer ones.
  const joining = machine.join()
  const theApp = await TestApp.open(relay.site, await pairWith(relay.site, await joining.code))
  theApp.control({ t: "times", idle: 48 * hour, longest: 90 * 24 * hour } as never)
  await until(() => theApp.said.find((one) => one.t === "times-refused"))
  expect(theApp.said.at(-1)).toMatchObject({ why: "browsers-only" })
}, 20_000)

test("an assistant is let in by one tap for exactly it, and gets the tools of its level alone", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  const { pinned, browser } = await letIn(machine, relay.site)
  /** As the page does: the machine is asked for this instead of being opened. */
  const let_ = async (level: string, how: (asked: SessionProve) => { challenge: string }) => {
    const key = newKeyPair()
    let first: SessionProve | undefined
    let app: TestApp | undefined
    const opening = TestApp.open(relay.site, pinned, {
      prove: (asked, one) => {
        app = one
        if (first) return { t: "proof", proof: browser.signs(how(asked)) }
        first = asked
        return { t: "assistant", key: toBase64url(key.public), name: "Claude", level } as never
      },
    })
    opening.catch(() => undefined)
    const added = await until(
      () => app?.said.find((one) => one.t === "assistant-in" || one.t === "ended") ?? undefined,
    )
    if (level === "full" && added.t === "assistant-in") {
      expect(machine.file.read()!.devices.some((one) => one.id === added.id)).toBe(false)
      const probe = await TestApp.open(relay.site, { ...pinned, app: key })
      machine.file.change((now) => ({ ...now!, name: "Renamed during consent" }))
      expect((await probe.request("GET", "/tools")).status).toBe(200)
      expect((await probe.request("POST", "/call", { name: "list_agents" })).status).toBe(403)
      expect((await probe.request("POST", "/confirm")).json()).toEqual({ confirmed: true })
      probe.close()
    }
    // It asked for this, so nothing of the machine is open to it.
    expect(app!.said.some((one) => one.t === "opened")).toBe(false)
    app!.close()
    return { added, as: { ...pinned, app: key }, first: first! }
  }
  // Signed for opening the machine, and not for the assistant.
  let before: SessionProve | undefined
  const wrong = await let_("act", (asked) => ((before = asked), { challenge: "AAAA" }))
  expect(wrong.added).toEqual({ t: "ended", why: "unproved" })
  expect(before!.challenge).not.toBe(wrong.first.challenge)
  expect(machine.file.read()!.devices).toHaveLength(1)

  const call = async (app: TestApp, name: string, args: object = {}) => {
    const answer = await app.request("POST", "/call", { name, arguments: args })
    return answer.json<{ content: Array<{ text: string }>; isError?: boolean }>()
  }
  const reader = await let_("read", (asked) => asked)
  expect(reader.added).toMatchObject({ t: "assistant-in" })
  expect(machine.file.read()!.devices[1]).toMatchObject({ kind: "assistant", level: "read" })
  const reads = await TestApp.open(relay.site, reader.as)
  const names = async (app: TestApp) =>
    (await app.request("GET", "/tools"))
      .json<{ tools: Array<{ name: string }> }>()
      .tools.map((one) => one.name)
  expect(await names(reads)).toEqual(["list_agents"])
  const listed = await call(reads, "list_agents")
  expect(listed.content[0]!.text).toBe('{"ran":"list_agents","labels":{}}')
  expect(await call(reads, "create_agent")).toMatchObject({ isError: true })
  expect((await call(reads, "create_agent")).content[0]!.text).toContain("may only read")

  const actor = await let_("act", (asked) => asked)
  const acts = await TestApp.open(relay.site, actor.as)
  expect(await names(acts)).toEqual(["list_agents", "create_agent", "inbox_answer"])
  await call(acts, "create_agent", { prompt: "x" })
  expect(machine.called.at(-1)).toEqual({ name: "create_agent", args: { prompt: "x" } })
  // Act cannot read a secret or approve a share.
  const before_ = machine.called.length
  expect((await call(acts, "read_secret")).content[0]!.text).toContain("no tool read_secret")
  expect(await call(acts, "inbox_answer", { ask_id: "shares-1", choice: "approve" })).toMatchObject(
    {
      isError: true,
    },
  )
  // However it is named: what is looked at is what the tool gets.
  for (const ask_id of [" shares-1", "shares-1\n", "\tshares-1 "])
    expect(await call(acts, "inbox_answer", { ask_id, choice: "approve" })).toMatchObject({
      isError: true,
    })
  expect(machine.called).toHaveLength(before_)
  await call(acts, "inbox_answer", { ask_id: " other-1 ", choice: "approve" })
  expect(machine.called.at(-1)!.args).toEqual({ ask_id: "other-1", choice: "approve" })
  // And each is told apart from the other.
  expect(new Set(machine.askedBy).size).toBe(2)
  expect(
    (await acts.request("POST", "/call", { name: "list_agents", arguments: ["x"] })).status,
  ).toBe(400)
  // A machine leaves a channel unanswered past 16 at once and 8 a second (link.ts), and more than
  // that are opened here: a second gives eight back.
  await Bun.sleep(1000)
  // Nor anything a browser may: no route, no stream, no letting in, no times.
  expect((await acts.request("GET", "/api/docs")).status).toBe(404)
  for (const said of [
    { t: "open", id: 99, path: "/api/fleet" },
    { t: "invite" },
    { t: "times", idle: 60 * 60_000 * 24, longest: 60 * 60_000 * 24 * 60 },
    { t: "active", since: 0 },
    { t: "lock" },
    { t: "turn-away" },
    { t: "anything" },
  ]) {
    const one = await TestApp.open(relay.site, actor.as)
    one.control(said as never)
    // It is hung up on, and answered nothing.
    await one.closed
    expect(one.said.map((message) => message.t)).toEqual(["opened"])
  }
  expect(machine.served).toEqual([])
  expect(machine.file.read()!.devices).toHaveLength(3)

  // A new grant signs for Full. It does not widen either old connection.
  const full = await let_("full", (asked) => asked)
  expect(full.first.fullAssistant).toBe(true)
  const all = await TestApp.open(relay.site, full.as)
  const picture = { type: "image", mimeType: "image/png", data: "AAAA".repeat(180_000) }
  machine.tools.push({
    name: "picture",
    description: "A picture",
    inputSchema: { type: "object" },
    run: async () => "text",
    answer: async () => ({ content: [picture] }),
  })
  expect((await all.request("GET", "/tools")).json()).toMatchObject({ level: "full" })
  expect(await names(all)).toEqual(machine.tools.map(({ name }) => name))
  expect(await call(all, "picture")).toEqual({ content: [picture] })
  expect((await call(all, "read_secret", { name: "test" })).isError).toBeUndefined()
  expect(
    (await call(all, "inbox_answer", { ask_id: "shares-1", choice: "approve" })).isError,
  ).toBeUndefined()
  for (const restricted of [reads, acts]) {
    expect(await call(restricted, "read_secret")).toMatchObject({ isError: true })
    expect(await call(restricted, "picture")).toMatchObject({ isError: true })
  }
  expect(await why(TestApp.open(relay.site, { ...pinned, app: newKeyPair() }))).toContain("revoked")

  // A guest's passkey grants only that guest's tools. Neither a field nor a key from the site can change the person.
  const guest = "a".repeat(20)
  machine.file.change((now) => ({
    ...now!,
    people: [{ id: guest, name: "Ann" }],
    devices: now!.devices.map((one) => (one.kind === "browser" ? { ...one, person: guest } : one)),
  }))
  const guestGrant = await let_("full", (asked) => asked)
  expect(guestGrant.first.guest).toBe(true)
  expect(guestGrant.added).toMatchObject({ t: "ended", why: "revoked" })
  expect(await why(TestApp.open(relay.site, guestGrant.as))).toContain("revoked")
  // Existing guest keys still have only their own tools and redacted results.
  machine.file.change((now) => ({
    ...now!,
    devices: [
      ...now!.devices,
      {
        id: "guest-assistant",
        person: guest,
        key: toBase64url(guestGrant.as.app.public),
        name: "Assistant",
        addedAt: 0,
        level: "full",
        kind: "assistant",
      },
    ],
  }))
  const shared = await TestApp.open(relay.site, guestGrant.as)
  expect(await names(shared)).toEqual(["list_agents", "create_agent", "inbox_answer"])
  expect(await call(shared, "read_secret", { owner: true })).toMatchObject({ isError: true })
  expect(
    await call(shared, "inbox_answer", { ask_id: "shares-1", choice: "approve" }),
  ).toMatchObject({ isError: true })
  await call(shared, "list_agents")
  expect(machine.whom.at(-1)).toBe(`assistant ${guest}`)
  const details = JSON.stringify({ env: { TOKEN: "private" }, labels: { "throne.args": "hidden" } })
  machine.tools.push({
    name: "get_bot",
    description: "Bot details",
    inputSchema: { type: "object" },
    run: async ({ fail }) => {
      if (fail) throw new Error(details)
      return details
    },
  })
  for (const fail of [true, false]) {
    const answer = await call(shared, "get_bot", { fail })
    expect(Boolean(answer.isError)).toBe(fail)
    expect(JSON.parse(answer.content[0]!.text)).toEqual({ env: { TOKEN: "••••" }, labels: {} })
    expect((await call(all, "get_bot", { fail })).content[0]!.text).toBe(details)
  }
  machine.file.change((now) => ({ ...now!, people: [] }))
  await shared.closed
  expect(await why(TestApp.open(relay.site, guestGrant.as))).toContain("revoked")

  // Taken away at the shell, or refused with browsers.
  const id = (reader.added as unknown as { id: string }).id
  machine.file.change((now) => ({ ...now!, devices: now!.devices.filter((one) => one.id !== id) }))
  await reads.closed
  expect(await why(TestApp.open(relay.site, reader.as))).toBe("refused: revoked")
  machine.file.change((now) => ({ ...now!, appsOnly: true }))
  await acts.closed
  expect(await why(TestApp.open(relay.site, actor.as))).toBe("refused: apps-only")
}, 25_000)

test("the confirmation deadline starts after the passkey and an expired key cannot be kept", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  const { pinned, browser } = await letIn(machine, relay.site)
  for (const expired of [false, true]) {
    const key = newKeyPair()
    let first = true
    let channel: TestApp | undefined
    const opening = TestApp.open(relay.site, pinned, {
      prove: (request, one) => {
        channel = one
        if (first) {
          first = false
          return { t: "assistant", key: toBase64url(key.public), name: "Delayed", level: "full" }
        }
        machine.pass(100_000)
        return { t: "proof", proof: browser.signs(request) }
      },
    })
    opening.catch(() => undefined)
    const added = await until(() => channel?.said.find((one) => one.t === "assistant-in"))
    const probe = await TestApp.open(relay.site, { ...pinned, app: key })
    machine.pass(expired ? 121_000 : 40_000)
    expect((await probe.request("POST", "/confirm")).status).toBe(expired ? 403 : 200)
    expect(machine.file.read()!.devices.some((one) => one.id === added.id)).toBe(!expired)
    probe.close()
    channel!.close()
  }
}, 20_000)

test("model requests survive a new channel per poll and stop when the grant is revoked", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  const pinned = await machine.joined()
  const key = newKeyPair()
  machine.file.change((now) => ({
    ...now!,
    devices: [
      ...now!.devices,
      {
        id: "poller",
        kind: "assistant",
        name: "Client",
        level: "full",
        key: toBase64url(key.public),
        addedAt: 0,
      },
    ],
  }))
  const ready = Promise.withResolvers<Response>()
  const signals: AbortSignal[] = []
  machine.tools.push(
    gatewayRelay(async (request) => {
      signals.push(request.signal)
      return signals.length === 1
        ? ready.promise
        : new Promise<Response>((_, reject) =>
            request.signal.addEventListener("abort", () => reject(new Error("revoked")), {
              once: true,
            }),
          )
    }),
  )
  const poll = async (args: object) => {
    const client = await TestApp.open(relay.site, { ...pinned, app: key })
    const answer = await client.request(
      "POST",
      "/call",
      { name: "model_gateway", arguments: { ...args, wait_seconds: 0 } },
      true,
    )
    client.close()
    await client.closed
    return JSON.parse(answer.json<{ content: [{ text: string }] }>().content[0].text)
  }
  const { id, done } = await poll({ path: "/v1/models" })
  expect(done).toBe(false)
  expect(await poll({ id })).toEqual({ id, done: false })
  expect(signals[0]!.aborted).toBe(false)
  ready.resolve(new Response("finished"))
  expect(await poll({ id })).toMatchObject({ done: true, text: "finished" })
  expect((await poll({ path: "/v1/models" })).done).toBe(false)
  expect(signals[1]!.aborted).toBe(false)
  machine.file.change((now) => ({
    ...now!,
    devices: now!.devices.filter((one) => one.id !== "poller"),
  }))
  await until(() => signals[1]?.aborted)
}, 20_000)

test("the relay rejects oversized requests and answers, and revocation interrupts current and waiting calls", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  const pinned = await machine.joined()
  const key = newKeyPair()
  machine.file.change((now) => ({
    ...now!,
    devices: [
      ...now!.devices,
      {
        id: "full",
        key: toBase64url(key.public),
        name: "Assistant",
        addedAt: 0,
        level: "full",
        kind: "assistant",
      },
    ],
  }))
  const client = await TestApp.open(relay.site, { ...pinned, app: key })
  const huge = "x".repeat(assistantMessageLimit)
  const oversized = await client.request("POST", "/call", {
    name: "create_agent",
    arguments: { prompt: huge },
  })
  expect(oversized.status).toBe(413)
  expect(oversized.text).toContain("4 MiB")
  expect(machine.called).toHaveLength(0)
  const other = await TestApp.open(relay.site, { ...pinned, app: key })
  const slowReader = await TestApp.open(relay.site, { ...pinned, app: key })
  machine.tools.push({
    name: "picture",
    description: "Large response",
    inputSchema: { type: "object" },
    run: async ({ half }) => huge.slice(0, (half ? huge.length / 2 : huge.length) - 512),
  })
  // Leave just the reserved 4 MiB for a waiting reply in the 24 MiB budget.
  // This channel doesn't read its streams, so all three remain in flight across channels.
  for (const id of [1, 2, 3]) {
    slowReader.control({ t: "request", id, path: "/call", method: "POST", body: true })
    slowReader.mux.send(id, JSON.stringify({ name: "picture", arguments: { half: id === 3 } }))
    await until(() => slowReader.said.find((one) => one.t === "answer" && one.id === id))
  }
  const pending = other.request("POST", "/call", { name: "picture" })
  expect(
    await Promise.race([pending.then(() => "finished"), Bun.sleep(250).then(() => "waiting")]),
  ).toBe("waiting")
  const refused = await other.request("POST", "/call", {
    name: "create_agent",
    arguments: { prompt: "x".repeat(64_000) },
  })
  expect(refused.status).toBe(429)
  expect(refused.headers.get("retry-after")).toBe("1")
  slowReader.close()
  const resumed = await Promise.race([pending, Bun.sleep(5000).then(() => undefined)])
  expect(resumed?.text.length).toBeGreaterThan(assistantMessageLimit - 512)
  await until(() => machine.link.status().sessions.length === 2)
  const running: AbortSignal[] = []
  machine.tools.push({
    name: "wait_agent",
    description: "Slow",
    inputSchema: { type: "object" },
    run: async ({ large }, signal) => {
      if (large) return huge
      running.push(signal!)
      return new Promise<string>((resolve) =>
        signal!.addEventListener("abort", () => resolve("cancelled"), { once: true }),
      )
    },
  })
  const answer = await client.request("POST", "/call", {
    name: "wait_agent",
    arguments: { large: true },
  })
  expect(answer.json<{ isError: boolean }>().isError).toBe(true)
  expect(answer.text).toContain("4 MiB")
  const wait = () => client.request("POST", "/call", { name: "wait_agent" }).catch(() => undefined)
  const slow = Array.from({ length: 6 }, wait)
  await until(() => running.length === 6)
  const listed = await other.request("POST", "/call", { name: "list_agents" })
  expect(listed.text).toContain("list_agents")
  expect(machine.called.splice(0)).toEqual([{ name: "list_agents", args: {} }])
  slow.push(...Array.from({ length: 9 }, wait))
  await until(() => running.length === 15)
  const barrier = Promise.withResolvers<void>()
  let waiting = false
  const list = machine.assistant.tools
  Object.assign(machine.assistant, {
    tools: async () => {
      waiting = true
      await barrier.promise
      return list(true)
    },
  })
  const queued = client.request("POST", "/call", { name: "create_agent" }).catch(() => undefined)
  await until(() => waiting)
  const busy = await other.request("GET", "/tools")
  expect(busy.status).toBe(429)
  expect(busy.text).toContain("Try again")
  machine.file.change((now) => ({
    ...now!,
    devices: now!.devices.filter((one) => one.id !== "full"),
  }))
  await client.closed
  expect(running.every((signal) => signal.aborted)).toBe(true)
  barrier.resolve()
  await Promise.all([...slow, queued])
  await Bun.sleep(20)
  expect(machine.called).toHaveLength(0)
}, 20_000)

test("each device asks for whose it is, by the machine's own file and nothing it says", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  const { pinned, browser } = await letIn(machine, relay.site)
  const hers = await letIn(machine, relay.site)
  const ann = "a".repeat(20)
  const [own, other] = machine.file.read()!.devices
  machine.file.change(
    (now) =>
      now && {
        ...now,
        people: [{ id: ann, name: "Ann" }],
        devices: [own!, { ...other!, person: ann }],
      },
  )
  // What she had open was asked for as the owner's.
  const [page, herPage] = [await browser.open(pinned), await hers.browser.open(hers.pinned)]
  for (const app of [page, herPage]) {
    expect((await app.request("GET", "/api/docs?who=owner&person=owner")).status).toBe(200)
    app.control({
      t: "open",
      id: 999,
      path: "/ws/term?t=t1&who=owner",
      who: "owner",
      person: "owner",
    })
  }
  await until(() => machine.whom.length === 4)
  expect(machine.whom.toSorted()).toEqual(
    ["owner", ann].flatMap((id) => [`/api/docs ${id}`, `/ws/term ${id}`]).toSorted(),
  )
  // Whom to let in and for how long is not hers.
  herPage.control({ t: "invite" })
  herPage.control({ t: "times", idle: 5 * 60_000, longest: 3_600_000 })
  const told = (t: string) => until(() => herPage.said.find((one) => one.t === t))
  expect(await told("invite-over")).toMatchObject({ why: "owner" })
  expect(await told("times-refused")).toMatchObject({ why: "owner" })
  expect(machine.file.read()!.times).toBeUndefined()

  // Taken away: what is open ends, and her browser is nobody's, never the owner's.
  machine.file.change((now) => now && { ...now, people: [] })
  await until(() => herPage.said.some((one) => one.t === "ended" && one.why === "revoked"), 2000)
  expect(await why(hers.browser.open(hers.pinned))).toContain("revoked")
  expect((await page.request("GET", "/api/docs")).status).toBe(200)
  page.close()
})

test("nothing that comes over the link ends throne", async () => {
  const child = Bun.spawn(["bun", join(import.meta.dir, "outlives.ts")], {
    stdout: "pipe",
    stderr: "pipe",
  })
  const [out, wrong] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  // It says that its file can't be read, and goes on.
  expect(wrong.replace(/^throne: ENOTDIR.*\n/gm, "")).toBe("")
  expect(await child.exited).toBe(0)
  const [said, last] = out.trim().split("\n")
  expect(last).toBe("alive")
  expect(JSON.parse(said!)).toEqual({
    "call null": 400,
    "call 7": 400,
    'call "call"': 400,
    "call []": 400,
    "call [null]": 400,
    "call {}": 400,
    'call {"name":null}': 400,
    'call {"name":{"toString":1}}': 400,
    "an ask that breaks": 500,
    "no tools": 500,
    "tools after all that": 200,
    "a request after it": 200,
  })
}, 25_000)

test("a browser's opening that fails ends its channel, and throne goes on", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  const { pinned, browser } = await letIn(machine, relay.site)
  // Its first opening is spent in the machine's file, which cannot be written just now.
  const own = IdentityFile.prototype.change
  IdentityFile.prototype.change = () => {
    throw new Error("the disk is full")
  }
  try {
    expect(
      await why(
        TestApp.open(relay.site, pinned, {
          prove: () => ({ t: "resume", ticket: pinned.ticket! }),
        }),
      ),
    ).toBe("refused")
  } finally {
    IdentityFile.prototype.change = own
  }
  const app = await browser.open(pinned)
  expect((await app.request("GET", "/api/docs")).status).toBe(200)
}, 15_000)

test("only a site that has no passkeys elsewhere is joined without them", async () => {
  let answer: () => Response = () => new Response("", { status: 404 })
  const site = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => answer() })
  const at = `http://127.0.0.1:${site.port}`
  const dir = mkdtempSync(join(tmpdir(), "throne-join-"))
  const { error } = console
  const told: string[] = []
  console.error = (line: string) => void told.push(line)
  try {
    expect(await passkeysOf(at)).toBeUndefined()
    answer = () => Response.json({})
    expect(await passkeysOf(at)).toBeUndefined()
    answer = () => Response.json({ passkeys: "https://auth.example.com" })
    expect(await passkeysOf(at)).toBe("https://auth.example.com")
    for (const [bad, words] of [
      [() => new Response("", { status: 503 }), "it answered 503"],
      [() => new Response("", { status: 403 }), "it answered 403"],
      [() => new Response("<html>"), "can't be read"],
      [() => Response.json(null), "can't be read"],
      [() => Response.json({ passkeys: "nowhere" }), "no address"],
      [() => Response.redirect("https://example.com/", 302), "Nothing was changed"],
    ] as const) {
      answer = bad
      told.length = 0
      expect(await runLinkCli(["join", at], dir)).toBe(1)
      expect(told.join()).toContain(words)
      expect(told.join()).toContain("Nothing was changed.")
    }
    expect(readdirSync(dir)).toEqual([])
  } finally {
    console.error = error
    site.stop(true)
    rmSync(dir, { recursive: true, force: true })
  }
})

test("an assistant that was disconnected at the site leaves the machine by itself, and nothing else can", async () => {
  let gone: string[] = []
  const told: Array<{ as: string | null; keys: string[] }> = []
  const relay = new TestRelay(async (request, url) => {
    if (url.pathname !== "/api/link/machine/gone") return undefined
    if (request.method === "GET") return Response.json({ keys: gone })
    const { keys } = (await request.json()) as { keys: string[] }
    told.push({ as: request.headers.get("authorization"), keys })
    return Response.json({ taken: true })
  })
  cleanups.push(() => relay.stop())
  const machine = machineAt(relay)
  const { pinned } = await letIn(machine, relay.site)
  const devices = () => machine.file.read()!.devices
  const add = (name: string, kind?: "assistant") => {
    const key = toBase64url(newKeyPair().public)
    machine.file.change((now) => ({
      ...now!,
      devices: [
        ...now!.devices,
        {
          id: `d_${name}`,
          name,
          key,
          addedAt: 1,
          ...(kind ? { kind, level: "act" as const } : {}),
        },
      ],
    }))
    return tokenHash(key)
  }
  const assistant = add("claude", "assistant")
  add("codex", "assistant")
  const app = add("laptop")
  // A site that names a browser and an app too, whose word takes neither away.
  gone = [assistant, app, tokenHash(toBase64url(pinned.app.public)), "nonsense"]
  relay.cut()
  await until(() => told.length > 0, 10_000)
  expect(devices().map((one) => one.name)).toEqual([expect.any(String), "codex", "laptop"])
  expect(told[0]!.keys).toEqual(gone)
  expect(told[0]!.as).toMatch(/^Bearer m_[\w-]+\.[\w-]+$/)
}, 20_000)

test("a passkey of the sign-in's own site counts, on throne's page or the sign-in's, and nowhere else", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  const home = "https://auth.example.test"
  machine.passkeys(home)
  const passkey = new TestPasskey()
  const signs = (challenge: string, how: Partial<Asked> = {}) =>
    passkey.prove({ challenge, origin: relay.site, rpId: "auth.example.test", ...how })
  const { code, ended } = machine.join()
  const pinned = await pairWith(relay.site, await code, {
    browser: (challenge) => ({ passkey: passkey.passkey, proof: signs(challenge) }),
  })
  await ended
  await until(() => machine.link.status().connected)
  const open = (how: Partial<Asked>) =>
    why(
      TestApp.open(relay.site, pinned, {
        prove: (asked) => ({ t: "proof", proof: signs(asked.challenge, how) }),
      }),
    )
  expect(await open({})).toBe("opened")
  // In the sign-in's own window, under this page's name and no other.
  const there = (page: string) =>
    why(
      TestApp.open(relay.site, pinned, {
        prove: ({ challenge }) => ({
          t: "proof",
          proof: signs(challengeElsewhere(page, challenge), { origin: home }),
        }),
      }),
    )
  expect(await there(relay.site)).toBe("opened")
  expect(await there("https://other.example.test")).toBe("refused: unproved")
  for (const how of [
    // The page's own challenge, shown as the sign-in's: what a sign-in there would look like.
    { origin: home },
    { rpId: new URL(relay.site).hostname },
    { rpId: "example.test" },
    { origin: "https://other.example.test" },
    { origin: "https://example.test" },
  ])
    expect(await open(how)).toBe("refused: unproved")
}, 15_000)

test("apps only: a browser is turned away and what it has open ends, and the app goes on", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  const { pinned, browser } = await letIn(machine, relay.site)
  const joining = machine.join()
  const app = await pairWith(relay.site, await joining.code)
  await joining.ended
  await Bun.sleep(600)
  const theApp = await TestApp.open(relay.site, app)
  const page = await browser.open(pinned)
  const from = Date.now()
  machine.file.change((now) => ({ ...now!, appsOnly: true }))
  await page.closed
  expect(Date.now() - from).toBeLessThan(1000)
  expect(page.said.at(-1)).toEqual({ t: "ended", why: "apps-only" })
  expect(await why(browser.open(pinned))).toBe("refused: apps-only")
  expect((await theApp.request("GET", "/api/docs")).status).toBe(200)
  // Nor is another let in, though somebody types the code.
  const { code, ended } = machine.join()
  const pairing = pairWith(relay.site, await code, { browser: browser.pairing })
  await expect(pairing).rejects.toThrow()
  await expect(ended).rejects.toThrow("apps only")
  expect(machine.file.read()!.devices).toHaveLength(2)
  machine.file.change((now) => ({ ...now!, appsOnly: false }))
  await Bun.sleep(600)
  expect(await why(browser.open(pinned))).toBe("opened")
  theApp.close()
}, 20_000)

test("another browser is let in from an open one, by the passkey for exactly that one", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  const { pinned, browser } = await letIn(machine, relay.site)
  const page = await browser.open(pinned)
  const told = (kind: string, from: number) =>
    until(() => page.said.slice(from).find((one) => one.t === kind))
  const phone = browserOf(relay.site, browser.passkey)
  const invite = async () => {
    const from = page.said.length
    page.control({ t: "invite" })
    const { code } = (await told("invited", from)) as unknown as { code: string }
    const words = Promise.withResolvers<ReadonlyArray<string>>()
    const key = newKeyPair()
    const pairing = pairWith(relay.site, code, {
      name: "phone",
      app: key,
      browser: phone.pairing,
      compare: (own) => (words.resolve(own), true),
    })
    pairing.catch(() => undefined)
    const meeting = (await told("meeting", from)) as unknown as SessionProve & {
      words: string[]
      name: string
      kind: string
    }
    expect({ name: meeting.name, kind: meeting.kind }).toEqual({ name: "phone", kind: "browser" })
    expect(meeting.words).toEqual([...(await words.promise)])
    return { from, meeting, pairing }
  }

  const good = await invite()
  page.control({ t: "let-in", proof: browser.signs(good.meeting) } as never)
  const added = await good.pairing
  expect(await told("invite-over", good.from)).toEqual({ t: "invite-over", name: "phone" })
  expect(machine.file.read()!.devices).toHaveLength(2)
  // At once, though the server looks at the file only twice a second.
  expect(await why(phone.open(added))).toBe("opened")

  // A proof for the one before, somebody else's, or none: the one that came stays out.
  for (const proof of [
    browser.signs(good.meeting),
    new TestPasskey().prove({ challenge: "AAAA", origin: relay.site }),
    undefined,
  ]) {
    const bad = await invite()
    page.control((proof ? { t: "let-in", proof } : { t: "turn-away" }) as never)
    await expect(bad.pairing).rejects.toThrow()
    expect(await told("invite-over", bad.from)).toMatchObject({ why: expect.any(String) })
  }
  // The page that asked goes, and the pairing with it.
  const left = await invite()
  page.close()
  await expect(left.pairing).rejects.toThrow()
  expect(machine.file.read()!.devices).toHaveLength(2)
}, 25_000)

test("an app lets nobody in: it has no passkey to show for it", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  const app = await TestApp.open(relay.site, await machine.joined())
  // The room it was let in by closes a moment after: what is looked for below is a new one.
  await until(() => !relay.rooms().some((one) => one.startsWith("pair:")))
  app.control({ t: "invite" })
  await until(() => app.said.find((one) => one.t === "invite-over"))
  expect(app.said.at(-1)).toEqual({ t: "invite-over", why: "browsers-only" })
  expect(relay.rooms().filter((one) => one.startsWith("pair:"))).toEqual([])
  app.close()
})

test("each kind of key a passkey has is checked, and what only looks like one is not", async () => {
  const site = "https://site.example"
  const challenge = toBase64url(randomBytes(32))
  const clientData = Buffer.from(
    JSON.stringify({ type: "webauthn.get", challenge, origin: site, crossOrigin: false }),
  )
  const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest()
  const data = Buffer.concat([sha256("site.example"), Buffer.from([5]), Buffer.alloc(4)])
  const signed = Buffer.concat([data, sha256(clientData)])
  const part = (jwk: Record<string, unknown>, name: "x" | "n" | "e") =>
    Buffer.from(String(jwk[name]), "base64url")
  const ed = generateKeyPairSync("ed25519")
  const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 })
  const edKey = part(ed.publicKey.export({ format: "jwk" }), "x")
  const { n, e } = rsa.publicKey.export({ format: "jwk" })
  const cases = [
    [
      Buffer.concat([Buffer.from("a4010103272006215820", "hex"), edKey]),
      sign(null, signed, ed.privateKey),
    ],
    [
      Buffer.concat([
        Buffer.from("a401030339010020590100", "hex"),
        Buffer.from(n!, "base64url"),
        Buffer.from("2143", "hex"),
        Buffer.from(e!, "base64url"),
      ]),
      sign("sha256", signed, rsa.privateKey),
    ],
  ] as const
  for (const [cose, signature] of cases) {
    const check = (key: Uint8Array, by: Uint8Array) =>
      provesPasskey(
        {
          id: "AAAA",
          rawId: "AAAA",
          type: "public-key",
          response: {
            clientDataJSON: toBase64url(clientData),
            authenticatorData: toBase64url(data),
            signature: toBase64url(by),
          },
          clientExtensionResults: {},
        },
        { challenge, site, passkey: { id: "AAAA", publicKey: toBase64url(key) } },
      )
    expect(await check(cose, signature)).toBe(true)
    const changed = Uint8Array.from(signature)
    changed[10]! ^= 1
    expect(await check(cose, changed)).toBe(false)
    // Cut short, with more after it, and of another algorithm.
    expect(await check(cose.subarray(0, -1), signature)).toBe(false)
    expect(await check(Buffer.concat([cose, Buffer.alloc(1)]), signature)).toBe(false)
    const other = Uint8Array.from(cose)
    other[4]! ^= 1
    expect(await check(other, signature)).toBe(false)
  }
})

test("the tap that lets a browser in opens it too: once, for that browser, within the minute", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  /** Whether a ticket opens, or the passkey is asked for all the same. */
  const opens = async (pinned: PinnedMachine, ticket: string) => {
    let asked = 0
    try {
      const app = await TestApp.open(relay.site, pinned, {
        prove: (_asked, one) => {
          if (++asked === 1) return { t: "resume", ticket }
          one.control({ t: "nothing" })
          return undefined
        },
      })
      return app
    } catch {
      return undefined
    }
  }
  const { pinned, browser } = await letIn(machine, relay.site)
  const ticket = pinned.ticket!
  // The machine keeps no more of it than its hash.
  const kept = () => readFileSync(join(machine.dir, "identity.json"), "utf8")
  expect(kept()).toContain('"first"')
  expect(kept()).not.toContain(ticket)
  // Another browser of the same person's cannot use it, nor does trying spend it.
  const other = await letIn(machine, relay.site, browser)
  expect(await opens(other.pinned, ticket)).toBeUndefined()
  const app = (await opens(pinned, ticket))!
  expect((await app.request("GET", "/api/docs")).status).toBe(200)
  // Its limits count from the tap, and it comes back as any session does.
  const { lasts } = app.said.find((one) => one.t === "opened") as unknown as { lasts: number }
  expect(lasts).toBeLessThanOrEqual(sessionMs)
  const next = ticketOf(app)
  app.close()
  ;(await opens(pinned, next))!.close()
  // Used, it is gone from the file as well.
  expect(await opens(pinned, ticket)).toBeUndefined()
  expect(JSON.parse(kept()).devices[0].first).toBeUndefined()
  // A minute later it is the passkey again.
  machine.pass(60_000)
  expect(await opens(other.pinned, other.pinned.ticket!)).toBeUndefined()
  expect(await why(browser.open(other.pinned))).toBe("opened")
  // An app is given none: it has nothing to be spared.
  const joining = machine.join()
  expect((await pairWith(relay.site, await joining.code)).ticket).toBeUndefined()
}, 20_000)

test("whoever is taken away while their passkey is asked for is not let in by the answer", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  const hers = await letIn(machine, relay.site)
  const ann = "a".repeat(20)
  machine.file.change(
    (now) =>
      now && {
        ...now,
        people: [{ id: ann, name: "Ann" }],
        devices: now.devices.map((one) => ({ ...one, person: ann })),
      },
  )
  const opening = TestApp.open(relay.site, hers.pinned, {
    prove: (asked, app) => {
      machine.file.change((now) => now && { ...now, people: [] })
      app.control({ t: "proof", proof: hers.browser.signs(asked) })
      return undefined
    },
  })
  expect(await why(opening)).toContain("revoked")
  expect(machine.link.status().sessions).toEqual([])
})

test("a guest cannot issue even a legacy assistant key", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  const hers = await letIn(machine, relay.site)
  const ann = "a".repeat(20)
  machine.file.change(
    (now) =>
      now && {
        ...now,
        people: [{ id: ann, name: "Ann" }],
        devices: now.devices.map((one) => ({ ...one, person: ann })),
      },
  )
  let app: TestApp | undefined
  const opening = TestApp.open(relay.site, hers.pinned, {
    prove: (challenge, one) => {
      app = one
      expect(challenge.guest).toBe(true)
      const key = toBase64url(newKeyPair().public)
      return { t: "assistant", key, name: "Claude", level: "act" }
    },
  })
  opening.catch(() => undefined)
  const told = await until(() =>
    app?.said.find((one) => one.t === "assistant-in" || one.t === "ended"),
  )
  expect(told).toMatchObject({ t: "ended", why: "revoked" })
  expect(machine.file.read()!.devices.filter((one) => one.kind === "assistant")).toEqual([])
})

test("with sharing off the owner can remove remaining guests and sign updates", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  const { pinned, browser } = await letIn(machine, relay.site)
  const guest = { id: "a".repeat(20), name: "Ann" }
  machine.file.change((now) => now && { ...now, sharing: false, people: [guest] })
  const app = await browser.open(pinned)
  expect(openedOf(app)).toMatchObject({ sharing: true, removalOnly: true })
  const send = async (message: Record<string, unknown> & { t: string }) => {
    const n = app.said.length
    app.control(message)
    await until(() => app.said.length > n)
    return app.said.at(-1)!
  }
  expect(await send({ t: "owner", action: "list_people" })).toMatchObject({
    t: "owner-result",
    value: { sharing: false, people: [{ ...guest, browsers: 0, assistants: 0 }] },
  })
  for (const action of [
    "invite_person",
    "invite_browser",
    "answer_person",
    "cancel_invitation",
    "access_view",
    "set_access_settings",
    "connect_access",
  ]) {
    expect((await send({ t: "owner", action })).t).toBe("owner-error")
  }
  const remove = { t: "owner", action: "remove_person", args: { id: guest.id } }
  const removal = await send(remove)
  expect(removal.t).toBe("owner-prove")
  expect(machine.file.read()!.people).toEqual([guest])
  const signed = browser.signs({ challenge: String(removal.challenge) })
  expect(await send({ t: "owner-proof", proof: signed })).toMatchObject({
    t: "owner-result",
    value: { sharing: false, people: [] },
  })
  expect(machine.file.read()!.people ?? []).toEqual([])
  expect((await send({ t: "owner", action: "list_people" })).t).toBe("owner-error")
  expect((await send(remove)).t).toBe("owner-error")
  const args = { action: "save", enabled: false }
  expect((await app.request("POST", "/api/throne-updates", args)).status).toBe(403)
  const asked = await send({ t: "owner", action: "throne_updates", args })
  expect(asked.t).toBe("owner-prove")
  expect(machine.called).toEqual([])
  const proof = { t: "owner-proof", proof: browser.signs({ challenge: String(asked.challenge) }) }
  expect((await send(proof)).t).toBe("owner-result")
  expect((await send(proof)).t).toBe("owner-error")
  expect(machine.called).toEqual([{ name: "throne_updates", args }])
  app.close()
})

test("the owner's decision is single-use, bound to this session and the current roster", async () => {
  const relay = relayFor(),
    machine = machineAt(relay)
  const { pinned, browser } = await letIn(machine, relay.site)
  machine.file.change((now) => now && { ...now, sharing: true })
  const first = await browser.open(pinned),
    second = await browser.open(pinned)
  const ask = async (app: TestApp, email: string) => {
    const n = app.said.length
    app.control({ t: "owner", action: "invite_person", args: { email } })
    await until(() => app.said.length > n)
    const told = app.said.at(-1)!
    expect(told.t).toBe("owner-prove")
    return { t: "owner-proof", proof: browser.signs({ challenge: String(told.challenge) }) }
  }
  const send = async (
    app: TestApp,
    proof: Awaited<ReturnType<typeof ask>>,
    result = "owner-error",
  ) => {
    const n = app.said.length
    app.control(proof)
    await until(() => app.said.length > n)
    expect(app.said.at(-1)!.t).toBe(result)
  }
  const email = "ann@example.test"
  const one = await ask(first, email)
  await ask(second, email)
  await send(second, one)
  const stale = await ask(second, "bo@example.test")
  await send(first, one, "owner-result")
  await send(first, one)
  await send(second, stale)
  expect(machine.file.read()!.invitations?.map((one) => one.email)).toEqual([email])
  first.close()
  second.close()
})
