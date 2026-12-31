import { expect, test } from "bun:test"
import { mkdtempSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { installMic } from "../src/mic-shim.ts"

const args = ["-f", "S16_LE", "-r", "16000", "-c", "1", "-t", "raw"]

test("the sh recorder probes without a request, and encodes the terminal for a direct curl GET", async () => {
  const home = mkdtempSync(join(tmpdir(), "throne-record-"))
  expect(installMic(home)).toBe(true)
  const requests: string[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      requests.push(
        `${request.method} ${request.headers.get("x-throne-mic")} ${new URL(request.url).searchParams.get("t")}`,
      )
      return new Response(Buffer.from([0, 1, 255, 128]))
    },
  })
  try {
    const env = {
      HOME: home,
      PATH: "/usr/bin:/bin",
      THRONE_MIC_URL: `${server.url}api/mic`,
      HC_TERMINAL_ID: "a+b c&z=#",
      http_proxy: "http://127.0.0.1:1",
    }
    const run = (...words: string[]) =>
      Bun.spawn(["/bin/sh", join(home, ".throne/mic/bin/arecord"), ...words], {
        env,
        stdout: "pipe",
      })
    expect(await run("--version").exited).toBe(0)
    const probe = run(...args, "/dev/null")
    await Bun.sleep(160)
    expect(probe.exitCode).toBeNull()
    probe.kill("SIGTERM")
    await probe.exited
    expect(requests).toHaveLength(0)
    const child = run(...args, "-q", "-")
    expect([...(await new Response(child.stdout).bytes())]).toEqual([0, 1, 255, 128])
    expect(await child.exited).toBe(0)
    expect(requests).toEqual([`GET 1 ${env.HC_TERMINAL_ID}`])
  } finally {
    server.stop(true)
  }
})

test("anything else goes to the next real arecord without recursion, or fails plainly", () => {
  const home = mkdtempSync(join(tmpdir(), "throne-record-"))
  expect(installMic(home)).toBe(true)
  const bin = join(home, ".throne/mic/bin")
  symlinkSync(bin, join(home, "alias"))
  const env = {
    PATH: `${bin}/:${home}/alias:${home}`,
    THRONE_MIC_URL: "here",
    HC_TERMINAL_ID: "t1",
  }
  const run = (argv: string[], override: Record<string, string> = {}) =>
    Bun.spawnSync(["/bin/sh", join(bin, "arecord"), ...argv], {
      env: { ...env, ...override },
      timeout: 1500,
    })
  const missing = run(["another"])
  expect(missing.exitCode).toBe(1)
  expect(missing.stderr.toString()).toBe("arecord: no microphone here\n")
  writeFileSync(join(home, "arecord"), '#!/bin/sh\nprintf "<%s>" "$@"\n', { mode: 0o700 })
  for (const argv of [
    ["--version", "extra"],
    [...args, "-q", "file with spaces"],
    [...args, "-q", "-", "extra"],
    ["-f S16_LE", ...args.slice(2), "-q", "-"],
  ])
    expect(run(argv).stdout.toString()).toBe(argv.map((word) => `<${word}>`).join(""))
  for (const key of ["HC_TERMINAL_ID", "THRONE_MIC_URL"])
    expect(run(["--version"], { [key]: "" }).stdout.toString()).toBe("<--version>")
})
