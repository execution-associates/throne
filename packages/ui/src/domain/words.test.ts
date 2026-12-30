import type { Terminal } from "@throne/protocol"
import { expect, test } from "vitest"
import { terminalOfBot } from "./fleet.ts"
import { keyOff, keyOn, terminalOn } from "./machineId.ts"
import { backTo, wordsFollow } from "./words.ts"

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
  chatSending: {},
  picks: {},
  answersOf: {},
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
  const back = see(taken, [terminal("t3", null, undefined, 2), terminal("t8", null, "harbor", 3)])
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

test("what waits aside for a bot is that machine's, as another one comes to the front", () => {
  const file = { key: "f1", name: "map.png", state: "landed" } as never
  const typed: Page = {
    ...wordsFollow(page([terminal("t3", null, "harbor")])),
    chatFiles: { t3: [file] },
  }
  const taken = see(typed, [terminal("t3", null, undefined, 2)])
  // As the page keeps them for the next app, whose machine has a harbor of its own (known.ts).
  const machine = "m_abcdefgh1"
  const on = <A>(record: Readonly<Record<string, A>>) =>
    Object.fromEntries(Object.entries(record).map(([key, one]) => [keyOn(machine, key), one]))
  const [chatFiles, wordsOf] = [on(taken.chatFiles), on(taken.wordsOf)]
  for (const key of Object.keys(chatFiles)) expect(keyOff(key).machine).toBe(machine)
  const next = wordsFollow(page([terminal("t5", null, "harbor")], { chatFiles, wordsOf }))
  expect(next.chatFiles.t5).toBeUndefined()
  // And it is there as its own harbor starts.
  const theirs = terminalOn(machine, terminal("t8", null, "harbor", 3))
  const back = see(next, [terminal("t5", null, "harbor"), theirs])
  expect(back.chatFiles).toEqual({ [`${machine}!t8`]: [file] })
})

test("what is refused or taken back goes to whom it was for, though the id is another's by then", () => {
  const sent = { text: "to one", files: [], mentions: {} }
  const first = wordsFollow(page([terminal("t7", null)]))
  const owner = first.wordsOf.t7
  const next = see({ ...first, chatSending: { t7: sent } }, [terminal("t7", null, undefined, 2)])
  // The next one's box isn't waiting for it.
  expect(next.chatSending.t7).toBeUndefined()
  const { model, id } = backTo(next, "t7", owner)
  expect([id === "t7", model.chatSending[id]]).toEqual([false, sent])
  const put = wordsFollow({ ...model, drafts: { [`chat:${id}`]: "to one" } })
  expect(put.drafts["chat:t7"]).toBeUndefined()
  const again = terminal("t9", null, undefined, 3, { "throne.shareOwner": owner! })
  expect(see(put, [terminal("t7", null, undefined, 2), again]).drafts).toEqual({
    "chat:t9": "to one",
  })
  // While it is still theirs it goes back where it was.
  expect(backTo(first, "t7", owner).id).toBe("t7")
})

test("a half-given answer is of one question of one agent, and goes to no other", () => {
  const asks = (text: string, createdMs = 1) =>
    ({
      ...terminal("t7", null, undefined, createdMs),
      status: {
        state: "blocked",
        kind: "question",
        msg: text,
        questions: [
          { header: "One", text, options: ["yes", "no"], multi: false },
          { header: "Two", text: "And then?", options: [], multi: false },
        ],
      },
    }) as unknown as Terminal
  const begun: Page = {
    ...wordsFollow(page([asks("Delete it?")])),
    drafts: { "answer:t7:1": "then rest", "answer:t77:1": "another's", "ask:a1": "an ask's" },
    draftFiles: { "answer:t7:1": [] },
    picks: { "t7:0": ["yes"], "ask:a1": ["no"] },
  }
  const kept = {
    drafts: { "answer:t77:1": "another's", "ask:a1": "an ask's" },
    picks: { "ask:a1": ["no"] },
  }
  // The same one again, and after a moment without: it stays.
  const same = see(see(begun, [terminal("t7", null)]), [asks("Delete it?")])
  expect([same.drafts, same.picks]).toEqual([begun.drafts, begun.picks])
  // Another question of the same agent, or the same question of the next agent there.
  for (const other of [asks("Publish it?"), asks("Delete it?", 2)]) {
    const next = see(begun, [other])
    expect({ drafts: next.drafts, picks: next.picks }).toEqual(kept)
    expect(next.draftFiles).toEqual({})
  }
})
