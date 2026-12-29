// The site with an origin for pages alone, and what a stranger gets there and at the site's own.
import { expect, test } from "bun:test"
import { as, base, useMachines } from "./running.ts"

useMachines({ PAGES: "apart", LIMITED: "1" })
const ann = as("account-ann-1", true)
const did = async (name: string, args: object = {}) => {
  const { isError, text } = await ann.tool(name, args)
  if (isError) throw new Error(text)
  return JSON.parse(text)
}
const pages = () => base.replace("127.0.0.1", "localhost")
const status = async (url: string, headers: Record<string, string> = {}) =>
  (await fetch(url, { headers, redirect: "manual" })).status
const signin = `<svg xmlns="http://www.w3.org/2000/svg"><script>location</script></svg>`

test("pages are at their own origin and nowhere else, and nothing else is there", async () => {
  for (const [path, text] of [
    ["fake/index.html", "<h1>Mine</h1>"],
    ["fake/signin.svg", signin],
    ["fake/signin.xml", "<x/>"],
    ["fake/look.css", "h1{}"],
    ["fake/note.pdf", "%PDF"],
  ] as const)
    await did("write_file", { path, text, base: "" })
  const { page, tab } = await did("open_page", { path: "fake" })
  const at = `/api/pages/${page}/${String(tab).slice(2)}`
  const head = await ann.get(at, { method: "HEAD" })
  const frame = new URL(head.headers.get("throne-page-frame")!)
  expect(frame.origin).toBe(pages())
  const folder = `${frame.origin}${frame.pathname.slice(0, frame.pathname.lastIndexOf("/"))}`

  // Its frame has it, with throne's own page around it and none else.
  const framed = await fetch(frame, { headers: { "sec-fetch-dest": "iframe" } })
  expect(framed.status).toBe(200)
  expect(framed.headers.get("content-security-policy")).toEndWith(`frame-ancestors ${base}`)
  expect(await framed.text()).toContain("<h1>Mine</h1>")
  expect(await status(`${folder}/look.css`)).toBe(200)
  expect(await status(`${folder}/signin.svg`, { "sec-fetch-dest": "image" })).toBe(200)

  // Sent to somebody else it is no page, by whatever name.
  for (const dest of ["document", "iframe", "frame", "embed", "object"])
    for (const name of ["signin.svg", "signin.xml", "index.html", "note.pdf"])
      expect({
        dest,
        name,
        status: await status(`${folder}/${name}`, { "sec-fetch-dest": dest }),
        // A PDF is no page of its own either, but may be shown within one.
      }).toEqual({ dest, name, status: name === "note.pdf" && dest !== "document" ? 200 : 403 })
  for (const headers of [{}, { "sec-fetch-dest": "empty", "sec-fetch-mode": "navigate" }] as Record<
    string,
    string
  >[])
    expect(await status(`${folder}/signin.svg`, headers)).toBe(403)
  expect(await status(frame.href, { "sec-fetch-dest": "document" })).toBe(403)
  expect(
    await status(frame.href.replace(/as=.{8}/, "as=00000000"), { "sec-fetch-dest": "iframe" }),
  ).toBe(403)

  // The site's own address has none of it, also for the person, and theirs has nothing of the site's.
  expect(await status(frame.href.replace(pages(), base))).toBe(404)
  expect((await ann.get(frame.pathname + frame.search)).status).toBe(404)
  const alone = await ann.get(at, { headers: { "sec-fetch-dest": "document" } })
  expect(alone.status).toBe(200)
  expect(await alone.text()).toContain(`src="${frame.href}"`)
})

test("an address that no machine gave out wakes none, and one caller knocks so often", async () => {
  await ann.ask("POST", "/api/jobs", {
    name: "bell",
    code: `import { Effect } from "effect"
import { Script } from "throne"
export default Script.make("bell", { run: Effect.fn(function* () { return 1 }) })
`,
  })
  const made = await ann.ask("POST", "/api/jobs/bell/triggers", { kind: "webhook", config: {} })
  const hook = made.body.webhook.path as string
  expect(hook).toMatch(/\/[0-9a-f]{64}-[0-9a-f]{20}$/)
  const post = async (url: string, headers = {}) =>
    (await fetch(url, { method: "POST", headers })).status
  const other = hook.replace(/trg_./, (was) => `trg_${was.endsWith("x") ? "y" : "x"}`)
  for (const path of [
    other,
    hook.slice(0, -1) + (hook.endsWith("0") ? "1" : "0"),
    hook.slice(0, -21),
  ])
    expect({ path, status: await post(base + path) }).toEqual({ path, status: 404 })
  // Without the webhook's own key it is refused by the machine, and after so many by the door.
  const answers: number[] = []
  for (let n = 0; n < 30; n++) answers.push(await post(base + hook))
  expect(answers[0]).toBe(401)
  expect(answers.at(-1)).toBe(429)
  // Who that is, the site alone says: another has a count of their own, whatever else they send.
  const refusedBy = async (headers: Record<string, string>) =>
    (await (await fetch(base + hook, { method: "POST", headers })).text()) === "too many requests"
      ? "the door"
      : "the machine"
  expect(await refusedBy({ "cf-connecting-ip": "192.0.2.7" })).toBe("the door")
  expect(await refusedBy({ "throne-caller": "192.0.2.7" })).toBe("the machine")
  // Nor is a webhook answered where the pages are.
  expect(await post(pages() + hook)).toBe(404)
})
