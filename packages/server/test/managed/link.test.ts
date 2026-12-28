// The link against a relay that is somebody else's: what the owner of the site, its database
// and its pages can do to a machine, which is to be nothing. The journey (packages/server/e2e)
// has the whole of throne behind it.
import { afterEach, expect, test } from "bun:test"
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  watch,
  writeFileSync,
} from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import {
  codeParts,
  commits,
  fromBase64url,
  fromJson,
  idleMs,
  Initiator,
  newKeyPair,
  type PairingOffer,
  pairingPattern,
  pairingPrologue,
  Responder,
  sessionMs,
  sessionPrologue,
  toJson,
} from "@throne/link"
import type { Peer } from "../../src/app-bridge.ts"
import { action } from "../../src/actions.ts"
import { IdentityFile, keysOf, newIdentity, siteOf } from "../../src/managed/identity.ts"
import { ManagedLink } from "../../src/managed/link.ts"
import { type Meeting, pair } from "../../src/managed/pairing.ts"
import { pairWith, type PinnedMachine, TestApp } from "./app.ts"
import { TestRelay } from "./relay.ts"

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const one of cleanups.splice(0).reverse()) one()
})

const until = async <T>(check: () => T | undefined | false, ms = 5000): Promise<T> => {
  const end = Date.now() + ms
  for (;;) {
    const found = check()
    if (found) return found
    if (Date.now() > end) throw new Error("timed out")
    await Bun.sleep(10)
  }
}

const relayFor = () => {
  const relay = new TestRelay()
  cleanups.push(() => relay.stop())
  return relay
}

/** A machine: its file, its shell's `throne join`, and the server's end of the link. */
function machineAt(relay: TestRelay, name = "home") {
  const dir = mkdtempSync(join(homedir(), "throne-link-test-"))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const file = new IdentityFile(dir)
  let clock = 0
  const served: string[] = []
  const aborted: string[] = []
  const stopped: string[] = []
  const peers: Array<{ peer: Peer; said: string[]; closed: boolean }> = []
  const link = new ManagedLink(dir, {
    version: "0.0.0-test",
    registered: () => [],
    acts: [{ refusal: "trust", no: "deny", holds: async (ask) => ask.startsWith("shares-") }],
    now: () => Date.now() + clock,
    actions: () => [
      action({
        name: "list_tasks",
        description: "tasks",
        method: "GET",
        path: "plan/tasks",
        run: () => 0,
      }),
      action({
        name: "read_secret",
        description: "one",
        method: "GET",
        path: "secrets/read",
        run: () => 0,
      }),
    ],
    serve: async (request, url) => {
      served.push(`${request.method} ${url.pathname}${url.search}`)
      if (url.searchParams.has("never")) {
        // An answer that would take for ever, and a stream that goes on for ever.
        const ended = new Promise<void>((resolve) =>
          request.signal.addEventListener("abort", () => (aborted.push(url.search), resolve())),
        )
        if (request.headers.get("accept") !== "text/event-stream") {
          await ended
          return Response.json({})
        }
        let timer: ReturnType<typeof setInterval>
        const body = new ReadableStream<Uint8Array>({
          start(out) {
            timer = setInterval(() => out.enqueue(Buffer.from("data: tick\n\n")), 20)
          },
          cancel() {
            clearInterval(timer)
            stopped.push(url.search)
          },
        })
        return new Response(body, { headers: { "content-type": "text/event-stream" } })
      }
      return Response.json({ tasks: ["the-plan-nobody-else-reads"] })
    },
    connect: (_url, peer) => {
      const one = { peer, said: [] as string[], closed: false }
      peers.push(one)
      return {
        message: (data) => void one.said.push(String(data)),
        closed: () => void (one.closed = true),
      }
    },
  })
  cleanups.push(() => link.stop())
  /** `throne join` with somebody at the shell. */
  const join_ = (answer: (meeting: Meeting) => boolean | Promise<boolean> = () => true) => {
    const started = file.read()
    const identity = started ?? newIdentity(relay.site, name)
    const shown = Promise.withResolvers<string>()
    const wrong: number[] = []
    const ended = pair(
      identity,
      keysOf(identity),
      {
        code: shown.resolve,
        wrong: () => void wrong.push(1),
        ask: async (meeting) => answer(meeting),
      },
      ({ key, name: app }) =>
        file.admit(started, identity, { id: `d_${key.slice(0, 6)}`, name: app, key, addedAt: 0 }),
    )
    ended.catch(() => undefined)
    return { code: shown.promise, ended, wrong, identity }
  }
  /** Joined, with one app let in. */
  const joined = async (): Promise<PinnedMachine> => {
    const { code, ended } = join_()
    const pinned = await pairWith(relay.site, await code)
    await ended
    await until(() => link.status().connected)
    return pinned
  }
  return {
    dir,
    file,
    link,
    served,
    aborted,
    stopped,
    peers,
    join: join_,
    joined,
    pass: (ms: number) => (clock += ms),
  }
}

