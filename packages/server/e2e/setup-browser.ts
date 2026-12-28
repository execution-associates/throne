// The setup of a new machine from an ordinary browser, over the link: the screens are the ones of
// setup.ts, which has their every turn. Here is what the way in could break: a program's sign-in in
// its own terminal, a key that is typed, and that neither reaches the relay in the clear.
import assert from "node:assert/strict"
import type { MachineSetupView } from "../src/setup/machine.ts"
import { openInBrowser } from "./link-browser.ts"
import { provider, vendors } from "./setup.ts"
import { installThrone, type System } from "./system.ts"

const key = "sk-journey-4f9a1c7e2b"

export async function run(s: System) {
  await installThrone(s.home)
  await vendors(s)
  const api = provider()
  await s.restart()
  await s.api("setup/at", { at: "models" })
  const { relay, page, mistakes } = await openInBrowser(s)
  const way = (name: string, rest = "") => `[data-way="${name}"] ${rest}`
  const press = (within: string, label = "") =>
    page.waitForFunction(
      (at, text) => {
        const found = [...document.querySelectorAll<HTMLElement>(at)].find(
          (one) =>
            one.checkVisibility() &&
            !(one as HTMLButtonElement).disabled &&
            one.innerText.includes(text),
        )
        found?.click()
        return found !== undefined
      },
      { polling: 50 },
      within,
      label,
    )
  const shown = (text: string, within: string) =>
    page
      .waitForFunction(
        (needle, at) =>
          [...document.querySelectorAll<HTMLElement>(at)].some((one) =>
            one.innerText.includes(needle),
          ),
        { timeout: 20_000 },
        text,
        within,
      )
      .catch(async () => {
        const now = await page.evaluate(() => document.body.innerText.slice(0, 900))
        throw new Error(`never showed ${JSON.stringify(text)} in ${within}; it says: ${now}`)
      })
  try {
    // A machine that nobody has set up opens on it here too.
    await page.waitForFunction(() => location.hash === "#/setup", { timeout: 20_000 })
    await press(way("claude", ".setup-install"))
    await press(way("claude", ".setup-sign"))
    const link = await page.waitForSelector(way("claude", "a.setup-sign-in"), { visible: true })
    assert.deepEqual(
      await link!.evaluate((node) => {
        const { target, protocol } = node as HTMLAnchorElement
        return { target, protocol }
      }),
      { target: "_blank", protocol: "https:" },
    )
    await (await page.waitForSelector(way("claude", ".xterm-host"), { visible: true }))!.click()
    await shown("Paste code here", way("claude", ".xterm-rows"))
    await page.keyboard.type("right-code#state")
    await page.keyboard.press("Enter")
    await shown("Signed in as sam@example.test", way("claude"))

    // Another provider, with a key: refused in words, then taken.
    const form = '.setup-provider[aria-label="Another provider"]'
    const connect = async (typed: string) => {
      for (const [field, text] of [
        [`${form} input[type="text"], ${form} input:not([type])`, api.url],
        [`${form} input[type="password"]`, typed],
      ] as const) {
        await page.waitForSelector(field, { visible: true })
        await page.click(field, { count: 3 })
        await page.keyboard.press("Backspace")
        await page.type(field, text)
      }
      await press(`${form} button`, "onnect")
      await press(`${form} button`, "Yes, connect to it")
    }
    await press(".setup-add-provider")
    await connect("sk-not-the-key-000")
    await shown("refused us", form)
    await connect(key)
    await shown("accepted the key", ".setup-model")
    await page.click(".setup-model input", { count: 3 })
    await page.keyboard.press("Backspace")
    await page.type(".setup-model input", "example-large")
    await press(".setup-model button", "Use this model")
    await shown("using example-large", way("provider"))
    const now = await s.api<MachineSetupView>("setup?fresh=1")
    assert.equal(now.providers.length, 1)
    assert.ok(now.tools.some((one) => one.signedIn))

    // On to the first agent's page of it, and at a phone's width too.
    await press(".setup-continue")
    await page.waitForSelector(".setup-agent", { visible: true })
    await page.setViewport({ width: 390, height: 844 })
    await page.waitForSelector(".setup-agent", { visible: true })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))

    const carried = Buffer.concat(relay.passed.map((one) => one.payload))
    for (const known of [key, "right-code", "sam@example.test"])
      assert.equal(carried.includes(known), false, known)
    assert.deepEqual(mistakes, [])
  } finally {
    api.stop()
    relay.stop()
  }
}
