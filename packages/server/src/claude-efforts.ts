// The thinking effort Claude Code on this machine starts a model on, from its
// settings (`~/.claude/settings.json`, or `$CLAUDE_CONFIG_DIR`'s): a model's
// own `modelSettings[<id>].effortLevel`, else `effortLevel`. A Chat shows it
// when nothing newer says (no `--effort`, no `/effort`, nothing seen by the tap).
import { readFileSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

export interface ClaudeEfforts {
  readonly default: string | null
  /** By model id, as Claude Code keys `modelSettings`. */
  readonly models: Readonly<Record<string, string>>
}

/** How `/voice` is worked, or that it is off. */
export type ClaudeVoice = "hold" | "tap" | "off"

interface Read {
  readonly efforts: ClaudeEfforts
  readonly voice: ClaudeVoice
}
const none: Read = { efforts: { default: null, models: {} }, voice: "off" }
let held: (Read & { path: string; mtime: number }) | undefined

const settingsPath = () =>
  join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "settings.json")

const level = (value: unknown): string | null =>
  typeof value === "string" && /^[a-z]{1,20}$/.test(value) ? value : null

/** Read again only when the file has changed. */
function settings(path: string): Read {
  let mtime: number
  try {
    mtime = statSync(path).mtimeMs
  } catch {
    return none
  }
  if (held?.path === path && held.mtime === mtime) return held
  let read = none
  try {
    const kept = JSON.parse(readFileSync(path, "utf8")) as {
      effortLevel?: unknown
      modelSettings?: Record<string, { effortLevel?: unknown } | null>
      voice?: { enabled?: unknown; mode?: unknown } | null
      voiceEnabled?: unknown
    }
    const models: Record<string, string> = {}
    for (const [model, one] of Object.entries(kept.modelSettings ?? {})) {
      const set = level(one?.effortLevel)
      if (set) models[model] = set
    }
    // `voiceEnabled` is its older form.
    const on = (kept.voice?.enabled ?? kept.voiceEnabled) === true
    read = {
      efforts: { default: level(kept.effortLevel), models },
      voice: on ? (kept.voice?.mode === "tap" ? "tap" : "hold") : "off",
    }
  } catch {
    // Unreadable or mid-write: nothing to say this time.
  }
  held = { path, mtime, ...read }
  return read
}

export const claudeEfforts = (path: string = settingsPath()): ClaudeEfforts =>
  settings(path).efforts
/** Whether Claude Code here listens (`voice`, code.claude.com/docs/en/voice-dictation), and how. */
export const claudeVoice = (path: string = settingsPath()): ClaudeVoice => settings(path).voice
