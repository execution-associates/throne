// Letting somebody else in by invitation (src/managed/guests.ts): the machine's shell invites, whoever
// has the link proves it and shows a passkey, and waits with nothing open until the owner says yes.
import { afterEach, expect, spyOn, test } from "bun:test"
import { createHmac } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { fromBase64url, newKeyPair, toBase64url, toJson } from "@throne/link"
import { action, runAction } from "../../src/actions.ts"
import { atOwnTerminal } from "../../src/managed/at-terminal.ts"
import { runLinkCli } from "../../src/managed/cli.ts"
import { answer, invite, remove, wait } from "../../src/managed/guests.ts"
import { IdentityFile, newIdentity } from "../../src/managed/identity.ts"
import { asWorker, fromHand, fromProof, People } from "../../src/people.ts"
import { memoryStore } from "../../src/store.ts"
import { pairWith, type PinnedMachine, TestApp } from "./app.ts"
import { clean, cleanups, type Machine, machineAt, relayFor, until } from "./machine.ts"
import { TestPasskey } from "./passkey.ts"

afterEach(clean)

/** What `throne …` printed, and how it ended. */
const shell = async (machine: Machine, ...args: string[]) => {
  const said: string[] = []
  const out = spyOn(process.stdout, "write").mockImplementation((text) => {
    said.push(String(text))
    return true
  })
  const errors = spyOn(console, "error").mockImplementation((text) => void said.push(String(text)))
  try {
    return { code: await runLinkCli(args, machine.dir, () => true), said: said.join("") }
  } finally {
    out.mockRestore()
    errors.mockRestore()
  }
}