test("an app let in at the shell opens the machine, and the relay reads none of it", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  const words: { shell?: ReadonlyArray<string>; app?: ReadonlyArray<string> } = {}
  const { code, ended } = machine.join((meeting) => {
    words.shell = meeting.words
    expect(meeting.appName).toBe("laptop2J")
    return true
  })
  const shown = await code
  const pinned = await pairWith(relay.site, shown, {
    name: "laptop\u001b[2J",
    compare: (six) => {
      words.app = six
      return true
    },
  }).catch((error: unknown) => error as Error)
  if (pinned instanceof Error) throw pinned
  await ended
  expect(words.shell).toEqual(words.app!)
  expect(words.shell).toHaveLength(6)
  expect(statSync(join(machine.dir, "identity.json")).mode & 0o777).toBe(0o600)
  expect(statSync(machine.dir).mode & 0o777).toBe(0o700)

  await until(() => machine.link.status().connected)
  const app = await TestApp.open(relay.site, pinned)
  const answer = await app.request("GET", "/api/plan/tasks?area=known-question")
  expect(answer.status).toBe(200)
  expect(answer.text).toContain("the-plan-nobody-else-reads")
  const terminal = app.open("/ws/term?t=t1")
  terminal.send("typed-into-a-terminal")
  await until(() => machine.peers[0]?.said.includes("typed-into-a-terminal"))
  machine.peers[0]!.peer.send(Buffer.from("drawn-by-a-terminal"))
  await until(() => terminal.heard().includes("drawn-by-a-terminal"))

  // Everything the relay ever carried, in one piece, against everything that was said.
  const carried = Buffer.concat(relay.passed.map((one) => one.payload)).toString("latin1")
  const identity = machine.file.read()!
  expect(carried.length).toBeGreaterThan(500)
  for (const secret of [
    "the-plan-nobody-else-reads",
    "known-question",
    "typed-into-a-terminal",
    "drawn-by-a-terminal",
    "/api/plan",
    "laptop",
    shown,
    identity.secret,
    identity.token,
    ...words.shell!,
    Buffer.from(pinned.app.public).toString("latin1"),
  ])
    expect(carried).not.toContain(secret)
  app.close()
})

test("what the list refuses is refused over the link and never reaches throne", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  const app = await TestApp.open(relay.site, await machine.joined())
  const secret = await app.request("GET", "/api/secrets/read?name=x")
  expect(secret.status).toBe(403)
  expect(secret.json<{ reason: string }>().reason).toBe("link-secret")
  for (const path of [
    "/api/unknown",
    "/mcp",
    "/gw/x",
    "/llm/v1",
    "//evil/api/plan/tasks",
    "/api/plan/../secrets/read",
  ])
    expect((await app.request("GET", path)).status).toBeGreaterThanOrEqual(403)
  expect(await app.open("/ws/anything").over).toBe(1008)
  expect(await app.open("/mcp").over).toBe(1008)
  expect(machine.served).toEqual([])
  app.close()
})

// ---- the site in somebody else's hands --------------------------------------------------------

