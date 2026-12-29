// A port for wrangler to serve at. Not one that the kernel gives: it is let go before wrangler takes
// it, and the kernel may give it meanwhile to another run beside this one, whose own proxy then
// answers "Forbidden" here. The kernel gives none below 32768.
//
// The test files run side by side, each in a process of its own, so a port is claimed by a file
// that only one of them can make.
import { rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

/** Longer than any of them runs: a claim older than this is nobody's. */
const oldMs = 30 * 60_000
const claimed: string[] = []
process.on("exit", () => {
  for (const one of claimed) rmSync(one, { force: true })
})
function claim(port: number): boolean {
  const mark = join(tmpdir(), `throne-cloud-port-${port}`)
  try {
    if (Date.now() - statSync(mark).mtimeMs > oldMs) rmSync(mark, { force: true })
  } catch {
    // Nobody has it.
  }
  try {
    writeFileSync(mark, "", { flag: "wx" })
  } catch {
    return false
  }
  claimed.push(mark)
  return true
}

export function freePort(): number {
  for (;;) {
    const port = 10_000 + Math.floor(Math.random() * 22_000)
    if (!claim(port)) continue
    try {
      void Bun.serve({ hostname: "127.0.0.1", port, fetch: () => new Response() }).stop(true)
      return port
    } catch {
      // Somebody's already.
    }
  }
}
