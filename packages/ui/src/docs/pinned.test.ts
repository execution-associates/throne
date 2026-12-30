import { expect, test } from "vitest"
import { libraryPinKey, withLibrary } from "./client.ts"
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
