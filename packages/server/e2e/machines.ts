// Two whole Thrones in one browser, over a link each: their agents have the same numbers and their
// asks look alike. What is asked on one is answered there and nowhere else, whichever is in front.
import assert from "node:assert/strict"
import type { Page } from "puppeteer-core"
import { shell } from "./link.ts"
import { isOpen, openInBrowser, press, shows, words } from "./link-browser.ts"
import { installCli, installThrone, journey, type System } from "./system.ts"

interface Ask {
  readonly id: string
  readonly question: string
  readonly state: string
  readonly answer?: { readonly label?: string }
}
export const asksOf = async (s: System) => (await s.api<{ asks: Ask[] }>("agent-asks")).asks
export const settled = async (s: System) =>
  (await s.api<{ asks: Ask[] }>("agent-asks?state=closed&days=7&limit=100")).asks

export const start = async (s: System, prompt: string) =>
  (await s.api<{ address: string }>("agents", { scratch: true, prompt })).address

/** Types a line to an agent, as its person does at its terminal. */
export const tell = (s: System, { terminal, text }: { terminal: string; text: string }) =>
  s.api(`terminals/${encodeURIComponent(terminal)}/send`, { text })

/** The rows of the machine that isn't the main one: they say its name. */
const rows = (page: Page) =>
  page.$$eval(".rail .row", (all) =>
    all.map((one) => ({
      text: (one as HTMLElement).innerText.replaceAll("\n", " "),
      machine: one.querySelector(".row-machine")?.textContent ?? "",
      away: one.classList.contains("row-away"),
    })),
  )
const says = async (page: Page, s: System, text: string) =>
  s
    .until(async () => (await rows(page)).some((one) => one.text.includes(text)), text)
    .catch(async () => {
      throw new Error(
        `the sidebar never had ${JSON.stringify(text)}: ${await page.evaluate(
          () => document.querySelector<HTMLElement>(".rail")?.innerText ?? "no rail",
        )}`,
      )
    })

/**
 * A permission is a card of the agent's, or an ask that stands for it, each with words of its own.
 * Chooses an answer on the Inbox's card that asks `question`.
 */
export const answer = async (page: Page, question: string, ...labels: string[]) => {
  await page.click(".rail .inbox-button")
  await page.waitForFunction(
    (want) => document.querySelector<HTMLElement>("[role=dialog]")?.innerText.includes(want),
    { timeout: 15_000 },
    question,
  )
  await page
    .waitForFunction(
      (want, choices) => {
        const card = [...document.querySelectorAll("[role=dialog] article")].find((one) =>
          one.textContent!.includes(want),
        )
        const chip = [...(card?.querySelectorAll("button") ?? [])].find((one) =>
          choices.some((choice) => one.textContent!.trim().endsWith(choice)),
        )
        chip?.click()
        return chip !== undefined
      },
      { timeout: 10_000 },
      question,
      labels,
    )
    .catch(async () => {
      const now = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>("[role=dialog] article")].map(
          (one) => one.innerText,
        ),
      )
      throw new Error(
        `no ${labels.join(" or ")} on the card of ${question}: ${JSON.stringify(now)}`,
      )
    })
  await page.keyboard.press("Escape")
}

export async function run(a: System) {
  await journey("machines-beside", (b) => both(a, b))
}

