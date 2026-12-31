import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { letAssistantIn } from "./gate.ts"
import { web } from "./web.ts"

const again = "Press Allow once more to connect it."
const asked = { name: "Claude", host: "claude.ai", cloud: true }
/** What the site answers to Allow. web.ts keeps the fetch that was there as it loaded. */
const site = vi.hoisted(() => {
  const site = { status: 403 }
  window.fetch = (async () =>
    Response.json(
      { url: "https://claude.ai/done" },
      { status: site.status },
    )) as unknown as typeof fetch
  return site
})
const gone: string[] = []

beforeEach(() => {
  document.body.innerHTML = '<div id="gate"></div><div id="app"></div>'
  sessionStorage.clear()
  gone.length = 0
  site.status = 403
  vi.spyOn(location, "assign").mockImplementation((to) => void gone.push(String(to)))
})
afterEach(() => void vi.restoreAllMocks())

/** The page as it is loaded for this request. */
const load = async (request: string) => {
  await letAssistantIn(
    { ...web, assistants: { ...web.assistants!, ask: async () => asked as never } },
    request,
  )
  const buttons = [...document.querySelectorAll("button")]
  return {
    allow: buttons.find((one) => one.textContent === "Allow")!,
    said: [...document.querySelectorAll('[role="alert"]')].find((one) => one.textContent === again),
  }
}

test("back from the passkey it says to press Allow again, until the request is answered", async () => {
  const first = await load("one")
  expect(first.said).toBeUndefined()
  expect(document.body.textContent).toContain(
    "It can use everything in this Throne, your secrets included.",
  )
  first.allow.click()
  await vi.waitFor(() => expect(gone[0]).toContain("/api/signin/start?fresh"))

  const back = await load("one")
  // Above the buttons.
  expect(back.said!.compareDocumentPosition(back.allow)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  // Another request never went there.
  expect((await load("two")).said).toBeUndefined()

  site.status = 200
  ;(await load("one")).allow.click()
  await vi.waitFor(() => expect(gone.at(-1)).toBe("https://claude.ai/done"))
  expect((await load("one")).said).toBeUndefined()
})