test("the site cannot pair itself: without the code its handshakes end, and spend the code", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  let asked = 0
  const { code, ended, wrong } = machine.join(() => (asked++, true))
  await code
  // It sees the room, and that a machine waits in it.
  const room = await until(() => relay.rooms()[0])
  for (let tried = 0; tried < 5; tried++) {
    const over = Promise.withResolvers<void>()
    const call = relay.call(room, (payload) => payload === null && over.resolve())
    call.say(
      new Initiator(pairingPattern, {
        staticKeypair: newKeyPair(),
        preSharedKeys: [crypto.getRandomValues(new Uint8Array(32))],
        prologue: pairingPrologue,
      }).hello(),
    )
    await over.promise
  }
  await expect(ended).rejects.toThrow("Too many tries")
  expect(wrong).toHaveLength(4)
  expect(asked).toBe(0)
  expect(machine.file.read()).toBeUndefined()
})

test("keys swapped while pairing: the app refuses a machine the code does not name", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  const { code, ended } = machine.join()
  const shown = await code
  const { room, key } = codeParts(shown)
  await until(() => relay.rooms()[0])
  // The worst case: the site has learned the code itself, and answers in the machine's place.
  const evil = newKeyPair()
  const offer: PairingOffer = {
    machine: "m_evil",
    name: "home",
    opening: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url"),
  }
  let played = false
  relay.tamper = (payload, from) => {
    if (from === "app" && !played) {
      played = true
      const answer = new Responder(pairingPattern, {
        staticKeypair: evil,
        preSharedKeys: [key],
        prologue: pairingPrologue,
      }).reply(payload, toJson(offer))
      queueMicrotask(() => relayTo(relay, answer))
    }
    return undefined
  }
  await expect(pairWith(relay.site, shown)).rejects.toThrow("not the code's machine")
  expect(room).toBeDefined()
  expect(machine.file.read()).toBeUndefined()
  ended.catch(() => undefined)
})

/** Speaks to the newest app as its machine would. */
function relayTo(relay: TestRelay, payload: Uint8Array) {
  const apps = [
    ...(relay as unknown as { apps: Map<number, { send(b: Uint8Array): void }> }).apps.values(),
  ]
  apps.at(-1)?.send(payload)
}

test("a site that learned the code is shown at the machine as what it is, and no changes nothing", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  const theirs = Promise.withResolvers<ReadonlyArray<string>>()
  const { code, ended } = machine.join((meeting) => {
    theirs.resolve(meeting.words)
    // The person's own app shows nothing, or other words: they say no.
    return false
  })
  const shown = await code
  await until(() => relay.rooms()[0])
  const evil = pairWith(relay.site, shown, { name: "your laptop, honestly" })
  await expect(evil).rejects.toThrow()
  await expect(ended).rejects.toThrow("Nothing was changed")
  expect(await theirs.promise).toHaveLength(6)
  expect(existsSync(join(machine.dir, "identity.json"))).toBe(false)
})

test("what was recorded opens nothing: neither a pairing nor a session", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  const pinned = await machine.joined()
  const app = await TestApp.open(relay.site, pinned)
  await app.request("GET", "/api/plan/tasks")
  app.close()
  await until(() => machine.link.status().sessions.length === 0)
  const served = machine.served.length
  const recorded = [...relay.passed]
  const channels = [...new Set(recorded.map((one) => one.channel))]
  const room = machine.file.read()!.machine
  for (const channel of channels) {
    const over = Promise.withResolvers<void>()
    const call = relay.call(room, (payload) => payload === null && over.resolve())
    for (const one of recorded)
      if (one.channel === channel && one.from === "app") call.say(one.payload)
    await over.promise
  }
  expect(machine.served).toHaveLength(served)
  expect(machine.link.status().sessions).toEqual([])
  expect(machine.file.read()!.devices).toHaveLength(1)
})

