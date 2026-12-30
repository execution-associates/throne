import type { Terminal } from "@throne/protocol"
import { expect, test } from "vitest"
import { terminalOfBot } from "./fleet.ts"
import { terminalOn } from "./machineId.ts"
import { wordsFollow } from "./words.ts"

type Page = Parameters<typeof wordsFollow>[0]
const terminal = (
  address: string,
  name: string | null,
  bot?: string,
  createdMs = 1,
  more: Record<string, string> = {},
) =>
  ({
    address,
    name,
    title: "",
    live: true,
    createdMs,
    program: "claude",
    labels: {
      ...(bot === undefined
        ? { "throne.kind": "agent" }
        : { "throne.kind": "bot", "throne.bot": bot }),
      ...more,
    },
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

test("an address is used again, and the next agent's box has nothing of the one before", () => {
  const file = { key: "f1", name: "map.png", state: "landed" } as never
  const typed = (was: Page, id: string): Page => ({
    ...was,
    drafts: { [`chat:${id}`]: "to one" },
    chatFiles: { [id]: [file] },
  })
  const named = typed(wordsFollow(page([terminal("t7", "one")])), "one")
  const after = see(see(named, []), [terminal("t7", "two", undefined, 2)])
  expect([after.drafts["chat:two"], after.chatFiles.two]).toEqual([undefined, undefined])
  // Two without a name have the same id, too, with nobody there between them or not.
  const plain = typed(wordsFollow(page([terminal("t7", null)])), "t7")
  const next = see(plain, [terminal("t7", null, undefined, 2)])
  expect([next.drafts["chat:t7"], next.chatFiles.t7]).toEqual([undefined, undefined])
  // A bot whose address is an agent's by now has its words again as it starts.
  const bot = typed(wordsFollow(page([terminal("t3", null, "harbor")])), "t3")
  const taken = see(bot, [terminal("t3", null, undefined, 2)])
  expect(taken.drafts["chat:t3"]).toBeUndefined()
  const back = see(taken, [
    terminal("t3", null, undefined, 2),
    terminal("t8", null, "harbor", 3),
  ])
  expect([back.drafts["chat:t3"], back.drafts["chat:t8"]]).toEqual([undefined, "to one"])
  expect(back.chatFiles.t8).toEqual([file])
})

test("an agent that is restarted takes its words along", () => {
  const typed = {
    ...wordsFollow(page([terminal("t7", null, undefined, 5)])),
    drafts: { "chat:t7": "go on" },
  }
  // As throne labels it (`ownerIdentity`): by the first terminal it had.
  const first = { "throne.shareOwner": JSON.stringify(["t7", 5]) }
  const again = see(typed, [terminal("t9", null, undefined, 6, first)])
  expect(again.drafts).toEqual({ "chat:t9": "go on" })
  expect(see(again, [terminal("t11", null, undefined, 7, first)]).drafts).toEqual({
    "chat:t11": "go on",
  })
})

test("around a bot's restart the words are in the box that shows, the newest one's", () => {
  const [old, fresh] = [terminal("t3", null, "harbor", 1), terminal("t5", null, "harbor", 2)]
  for (const both of [
    [old, fresh],
    [fresh, old],
  ]) {
    const typed = { ...wordsFollow(page([old])), drafts: { "chat:t3": "how is" } }
    const shown = terminalOfBot(both, "harbor")!.address
    expect(shown).toBe("t5")
    expect(see(typed, both).drafts).toEqual({ [`chat:${shown}`]: "how is" })
  }
})
