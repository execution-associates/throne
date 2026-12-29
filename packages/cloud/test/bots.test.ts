// Bots on the cloud machine and their chat: made, written to, answering, remembering, stopped and gone,
// by the same HTTP and MCP as on any throne, on Cloudflare's own runtime.
import { expect, test } from "bun:test"
import { fleet, lines, stands, tool, until, type Who } from "./agent.ts"
import { type ModelRequest, requests, script, type Step, textOf, vars } from "./outside.ts"
import { as, cut, onDisk, printed, start, useMachines } from "./running.ts"

useMachines(vars)
const ann = as("account-ann-1", true)
const bo = as("account-bo-22", true)

const write = async (who: Who, path: string, text: string) => {
  const had = await tool(who, "read_file", { path })
  await tool(who, "write_file", { path, text, base: had.version ?? had.base ?? "" })
}
const make = async (who: Who, name: string, instructions = "") => {
  await tool(who, "create_bot", { name })
  if (instructions) await write(who, `/files/bots/${name}/CLAUDE.md`, instructions)
  return until(async () => (await fleet(who)).find((one) => one.labels["throne.bot"] === name))
}
/** The last line that throne put in, and what its first bracket says. */
const lineOf = (asked: ModelRequest) => {
  const words = asked.body.messages
    .filter((one) => one.role === "user")
    .flatMap((one) => one.content)
    .filter((one) => one.type === "text")
    .map((one) => String(one.text))
    .findLast((one) => one.startsWith("["))!
  const of = (name: string) =>
    new RegExp(`${name}=(?:"([^"]*)"|([^ \\]]+))`)
      .exec(words.split("]")[0]!)
      ?.slice(1)
      .find(Boolean)
  return { words, of }
}
const reply = (asked: ModelRequest, text: string, more: object = {}): Step => ({
  use: [["reply", { reply_token: lineOf(asked).of("reply_token"), text, ...more }]],
})
/** What the model does turn by turn once something with `word` in it came in. */
const plays = (word: string, ...steps: Array<(asked: ModelRequest) => Step>) =>
  script(word, (asked) => {
    const { messages } = asked.body
    const last = messages.findLastIndex(
      (one) => one.role === "user" && one.content.some(({ type }) => type === "text"),
    )
    const at = messages.slice(last).filter((one) => one.role === "assistant").length
    return (steps[at] ?? (() => ""))(asked)
  })
const say = async (who: Who, bot: string, text: string) => {
  const got = await who.ask("POST", `/api/chat/bots/${bot}/messages`, {
    text,
    client_id: crypto.randomUUID(),
  })
  expect(got).toMatchObject({ status: 202 })
}
const chat = async (who: Who, bot: string): Promise<any[]> =>
  (await who.ask("GET", `/api/chat/bots/${bot}/messages`)).body.messages
const heard = (who: Who, bot: string, words: string) =>
  until(async () => (await chat(who, bot)).find((one) => one.role === "bot" && one.text === words))

test("a bot is made, is written to, answers in its chat, and has what its folder tells it", async () => {
  plays("low tide", (asked) => reply(asked, "At 06:40."))
  const bot = await make(ann, "harbor", "You keep the tides.")
  expect(bot).toMatchObject({ live: true, cwd: "/files/bots/harbor", status: { state: "idle" } })
  await say(ann, "harbor", "When is low tide?")
  await heard(ann, "harbor", "At 06:40.")
  const asked = requests.find((one) => textOf(one).includes("When is low tide"))!
  const system = JSON.stringify(asked.body.system)
  expect(system).toContain("You keep the tides.")
  expect(lineOf(asked).words).toMatch(/^\[chat "[^"]+" \S+ reply_token=\S+ is_owner=true /)
  expect(asked.body.tools.map((one) => one.name)).toContain("reply")
  expect((await ann.ask("GET", "/api/chat/bots")).body.bots).toMatchObject([
    { name: "harbor", is_owner: true, connected: true },
  ])
  const { bots } = JSON.parse((await ann.tool("list_bots")).text)
  expect(bots).toMatchObject([{ name: "harbor", terminal: bot.address, held: false }])
  // Another account has none of it.
  expect((await bo.ask("GET", "/api/chat/bots")).body.bots).toEqual([])
  expect((await bo.ask("GET", "/api/chat/bots/harbor/messages")).status).toBe(404)
}, 60_000)
void [lines, stands, cut, onDisk, printed, start]
