import type { Terminal } from "@throne/protocol"
import { expect, test } from "vitest"
import { terminalOn } from "./machineId.ts"
import { wordsFollow } from "./words.ts"

type Page = Parameters<typeof wordsFollow>[0]
const terminal = (address: string, name: string | null, bot?: string, live = true) =>
  ({
    address,
    name,
    title: "",
    live,
    program: "claude",
    labels:
      bot === undefined ? { "throne.kind": "agent" } : { "throne.kind": "bot", "throne.bot": bot },
  }) as unknown as Terminal
const page = (terminals: ReadonlyArray<Terminal>, more: Partial<Page> = {}): Page => ({
  world: { terminals } as Page["world"],
  drafts: {},
  draftMentions: {},
  draftFiles: {},
  chatFiles: {},
  wordsOf: {},
  ...more,
})
const see = (was: Page, terminals: ReadonlyArray<Terminal>) =>
  wordsFollow({ ...was, world: { ...was.world, terminals } })

test("what is typed for a bot goes along as it starts again, also after a while without it", () => {
  const first = wordsFollow(page([terminal("t3", null, "harbor"), terminal("t4", null, "reef")]))
  const typed = { ...first, drafts: { "chat:t3": "how is", "chat:t4": "a reef's", "ask:t3": "x" } }
  const gone = see(typed, [terminal("t4", null, "reef")])
  expect(gone.drafts).toEqual(typed.drafts)
  const back = see(gone, [terminal("t9", null, "harbor"), terminal("t4", null, "reef")])
  expect(back.drafts).toEqual({ "chat:t9": "how is", "chat:t4": "a reef's", "ask:t3": "x" })
  // A message that couldn't be sent comes back under the old one.
  const late = see({ ...back, drafts: { ...back.drafts, "chat:t3": "sent" } }, back.world.terminals)
  expect(late.drafts["chat:t9"]).toBe("sent\n\nhow is")
  expect(see(late, late.world.terminals)).toEqual(late)
})

test("and for an agent that gets its name, but to nobody else's box", () => {
  const typed = {
    ...wordsFollow(page([terminal("mini/t1", null), terminal("t2", null)])),
    drafts: { "chat:mini~t1": "to one", "chat:t2": "to two" },
  }
  const named = see(typed, [terminal("mini/t1", "one")])
  expect(named.drafts).toEqual({ "chat:one": "to one", "chat:t2": "to two" })
})

test("another machine's comes along as that machine comes to the front, and never to its namesake", () => {
  const machine = "m_abcdefgh1"
  const theirs = terminal("t1", "one")
  const before = wordsFollow(page([terminal("t1", "mine"), terminalOn(machine, theirs)]))
  const typed = {
    ...before,
    drafts: { [`chat:${machine}!t1`]: "to theirs", "chat:mine": "to mine" },
  }
  expect(wordsFollow(typed).drafts).toEqual(typed.drafts)
  // As the page takes them over (known.ts): that machine's lose its name, and the one before gets its own.
  const front = page([theirs], {
    drafts: { "chat:t1": "to theirs", "chat:m_other0001!mine": "to mine" },
  })
  expect(wordsFollow(front).drafts).toEqual({
    "chat:one": "to theirs",
    "chat:m_other0001!mine": "to mine",
  })
})
