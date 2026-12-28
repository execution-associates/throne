import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { arrive, arrivedIn, followArrivals } from "./arrivals.ts"

const el = (html: string): HTMLElement => {
  const made = document.createElement("div")
  made.innerHTML = html
  return made.firstElementChild as HTMLElement
}
const list = () => {
  document.body.append(
    el(`<ul id="list"><li class="row" id="a"></li><li class="row" id="b"></li></ul>`),
  )
  return document.querySelector<HTMLElement>("#list")!
}
/** The changes `change` makes, as the page's observer is told them. */
const during = (change: () => void) => {
  const watch = new MutationObserver(() => {})
  watch.observe(document.body, { childList: true, subtree: true })
  change()
  const seen = watch.takeRecords()
  watch.disconnect()
  return seen
}
const ids = (found: ReadonlyArray<HTMLElement>) => found.map((one) => one.id)

beforeEach(() => {
  document.documentElement.dataset.dissolve = ""
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query) => ({ matches: query.includes("no-preference") }) as MediaQueryList,
  )
})
afterEach(() => {
  document.body.replaceChildren()
  delete document.documentElement.dataset.dissolve
  vi.restoreAllMocks()
})

describe("arrivedIn", () => {
  test("what takes a skeleton's place, even one in a wrapper", () => {
    document.body.append(el(`<main><div><p class="skeleton"></p></div></main>`))
    const main = document.querySelector("main")!
    const seen = during(() => main.replaceChildren(el(`<table id="read"></table>`)))
    expect(ids(arrivedIn(seen, false))).toEqual(["read"])
  })
  test("a new row, not one that moved, nor one a field's typing brought", () => {
    const rows = list()
    const seen = during(() => {
      rows.append(document.querySelector("#a")!)
      rows.append(el(`<li class="row" id="c"></li>`))
    })
    expect(ids(arrivedIn(seen, true))).toEqual(["c"])
    expect(arrivedIn(seen, false)).toEqual([])
  })
  test("nothing in a doc's text, whose editor would draw a marked row again for ever", () => {
    document.body.append(
      el(`<div contenteditable="true"><table><tbody><tr></tr></tbody></table></div>`),
    )
    const row = document.createElement("tr")
    const seen = during(() => document.querySelector("tbody")!.append(row))
    expect(arrivedIn(seen, true)).toEqual([])
  })
  test("a task, by what is in its row", () => {
    const rows = list()
    const seen = during(() =>
      rows.append(el(`<li id="task"><div><div class="plan-pickable"></div></div></li>`)),
    )
    expect(ids(arrivedIn(seen, true))).toEqual(["task"])
  })
  test("a list that comes with its rows is not a list that gained them", () => {
    const seen = during(() => {
      const rows = list()
      rows.append(el(`<li class="row" id="c"></li>`))
    })
    expect(arrivedIn(seen, true)).toEqual([])
  })
})

describe("arrive", () => {
  test("a thing comes with what it is in, and later on its own", () => {
    const now = vi.spyOn(performance, "now").mockReturnValue(1000)
    const rows = list()
    const row = document.querySelector<HTMLElement>("#a")!
    arrive(row)
    arrive(rows)
    expect(row.dataset.arrived).toBeUndefined()
    arrive(row)
    expect(row.dataset.arrived).toBeUndefined()
    now.mockReturnValue(1200)
    arrive(row)
    expect(row.dataset.arrived).toBe("grain")
  })
  test("its mark goes with its own animation, not with one inside it", () => {
    const rows = list()
    arrive(rows)
    document.querySelector("#a")!.dispatchEvent(new Event("animationend", { bubbles: true }))
    expect(rows.dataset.arrived).toBe("grain")
    rows.dispatchEvent(new Event("animationend", { bubbles: true }))
    expect(rows.dataset.arrived).toBeUndefined()
  })
  test("nothing is marked where less motion is asked for", () => {
    vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false } as MediaQueryList)
    const rows = list()
    arrive(rows)
    expect(rows.dataset.arrived).toBeUndefined()
  })
})

test("a picture comes in once, however often its src changes", async () => {
  followArrivals()
  document.body.append(el(`<img src="data:," />`), el(`<img id="icon" src="data:," />`))
  const [picture, icon] = document.querySelectorAll("img")
  picture!.getBoundingClientRect = () => new DOMRect(0, 0, 200, 100)
  icon!.getBoundingClientRect = () => new DOMRect(0, 0, 16, 16)
  const load = async () => {
    for (const one of [picture!, icon!]) one.dispatchEvent(new Event("load"))
    await new Promise((resolve) => requestAnimationFrame(resolve))
  }
  await load()
  expect(picture!.dataset.arrived).toBe("grain")
  expect(icon!.dataset.arrived).toBeUndefined()
  picture!.dispatchEvent(new Event("animationend"))
  await load()
  expect(picture!.dataset.arrived).toBeUndefined()
})