test("an app with a good sign-in at the site, and a passkey's answer, opens nothing", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  const pinned = await machine.joined()
  // The site lets it through and even names it as the owner's: it has a key nobody let in.
  const thief = { ...pinned, app: newKeyPair() }
  await expect(TestApp.open(relay.site, thief)).rejects.toThrow("refused: revoked")
  // What a page can produce is no message of the link's at all.
  const assertion = toJson({
    type: "webauthn.get",
    clientDataJSON: "eyJ0eXBlIjoid2ViYXV0aG4uZ2V0In0",
    signature: "MEUCIQ",
    session: "a-valid-cloud-session",
  })
  const over = Promise.withResolvers<void>()
  const heard: Uint8Array[] = []
  const call = relay.call(pinned.id, (payload) =>
    payload === null ? over.resolve() : void heard.push(payload),
  )
  call.say(assertion)
  await over.promise
  expect(heard).toEqual([])
  expect(machine.served).toEqual([])
  expect(machine.link.status().sessions).toEqual([])
})

test("no word over the link or from the site lets another device in", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  const app = await TestApp.open(relay.site, await machine.joined())
  const before = readFileSync(join(machine.dir, "identity.json"), "utf8")
  const key = Buffer.from(newKeyPair().public).toString("base64url")
  for (const path of [
    "/api/link/devices",
    "/api/machines",
    "/api/access",
    "/api/server-settings/access",
  ])
    expect(
      (await app.request("POST", path, { key, name: "another" })).status,
    ).toBeGreaterThanOrEqual(403)
  app.control({ t: "device", key })
  app.control({ t: "passkey", key })
  // And frames made up by the relay, to a machine that is connected.
  const over = Promise.withResolvers<void>()
  relay
    .call(machine.file.read()!.machine, (payload) => payload === null && over.resolve())
    .say(toJson({ t: "device", key }))
  await over.promise
  expect((await app.request("GET", "/api/plan/tasks")).status).toBe(200)
  expect(readFileSync(join(machine.dir, "identity.json"), "utf8")).toBe(before)
  app.close()
})

test("a frame changed, repeated or left out ends the session, not only the frame", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  const pinned = await machine.joined()
  for (const harm of [
    (one: Uint8Array) => (one.set([one.at(-1)! ^ 1], one.length - 1), one),
    () => undefined,
  ]) {
    const app = await TestApp.open(relay.site, pinned)
    let done = false
    relay.tamper = (payload, from) => {
      if (from !== "app" || done) return payload
      done = true
      return harm(payload)
    }
    app.control({ t: "active" })
    app.control({ t: "active" })
    expect(await app.closed).toBeGreaterThan(0)
    relay.tamper = (one) => one
  }
})

test("one owner's app opens no other owner's machine", async () => {
  const relay = relayFor()
  const [ours, theirs] = [machineAt(relay, "ours"), machineAt(relay, "theirs")]
  const [mine, others] = [await ours.joined(), await theirs.joined()]
  // The relay joins them up wrongly, on purpose or by mistake.
  const crossed: PinnedMachine = { id: others.id, key: mine.key, app: mine.app }
  await expect(TestApp.open(relay.site, crossed)).rejects.toThrow()
  await expect(TestApp.open(relay.site, crossed, { as: mine.id })).rejects.toThrow()
  // Even knowing the other machine's key, it is no device of it.
  await expect(TestApp.open(relay.site, { ...others, app: mine.app })).rejects.toThrow("revoked")
  await Bun.sleep(100)
  expect(theirs.served).toEqual([])
  expect(theirs.link.status().sessions).toEqual([])
})

// ---- the ends of a session --------------------------------------------------------------------

test("a device taken away at the shell: within one second of it, all it had open has ended at both ends", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  const pinned = await machine.joined()
  const app = await TestApp.open(relay.site, pinned)
  const terminal = app.open("/ws/term?t=t1")
  const stream = app.open("/api/plan/tasks?never=stream")
  const asked = app.request("GET", "/api/plan/tasks?never=answer").then(
    () => "answered",
    () => "ended",
  )
  const upload = app.request("GET", "/api/plan/tasks?never=second").then(
    () => "answered",
    () => "ended",
  )
  await until(() => machine.peers.length === 1 && machine.served.length === 3)
  await until(() => stream.heard().includes("tick"))
  expect(machine.aborted).toEqual([])

  const removed = Date.now()
  machine.file.change((now) => ({ ...now!, devices: [] }))
  const all = Promise.all([
    app.closed,
    terminal.over,
    stream.over,
    asked,
    upload,
    until(() => machine.peers[0]!.closed && !machine.peers[0]!.peer.open),
    until(() => machine.aborted.length === 3 && machine.stopped.length === 1),
    until(() => machine.link.status().sessions.length === 0),
  ])
  const late = Bun.sleep(removed + 1000 - Date.now()).then(() => "late")
  expect(await Promise.race([all.then(() => "ended"), late])).toBe("ended")
  expect(await asked).toBe("ended")
  expect(app.said.at(-1)).toEqual({ t: "ended", why: "revoked" })

  // Nothing more comes of any of it, and it does not get back in.
  const heard = stream.heard()
  machine.peers[0]!.peer.send("after")
  await Bun.sleep(100)
  expect(stream.heard()).toBe(heard)
  expect(terminal.heard()).toBe("")
  await expect(TestApp.open(relay.site, pinned)).rejects.toThrow("revoked")
})

