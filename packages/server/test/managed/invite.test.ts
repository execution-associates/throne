// Letting somebody else in by invitation (src/managed/guests.ts): the machine's shell invites, whoever
// has the link proves it and shows a passkey, and waits with nothing open until the owner says yes.
import { afterEach, expect, spyOn, test } from "bun:test"
import { createHmac } from "node:crypto"
import { fromBase64url, newKeyPair, sixWords, toBase64url, toJson } from "@throne/link"
import { runLinkCli } from "../../src/managed/cli.ts"
import { answer, invite, remove } from "../../src/managed/guests.ts"
import { newIdentity } from "../../src/managed/identity.ts"
import { pairWith, type PinnedMachine, TestApp } from "./app.ts"
import { clean, type Machine, machineAt, relayFor, until } from "./machine.ts"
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
    return { code: await runLinkCli(args, machine.dir), said: said.join("") }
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
  expect((await shell(machine, "people", "invite", "Ann")).code).toBe(1)
  expect(machine.file.read()!.invitations).toBeUndefined()
  expect((await shell(machine, "people", "on")).code).toBe(0)
  const invited = await shell(machine, "people", "invite", "Ann")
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
  await until(() => machine.letIn.at(-1)?.join() === ann)

  expect((await shell(machine, "people", "remove", "ann")).code).toBe(0)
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
