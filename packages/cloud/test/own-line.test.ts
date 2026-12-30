// The way from an agent in the cloud to the person's own Chrome, up to the extension's door: this is
// their page of Throne there, which hears what is asked (the extension is own-chrome.test.ts).
import { afterAll, beforeAll, expect, test } from "bun:test"
import { fleet, said, stands, start, tool, until, uses } from "./agent.ts"
import { declines } from "../src/browser/own-asks.ts"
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
/** Which page each thing was asked of. */
const askedOf: WebSocket[] = []
const opensPage = async (): Promise<WebSocket> => {
  const { machine } = (await ann.ask("GET", "/api/own-chrome")).body
  const page = new WebSocket(
    `${base.replace("http", "ws")}/ws/own-chrome?page=${crypto.randomUUID()}&machine=${machine}`,
    { headers: { "x-test-account": whose, "x-test-person": "1" } } as never,
  )
  page.addEventListener("message", ({ data }) => {
    const { id, asked: what } = JSON.parse(String(data))
    asked.push(what)
    askedOf.push(page)
    lastId = id
    if (answer) page.send(JSON.stringify({ id, ...answer(what) }))
  })
  await new Promise((done, fail) => {
    page.addEventListener("open", done)
    page.addEventListener("error", fail)
  })
  return page
}
let lastId = ""
beforeAll(async () => {
  page = await opensPage()
})
afterAll(() => page?.close())
/** Whether throne's page shows its line for that agent: that others have said something to it. */
const others = async (agent: string) =>
  (await fleet(ann)).find((one) => one.address === agent)?.labels["throne.browser.others"] === "1"
const lets = "?own_chrome=1"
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

  // Their own word again. What the other said still stands there, so theirs is not enough by itself,
  // as where it comes from what doesn't show that: throne's page does, with a tick.
  expect(await others(agent)).toBe(true)
  script("go on yourself", [opens(), "I did."])
  await ann.ask("POST", `/api/terminals/${agent}/send`, { text: "go on yourself" })
  await until(async () => (await said(ann, agent)).includes("I did."))
  expect(asked.at(-1)).toMatchObject({ do: "open", alone: true })
  expect(await others(agent)).toBe(true)
  script("go on with it", [opens(), "I went."])
  // A client that says the same is no page of theirs.
  await as(whose).ask("POST", `/api/terminals/${agent}/send${lets}`, { text: "go on with it" })
  await until(async () => (await said(ann, agent)).includes("I went."))
  expect(asked.at(-1)).toMatchObject({ do: "open", alone: true })
  script("on, with the tick", [opens(), "There I went."])
  await ann.ask("POST", `/api/terminals/${agent}/send${lets}`, { text: "on, with the tick" })
  await until(async () => (await said(ann, agent)).includes("There I went."))
  expect(asked.at(-1)).toMatchObject({ do: "open", alone: false })
  // Nobody else has come since: no line, and no tick is needed.
  expect(await others(agent)).toBe(false)
  script("and once more", [opens(), "Once more."])
  await ann.ask("POST", `/api/terminals/${agent}/send`, { text: "and once more" })
  await until(async () => (await said(ann, agent)).includes("Once more."))
  expect(asked.at(-1)).toMatchObject({ do: "open", alone: false })

  // One that another began has nobody's word but that one's.
  script("a child looks", [opens(), "The child looked."])
  const child = JSON.parse(
    JSON.stringify(await tool(ann, "create_agent", { prompt: "a child looks", scratch: true })),
  ).address
  await stands(ann, child, "done")
  expect(asked.at(-1)).toMatchObject({ agent: child, alone: true })
})