async function both(a: System, b: System) {
  for (const one of [a, b]) {
    await installCli(one.home, "agent")
    await installThrone(one.home)
  }
  const { relay, site, page, own, mistakes, out } = await openInBrowser(a)
  try {
    // The same number on each, or this proves nothing.
    const [one, two] = [await start(a, "Survey the harbor"), await start(b, "Chart the reef")]
    assert.equal(one, two, "both machines call their agent the same")

    // The second machine is let in as the first was.
    await page.evaluate(() => sessionStorage.clear())
    await page.goto(`${site}/open/`)
    await press(page, "Connect a machine")
    const joining = shell(b, "join", site)
    joining.type("yes")
    const code = await b.until(
      async () => /^ {4}((?:[0-9A-Z]{4}-){6}[0-9A-Z]{2})$/m.exec(joining.said())?.[1],
      "the second code",
    )
    await page.type("#code", code)
    await press(page, "Connect")
    await page.waitForSelector("[data-testid=words] li")
    assert.equal((await words(page)).length, 6)
    await b.until(async () => joining.said().includes("[y/N]"), "the question")
    await press(page, "They match")
    joining.type("y")
    await press(page, "Show your passkey")
    assert.equal(await joining.ended, 0, joining.said())
    await isOpen(page)

    // It is in front. The first waits for its own tap, and nobody was asked for one by it.
    await page.evaluate(() => void ((window as { __same?: boolean }).__same = true))
    const taps = own.taps()
    if (await page.$(".rail .machine-unlock")) await page.click(".rail .machine-unlock")
    await says(page, a, "Survey the harbor")
    assert.ok(own.taps() - taps <= 1, "one tap opens it")
    const front = () =>
      page.evaluate(() => document.querySelector<HTMLElement>(".rail")?.dataset.front ?? "")
    const began = await front()
    assert.equal(new URL(page.url()).pathname, "/desk-2-abc123/")
    // While the one app goes and the next begins there is no sidebar, and nobody is in front.
    const another = async () => {
      const now = await front()
      return now !== "" && now !== began
    }
    // One list of both, and only what isn't on the main machine says where it is.
    const both = await rows(page)
    assert.equal(both.length, 2)
    assert.equal(both.filter((one) => one.machine !== "").length, 1)

    // Each asks. The Inbox has both, and each answer goes home.
    await tell(a, { terminal: one, text: "ASK: Paint the harbor buoy?" })
    await tell(b, { terminal: two, text: "ASK: Paint the reef buoy?" })
    await a.until(async () => (await asksOf(a)).length === 1, "the first machine's ask")
    await b.until(async () => (await asksOf(b)).length === 1, "the second machine's ask")
    await answer(page, "Paint the harbor buoy?", "Beta")
    const done = await a.until(async () => (await settled(a))[0], "its answer on the first machine")
    assert.equal(done.answer?.label, "Beta")
    assert.equal((await asksOf(b)).length, 1, "the other machine's ask is still open")
    await answer(page, "Paint the reef buoy?", "Alpha")
    const other = await b.until(async () => (await settled(b))[0], "its answer on the second")
    assert.equal(other.answer?.label, "Alpha")
    assert.equal((await settled(a)).length, 1)

    // A permission is known by the agent's address alone, and the two addresses are the same.
    await tell(b, { terminal: two, text: "PERMIT: rm reef" })
    await tell(a, { terminal: one, text: "PERMIT: rm harbor" })
    await page.click(".rail .inbox-button")
    await page.waitForFunction(
      () => {
        const text = document.querySelector<HTMLElement>("[role=dialog]")?.innerText ?? ""
        return text.includes("rm harbor") && text.includes("rm reef")
      },
      { timeout: 20_000 },
    )
    await page.keyboard.press("Escape")
    await answer(page, "rm harbor", "Allow once", "Yes, allow once")
    await a.until(
      async () => (await Bun.$`hc read ${one}`.env(a.env).text()).includes("Allowed rm harbor"),
      "the permission on the first machine",
    )
    const screen = await Bun.$`hc read ${two}`.env(b.env).text()
    assert.ok(!screen.includes("Allowed rm reef"), "the other machine's still waits")
    await answer(page, "rm reef", "Deny", "No")
    await b.until(
      async () => (await Bun.$`hc read ${two}`.env(b.env).text()).includes("Denied rm reef"),
      "the refusal on the second machine",
    )

    // Opening the other's agent brings its machine to the front, in the same page, and nothing moves.
    // The agents: what is settled comes to Done in its own time.
    const agents = async () =>
      (await rows(page)).flatMap((one) => /Survey|Chart/.exec(one.text)?.[0] ?? [])
    const order = await agents()
    const open = (text: string) =>
      page.evaluate((want) => {
        const row = [...document.querySelectorAll<HTMLElement>(".rail .row")].find((one) =>
          one.innerText.includes(want),
        )
        row!.querySelector<HTMLElement>("a.row-link")!.click()
      }, text)
    await open("Survey the harbor")
    await a.until(another, "the other machine in front")
    await page.waitForFunction(
      () => document.querySelector<HTMLElement>(".bar-title")?.innerText === "Survey the harbor",
      { timeout: 15_000 },
    )
    assert.deepEqual((await agents()).toSorted(), order.toSorted())
    assert.ok(
      await page.evaluate(() => (window as { __same?: boolean }).__same === true),
      "the page was not loaded anew",
    )

    const harbor = page.url()
    assert.equal(new URL(harbor).pathname, "/desk-1-abc123/")
    await page.goBack()
    await a.until(async () => (await front()) === began, "Back to the reef")
    assert.equal(new URL(page.url()).pathname, "/desk-2-abc123/")
    await page.goForward()
    await a.until(another, "Forward to the harbor")
    assert.equal(page.url(), harbor)

    // What is typed for one waits there while the other is in front, and goes to nobody else.
    const box = "textarea[data-chat-draft]"
    const chatOf = () =>
      page.evaluate((want) => document.querySelector<HTMLTextAreaElement>(want)?.value, box)
    await page.waitForSelector(box, { visible: true, timeout: 15_000 })
    await page.type(box, "Only for the harbor")
    // So is a file for it: the other's agent has the same number, and no such file.
    const files = () => page.$$eval(".chat-files li", (all) => all.length)
    await page.evaluate((want) => {
      const data = new DataTransfer()
      data.items.add(new File(["chart"], "chart.txt", { type: "text/plain" }))
      document
        .querySelector(want)!
        .dispatchEvent(
          new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
        )
    }, box)
    await a.until(async () => (await files()) === 1, "the file beside what is typed")
    await page.waitForFunction(() => !document.querySelector(".chat-file-progress"), {
      timeout: 15_000,
    })
    await open("Chart the reef")
    await a.until(async () => (await front()) === began, "the second machine in front again")
    await page.waitForFunction(
      () => document.querySelector<HTMLElement>(".bar-title")?.innerText === "Chart the reef",
      { timeout: 15_000 },
    )
    await page.waitForSelector(box, { visible: true, timeout: 15_000 })
    assert.equal(await chatOf(), "")
    assert.equal(await files(), 0, "the file is not offered to the other machine's agent")
    await open("Survey the harbor")
    await a.until(another, "the first machine in front once more")
    await a.until(async () => (await chatOf()) === "Only for the harbor", "what was typed there")
    assert.equal(await files(), 1, "and its file")

    // Pinned from here on the other machine: that one keeps it, and it stays though the page changes.
    const menuOn = async (text: string, item: string) => {
      await page.evaluate((want) => {
        const row = [...document.querySelectorAll<HTMLElement>(".rail .row")].find((one) =>
          one.innerText.includes(want),
        )!
        const { left, top } = row.getBoundingClientRect()
        row.dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            clientX: left + 20,
            clientY: top + 10,
          }),
        )
      }, text)
      const found = `xpath///*[@role="menuitem"][starts-with(normalize-space(.), ${JSON.stringify(item)})]`
      await page.waitForSelector(found, { visible: true, timeout: 10_000 })
      // A machine coming to the front fades in, and a press lands on nothing until it has.
      await page.waitForFunction(
        () => !document.documentElement.matches(":active-view-transition"),
        { timeout: 10_000 },
      )
      // The menu may be drawn anew meanwhile: the item is found again until the press takes.
      await page.locator(found).setTimeout(10_000).click()
    }
    const pinsOf = async (s: System) => (await s.api<{ pins: string[] }>("pins")).pins
    await menuOn("Chart the reef", "Pin")
    await b.until(async () => (await pinsOf(b)).length === 1, "the pin on its own machine")
    assert.deepEqual(await pinsOf(a), [], "and on no other")

    // Archived, and gone to the other machine within its Undo: done all the same, on its own.
    const extra = await start(a, "Fold the sails")
    await says(page, a, "Fold the sails")
    await menuOn("Fold the sails", "Archive")
    await open("Chart the reef")
    await a.until(async () => (await front()) === began, "the second machine in front")
    await a.until(
      async () =>
        (await a.api<{ parked: { address: string }[] }>("parked")).parked.some(
          (one) => one.address === extra,
        ),
      "the first machine to have archived it",
    )
    await open("Survey the harbor")
    await a.until(another, "the first machine in front")

    // An address that names the machine in front is a place on it, pressed or loaded.
    const named = `#/agent/${await front()}!${one}`
    const at = () =>
      page.evaluate(() => [
        location.hash,
        document.querySelector<HTMLElement>(".bar-title")?.innerText,
      ])
    const there = async () => (await at()).join() === `#/agent/${one},Survey the harbor`
    await page.evaluate(() => void (location.hash = "#/now"))
    await a.until(async () => (await at())[0] === "#/now", "Now")
    await page.evaluate((to) => void (location.hash = to), named)
    await a.until(there, "its agent, by an address that names the machine")
    await page.evaluate((to) => history.replaceState(history.state, "", to), named)
    // Loaded anew while the other is off: it is come back to without a tap once it is on again.
    relay.away.add(began)
    relay.cut()
    await page.reload()
    await isOpen(page)
    await says(page, a, "Survey the harbor")
    await a.until(there, "its agent again, loaded by that address")
    const tapped = own.taps()
    relay.away.delete(began)
    await a.until(
      async () =>
        (await rows(page)).some((one) => !one.away && one.text.includes("Chart the reef")),
      "the second machine, by its ticket",
    )
    assert.equal(own.taps(), tapped, "nobody was asked for a passkey")

    // One goes away: it is said, and the rest goes on. Then it comes back by itself.
    relay.away.add(began)
    relay.cut()
    await page.waitForFunction(
      () =>
        document
          .querySelector<HTMLElement>(".rail .machine-notes")
          ?.innerText.includes("is offline since"),
      { timeout: 20_000 },
    )
    await a.until(
      async () => (await rows(page)).some((one) => one.away && one.text.includes("Chart the reef")),
      "its agent to be dimmed",
    )
    await isOpen(page)
    await open("Chart the reef")
    await shows(page, "Try again when it is back")
    assert.notEqual(await front(), began, "one that is away does not come to the front")
    await start(a, "Sound the channel")
    await shows(page, "Sound the channel", 30_000)
    relay.away.delete(began)
    await page.waitForFunction(() => !document.querySelector(".rail .machine-notes"), {
      timeout: 60_000,
    })
    await a.until(async () => (await rows(page)).every((one) => !one.away), "nothing dimmed")

    // The one the page began with is the one that is off: the other comes forward all the same.
    const mine = await front()
    relay.away.add(mine)
    relay.cut()
    await a.until(
      async () =>
        (await rows(page)).some((one) => !one.away && one.text.includes("Chart the reef")),
      "the second machine, after the cut",
    )
    await open("Chart the reef")
    await a.until(async () => (await front()) === began, "it in front, with the first one off")
    await page.waitForFunction(
      () => document.querySelector<HTMLElement>(".bar-title")?.innerText === "Chart the reef",
      { timeout: 15_000 },
    )
    relay.away.delete(mine)
    await a.until(async () => (await rows(page)).every((one) => !one.away), "both again")
    assert.deepEqual(mistakes, [])

    // A link copied from the other machine wins over the tab, even for identical agent ids.
    await page.goto(harbor.replace("/#/", "/"))
    await isOpen(page)
    await a.until(there, "the harbor by its own address")
    assert.equal(page.url(), harbor)
    await says(page, a, "Chart the reef")

    // Out of the site, from Settings: every machine is locked, and it is said when the site didn't hear it.
    // Another tab of this browser has a machine open too, and goes with it.
    const beside = await page.browserContext().newPage()
    await beside.goto(`${site}/open/`)
    await shows(beside, "Your machines")
    await page.evaluate(() => (location.hash = "#/settings"))
    await page.waitForSelector(".settings-sign-out", { visible: true, timeout: 15_000 })
    out.down = true
    await page.click(".settings-sign-out")
    await shows(page, "You are still signed in")
    assert.equal(out.times, 0)
    out.down = false
    // The one that is said it with, over the settings' own.
    await page.click("#gate .row button")
    await page.waitForFunction(() => location.pathname === "/", { timeout: 15_000 })
    assert.equal(out.times, 1)
    await beside.waitForFunction(() => location.pathname === "/", { timeout: 15_000 })
    // And nothing is left that would open one again without the passkey.
    await page.goto(`${site}/open/`)
    const left = await page.evaluate(async () => {
      const names = (await indexedDB.databases()).map((one) => one.name!)
      let found = 0
      for (const name of names) {
        const db = await new Promise<IDBDatabase>((done, no) => {
          const asked = indexedDB.open(name)
          asked.onsuccess = () => done(asked.result)
          asked.onerror = () => no(asked.error)
        })
        for (const store of ["tickets", "tokens"])
          if (db.objectStoreNames.contains(store))
            found += await new Promise<number>((done) => {
              const count = db.transaction(store).objectStore(store).count()
              count.onsuccess = () => done(count.result)
            })
        db.close()
      }
      return found
    })
    assert.equal(left, 0, "no ticket and no token stays")
  } catch (error) {
    await page
      .screenshot({ path: `${import.meta.dir}/../../../.dev/e2e/machines-page.png` })
      .catch(() => undefined)
    throw error
  }
  await page.screenshot({ path: `${import.meta.dir}/../../../.dev/e2e/machines-both.png` })
  relay.stop()
}
