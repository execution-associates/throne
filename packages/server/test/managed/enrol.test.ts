import { afterEach, expect, spyOn, test } from "bun:test"
import { randomBytes } from "node:crypto"
import { chmodSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { codeParts, newKeyPair, toBase64url } from "@throne/link"
import { runLinkCli } from "../../src/managed/cli.ts"
import { enrol, readSetup } from "../../src/managed/enrol.ts"
import { keysOf } from "../../src/managed/identity.ts"
import { pairWith, TestApp } from "./app.ts"
import { clean, machineAt, relayFor, until } from "./machine.ts"
import { TestPasskey } from "./passkey.ts"

afterEach(clean)

function invitation() {
  const relay = relayFor()
  const machine = machineAt(relay)
  const app = newKeyPair()
  const owner = new TestPasskey()
  const setup = {
    site: relay.site,
    passkeyOrigin: "https://login.example.org",
    browserKey: toBase64url(app.public),
    secret: toBase64url(randomBytes(32)),
    expiresAt: Date.now() + 15_000,
    passkeys: [new TestPasskey().passkey, owner.passkey],
  }
  const room = `pair:${codeParts(setup.secret).room}`
  const waiting = () => until(() => relay.rooms().includes(room))
  const browser = (challenge: string) => ({
    passkey: owner.passkey,
    proof: owner.prove({ challenge, origin: setup.site, rpId: "login.example.org" }),
  })
  return { relay, machine, setup, app, waiting, browser, room }
}

test("setup needs the ordering browser and an account passkey after reconnecting", async () => {
  const { relay, machine, setup, app, waiting, browser, room } = invitation()
  const finished = enrol(machine.file, setup)
  await waiting()
  relay.cut()
  const reconnect = async () => {
    await until(() => !relay.rooms().includes(room))
    expect(machine.file.read()).toBeUndefined()
    await waiting()
  }
  await reconnect()
  const connect = (options: Parameters<typeof pairWith>[2]) =>
    pairWith(setup.site, setup.secret, { enrol: true, app, browser, ...options })
  // A relay can replace a handshake frame, but cannot authenticate the result.
  relay.tamper = (payload, from) => (from === "machine" ? new Uint8Array(payload.length) : payload)
  await expect(connect({})).rejects.toThrow()
  relay.tamper = (payload) => payload
  expect(machine.file.read()).toBeUndefined()
  await expect(connect({ app: newKeyPair() })).rejects.toThrow("refused")
  await reconnect()
  const stranger = new TestPasskey()
  await expect(
    connect({
      browser: (challenge) => ({
        passkey: stranger.passkey,
        proof: stranger.prove({ challenge, origin: setup.site, rpId: "login.example.org" }),
      }),
    }),
  ).rejects.toThrow("refused")
  await reconnect()
  await expect(connect({ browser: () => browser("another handshake") })).rejects.toThrow("refused")
  await reconnect()
  const pinned = await connect({})
  await finished
  const kept = machine.file.read()!
  expect(kept.setUpBy).toBe("us")
  expect(kept.devices).toHaveLength(1)
  expect(kept.devices[0]?.passkey).toEqual(setup.passkeys[1])
  expect(kept.devices[0]?.key).toBe(setup.browserKey)
  expect(kept.passkeys).toBe(setup.passkeyOrigin)
  expect(keysOf(kept).public).toEqual(pinned.key)
  expect(JSON.stringify(kept)).not.toContain(setup.secret)
  await until(() => machine.link.status().connected)
  const opened = await TestApp.open(setup.site, pinned, {
    prove: () => ({ t: "resume", ticket: pinned.ticket! }),
  })
  opened.close()
  const output: string[] = []
  const write = spyOn(process.stdout, "write").mockImplementation((text) => {
    output.push(String(text))
    return true
  })
  try {
    expect(await runLinkCli(["devices"], machine.dir)).toBe(0)
  } finally {
    write.mockRestore()
  }
  expect(output.join("")).toContain("Throne set up this machine.")
  await expect(enrol(machine.file, setup)).rejects.toThrow("already")
  machine.file.change(
    (now) => now && { ...now, sharing: true, people: [{ id: "a".repeat(20), name: "Ann" }] },
  )
  const shared = machine.file.read()!
  expect(shared).toMatchObject({
    machine: kept.machine,
    setUpBy: "us",
    devices: [{ id: kept.devices[0]!.id, key: setup.browserKey, passkey: setup.passkeys[1] }],
    sharing: true,
    people: [{ name: "Ann" }],
  })
  const errors: string[] = []
  const printing = spyOn(console, "error").mockImplementation(
    (text) => void errors.push(String(text)),
  )
  try {
    expect(await runLinkCli(["enrol", "never-read"], machine.dir, () => false)).toBe(1)
    expect(errors.join("")).toContain("only the owner changes who has access")
  } finally {
    printing.mockRestore()
  }
  await expect(enrol(machine.file, setup)).rejects.toThrow("already")
  expect(machine.file.read()).toEqual(shared)
  machine.file.change(() => undefined)
  await expect(enrol(machine.file, setup)).rejects.toThrow("already")
}, 20_000)

test("a shell join that wins the race cannot be overwritten by enrolment", async () => {
  const { machine, setup, app, waiting, browser } = invitation()
  const finished = enrol(machine.file, setup)
  await waiting()
  const joined = await machine.joined()
  const [server, peer] = await Promise.allSettled([
    finished,
    pairWith(setup.site, setup.secret, { enrol: true, app, browser }),
  ])
  expect(server.status).toBe("rejected")
  if (server.status === "rejected") expect(server.reason.message).toContain("no longer")
  expect(peer.status).toBe("rejected")
  expect(machine.file.read()?.machine).toBe(joined.id)
  await expect(enrol(machine.file, setup)).rejects.toThrow("already")
})

test("setup needs private input, HTTPS origins, valid keys and a live invitation", async () => {
  const { machine, setup } = invitation()
  const path = join(machine.dir, "input")
  const valid = { ...setup, site: "https://example.org" }
  const input = (changes: object) => {
    writeFileSync(path, JSON.stringify({ ...valid, ...changes }), { mode: 0o600 })
    return readSetup(path)
  }
  expect(input({})).toEqual(valid)
  for (const invalid of [
    { site: setup.site },
    { passkeyOrigin: "https://example.org/path" },
    { secret: setup.secret + "=" },
    { browserKey: "short" },
    { passkeys: [] },
    { passkeys: [{ id: "YQ", publicKey: "oQEC" }] },
    { expiresAt: Date.now() + 2 * 86_400_000 },
  ])
    expect(() => input(invalid)).toThrow()
  chmodSync(path, 0o644)
  expect(() => input({})).toThrow()
  chmodSync(path, 0o600)
  const expired = input({ expiresAt: Date.now() - 1 })
  await expect(enrol(machine.file, expired)).rejects.toThrow("expired")
  if (process.getuid?.() === 0) return
  const entry = join(import.meta.dir, "../../src/cli.ts")
  const cli = Bun.spawn([process.execPath, entry, "enrol", path], {
    env: { ...process.env, THRONE_STATE_DIR: machine.dir, HOME: machine.dir },
    stderr: "pipe",
  })
  const error = await new Response(cli.stderr).text()
  expect(await cli.exited).toBe(1)
  expect(error).toContain("expired")
  expect(error).not.toContain(setup.secret)
})
