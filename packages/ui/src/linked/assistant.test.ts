import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { letAssistantIn } from "./gate.ts"
import { web } from "./web.ts"

const again = "Press Allow once more to connect it."
const asked = {
  name: "Claude",
  host: "claude.ai",
  cloud: true,
  machineId: "own",
  machineName: "Mine",
}
/** What the site answers to Allow. web.ts keeps the fetch that was there as it loaded. */
const site = vi.hoisted(() => {
  const site = { status: 403, body: "", code: "" }
  window.fetch = (async (_path: string, init: RequestInit) => {
    site.body = String(init.body)
    return Response.json(
      { code: site.code, url: "https://claude.ai/done" },
      { status: site.status },
    )
  }) as unknown as typeof fetch
  return site
})
const gone: string[] = []

beforeEach(() => {
  document.body.innerHTML = '<div id="gate"></div><div id="app"></div>'
  sessionStorage.clear()
  gone.length = 0
  site.status = 403
  site.code = ""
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
  expect(JSON.parse(site.body)).toEqual({ request: "one", level: "full" })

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

test("a shared machine is never offered for an assistant connection", async () => {
  const open = async (machines: string[]) =>
    letAssistantIn(
      {
        ...web,
        state: async () => ({
          site: null,
          signed_in: true,
          keys: null,
          machines: [
            { id: "own", name: "Mine" },
            { id: "guest", name: "Shared" },
          ],
        }),
        assistants: { ...web.assistants!, ask: async () => ({ ...asked, cloud: false, machines }) },
      },
      "one",
    )
  await open(["own"])
  expect(document.body.textContent).toContain("into Mine?")
  expect(document.body.textContent).not.toContain("Shared")
  await open([])
  expect(document.body.textContent).toContain(
    "Only the owner can connect an assistant to this machine.",
  )
  expect(document.body.textContent).not.toContain("Allow with your passkey")
})

test("a machine address fixes the consent to that machine even with another paired", async () => {
  const allow = vi.fn(async () => "/done")
  const open = (machineId: string, cloud = false) =>
    letAssistantIn(
      {
        ...web,
        state: async () => ({
          site: null,
          signed_in: true,
          keys: null,
          machines: [
            { id: "other", name: "Elsewhere" },
            { id: "mine", name: "My desk" },
          ],
        }),
        assistants: {
          ...web.assistants!,
          allow,
          ask: async () => ({
            ...asked,
            cloud,
            machineId,
            machineName: "Studio",
            machines: ["other", "mine"],
          }),
        },
      },
      "one",
    )
  await open("mine")
  expect(document.querySelector("select")).toBeNull()
  expect(document.body.textContent).toContain("into Studio?")
  expect(document.body.textContent).not.toContain("Elsewhere")
  document.querySelector<HTMLButtonElement>("#gate button")!.click()
  expect(allow).toHaveBeenCalledWith("one", { id: "mine", name: "My desk" }, asked.name, "full")
  await open("")
  expect(document.body.textContent).toContain("Nothing was connected")
  expect(document.querySelector("select")).toBeNull()
  await open("missing")
  expect(document.body.textContent).toContain("Nothing was connected")
  await open("sky", true)
  expect(document.body.textContent).toContain("into Studio?")
})

test("an owner can go directly to pairing when this browser has no key", async () => {
  const allow = vi.fn()
  await letAssistantIn(
    {
      ...web,
      state: async () => ({ signed_in: true, site: null, keys: null, machines: [] }),
      assistants: {
        ...web.assistants!,
        allow,
        ask: async () => ({ ...asked, cloud: false, machines: [asked.machineId] }),
      },
    },
    "one",
  )
  expect(document.body.textContent).toContain("Then start connecting again from your assistant.")
  expect(document.body.textContent).not.toContain("Allow with your passkey")
  const pair = [...document.querySelectorAll("button")].find(
    (one) => one.textContent === "Enter the code",
  )!
  pair.click()
  expect(gone).toEqual(["/open/?add=1"])
  expect(allow).not.toHaveBeenCalled()
})

test.each([
  ["machine_address", "This address isn't a machine you own. Copy the current one from Machines."],
  ["expired", "This request has expired. Start connecting again from the assistant."],
])("consent explains %s on opening and on approval", async (code, words) => {
  await letAssistantIn(
    {
      ...web,
      assistants: {
        ...web.assistants!,
        ask: async () => {
          throw new Error(code)
        },
      },
    },
    "one",
  )
  expect(document.body.textContent).toContain(words)
  site.status = 404
  site.code = code
  ;(await load("one")).allow.click()
  await vi.waitFor(() => expect(document.body.textContent).toContain(words))
  expect(gone).toEqual([])
})