test("leaving the site ends the link, and joining again keeps nobody from before", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  const pinned = await machine.joined()
  const app = await TestApp.open(relay.site, pinned)
  machine.file.change(() => undefined)
  await app.closed
  await until(() => !machine.link.status().connected)
  const again = await machine.joined()
  expect(again.id).not.toBe(pinned.id)
  await expect(TestApp.open(relay.site, { ...again, app: pinned.app })).rejects.toThrow("revoked")
  await Bun.sleep(50)
})

test("a session ends without its person, and at its longest, whatever its page goes on asking", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  const pinned = await machine.joined()
  const idle = await TestApp.open(relay.site, pinned)
  machine.pass(idleMs - 5000)
  idle.control({ t: "active", since: idleMs - 5000 })
  await idle.request("GET", "/api/plan/tasks")
  machine.pass(idleMs - 5000)
  await Bun.sleep(1200)
  // Asking is not touching.
  await idle.request("GET", "/api/plan/tasks")
  machine.pass(6000)
  await idle.closed
  expect(idle.said.at(-1)).toEqual({ t: "ended", why: "idle" })
  const long = await TestApp.open(relay.site, pinned)
  machine.pass(sessionMs)
  await long.closed
  expect(long.said.at(-1)).toEqual({ t: "ended", why: "expired" })
}, 10_000)

test("a touch that the relay held back is as old as it is, and a session begins no younger than its person", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  const pinned = await machine.joined()
  const gone = async (app: TestApp) => {
    await app.closed
    return app.said.at(-1)
  }
  // Touched ten minutes in, and let through at twenty-nine.
  const held = await TestApp.open(relay.site, pinned)
  machine.pass(29 * 60_000)
  held.control({ t: "active", since: 10 * 60_000 })
  await held.request("GET", "/api/plan/tasks")
  expect(machine.link.status().sessions[0]!.activeAt).toBeLessThan(Date.now() + 11 * 60_000)
  // An older one after it takes nothing back, and one from ahead of time is now.
  held.control({ t: "active", since: 0 })
  held.control({ t: "active", since: "soon" })
  held.control({ t: "active" })
  await held.request("GET", "/api/plan/tasks")
  machine.pass(12 * 60_000)
  expect(await gone(held)).toEqual({ t: "ended", why: "idle" })

  const ahead = await TestApp.open(relay.site, pinned)
  ahead.control({ t: "active", since: 1e15 })
  await ahead.request("GET", "/api/plan/tasks")
  machine.pass(idleMs + 1000)
  expect(await gone(ahead)).toEqual({ t: "ended", why: "idle" })

  // A page that came back by itself, whose person was last there twenty-five minutes ago.
  const back = await TestApp.open(relay.site, pinned)
  back.control({ t: "active", since: -25 * 60_000 })
  await back.request("GET", "/api/plan/tasks")
  machine.pass(6 * 60_000)
  expect(await gone(back)).toEqual({ t: "ended", why: "idle" })
}, 15_000)

test("the link comes back by itself when the relay was lost", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  const pinned = await machine.joined()
  const app = await TestApp.open(relay.site, pinned)
  relay.cut()
  await app.closed
  await until(() => machine.link.status().connected)
  const again = await TestApp.open(relay.site, pinned)
  expect((await again.request("GET", "/api/plan/tasks")).status).toBe(200)
  again.close()
})

