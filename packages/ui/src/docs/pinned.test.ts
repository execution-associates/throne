import { expect, test } from "vitest"
import { libraryPinKey, pinInFront, withLibrary } from "./client.ts"
import { libraryPinsOf } from "./pinned.ts"

test("the Library's pins, docs and pages together, first pinned first", () => {
  const doc = {
    id: "d1",
    kind: "doc" as const,
    title: "Plan",
    owner: "me",
    level: "manage" as const,
    createdBy: "me",
    agent: null,
    createdAt: "",
    updatedAt: "",
    archived: false,
  }
  const page = { page: "bot:ada", id: "p1", title: "Map", openedAt: 1 }
  expect(
    libraryPinsOf(
      [
        { ...doc, pinnedAt: 30 },
        { ...doc, id: "d2", title: "Not pinned", pinnedAt: null },
        { ...doc, id: "d3", title: "First", pinnedAt: 10 },
      ],
      [
        { ...page, pinnedAt: 20 },
        { ...page, id: "p2" },
      ],
    ),
  ).toEqual([
    { id: "d3", title: "First" },
    { page: "bot:ada", id: "p1", title: "Map" },
    { id: "d1", title: "Plan" },
  ])
})

test("a pin's key is its machine's own, and one never moved comes after the rest", () => {
  const machine = "m_otherother"
  const keys = [
    { id: "d1", title: "" },
    { id: `${machine}!d1`, title: "" },
    { page: "bot:ada", id: "p1", title: "" },
    { page: `bot:${machine}!ada`, id: "p1", title: "" },
  ]
  expect(keys.map(libraryPinKey)).toEqual([
    "doc:d1",
    `doc:${machine}!d1`,
    "page:bot:ada/p1",
    `page:${machine}!bot:ada/p1`,
  ])
  expect(withLibrary(["t1", "page:bot:ada/p1", "bot:cy"], [keys[0]!, keys[2]!])).toEqual([
    "t1",
    "page:bot:ada/p1",
    "bot:cy",
    "doc:d1",
  ])
})

test("a pin keeps its machine when another comes to the front", () => {
  const [was, now] = ["m_firstfirst", "m_otherother"]
  const own = { page: "bot:ada", id: "p1", title: "" }
  const away = { ...own, page: `bot:${was}!ada` }
  expect(pinInFront(own, was, now)).toEqual(away)
  expect(pinInFront(away, now, was)).toEqual(own)
  expect(pinInFront({ id: `${now}!d1`, title: "" }, was, now)).toEqual({ id: "d1", title: "" })
  expect(pinInFront({ id: "m_thirdthird!d1", title: "" }, was, now).id).toBe("m_thirdthird!d1")
})
