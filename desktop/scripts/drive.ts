// Drives the built desktop app as a person would, in this sandbox: WebKitGTK's own WebDriver, a
// screen of its own, and a home of its own. One JSON command a line on stdin, one answer a line
// on stdout. `scripts/journey.ts` in the site's repository uses it, with a real relay and a real
// machine at the other ends.
//
//   bun desktop/scripts/drive.ts <folder for the app's home>
//
// Needs xvfb, dbus and webkit2gtk-driver (apt), and tauri-driver (cargo install).
import { mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { createInterface } from "node:readline"

const home = resolve(process.argv[2] ?? ".dev/drive")
const binary = resolve(import.meta.dir, "../src-tauri/target/debug/throne-desktop")
const display = `:${70 + Math.floor(Math.random() * 20)}`
const port = 20_000 + Math.floor(Math.random() * 10_000)
await rm(home, { recursive: true, force: true })
for (const dir of ["bin", "run"]) await mkdir(join(home, dir), { recursive: true, mode: 0o700 })
// What the app opens in the person's browser is kept for whoever drives it.
const opened = join(home, "opened")
await writeFile(join(home, "bin/xdg-open"), `#!/bin/sh\nprintf '%s\\n' "$1" >>'${opened}'\n`, {
  mode: 0o755,
})
const env = {
  HOME: home,
  XDG_RUNTIME_DIR: join(home, "run"),
  LANG: "C.UTF-8",
  DISPLAY: display,
  LIBGL_ALWAYS_SOFTWARE: "1",
  WEBKIT_DISABLE_COMPOSITING_MODE: "1",
  PATH: `${home}/bin:${homedir()}/.cargo/bin:/usr/local/bin:/usr/bin:/bin`,
}
const quiet = { env, stdin: "ignore", stdout: "ignore", stderr: "ignore" } as const
const children = [
  Bun.spawn(["Xvfb", display, "-screen", "0", "1400x900x24"], quiet),
  Bun.spawn(
    [
      "dbus-run-session",
      "--",
      "tauri-driver",
      "--port",
      String(port),
      "--native-port",
      String(port + 1),
    ],
    { ...quiet, detached: true },
  ),
]

let session = ""
const call = async (method: string, path: string, body?: unknown): Promise<unknown> => {
  const answer = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const { value } = (await answer.json()) as { value: { error?: string; message?: string } | null }
  if (value?.error) throw new Error(`${value.error}: ${value.message}`)
  return value
}
const elementKey = "element-6066-11e4-a52e-4f735466cecf"
const at = (path = "") => `/session/${session}${path}`
const find = async (xpath: string) =>
  (
    (await call("POST", at("/element"), { using: "xpath", value: xpath })) as Record<string, string>
  )[elementKey]!

const commands: Record<string, (args: Record<string, string>) => Promise<unknown>> = {
  async start() {
    for (let tried = 0; ; tried++) {
      try {
        const made = (await call("POST", "/session", {
          capabilities: {
            alwaysMatch: { "tauri:options": { application: binary, args: ["--linked"] } },
          },
        })) as { sessionId: string }
        session = made.sessionId
        break
      } catch (error) {
        if (tried > 20) throw error
        await Bun.sleep(300)
      }
    }
    for (const end = Date.now() + 20_000; Date.now() < end; await Bun.sleep(200)) {
      for (const handle of (await call("GET", at("/window/handles"))) as string[]) {
        await call("POST", at("/window"), { handle })
        if (String(await call("GET", at("/url"))).includes("/linked/")) return true
      }
    }
    throw new Error("no window for machines behind a site")
  },
  /** A function body, run in the page. */
  run: ({ script }) => call("POST", at("/execute/sync"), { script: script!, args: [] }),
  click: async ({ xpath }) => call("POST", at(`/element/${await find(xpath!)}/click`), {}),
  type: async ({ xpath, text }) =>
    call("POST", at(`/element/${await find(xpath!)}/value`), { text }),
  shot: async ({ file }) => {
    await writeFile(file!, Buffer.from(String(await call("GET", at("/screenshot"))), "base64"))
    return file
  },
  opened: async () => (await readFile(opened, "utf8").catch(() => "")).trim().split("\n").at(-1),
}

for await (const line of createInterface({ input: process.stdin })) {
  if (line.trim() === "") continue
  const { do: name, ...args } = JSON.parse(line) as Record<string, string>
  let answer: unknown
  try {
    answer = { ok: await commands[name!]!(args) }
  } catch (error) {
    answer = { error: error instanceof Error ? error.message : String(error) }
  }
  process.stdout.write(`${JSON.stringify(answer)}\n`)
}
if (session) await call("DELETE", at()).catch(() => undefined)
for (const child of children) child.kill()
try {
  process.kill(-children[1]!.pid, "SIGTERM")
} catch {}
process.exit(0)
