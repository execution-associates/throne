import { expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { claudeVoice } from "../src/claude-efforts.ts"

test("Claude Code's voice input is as its settings say, in either form, and off otherwise", async () => {
  const dir = await mkdtemp(join(tmpdir(), "throne-voice-"))
  try {
    const read = async (name: string, text: string) => {
      await writeFile(join(dir, name), text)
      return claudeVoice(join(dir, name))
    }
    expect(claudeVoice(join(dir, "none"))).toBe("off")
    expect(await read("a", `{"voice":{"enabled":true,"mode":"hold"}}`)).toBe("hold")
    expect(await read("b", `{"voice":{"enabled":true,"mode":"tap"}}`)).toBe("tap")
    expect(await read("c", `{"voiceEnabled":true}`)).toBe("hold")
    expect(await read("d", `{"voice":{"enabled":false},"voiceEnabled":true}`)).toBe("off")
    expect(await read("e", `{}`)).toBe("off")
    expect(await read("f", `{"voice":`)).toBe("off")
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
