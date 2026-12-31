// A phone works an agent's terminal and a shell's by its keys and its text field, and
// the screen somebody uses, the phone or a desk, is the one the terminal is sized to.
import assert from "node:assert/strict"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { ElementHandle, Page } from "puppeteer-core"
import { installCli, installThrone, type System } from "./system.ts"

interface Row {
  readonly address: string
  readonly program: string | null
  readonly cols: number
  readonly rows: number
  readonly parent?: string | null
  readonly status: { readonly state: string } | null
}

export async function run(s: System) {
  // Claude Code's voice input is on.
  await mkdir(join(s.home, ".claude"), { recursive: true })
  await writeFile(join(s.home, ".claude/settings.json"), '{"voice":{"enabled":true}}')
  await installCli(s.home, "agent")
  await installThrone(s.home)
  const { address } = await s.tool<{ address: string }>("create_agent", {
    scratch: true,
    prompt: "Survey the harbor",
  })
  const rows = async () => (await s.api<{ terminals: Array<Row> }>("fleet")).terminals
  const row = async (of = address) => (await rows()).find((one) => one.address === of)!
  const drawn = (page: Page, text: string) =>
    page.waitForFunction(
      (needle) =>
        [...document.querySelectorAll(".xterm-rows > div")]
          .map((one) => one.textContent)
          .join("")
          .replaceAll(/\s/g, "")
          .includes(needle),
      {},
      text.replaceAll(/\s/g, ""),
    )

  // The desk has it open first, wide.
  const desk = s.page
  await desk.setViewport({ width: 1400, height: 900 })
  await desk.goto(`${s.base}/agent/${address}`)
  const deskTerminal = '.mode-toggle button[aria-label="Terminal"]'
  await desk.waitForSelector(deskTerminal, { visible: true })
  await desk.click(deskTerminal)
  await drawn(desk, "Echo Survey the harbor")
  // It starts at a size of its own: the desk's is the one that stands.
  let wide = 0
  await s.until(async () => {
    const was = wide
    wide = (await row()).cols
    await Bun.sleep(500)
    return wide > 90 && was === wide
  }, "the desk's width")
  const isWide = async (why: string) => {
    let now = 0
    await s
      .until(async () => (now = (await row()).cols) === wide, why)
      .catch((error: Error) => {
        throw new Error(`${error.message}: ${now} columns, not ${wide}`)
      })
  }
  const isNarrow = (why: string) => s.until(async () => (await row()).cols < 60, why)

  const context = await s.browser.createBrowserContext()
  try {
    const phone = await context.newPage()
    phone.setDefaultTimeout(15_000)
    await phone.evaluateOnNewDocument(() => {
      const opened: Array<WebSocket> = []
      Object.assign(window, { throneSockets: opened })
      const Native = window.WebSocket
      window.WebSocket = class extends Native {
        constructor(url: string | URL, protocols?: string | Array<string>) {
          super(url, protocols)
          opened.push(this)
        }
      }
    })
    await phone.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    const tapText = async (selector: string, text: string) => {
      const found = await phone.waitForFunction(
        (at, wanted) =>
          [...document.querySelectorAll<HTMLElement>(at)].find(
            (one) => one.textContent?.trim() === wanted && one.offsetParent !== null,
          ),
        {},
        selector,
        text,
      )
      await (found as ElementHandle<HTMLElement>).tap()
    }
    const key = (id: string) => phone.tap(`button[data-dock-key="${id}"]`)
    const field = ".dock-field"

    // An agent opens on its Chat, whatever the desk picked, and has its Terminal beside it.
    await phone.goto(`${s.base}/agent/${address}`)
    await phone.waitForSelector("textarea[data-chat-draft]", { visible: true })
    await phone.type("textarea[data-chat-draft]", "Report the weather")
    await tapText(".pane-switch-item button", "Terminal")
    await drawn(phone, "Echo Survey the harbor")
    await isNarrow("the phone's width")
    assert.equal(await phone.$(".mode-toggle"), null)

    // What was being written is in the terminal's field too, and goes in from there.
    await phone.waitForSelector(".dock-send:not([disabled])", { visible: true })
    assert.equal(
      await phone.$eval(field, (one) => (one as HTMLTextAreaElement).value),
      "Report the weather",
    )
    await phone.tap(".dock-send")
    await drawn(phone, "Echo Report the weather")
    await phone.waitForFunction(
      (at) => document.querySelector<HTMLTextAreaElement>(at)!.value === "",
      {},
      field,
    )
    // A tap on the terminal brings up no keyboard until it is asked to type there.
    const mode = () =>
      phone.$eval(".xterm-helper-textarea", (one) => (one as HTMLTextAreaElement).inputMode)
    assert.equal(await mode(), "none")

    // A dialog is open: text would answer it, so none goes. A key does.
    await phone.type(field, "PERMIT: ls")
    await phone.tap(".dock-send")
    await s.until(async () => (await row()).status?.state === "blocked", "the dialog")
    await phone.type(field, "1")
    await phone.waitForSelector(".dock-line")
    assert.equal(
      await phone.$eval(".dock-send", (one) => (one as HTMLButtonElement).disabled),
      true,
    )
    assert.equal((await row()).status?.state, "blocked")
    await phone.tap("button[data-dock-type]")
    await phone.waitForSelector('button[data-dock-type][aria-pressed="true"]')
    assert.equal(await mode(), "text")
    await phone.keyboard.press("1")
    await drawn(phone, "Allowed ls")
    // Its own field takes the keyboard back.
    await phone.tap(field)
    await phone.waitForSelector('button[data-dock-type][aria-pressed="false"]')
    assert.equal(await mode(), "none")

    // Used at the desk, by a click, a scroll or a key, it is the desk's size again at once,
    // with the phone still open on it; touched on the phone, the phone's.
    const middle = async (page: Page): Promise<[number, number]> => {
      const box = (await (await page.waitForSelector(".xterm-host"))!.boundingBox())!
      return [box.x + box.width / 2, box.y + box.height / 2]
    }
    const touchScreen = async () => phone.touchscreen.tap(...(await middle(phone)))
    const uses: ReadonlyArray<readonly [string, () => Promise<unknown>]> = [
      ["a click", async () => desk.mouse.click(...(await middle(desk)))],
      [
        "a scroll",
        async () => {
          await desk.mouse.move(...(await middle(desk)))
          await desk.mouse.wheel({ deltaY: -100 })
        },
      ],
      ["a key", () => desk.keyboard.press("ArrowUp")],
    ]
    for (const [what, use] of uses) {
      await use()
      await isWide(`the desk's width after ${what}`)
      await touchScreen()
      await isNarrow(`the phone's width after ${what}`)
    }

    // The header and the tab bar are away around any terminal, and back around the Chat.
    const bars = () =>
      phone.$$eval(
        ".tabbar, .bar, .pane-switch",
        (all) => all.filter((one) => (one as HTMLElement).offsetParent !== null).length,
      )
    assert.equal(await bars(), 1)

    // Its way back to the list is in the bar that stays.
    await phone.tap(".pane-switch-back")
    await phone.waitForFunction(() => location.pathname === "/agents")
    await phone.goBack()
    await phone.waitForSelector(".pane-switch-back", { visible: true })
    await drawn(phone, "Allowed ls")

    // The microphone holds Space for as long as it is held, and brings up no keyboard.
    const talking = () => phone.$eval(".dock-talk", (one) => one.getAttribute("aria-pressed"))
    const spot = (await (await phone.$(".dock-talk"))!.boundingBox())!
    const finger = await phone.touchscreen.touchStart(spot.x + 10, spot.y + 10)
    await Bun.sleep(700)
    assert.equal(await talking(), "true")
    await finger.end()
    await s.until(async () => (await talking()) === "false", "the microphone to be let go")
    // Tapped, it goes on, until it is plain that nothing listens.
    await phone.tap(".dock-talk")
    await Bun.sleep(700)
    assert.equal(await talking(), "true")
    await drawnNote(phone, "isn't listening")
    assert.equal(await talking(), "false")
    assert.notEqual(
      await phone.evaluate(() => (document.activeElement as HTMLElement | null)?.inputMode),
      "text",
    )

    // Heard by an agent that listens, what was said is at its prompt.
    const say = async (button: string, status: string) => {
      await phone.tap(button)
      await phone.waitForFunction(
        (at) => document.querySelector(at)?.textContent?.includes("Recording"),
        {},
        status,
      )
      await Bun.sleep(600)
      await phone.tap(button)
    }
    await desk.mouse.click(...(await middle(desk)))
    await desk.keyboard.type("VOICE ON")
    await desk.keyboard.press("Enter")
    await drawn(phone, "Listening from now on")
    await touchScreen()
    await isNarrow("the phone's width to talk in")
    await phone.tap(".dock-talk")
    await drawnNote(phone, "Recording")
    await Bun.sleep(600)
    // It still listens. What is sent from the field after it goes with it, in one message.
    await phone.focus(field)
    // The 1 the dialog did not take.
    await phone.keyboard.press("Backspace")
    await phone.type(field, "and the quay")
    await phone.tap(".dock-send")
    await s.until(
      async () =>
        JSON.stringify(await s.api(`terminals/${address}/transcript`)).includes(
          "Survey the reef and the quay",
        ),
      "what was said and what was typed, in one message",
    )
    // Said alone, the Enter beside the microphone sends it.
    const keyAt = async (one: string) => (await (await phone.$(one))!.boundingBox())!
    const mic = await keyAt(".dock-talk")
    const enter = await keyAt('button[data-dock-key="enter"]')
    assert.ok(Math.abs(mic.y - enter.y) < 2 && enter.x - (mic.x + mic.width) < 8, "beside Enter")
    const said = async () =>
      JSON.stringify(await s.api(`terminals/${address}/transcript`)).split("Survey the reef").length
    const before = await said()
    // Pressed as it listens, it ends the talk and sends its last words; one tap talks again.
    await phone.tap(".dock-talk")
    await drawnNote(phone, "Recording")
    await Bun.sleep(600)
    await key("enter")
    await s.until(async () => (await said()) > before, "what was said, sent by Enter")
    assert.equal(await talking(), "false")
    await say(".dock-talk", ".xterm-note")

    // The phone's stream dropped and rejoined: the desk keeps its size.
    await desk.mouse.click(...(await middle(desk)))
    await isWide("the desk's width before the phone rejoins")
    await phone.evaluate(() => {
      const live = (window as unknown as { throneSockets: Array<WebSocket> }).throneSockets
      for (const one of live) if (one.url.includes("/ws/term")) one.close()
    })
    await phone.waitForSelector(".xterm-note")
    await phone.waitForFunction(() => document.querySelector(".xterm-note") === null)
    await Bun.sleep(1500)
    assert.equal((await row()).cols, wide)

    // Back on its Chat the phone has put the size back, and the desk's pick is as it was.
    await touchScreen()
    await isNarrow("the phone's width again")
    await phone.type(field, "later")
    await tapText(".pane-switch-item button", "Chat")
    await isWide("the size the phone found")
    // What was typed and what was said are both in the Chat, and its own microphone adds to them.
    const chatSays = (words: string) =>
      phone.waitForFunction(
        (text) =>
          document.querySelector<HTMLTextAreaElement>("textarea[data-chat-draft]")?.value === text,
        {},
        words,
      )
    await chatSays("later Survey the reef")
    // The words show as they are heard, and then as they were meant, none of them cut off,
    // and the button to stop it stays under the thumb.
    const place = async () => (await (await phone.$(".chat-talk"))!.boundingBox())!
    const was = await place()
    await phone.tap(".chat-talk")
    await chatSays("later Survey the reef Survey the wreath")
    await phone.waitForFunction(() => {
      const one = document.querySelector<HTMLTextAreaElement>("textarea[data-chat-draft]")!
      return one.clientHeight >= one.scrollHeight
    })
    const now = await place()
    assert.ok(Math.abs(now.x - was.x) < 2 && Math.abs(now.y - was.y) < 2, "the button moved")
    await phone.tap(".chat-talk")
    await chatSays("later Survey the reef Survey the reef")
    // Pressed again before those are the field's own, it goes on after them.
    await phone.tap(".chat-talk")
    await chatSays("later Survey the reef Survey the reef Survey the wreath")
    await phone.tap(".chat-talk")
    await chatSays("later Survey the reef Survey the reef Survey the reef")
    await phone.waitForFunction(() => document.querySelector(".chat-talking") === null)
    // Sent while it listens, all of it goes, though the Chat is left at once.
    await phone.tap(".chat-talk")
    await chatSays("later Survey the reef Survey the reef Survey the reef Survey the wreath")
    await phone.tap(".compose-send")
    await tapText(".tabbar a", "Library")
    await phone.waitForFunction(() => document.querySelector(".chat-talk") === null)
    await s.until(
      async () =>
        JSON.stringify(await s.api(`terminals/${address}/transcript`)).includes(
          "later Survey the reef Survey the reef Survey the reef Survey the reef",
        ),
      "what was said until Send, sent with the rest",
    )
    await phone.goBack()
    await chatSays("")
    // So it does when its terminal is looked at meanwhile.
    await phone.type("textarea[data-chat-draft]", "once more")
    await phone.tap(".chat-talk")
    await chatSays("once more Survey the wreath")
    await phone.tap(".compose-send")
    await tapText(".pane-switch-item button", "Terminal")
    await phone.waitForSelector(field, { visible: true })
    await tapText(".pane-switch-item button", "Chat")
    await s.until(
      async () =>
        JSON.stringify(await s.api(`terminals/${address}/transcript`)).includes(
          "once more Survey the reef",
        ),
      "what was said, sent though its terminal was opened meanwhile",
    )
    await chatSays("")
    assert.equal(await bars(), 3)
    const { agentView } = await s.api<{ agentView: Record<string, string> }>("ui-state")
    const views = Object.entries(agentView)
    assert.equal(views.find(([id]) => id.startsWith("phone:"))?.[1], "chat")
    assert.equal(views.find(([id]) => !id.startsWith("phone:"))?.[1], "terminal")

    // A shell has the same keys. `cat -v` shows the bytes each of them is.
    await phone.tap(".pane-switch-add")
    await s.until(async () => (await rows()).some((one) => one.parent === address), "the shell")
    await phone.waitForSelector(field, { visible: true })
    await phone.type(field, "cat -v")
    await phone.tap(".dock-send")
    await drawn(phone, "cat -v")
    await Bun.sleep(300)
    await key("esc")
    await key("up")
    await key("enter")
    await drawn(phone, "^[^[[A")
    // Ctrl, then a letter from the phone's keyboard; and once only.
    await phone.tap("button[data-dock-type]")
    await phone.tap('button[data-dock-modifier="ctrl"]')
    await phone.keyboard.press("a")
    await phone.keyboard.press("b")
    await phone.keyboard.press("Enter")
    await drawn(phone, "^Ab")
    // Held down, an arrow repeats.
    const left = (await (await phone.$('button[data-dock-key="left"]'))!.boundingBox())!
    const hold = await phone.touchscreen.touchStart(left.x + 5, left.y + 5)
    await Bun.sleep(900)
    await hold.end()
    await drawn(phone, "^[[D^[[D^[[D")
    await key("interrupt")
    // A field that grew with a long line is one row again once it is sent.
    const tall = () => phone.$eval(field, (one) => one.clientHeight)
    const empty = await tall()
    await phone.type(field, "echo a line that needs more than one row of it, back at $((40+2))")
    assert.ok((await tall()) > empty)
    await phone.tap(".dock-send")
    await drawn(phone, "back at 42")
    await s.until(async () => (await tall()) === empty, "the field to be one row again")
    const shots = process.env.THRONE_E2E_SHOTS
    if (shots) await phone.screenshot({ path: `${shots}/shell.png` })
    // The rest of the keys, and the terminal's text to copy from.
    await phone.tap('button[aria-label="More keys"]')
    await phone.waitForSelector('button[data-dock-key="history"]', { visible: true })
    await tapText(".touch-dock button", "Copy")
    await phone.waitForFunction(() =>
      document.querySelector(".dock-text")?.textContent?.includes("back at 42"),
    )
    if (shots) await phone.screenshot({ path: `${shots}/copy.png` })
    await tapText(".modal-popup button", "Close")

    await phone.waitForFunction(() => document.querySelector(".modal-popup") === null)

    // The agent is left for its shell while the phone, which has its Chat picked, is elsewhere:
    // back on it, that Chat still has the terminal beside it, and keeps its bars.
    await tapText(".pane-switch-item button", "Chat")
    await phone.waitForSelector("textarea[data-chat-draft]", { visible: true })
    await phone.goto(`${s.base}/agents`)
    await desk.mouse.click(...(await middle(desk)))
    await desk.keyboard.down("Control")
    await desk.keyboard.press("c")
    await desk.keyboard.up("Control")
    await s.until(async () => (await row()).program !== "claude", "the agent to be left")
    await phone.goto(`${s.base}/agent/${address}`)
    await phone.waitForSelector(".pane-switch", { visible: true })
    await phone.waitForSelector(".bar", { visible: true })
    await tapText(".pane-switch-item button", "Terminal")
    await phone.waitForSelector(".pane-switch-back", { visible: true })
    assert.equal(await bars(), 1)
  } finally {
    await context.close()
  }
}

const drawnNote = (page: Page, text: string) =>
  page.waitForFunction(
    (wanted) => document.querySelector(".xterm-note")?.textContent?.includes(wanted),
    {},
    text,
  )
