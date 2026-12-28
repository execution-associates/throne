// A browser that was let in: its key and its person's passkey, both, over one channel at a time.
import { afterEach, expect, test } from "bun:test"
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { idleMs, newKeyPair, type SessionProve, sessionMs, toBase64url } from "@throne/link"
import { provesPasskey } from "../../src/managed/passkey.ts"
import { pairWith, type PinnedMachine, TestApp } from "./app.ts"
import { clean, type Machine, machineAt, relayFor, until } from "./machine.ts"
import { type Asked, TestPasskey } from "./passkey.ts"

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
  expect((await app.request("GET", "/api/plan/tasks")).status).toBe(200)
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
      app.control({ t: "request", id: 1, method: "GET", path: "/api/plan/tasks" })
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

test("after a lost connection the page comes back once without a tap, within the same limits", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  const { pinned, browser } = await letIn(machine, relay.site)
  const back = (ticket: string) =>
    TestApp.open(relay.site, pinned, { prove: () => ({ t: "resume", ticket }) })
  /** Whether a ticket is refused: the machine asks for the passkey all the same. */
  const spent = (ticket: string, as = pinned) =>
    new Promise<boolean>((resolve) => {
      let asked = 0
      TestApp.open(relay.site, as, {
        prove: (_asked, app) => {
          if (++asked === 1) return { t: "resume", ticket }
          resolve(true)
          app.control({ t: "nothing" })
          return undefined
        },
      }).then(
        () => resolve(false),
        () => resolve(asked === 2),
      )
    })
  const first = await browser.open(pinned)
  const ticket = ticketOf(first)
  machine.pass(10 * 60_000)
  first.close()
  const second = await back(ticket)
  expect((await second.request("GET", "/api/plan/tasks")).status).toBe(200)
  // The limits are the first one's: ten minutes of its thirty are gone, and of its twelve hours.
  const { lasts } = second.said.find((one) => one.t === "opened") as unknown as { lasts: number }
  expect(lasts).toBeLessThanOrEqual(sessionMs - 10 * 60_000)
  machine.pass(idleMs - 10 * 60_000)
  await second.closed
  expect(second.said.at(-1)).toEqual({ t: "ended", why: "idle" })
  // Spent, and one whose session was ended rather than lost.
  expect(await spent(ticket)).toBe(true)
  expect(await spent(ticketOf(second))).toBe(true)
  // Another browser of the same person's has another key, and no use for it.
  const third = await browser.open(pinned)
  const other = await letIn(machine, relay.site, browser)
  const theirs = ticketOf(third)
  expect(await spent(theirs, other.pinned)).toBe(true)
  expect(await spent(theirs)).toBe(true)
  // Too old.
  const fourth = await browser.open(pinned)
  const old = ticketOf(fourth)
  fourth.close()
  await Bun.sleep(50)
  machine.pass(idleMs)
  expect(await spent(old)).toBe(true)
}, 20_000)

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
  expect((await theApp.request("GET", "/api/plan/tasks")).status).toBe(200)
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
  expect((await app.request("GET", "/api/plan/tasks")).status).toBe(200)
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
