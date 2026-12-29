// What the tests of the cloud's bots do in many words: make one, write to it, and have its model answer.
import { expect } from "bun:test"
import { fleet, tool, until, type Who } from "./agent.ts"
import { type ModelRequest, script, type Step } from "./outside.ts"

export const write = async (who: Who, path: string, text: string) => {
  const had = await tool(who, "read_file", { path })
  await tool(who, "write_file", { path, text, base: had.version ?? had.base ?? "" })
}
export const make = async (who: Who, name: string, instructions = "") => {
  await tool(who, "create_bot", { name })
  if (instructions) await write(who, `/files/bots/${name}/CLAUDE.md`, instructions)
  return until(async () => (await fleet(who)).find((one) => one.labels["throne.bot"] === name))
}
/** The last line that throne put in, and what its first bracket says. */
export const lineOf = (asked: ModelRequest) => {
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
export const reply = (asked: ModelRequest, text: string, more: object = {}): Step => ({
  use: [["reply", { reply_token: lineOf(asked).of("reply_token"), text, ...more }]],
})
/** What the model does turn by turn once something with `word` in it came in. */
export const plays = (word: string, ...steps: Array<(asked: ModelRequest) => Step>) =>
  script(word, (asked) => {
    const { messages } = asked.body
    const last = messages.findLastIndex(
      (one) => one.role === "user" && one.content.some(({ type }) => type === "text"),
    )
    const at = messages.slice(last).filter((one) => one.role === "assistant").length
    return (steps[at] ?? (() => ""))(asked)
  })
export const say = async (who: Who, bot: string, text: string) => {
  const got = await who.ask("POST", `/api/chat/bots/${bot}/messages`, {
    text,
    client_id: crypto.randomUUID(),
  })
  expect(got).toMatchObject({ status: 202 })
}
export const chat = async (who: Who, bot: string): Promise<any[]> =>
  (await who.ask("GET", `/api/chat/bots/${bot}/messages`)).body.messages
export const heard = (who: Who, bot: string, words: string) =>
  until(async () => (await chat(who, bot)).find((one) => one.role === "bot" && one.text === words))