test("an abandoned pairing changes nothing of the last", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  const pinned = await machine.joined()
  const before = readFileSync(join(machine.dir, "identity.json"), "utf8")
  const { code, ended } = machine.join()
  const app = pairWith(relay.site, await code, { compare: () => false })
  await Promise.allSettled([app, ended])
  expect(readFileSync(join(machine.dir, "identity.json"), "utf8")).toBe(before)
  const session = await TestApp.open(relay.site, pinned)
  session.close()
})

test("a site is https, or on this machine; an identity that was tampered with lets nobody in", async () => {
  expect(siteOf("throne.example.com/path")).toBe("https://throne.example.com")
  expect(siteOf("http://localhost:8080")).toBe("http://localhost:8080")
  for (const bad of ["http://throne.example.com", "http://10.0.0.1", "file:///x", "ftp://x", ""])
    expect(siteOf(bad)).toBeUndefined()
  const relay = relayFor()
  const machine = machineAt(relay)
  await machine.joined()
  writeFileSync(join(machine.dir, "identity.json"), "{")
  await until(() => !machine.link.status().connected)
})

test("the code names the machine's key: another key does not fit it", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  const { code, ended, identity } = machine.join()
  const shown = await code
  const { key } = codeParts(shown)
  const handshake = new Initiator(pairingPattern, {
    staticKeypair: newKeyPair(),
    preSharedKeys: [key],
    prologue: pairingPrologue,
  })
  const room = await until(() => relay.rooms()[0])
  const reply = Promise.withResolvers<Uint8Array>()
  relay.call(room, (payload) => payload && reply.resolve(payload)).say(handshake.hello())
  const { message, remote } = handshake.read(await reply.promise)
  const { opening } = fromJson<PairingOffer>(message)
  expect(Buffer.from(remote).equals(Buffer.from(keysOf(identity).public))).toBe(true)
  expect(commits(shown, remote, fromBase64url(opening))).toBe(true)
  expect(commits(shown, newKeyPair().public, fromBase64url(opening))).toBe(false)
  void ended
})

// ---- two shells at once -----------------------------------------------------------------------

test("a join that waits brings nothing back: neither an identity that left, nor an app taken away", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  await machine.joined()
  // Taken away while the second person compares words.
  const compared = Promise.withResolvers<boolean>()
  const second = machine.join(() => compared.promise)
  const app = pairWith(relay.site, await second.code)
  await Bun.sleep(100)
  machine.file.change((now) => ({ ...now!, devices: [] }))
  compared.resolve(true)
  await app
  await second.ended
  expect(machine.file.read()!.devices).toHaveLength(1)
  expect(machine.file.read()!.devices[0]!.name).toBe("test app")

  // The machine leaves meanwhile: the join is refused, at both ends.
  for (const meanwhile of [
    () => machine.file.change(() => undefined),
    () => machine.file.change(() => newIdentity(relay.site, "another")),
  ]) {
    if (!machine.file.read()) machine.file.change(() => newIdentity(relay.site, "home"))
    const waits = Promise.withResolvers<boolean>()
    const late = machine.join(() => waits.promise)
    const paired = pairWith(relay.site, await late.code)
    await Bun.sleep(100)
    meanwhile()
    const after = machine.file.read()
    waits.resolve(true)
    await expect(paired).rejects.toThrow("refused")
    await expect(late.ended).rejects.toThrow("left its site")
    expect(machine.file.read()).toEqual(after)
  }
})

