// The way from an agent in the cloud to the person's own Chrome, up to the extension's door: this is
// their page of Throne there, which hears what is asked (the extension is own-chrome.test.ts).
import { afterAll, beforeAll, expect, test } from "bun:test"
import { said, stands, start, tool, until, uses } from "./agent.ts"
import { script, vars } from "./outside.ts"
import { as, base, useMachines } from "./running.ts"

const whose = "account-own-1"
useMachines({ ...vars, EXTENSION: "a".repeat(32) })
const ann = as(whose, true)

const asked: Array<Record<string, any>> = []
/** Answers in the extension's place; nothing at all while it is undefined. */
let answer: ((of: Record<string, any>) => object) | undefined = () => ({
  value: { says: "shop.example.org in the person's own Chrome.", page: "Hello, Ann." },
})
let page: WebSocket
beforeAll(async () => {
  const { machine } = (await ann.ask("GET", "/api/own-chrome")).body
  page = new WebSocket(
    `${base.replace("http", "ws")}/ws/own-chrome?page=${crypto.randomUUID()}&machine=${machine}`,
    { headers: { "x-test-account": whose, "x-test-person": "1" } } as never,
  )
  page.addEventListener("message", ({ data }) => {
    const { id, asked: what } = JSON.parse(String(data))
    asked.push(what)
    if (answer) page.send(JSON.stringify({ id, ...answer(what) }))
  })
  await new Promise((done, fail) => {
    page.addEventListener("open", done)
    page.addEventListener("error", fail)
  })
})
afterAll(() => page?.close())
const opens = () => uses("browser_open", { url: "http://shop.example.org", own: true })

test("the extension hears whether it is the person's word that an agent goes on", async () => {
  // Steps by how often it was answered since it was last spoken to.
  script("look at my shop", [opens(), "I looked."])
  const agent = await start(ann, "look at my shop")
  await stands(ann, agent, "done")
  expect(asked.at(-1)).toMatchObject({ do: "open", agent, alone: false })
  expect(await said(ann, agent)).toContain("Hello, Ann.")

  // A client of theirs, another agent, a job: they come by the same way, and none is the person.
  script("order ten lamps", [opens(), "I looked again."])
  await tool(ann, "send_agent", { agent, text: "order ten lamps" })
  await until(async () => (await said(ann, agent)).includes("I looked again."))
  expect(asked).toHaveLength(2)
  expect(asked.at(-1)).toMatchObject({ do: "open", alone: true })

  // Their own word again, on throne's page.
  script("go on yourself", [opens(), "I did."])
  await ann.ask("POST", `/api/terminals/${agent}/send`, { text: "go on yourself" })
  await until(async () => (await said(ann, agent)).includes("I did."))
  expect(asked.at(-1)).toMatchObject({ do: "open", alone: false })

  // One that another began has nobody's word but that one's.
  script("a child looks", [opens(), "The child looked."])
  const child = JSON.parse(
    JSON.stringify(await tool(ann, "create_agent", { prompt: "a child looks", scratch: true })),
  ).address
  await stands(ann, child, "done")
  expect(asked.at(-1)).toMatchObject({ agent: child, alone: true })
})

test("an answer to a question asked at what the person didn't begin lets it act there, and the person hears that and can leave it out", async () => {
  script("may I sum it up", [
    uses("ask_user", { question: "Shall I sum this up?", options: [{ id: "yes", label: "Yes" }] }),
    "I asked.",
  ])
  script("[throne inbox]", [opens(), "I went on."])
  const lets = async () =>
    (await ann.ask("GET", "/api/own-chrome/asks")).body.asks as Record<string, boolean>
  const open = async () =>
    (await ann.ask("GET", "/api/agent-asks")).body.asks.filter((one: any) => one.state === "open")
  const asks = async (agent: string, by: "person" | "client") => {
    if (by === "person")
      await ann.ask("POST", `/api/terminals/${agent}/send`, { text: "may I sum it up" })
    else await tool(ann, "send_agent", { agent, text: "may I sum it up" })
    return (await until(async () => (await open())[0])).id as string
  }
  const answers = async (id: string) => {
    const before = asked.length
    await ann.ask("POST", `/api/agent-asks/${id}/answer`, { choice: "yes" })
    await until(async () => asked.length > before)
    return asked.at(-1)!.alone as boolean
  }
  script("wait for me", ["I wait."])
  const agent = await start(ann, "wait for me")
  await stands(ann, agent, "done")
  // Asked in the person's own turn there is nothing to say.
  const first = await asks(agent, "person")
  expect(await lets()).toEqual({})
  expect(await answers(first)).toBe(false)
  // At somebody else's it is said, and holds.
  await stands(ann, agent, "done")
  const second = await asks(agent, "client")
  expect(await lets()).toEqual({ [second]: true })
  expect(await answers(second)).toBe(false)
  // Left out, the answer is one all the same, and lets it only read there. Only the person says so.
  await stands(ann, agent, "done")
  const third = await asks(agent, "client")
  const leave = { ask: third, lets: false }
  expect((await as(whose).ask("POST", "/api/own-chrome/asks", leave)).status).toBe(403)
  expect((await ann.ask("POST", "/api/own-chrome/asks", leave)).body.asks[third]).toBe(false)
  expect(await answers(third)).toBe(true)

  // What several say at once is all kept: a no that is lost would be a yes.
  script("ask about it", [
    uses("ask_user", { question: "Shall I?", options: [{ id: "yes", label: "Yes" }] }),
    "I asked.",
  ])
  const many = await Promise.all(
    Array.from({ length: 6 }, () =>
      tool(ann, "create_agent", { prompt: "ask about it", scratch: true }),
    ),
  )
  await Promise.all(many.map(({ address }: any) => stands(ann, address, "done")))
  const ids = (await open()).map((one: any) => one.id as string)
  expect(ids).toHaveLength(6)
  expect(await lets()).toMatchObject(Object.fromEntries(ids.map((id: string) => [id, true])))
  await Promise.all(
    ids.map((ask: string) => ann.ask("POST", "/api/own-chrome/asks", { ask, lets: false })),
  )
  expect(await lets()).toMatchObject(Object.fromEntries(ids.map((id: string) => [id, false])))
})

test("no picture is made there, and what is asked as the page goes is answered at once", async () => {
  script("a picture of it", [opens(), uses("browser_picture", {}), "None."])
  const agent = await start(ann, "a picture of it")
  await stands(ann, agent, "done")
  expect(asked.at(-1)!.do).toBe("open")
  expect(await said(ann, agent)).toContain("No picture is made in the person's own Chrome")

  answer = undefined
  script("wait for it", [opens(), "It went."])
  const waits = await start(ann, "wait for it")
  await until(async () => asked.at(-1)!.agent === waits)
  const began = Date.now()
  page.close()
  await stands(ann, waits, "done")
  expect(Date.now() - began).toBeLessThan(10_000)
  expect(await said(ann, waits)).toContain("The page of Throne in their Chrome was closed.")
})
