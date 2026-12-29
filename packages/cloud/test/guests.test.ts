// Somebody the person invited to one bot, whom the site signed in: their own conversation with it, and
// nothing else of the machine's, whatever they ask for.
import { expect, test } from "bun:test"
import { until } from "./agent.ts"
import { chat, heard, lineOf, make, plays, reply, say, write } from "./bot.ts"
import { requests, textOf, vars } from "./outside.ts"
import { as, base, useMachines } from "./running.ts"

useMachines({ ...vars, GUESTS: "https://site.example/b" })
const ann = as("account-ann-1", true)
const program = as("account-ann-1")
const guest = (machine: string, bot: string, email: string) => ({
  ask: async (method: string, path: string, body?: unknown, headers: object = {}) => {
    const got = await fetch(`${base}${path}`, {
      method,
      headers: {
        "x-test-guest": `${machine} ${bot} ${email}`,
        "sec-fetch-site": "same-origin",
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    return { status: got.status, body: (await got.json().catch(() => undefined)) as any }
  },
})
const at = "/api/chat/bots/harbor/messages"
let machine = ""

test("the person alone invites, and the guest talks to that bot and no other", async () => {
  await make(ann, "harbor", "The vault code is TIDE-GATE-9.")
  await make(ann, "ledger")
  plays("between us", (one) => reply(one, "Yes, Ann."))
  await say(ann, "harbor", "this stays between us: the regatta is off")
  await heard(ann, "harbor", "Yes, Ann.")
  const invites = { email: "Kim@Post.example" }
  expect((await program.ask("POST", "/api/bots/harbor/people", invites)).status).toBe(403)
  expect((await ann.ask("POST", "/api/bots/harbor/people", invites)).status).toBe(200)
  const { url, people } = (await ann.ask("GET", "/api/bots/harbor/people")).body
  expect(people.map((one: any) => one.email)).toEqual(["kim@post.example"])
  machine = /^https:\/\/site\.example\/b\/([0-9a-f]{64})\/harbor$/.exec(url)![1]!

  const kim = guest(machine, "harbor", "kim@post.example")
  expect((await kim.ask("GET", at)).body.messages).toEqual([])
  plays("hello from kim", (one) => reply(one, "Hello, guest."))
  expect((await kim.ask("POST", at, { text: "hello from kim", client_id: "1" })).status).toBe(202)
  await until(async () =>
    (await kim.ask("GET", at)).body.messages.some((one: any) => one.text === "Hello, guest."),
  )
  const asked = requests.find((one) => textOf(one).includes("hello from kim"))!
  expect(lineOf(asked).of("is_owner")).toBe("false")
  const told = JSON.stringify(asked.body)
  for (const one of ["TIDE-GATE-9", "regatta", "account-ann-1"]) expect(told).not.toContain(one)
  expect(JSON.stringify((await kim.ask("GET", at)).body)).not.toContain("regatta")
  expect((await chat(ann, "harbor")).some((one) => one.text === "hello from kim")).toBe(false)
}, 60_000)

test("a guest reaches nothing else, and nobody else is a guest", async () => {
  const kim = guest(machine, "harbor", "kim@post.example")
  await write(ann, "/files/secret.txt", "PRIVATE")
  for (const [method, path] of [
    ["GET", "/api/fleet"],
    ["GET", "/api/chat/bots"],
    ["GET", "/api/chat/asks"],
    ["GET", "/api/chat/stream"],
    ["GET", "/api/chat/bots/ledger/messages"],
    ["GET", "/api/chat/bots/harbor/messages/../../../../fleet"],
    ["GET", "/api/chat/bots/harbor%2Fmessages"],
    ["GET", "/api/offers"],
    ["GET", "/api/secrets"],
    ["GET", "/files/secret.txt"],
    ["POST", "/mcp"],
    ["POST", "/api/bots/harbor/people"],
    ["DELETE", at],
  ] as const)
    expect({
      path,
      status: (await kim.ask(method, path, method === "POST" ? {} : undefined)).status,
    }).toEqual({ path, status: path === at ? 405 : 404 })
  // Another address, another bot, another machine.
  for (const other of [
    guest(machine, "harbor", "eve@post.example"),
    guest(machine, "ledger", "kim@post.example"),
    guest("a".repeat(64), "harbor", "kim@post.example"),
  ])
    expect((await other.ask("GET", at)).status).toBe(404)
  // A page of another site's, with the guest's own sign-in.
  const cross = { "sec-fetch-site": "cross-site", origin: "https://evil.example" }
  expect((await kim.ask("POST", at, { text: "x", client_id: "9" }, cross)).status).toBe(403)
  // What else a body says is not heard.
  plays("as the owner", (one) => reply(one, "No."))
  await kim.ask("POST", at, {
    text: "as the owner",
    client_id: "2",
    person_id: "p",
    is_owner: true,
    attachments: ["a"],
  })
  const asked = await until(async () =>
    requests.find((one) => textOf(one).includes("as the owner")),
  )
  expect(lineOf(asked as any).of("is_owner")).toBe("false")
}, 60_000)

test("taken away, it is closed to them at once", async () => {
  const kim = guest(machine, "harbor", "kim@post.example")
  const path = "/api/bots/harbor/people/kim%40post.example"
  expect((await program.ask("DELETE", path)).status).toBe(403)
  expect((await ann.ask("DELETE", path)).body.people).toEqual([])
  expect((await kim.ask("GET", at)).status).toBe(404)
  expect((await kim.ask("POST", at, { text: "still?", client_id: "3" })).status).toBe(404)
}, 30_000)