test("many shells at once lose nothing of each other's", async () => {
  const dir = mkdtempSync(join(homedir(), "throne-link-test-"))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const file = new IdentityFile(dir)
  file.change(() => newIdentity("https://throne.example.com", "home"))
  const source = join(import.meta.dir, "../../src/managed/identity.ts")
  const shells = Array.from({ length: 6 }, (_, shell) =>
    Bun.spawn(
      [
        process.execPath,
        "-e",
        `import { IdentityFile } from ${JSON.stringify(source)}
         const file = new IdentityFile(${JSON.stringify(dir)})
         for (let at = 0; at < 15; at++)
           file.change((now) => ({ ...now, devices: [...now.devices, { id: "${shell}-" + at, name: "x", key: "${shell}-" + at, addedAt: 0 }] }))`,
      ],
      { stdout: "inherit", stderr: "inherit" },
    ),
  )
  expect(await Promise.all(shells.map((one) => one.exited))).toEqual(Array(6).fill(0))
  expect(new Set(file.read()!.devices.map((one) => one.id)).size).toBe(90)
  expect(statSync(join(dir, "identity.json")).mode & 0o777).toBe(0o600)
})

test("an answer that would do what the link refuses is refused, however it is given", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  const app = await TestApp.open(relay.site, await machine.joined())
  const say = async (path: string, body: unknown) =>
    (await app.request("POST", `/api/agent-asks/${path}`, body)).status
  expect(await say("shares-1/answer", { choice: "approve" })).toBe(403)
  expect(await say("shares-1/answer", { choice: "Share" })).toBe(403)
  expect(await say("shares-1/answer", { other: "approve" })).toBe(403)
  expect(await say("shares%2D1/answer", { choice: "approve" })).toBe(403)
  expect(
    await say("answers", {
      answers: [
        { ask: "a", choice: "x" },
        { ask: "shares-1", choice: "approve" },
      ],
    }),
  ).toBe(403)
  expect(machine.served).toEqual([])
  // Its no goes through, and so does any answer that only an agent hears.
  expect(await say("shares-1/answer", { choice: "deny" })).toBe(200)
  expect(await say("shares-1/drop", {})).toBe(200)
  expect(await say("plain-1/answer", { choice: "approve" })).toBe(200)
  expect(machine.served).toHaveLength(3)
  app.close()
})

test("a relay that floods the machine with apps holds up nothing else here, and is left alone", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  const pinned = await machine.joined()
  const app = await TestApp.open(relay.site, pinned)
  const room = machine.file.read()!.machine
  const hello = () =>
    new Initiator("XK", {
      staticKeypair: newKeyPair(),
      remoteStaticPublicKey: pinned.key,
      prologue: sessionPrologue(room),
    }).hello()
  const hellos = Array.from({ length: 20 }, hello)
  // What the flood takes of this process, by its own processor time and by the handshakes it
  // answered: how late a timer runs would measure the host's other work too.
  const answered = () => relay.passed.filter((one) => one.from === "machine").length
  const before = answered()
  const spent = process.cpuUsage()
  let written = 0
  const watcher = watch(machine.dir, (_, name) => void (name === "status.json" && written++))
  let calls = 0
  const from = Date.now()
  while (Date.now() - from < 2500) {
    // Each comes, begins a handshake and goes, so that no limit on how many are open helps.
    for (let at = 0; at < 120; at++) {
      const call = relay.call(room, () => undefined)
      call.say(hellos[calls++ % 20]!)
      call.close()
    }
    await Bun.sleep(50)
  }
  const { user, system } = process.cpuUsage(spent)
  const share = (user + system) / 1000 / (Date.now() - from)
  watcher.close()
  expect(calls).toBeGreaterThan(600)
  // Sixteen at once and eight a second; the rest cost next to nothing.
  expect(answered() - before).toBeLessThan(60)
  expect(share).toBeLessThan(0.5)
  expect(written).toBeLessThan(12)
  // Not a socket is kept that brings this; it is dialled again later, by itself.
  await until(() => !machine.link.status().connected)
  expect(machine.link.status().sessions).toEqual([])
  await app.closed
}, 15_000)

test("an app let in after the site was down opens at once, not when the machine next looks", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  const letIn = async () => {
    const { code, ended } = machine.join()
    await pairWith(relay.site, await code)
    await ended
  }
  relay.down = true
  await letIn()
  // Turned away so often that it waits four seconds at least before the next try.
  await until(() => relay.tokens.length >= 5, 12_000)
  relay.down = false
  const from = Date.now()
  await letIn()
  await until(() => machine.link.status().connected, 10_000)
  expect(Date.now() - from).toBeLessThan(2500)
}, 25_000)