test("an answer lets it act there only by an option that doesn't decline, with the tick on where others spoke", async () => {
  const options = [
    { id: "yes", label: "Yes" },
    { id: "b", label: "Sum up nothing", declines: true },
    { id: "c", label: "I'd rather not" },
    { id: "d", label: "Do it the slow way", declines: true },
  ]
  script("may I sum it up", [uses("ask_user", { question: "Shall I?", options }), "I asked."])
  script("[throne inbox]", [opens(), "I went on."])
  script("wait for me", ["I wait."])
  const open = async () =>
    (await ann.ask("GET", "/api/agent-asks")).body.asks.filter((one: any) => one.state === "open")
  /** One asks, at the person's word or at another's, and is answered: whether it then goes by itself. */
  const alone = async (by: "person" | "client", answer: object, mark = ""): Promise<boolean> => {
    const agent = await start(ann, "wait for me")
    await stands(ann, agent, "done")
    if (by === "person")
      await ann.ask("POST", `/api/terminals/${agent}/send`, { text: "may I sum it up" })
    else await tool(ann, "send_agent", { agent, text: "may I sum it up" })
    const { id } = await until(async () => (await open())[0])
    await stands(ann, agent, "done")
    expect(await others(agent)).toBe(by === "client")
    const before = asked.length
    // Nobody but the person answers it, so a client can't let it either.
    const path = `/api/agent-asks/${id}/answer`
    expect((await as(whose).ask("POST", path + lets, { choice: "yes" })).status).toBe(403)
    expect((await ann.ask("POST", path + mark, answer)).status).toBe(200)
    await until(async () => asked.length > before)
    await stands(ann, agent, "done")
    return asked.at(-1)!.alone
  }
  // In the person's own turn a yes is one, and what turns it down is none, whatever goes with it.
  expect(await alone("person", { choice: "yes" })).toBe(false)
  for (const answer of [{ choice: "b" }, { choice: "c" }, { choice: "d" }, { other: "Yes" }])
    expect([answer, await alone("person", answer, lets)]).toEqual([answer, true])
  // At somebody else's, only with the tick: what doesn't say anything of it says no.
  expect(await alone("client", { choice: "yes" })).toBe(true)
  expect(await alone("client", { choice: "yes" }, lets)).toBe(false)
  for (const answer of [{ choice: "b" }, { choice: "c" }, { choice: "d" }, { other: "Yes" }])
    expect([answer, await alone("client", answer, lets)]).toEqual([answer, true])
  // And one that is dismissed opens nothing to what the person says next without it.
  const agent = await start(ann, "wait for me")
  await stands(ann, agent, "done")
  await tool(ann, "send_agent", { agent, text: "may I sum it up" })
  const { id } = await until(async () => (await open())[0])
  const before = asked.length
  expect((await ann.ask("POST", `/api/agent-asks/${id}/drop${lets}`)).status).toBe(200)
  script("then without it", [opens(), "I looked."])
  await ann.ask("POST", `/api/terminals/${agent}/send`, { text: "then without it" })
  await until(async () => asked.length > before)
  expect(asked.at(-1)).toMatchObject({ agent, alone: true })
  expect(await others(agent)).toBe(true)
}, 120_000)

test("what turns something down is known by its words too", () => {
  for (const one of [
    "No",
    "Cancel",
    "Don’t",
    "Not now",
    "I'd rather not",
    "Please don't",
    "Nein, danke",
    "Annuler",
    "Ahora no",
    "Não",
    "Отмена",
    "キャンセル",
    "取消",
    "Order nothing",
  ])
    expect([one, declines(one)]).toEqual([one, true])
  for (const one of [
    "Yes",
    "Order it",
    "Yes, but not today's",
    "Now",
    "Notify them",
    "Oui",
    "Sí",
    "The first",
  ])
    expect([one, declines(one)]).toEqual([one, false])
})

test("a press goes to the Chrome where its number was read, or nowhere", async () => {
  const other = await opensPage()
  script("read it here", [
    uses("browser_open", { url: "http://shop.example.org", own: true }),
    "I read.",
  ])
  const agent = await start(ann, "read it here")
  await stands(ann, agent, "done")
  // The one that opened last is asked.
  expect(askedOf.at(-1)).toBe(other)
  // Then the first one is loaded again, and is the last.
  page.close()
  page = await opensPage()
  script("press it", [uses("browser_press", { ref: 1 }), "I pressed."])
  await ann.ask("POST", `/api/terminals/${agent}/send`, { text: "press it" })
  await until(async () => (await said(ann, agent)).includes("I pressed."))
  expect(asked.at(-1)!.do).toBe("press")
  expect(askedOf.at(-1)).toBe(other)
  const before = asked.length
  other.close()
  await Bun.sleep(300)
  script("once again, press", [uses("browser_press", { ref: 1 }), "I tried."])
  await ann.ask("POST", `/api/terminals/${agent}/send`, { text: "once again, press" })
  await until(async () => (await said(ann, agent)).includes("I tried."))
  expect(asked).toHaveLength(before)
  expect(await said(ann, agent)).toContain("Read it again with browser_read")
}, 60_000)

test("what is no longer waited for is known as that", async () => {
  const waits = async (id: string) =>
    (await ann.ask("GET", `/api/own-chrome/waits/${id}`)).body.waits as boolean
  const before = answer
  answer = undefined
  script("take your time", [opens(), "At last."])
  const agent = await start(ann, "take your time")
  await until(async () => asked.at(-1)!.agent === agent)
  expect(await waits(lastId)).toBe(true)
  page.send(JSON.stringify({ id: lastId, value: { says: "x", page: "y" } }))
  await stands(ann, agent, "done")
  expect(await waits(lastId)).toBe(false)
  answer = before
}, 60_000)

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
