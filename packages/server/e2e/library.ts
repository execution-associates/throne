import assert from "node:assert/strict"
import { expect } from "bun:test"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { modals, run as shortcuts } from "./shortcuts.ts"
import { chooseMenu, type System } from "./system.ts"

interface Paper {
  id: string
  title: string
  text: string
  revision: number
  archived: boolean
  pinnedAt: number | null
}

const actions = (title: string) => `button[aria-label="Actions for ${title}"]`

export async function run(s: System) {
  const { base, page } = s
  const shell = await s.tool<{ address: string }>("start_terminal", {})
  const tides = join(s.home, "tides.html")
  await writeFile(tides, "<h1>Tides</h1>")
  await s.tool("open_page", { path: tides, title: "Tide map", terminal: shell.address })
  const made = await fetch(`${base}/api/docs`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-throne-terminal": "t33" },
    body: JSON.stringify({ kind: "doc", title: "Winter plan", text: "Sunny" }),
  })
  assert.equal(made.status, 201)
  const { doc } = (await made.json()) as { doc: Paper }
  expect(doc).toMatchObject({
    agent: "t33",
    createdBy: "owner/agent:t33",
    level: "manage",
    text: "Sunny",
  })
  const path = `docs/${doc.id}`
  const link = `a[href="/library/${doc.id}"]`
  const read = async () => (await s.api<{ doc: Paper }>(path)).doc
  const list = async (query = "") => (await s.api<{ docs: Paper[] }>(`docs${query}`)).docs
  const shown = (text: string) =>
    page.waitForFunction((needle) => document.body.innerText.includes(needle), {}, text)
  const other = await s.tool<{ doc: Paper }>("create_doc", { title: "Summer plan", text: "Sunny" })
  await page.goto(`${base}/library`)
  await page.waitForSelector(`.docs-grid ${link}`)
  // Pinned, a doc and then an older page go above a newer doc, and stay there after a reload.
  const ordered = (...titles: string[]) =>
    page.waitForFunction(
      (want) =>
        [...document.querySelectorAll('.docs-grid button[aria-label^="Actions for "]')]
          .map((button) => button.getAttribute("aria-label")?.slice("Actions for ".length))
          .join("|") === want,
      {},
      titles.join("|"),
    )
  await ordered("Summer plan", "Winter plan", "Tide map")
  await chooseMenu(page, actions(doc.title), "Pin")
  await ordered("Winter plan", "Summer plan", "Tide map")
  await chooseMenu(page, actions("Tide map"), "Pin")
  await ordered("Winter plan", "Tide map", "Summer plan")
  await page.reload()
  await ordered("Winter plan", "Tide map", "Summer plan")
  assert.equal((await page.$$(".docs-grid .docs-pin")).length, 2)
  // Each has a row in the sidebar's Pinned too, in the same order, that opens it and unpins it.
  const sidebar = (...titles: string[]) =>
    page.waitForFunction(
      (want) =>
        [...document.querySelectorAll('.rail [aria-label="Pinned"] .row-library a[title]')]
          .map((link) => link.getAttribute("title"))
          .join("|") === want,
      {},
      titles.join("|"),
    )
  const pinnedRow = (title: string) => `.rail [aria-label="Pinned"] a[title="${title}"]`
  // Newest first there: the page was pinned after the doc.
  await sidebar("Tide map", "Winter plan")
  await page.click(pinnedRow("Tide map"))
  await page.waitForFunction(() => location.pathname.startsWith("/library/page/"))
  // Shared from its own page, as from its agent's pane; and so is a doc.
  await page.waitForSelector('.bar-controls button[id^="share-trigger-"]')
  await page.click(pinnedRow("Winter plan"))
  await page.waitForFunction((want) => location.pathname === want, {}, `/library/${doc.id}`)
  await page.waitForSelector(`.bar-controls button[id="doc-share-${doc.id}"]`)
  await page.goto(`${base}/library`)
  await ordered("Winter plan", "Tide map", "Summer plan")
  await sidebar("Tide map", "Winter plan")
  // Dragged below the other it stays there, for every device and after a reload.
  const middle = async (title: string) => {
    const box = (await (await page.waitForSelector(pinnedRow(title)))!.boundingBox())!
    return { x: box.x + box.width / 2, y: box.y + box.height / 2, height: box.height }
  }
  const from = await middle("Tide map")
  const to = await middle(doc.title)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x, from.y + 8, { steps: 3 })
  await page.mouse.move(to.x, to.y + to.height / 2 - 2, { steps: 6 })
  // No row lights under the pointer on the way, and no words are selected, past the list either.
  await page.mouse.move(to.x + 400, to.y + 60, { steps: 4 })
  await page.mouse.move(to.x, to.y + to.height / 2 - 2, { steps: 4 })
  assert.equal(await page.evaluate(() => getSelection()?.toString() ?? ""), "")
  assert.equal(await page.$(".rail .row:hover"), null)
  await page.mouse.up()
  await sidebar("Winter plan", "Tide map")
  await s.until(
    async () => (await s.api<{ pins: string[] }>("pins")).pins.at(-2) === `doc:${doc.id}`,
    "the new order to be kept",
  )
  assert.equal(new URL(page.url()).pathname, "/library")
  await page.reload()
  await sidebar("Winter plan", "Tide map")
  // The Library keeps its own order.
  await ordered("Winter plan", "Tide map", "Summer plan")
  await chooseMenu(page, pinnedRow(doc.title), "Unpin", "right")
  await sidebar("Tide map")
  // Its place went with the pin.
  await s.until(
    async () => !(await s.api<{ pins: string[] }>("pins")).pins.includes(`doc:${doc.id}`),
    "the unpinned doc's place to go",
  )
  await ordered("Tide map", "Summer plan", "Winter plan")
  await chooseMenu(page, actions("Tide map"), "Remove from Library")
  await ordered("Summer plan", "Winter plan")
  await page.click(".docs-search-open")
  await page.waitForSelector(".docs-search:focus")
  await page.keyboard.type("SUNNY win")
  await page.waitForSelector(`a[href="/library/${other.doc.id}"]`, { hidden: true })
  await page.waitForSelector(link)
  expect(await list("?query=SUNNY+win")).toMatchObject([{ id: doc.id, excerpt: "Sunny" }])
  assert.deepEqual(await list("?query=rain+win"), [])
  await page.keyboard.press("Escape")
  await page.click('[aria-label="Show as a list"]')
  await page.waitForSelector(`.docs-list ${link}`)
  // The list is drawn before the browser remembers it (a command, run in a
  // later task): a reload in between would rightly come back as cards.
  await page.waitForFunction(() => localStorage.getItem("throne.docs.layout") === "list")
  await page.reload()
  await page.waitForSelector(`.docs-list ${link}`)
  await chooseMenu(page, actions(doc.title), "Rename…")
  await shown("Rename Winter plan")
  await page.focus(".docs-rename-input")
  await page.keyboard.down("Control")
  await page.keyboard.press("a")
  await page.keyboard.up("Control")
  await page.keyboard.type("Winter forecast")
  await page.keyboard.press("Enter")
  await page.waitForSelector(actions("Winter forecast"))
  assert.equal((await read()).title, "Winter forecast")
  await page.click('[aria-label="Show as cards"]')
  await page.waitForSelector(`.docs-grid ${link}`)
  await page.click(link)
  await page.waitForSelector('[aria-label="Document body"]')
  const more = 'button[aria-label="More for this doc"]'
  await chooseMenu(page, more, "Pin in Library")
  await shown("Pinned Winter forecast to the top of the Library.")
  assert.equal(typeof (await read()).pinnedAt, "number")
  await chooseMenu(page, more, "Unpin from Library")
  await shown("Unpinned Winter forecast.")
  assert.equal((await read()).pinnedAt, null)
  await chooseMenu(page, more, "Archive")
  await shown("This doc is archived. Unarchive it from More.")
  assert.equal((await read()).archived, true)
  assert.deepEqual(
    (await list()).map((one) => one.id),
    [other.doc.id],
  )
  assert.deepEqual(
    (await list("?archived=true")).map((one) => one.id),
    [doc.id],
  )

  // Archiving removes the card, not the ability to edit or recover a revision.
  const changed = await s.api<{ doc: Paper }>(
    path,
    { text: "Cloudy", revision: doc.revision },
    "PATCH",
  )
  assert.equal(changed.doc.text, "Cloudy")
  await page.goto(`${base}/library`)
  await page.waitForSelector(".docs-tab-archived")
  await page.click(".docs-tab-archived")
  await page.waitForSelector(link)
  assert.equal(await page.$(`a[href="/library/${other.doc.id}"]`), null)
  await chooseMenu(page, actions("Winter forecast"), "Unarchive")
  await shown("No archived docs.")
  assert.equal((await read()).archived, false)
  const history = await s.api<{ snapshots: { revision: number }[] }>(`${path}/history`)
  assert.equal(history.snapshots[0]?.revision, doc.revision)
  expect((await s.api<{ doc: Paper }>(`${path}?at=1`)).doc).toMatchObject({
    text: "Sunny",
    revision: doc.revision,
    currentRevision: doc.revision + 1,
  })
  const restored = await s.tool<{ doc: Paper }>("restore_doc", { id: doc.id, at: 1 })
  assert.equal(restored.doc.text, "Sunny")
  await page.click(".docs-tab-all")
  await page.waitForSelector(link)
  await chooseMenu(page, actions("Winter forecast"), "Delete…")
  await shown("Delete Winter forecast?")
  assert.equal((await read()).text, "Sunny", "opening the dialog must not delete the document")
  await page.click(".docs-delete-confirm")
  await page.waitForSelector(link, { hidden: true })
  assert.equal((await fetch(`${base}/api/${path}`)).status, 404)
  await shortcuts(s)
  await modals(s)
}