interface Link {
  m: string
  k: string
  s: string
}
test("somebody invited waits with nothing open until the owner says yes, and is gone when removed", async () => {
  const relay = relayFor()
  const machine = machineAt(relay)
  const own = await (async () => {
    const { code, ended } = machine.join()
    const pinned = await pairWith(relay.site, await code)
    await ended
    await until(() => machine.link.status().connected)
    return pinned
  })()

  // Off until the machine's own shell turns it on.
  expect((await shell(machine, "people", "invite", "Ann@example.test")).code).toBe(1)
  expect(machine.file.read()!.invitations).toBeUndefined()
  expect((await shell(machine, "people", "on")).code).toBe(0)
  const invited = await shell(machine, "people", "invite", "Ann@example.test")
  expect(invited.code).toBe(0)
  const link = JSON.parse(
    Buffer.from(/#join=([\w-]+)/.exec(invited.said)![1]!, "base64url").toString(),
  ) as Link

  const app = newKeyPair()
  const passkey = new TestPasskey()
  const pinned: PinnedMachine = { id: link.m, key: fromBase64url(link.k), app, name: "home" }
  const open = async (secret: string, keys = app) => {
    const said: Array<{ t: string; why?: unknown }> = []
    const done = Promise.withResolvers<void>()
    await TestApp.open(
      relay.site,
      { ...pinned, app: keys },
      {
        says: toJson({ t: "join" }),
        ready: (one) =>
          one.control({
            t: "join",
            mac: createHmac("sha256", fromBase64url(secret))
              .update(one.binding)
              .digest("base64url"),
          }),
        told: (message, one) => {
          said.push(message)
          if (message.t === "join-prove")
            one.control({
              t: "join-proof",
              passkey: passkey.passkey,
              proof: passkey.prove({ challenge: String(message.challenge), origin: relay.site }),
            })
          if (message.t === "waiting" || message.t === "ended") done.resolve()
        },
      },
    ).catch(() => done.resolve())
    await done.promise
    return said
  }

  expect((await open(toBase64url(new Uint8Array(32)))).at(-1)).toMatchObject({ t: "ended" })
  expect(machine.file.read()!.waiting).toBeUndefined()

  expect((await open(link.s)).at(-1)).toMatchObject({ t: "waiting" })
  const [waiting] = machine.file.read()!.waiting!
  expect(waiting!.name).toBe("Ann")
  expect(waiting!.email).toBe("ann@example.test")
  expect(waiting!.words).toHaveLength(6)
  // Nothing is open to her, the invitation is spent, and she is nobody yet.
  expect(machine.file.read()!.people ?? []).toEqual([])
  expect(machine.file.read()!.invitations).toBeUndefined()
  await expect(TestApp.open(relay.site, pinned)).rejects.toThrow("revoked")
  expect((await open(link.s, newKeyPair())).some((one) => one.t === "join-prove")).toBe(false)
  expect((await shell(machine, "people")).said).toContain("waits for your yes")

  machine.file.change((now) => now && answer(now, waiting!.id, true))
  const hers = await TestApp.open(relay.site, pinned, {
    prove: (asked) => ({
      t: "proof",
      proof: passkey.prove({ challenge: asked.challenge, origin: relay.site }),
    }),
  })
  const ann = machine.file.read()!.people![0]!.id
  expect((await hers.request("GET", "/api/docs")).status).toBe(200)
  expect(machine.whom).toContain(`/api/docs ${ann}`)
  const before = hers.said.length
  hers.control({ t: "owner", action: "throne_updates", args: { action: "update" } })
  await until(() => hers.said.length > before)
  expect(hers.said.at(-1)!.t).toBe("owner-error")
  expect(machine.called).toEqual([])
  hers.control({ t: "owner", action: "invite_person", args: { email: "other@example.test" } })
  await until(() => hers.said.filter((one) => one.t === "owner-error").length === 2)
  expect(machine.file.read()!.invitations).toBeUndefined()
  hers.control({ t: "invite" })
  await until(() => hers.said.some((one) => one.t === "invite-over" && one.why === "owner"))
  await until(() => machine.letIn.at(-1)?.join() === ann)

  const socket = hers.open("/ws/term?t=t1")
  const stream = hers.open("/api/docs?never=stream")
  await until(() => stream.heard().includes("tick"))
  await until(() => machine.peers.length > 0)
  expect((await shell(machine, "people", "remove", "ann")).code).toBe(0)
  await Promise.all([socket.over, stream.over])
  await until(() => machine.stopped.includes("?never=stream"))
  expect(machine.peers.at(-1)?.closed).toBe(true)
  await until(() => hers.said.some((one) => one.t === "ended" && one.why === "revoked"))
  await expect(TestApp.open(relay.site, pinned)).rejects.toThrow()
  // The owner's is as it was.
  const owners = await TestApp.open(relay.site, own)
  expect((await owners.request("GET", "/api/docs")).status).toBe(200)
  owners.close()
})

test("names are theirs alone, four others at most, and nothing without the switch", () => {
  const off = newIdentity("http://127.0.0.1:1", "home")
  expect(() => invite(off, "Ann")).toThrow("Sharing is off")
  let identity = { ...off, sharing: true as const }
  for (const name of ["Ann", "Bo", "Cy", "Dee"])
    identity = invite(identity, name).identity as typeof identity
  for (const taken of ["ann", "Owner", "O wner"])
    expect(() => invite(identity, taken)).toThrow("taken")
  expect(() => invite(identity, "Eve")).toThrow("takes 4 others")
  identity = remove(identity, "bo") as typeof identity
  expect(invite(identity, "Eve").identity.invitations!.map((one) => one.name)).toEqual([
    "Ann",
    "Cy",
    "Dee",
    "Eve",
  ])
  // Run out after seven days, and then the place is free.
  expect(
    invite(identity, "Ann", Date.now() + 8 * 24 * 60 * 60_000).identity.invitations,
  ).toHaveLength(1)
  expect(() => answer(identity, "w_nobody", true)).toThrow("Nobody waits")
})

test("a bot or an agent told to invite is refused: who has access changes by the owner's own word", async () => {
  const dir = mkdtempSync(join(homedir(), "throne-link-test-"))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const file = new IdentityFile(join(dir, "managed"))
  file.change(() => ({ ...newIdentity("http://127.0.0.1:1", "home"), sharing: true }))
  const before = file.stamp()
  /** As a bot's shell runs a command: no terminal, and the marks of its session. */
  const bots = async (args: string[], env: Record<string, string>) => {
    const child = Bun.spawn(
      [process.execPath, join(import.meta.dir, "../../src/cli.ts"), ...args],
      {
        env: { PATH: process.env.PATH!, HOME: dir, THRONE_STATE_DIR: dir, ...env },
        stdin: new TextEncoder().encode("y\n"),
        stdout: "pipe",
        stderr: "pipe",
      },
    )
    return { code: await child.exited, said: await new Response(child.stderr).text() }
  }
  for (const env of [{ CLAUDECODE: "1", THRONE_SESSION: "1" }, {}] as Record<string, string>[])
    for (const args of [
      ["people", "invite", "Eve"],
      ["people", "access", "THRONE_ACCESS_TEAM"],
      ["people", "yes", "w_1"],
      ["people", "remove", "Ann"],
      ["enrol", "ignored"],
      ["leave"],
    ]) {
      const got = await bots(args, env)
      expect({ args, code: got.code }).toEqual({ args, code: 1 })
      expect(got.said).toContain("only the owner changes who has access")
    }
  expect(file.stamp()).toBe(before)

  // What makes a command the owner's: a terminal, no session's marks, and no agent above it.
  const own = { env: {}, tty: true, above: () => ["bash", "sshd"] }
  expect(atOwnTerminal(own)).toBe(true)
  expect(
    atOwnTerminal({ ...own, account: "agents", env: { USER: "throne", LOGNAME: "throne" } }),
  ).toBe(false)
  expect(atOwnTerminal({ ...own, tty: false })).toBe(false)
  expect(atOwnTerminal({ ...own, env: { CLAUDECODE: "1" } })).toBe(false)
  expect(atOwnTerminal({ ...own, above: () => ["bash", "claude"] })).toBe(false)
}, 60_000)

test("with others let in, no agent, bot or unproved page changes who has access", async () => {
  const db = await memoryStore()
  const people = await People.open(db)
  const invites = action({
    name: "invite_bot_person",
    description: "",
    method: "POST",
    path: "x",
    run: () => "invited",
  })
  // With the owner alone, as ever.
  expect(await asWorker(people.owner, () => runAction(invites, {}))).toBe("invited")
  await people.set([{ id: "a".repeat(20), name: "Ann" }])
  // A bot of the owner's, told by her; an agent of hers; a page at the machine's own listener.
  for (const run of [
    () => asWorker(people.owner, () => runAction(invites, {})),
    () => asWorker(people.all()[1]!, () => runAction(invites, {})),
    () => fromHand(people.owner, () => runAction(invites, {})),
  ])
    await expect(run()).rejects.toThrow("only its owner changes who has access")
  expect(await fromProof(people.owner, () => runAction(invites, {}))).toBe("invited")
  await people.set([])
})

test("more browsers need that person's own passkey or a fresh decision", () => {
  const start = { ...newIdentity("http://localhost:4321", "home"), sharing: true }
  const email = "ann@example.test"
  const first = invite(start, "Ann", Date.now(), email)
  const proof = { key: "first", passkey: new TestPasskey().passkey, words: ["one"] }
  const pending = wait(first.identity, first.id, proof)
  const active = answer(pending, pending.waiting![0]!.id, true)
  const person = active.people![0]!.id
  const more = invite(active, "Ann", Date.now(), email, person)
  const second = wait(more.identity, more.id, { ...proof, key: "second" })
  expect(second.devices.map((one) => one.person)).toEqual([person, person])
  const third = invite(second, "Ann", Date.now(), email, person)
  const waiting = wait(third.identity, third.id, {
    ...proof,
    key: "third",
    passkey: new TestPasskey().passkey,
  })
  expect(waiting.devices).toHaveLength(2)
  const id = waiting.waiting![0]!.id
  expect(() => answer(remove(waiting, "Ann"), id, true)).toThrow()
  expect(answer(waiting, id, true).people).toHaveLength(1)
  expect(() => answer(waiting, id, true, Date.now() + 8 * 86400000)).toThrow()
})
