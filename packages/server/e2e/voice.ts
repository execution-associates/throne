import assert from "node:assert/strict"
import type { Page } from "puppeteer-core"
import type { System } from "./system.ts"

const tones = [650, 1750, 950, 2450, 1350, 2850, 450, 2050, 1150, 2250, 750, 1550]
const rate = 16_000
const step = 200

export function microphoneWav() {
  const bytes = ((rate * tones.length * step) / 1000) * 2
  const wav = Buffer.alloc(44 + bytes)
  wav.write("RIFF")
  wav.writeUInt32LE(36 + bytes, 4)
  wav.write("WAVEfmt ", 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20) // PCM
  wav.writeUInt16LE(1, 22) // mono
  wav.writeUInt32LE(rate, 24)
  wav.writeUInt32LE(rate * 2, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write("data", 36)
  wav.writeUInt32LE(bytes, 40)
  for (let i = 0; i < bytes / 2; i++) {
    const hz = tones[Math.floor((i * 1000) / rate / step)]!
    wav.writeInt16LE(Math.round(14000 * Math.sin((2 * Math.PI * hz * i) / rate)), 44 + i * 2)
  }
  return wav
}

// A tone must account for most of the energy in a 20 ms window. Chrome can
// change gain and suppress sound, and the server can pad permission waits.
function heard(samples: Int16Array) {
  const result: { hz: number; ms: number }[] = []
  const start = Math.max(
    0,
    samples.findIndex((x) => x !== 0),
  )
  const size = rate / 50
  for (let offset = 0; offset + size <= samples.length; offset += size) {
    const window = samples.subarray(offset, offset + size)
    const energy = window.reduce((sum, x) => sum + x * x, 0)
    if (energy < size * 16) continue
    const hz = tones.find((f) => {
      let sin = 0,
        cos = 0
      for (let i = 0; i < size; i++) {
        const angle = (2 * Math.PI * f * i) / rate
        sin += window[i]! * Math.sin(angle)
        cos += window[i]! * Math.cos(angle)
      }
      return 2 * (sin * sin + cos * cos) > 0.6 * size * energy
    })
    if (hz && result.at(-1)?.hz !== hz) result.push({ hz, ms: ((offset - start) * 1000) / rate })
  }
  return result
}

async function monitor(page: Page) {
  const session = await page.createCDPSession()
  await session.send("Network.enable")
  const frames: number[] = []
  const stray: string[] = []
  let recording: string | undefined
  const requests: boolean[] = []
  session.on("Network.webSocketFrameReceived", ({ response }) => {
    if (response.opcode !== 1 || !response.payloadData.startsWith("{")) return
    const notice = JSON.parse(response.payloadData)
    if (notice.type !== "mic") return
    requests.push(notice.on)
    recording = notice.on ? notice.id : undefined
  })
  session.on("Network.webSocketFrameSent", ({ response }) => {
    if (response.opcode !== 1 || !response.payloadData.startsWith("{")) return
    const frame = JSON.parse(response.payloadData)
    if (frame.type !== "audio") return
    if (frame.id !== recording) stray.push(frame.id)
    frames.push(performance.now())
  })
  return { session, frames, requests, stray }
}

const shown = (p: Page, text: string) =>
  p.waitForFunction(
    (needle) => document.querySelector(".xterm-rows")?.textContent?.includes(needle),
    {},
    text,
  )

/** Chrome's stand-in for a microphone skips some of its sound when the machine is out of CPU. */
class Skipped extends Error {}

/** A recording with a gap, or refused, is made once more, on a page loaded anew: a fault of ours has it again. */
export async function voice(s: System, address: string) {
  try {
    await speaks(s, address, "")
  } catch (error) {
    if (!(error instanceof Skipped)) throw error
    console.warn(`voice: ${error.message}; once more`)
    await s.page.reload()
    await speaks(s, address, " AGAIN")
  }
}

async function speaks(s: System, address: string, again: string) {
  const { page } = s
  const other = await s.browser.newPage()
  const active = await monitor(page)
  const idle = await monitor(other)
  const terminal = '.mode-toggle button[aria-label="Terminal"]'
  const status = '.xterm-note[role="status"]'
  const input = ".xterm-helper-textarea"
  try {
    await other.goto(page.url())
    // Attach the second viewer last and type there first. Both viewers have
    // recent trusted input when the first recorder asks for the microphone.
    for (const p of [page, other]) {
      await p.bringToFront()
      await p.waitForSelector(terminal)
      await p.click(terminal)
      await shown(p, "Echo Survey the harbor")
    }
    await other.focus(input)
    await other.keyboard.press("Space")
    await page.bringToFront()
    await page.focus(input)
    async function record(command: string) {
      await page.keyboard.type(command)
      await page.keyboard.press("Enter")
      const pressed = performance.now()
      // Out of CPU, the recorder can ask past the three seconds a key allows it, and is refused.
      const refused = `${command} heard 0 bytes (22)`
      const how = await page.waitForFunction(
        (sel, no) =>
          document.querySelector(sel)?.textContent === "Recording"
            ? "recording"
            : document.querySelector(".xterm-rows")?.textContent?.includes(no) && "refused",
        {},
        status,
        refused,
      )
      if ((await how.jsonValue()) === "refused") throw new Skipped(refused)
      await shown(page, `${command} heard audio (SIGTERM)`)
      await page.waitForSelector(status, { hidden: true })
      // The last read may end halfway through a sample.
      const pcm = await Bun.file(`${s.home}/${command}.pcm`).arrayBuffer()
      const samples = new Int16Array(pcm.slice(0, pcm.byteLength & ~1))
      const found = heard(samples)
      const first = tones.indexOf(found[0]?.hz ?? 0)
      const whole = [...tones, ...tones].slice(first, first + 4)
      if (found.length < 4 || found[0]!.ms >= 200 || whole.some((hz, i) => found[i]!.hz !== hz))
        throw new Skipped(`${command} ${JSON.stringify(found)}`)
      return { first, pressed, transition: found[1]!.ms }
    }
    const cold = await record(`RECORD COLD${again}`)
    if (cold.first !== 0) throw new Skipped(`the start of RECORD COLD, by ${cold.first} tones`)
    const stopped = active.frames.length
    const warm = await record(`RECORD WARM${again}`)
    const end = active.frames.length
    // Chrome loops the same WAV continuously while warm. The first tone
    // change places the start on its timeline even for a partial first tone.
    // Allow one step of clock skew, well under the 550 ms recorder delay.
    const elapsed = warm.pressed - active.frames[0]!
    const period = tones.length * step
    const onset = (warm.first + 1) * step - warm.transition
    const error = Math.abs((elapsed % period) - onset)
    assert.ok(
      Math.min(error, period - error) < step,
      `warm audio at ${onset} ms for key at ${elapsed} ms`,
    )
    // At least 300 ms of history must arrive in a burst before live audio.
    assert.ok(active.frames[stopped + 15]! - active.frames[stopped]! < 200, "missing warm history")
    // A process can ask again without a browser key. Leave both panes open
    // past the gesture window and check that curl fails without any bytes.
    await s.until(
      async () => performance.now() - warm.pressed > 3100,
      "the three-second gesture window to expire",
    )
    await Bun.$`hc send ${address} ${`RECORD STALE${again}`}`.env(s.env).quiet()
    await shown(page, `RECORD STALE${again} heard 0 bytes (22)`)
    assert.equal(active.frames.length, end)
    assert.deepEqual(active.stray, [])
    assert.deepEqual(idle.requests, [])
    assert.deepEqual(idle.frames, [])
    assert.deepEqual(active.requests, [true, false, true, false, true, false])
    await page.waitForFunction(
      (sel) => document.querySelector(sel)?.textContent?.includes("Press a key"),
      {},
      status,
    )
    await page.click('.mode-toggle button[aria-label="Chat"]')
  } finally {
    await active.session.detach()
    await other.close()
  }
}
