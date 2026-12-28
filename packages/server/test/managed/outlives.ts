// Run by browser.test.ts as a program of its own, as throne is: a failure that nobody hears ends it
// before it prints its last line. Everything here goes through the real link.
import { newKeyPair, toBase64url } from "@throne/link"
import { rmSync, writeFileSync } from "node:fs"
import { TestApp } from "./app.ts"
import { clean, machineAt, relayFor } from "./machine.ts"

const relay = relayFor()
const machine = machineAt(relay)
const app = await machine.joined()
const key = newKeyPair()
machine.file.change((now) => ({
  ...now!,
  devices: [
    ...now!.devices,
    {
      id: "d_assistant",
      name: "Claude",
      key: toBase64url(key.public),
      addedAt: 0,
      kind: "assistant",
      level: "act",
    },
  ],
}))
const as = { ...app, app: key }
const ended = (work: Promise<{ status: number }>) =>
  work.then(
    ({ status }) => status,
    () => "ended",
  )
const said: Record<string, unknown> = {}

// What an assistant's site can send.
const site = await TestApp.open(relay.site, as)
for (const junk of [null, 7, "call", [], [null], {}, { name: null }, { name: { toString: 1 } }])
  said[`call ${JSON.stringify(junk)}`] = await ended(site.request("POST", "/call", junk))
const answer = (ask_id: unknown) =>
  site.request("POST", "/call", { name: "inbox_answer", arguments: { ask_id, choice: "approve" } })
said["an ask that breaks"] = await ended(answer("breaks"))
machine.fail(true)
said["no tools"] = await ended(site.request("GET", "/tools"))
machine.fail(false)
said["tools after all that"] = await ended(site.request("GET", "/tools"))

// What an app can: headers no request can be made with.
const page = await TestApp.open(relay.site, app)
const bad = { "content-type": "a\nb", accept: "a\nb" }
page.control({
  t: "request",
  id: 999,
  method: "GET",
  path: "/api/plan/tasks",
  headers: bad,
} as never)
said["a request after it"] = await ended(page.request("GET", "/api/plan/tasks"))
for (const path of [{ toString: 1, valueOf: 1 }, null, 7]) {
  const one = await TestApp.open(relay.site, app)
  one.control({ t: "request", id: 1, method: "GET", path } as never)
  one.control({ t: "let-in", proof: null } as never)
  one.control({ t: "times-proof", proof: null } as never)
  one.close()
}

// A machine whose file cannot be written while somebody speaks to it.
const last = await TestApp.open(relay.site, app)
rmSync(machine.dir, { recursive: true, force: true })
writeFileSync(machine.dir, "")
last.control({ t: "times", idle: 60_000, longest: 60_000 } as never)
await Bun.sleep(300)

console.log(JSON.stringify(said))
clean()
console.log("alive")
process.exit(0)
