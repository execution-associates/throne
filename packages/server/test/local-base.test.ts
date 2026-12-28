import { expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { localBase } from "../src/local-base.ts"

test("a command finds throne where it was told, else where the service listens, else the default", () => {
  const dir = mkdtempSync(join(homedir(), "throne-base-"))
  try {
    const file = join(dir, "throne.env")
    expect(localBase({}, file)).toBe("http://127.0.0.1:8390")
    writeFileSync(file, "THRONE_DATABASE_URL=postgres://x:9999/y\nTHRONE_PORT=8290\n")
    expect(localBase({}, file)).toBe("http://127.0.0.1:8290")
    expect(localBase({ THRONE_PORT: "8123" }, file)).toBe("http://127.0.0.1:8123")
    expect(localBase({ THRONE_URL: "http://10.0.0.1:1/", THRONE_PORT: "8123" }, file)).toBe(
      "http://10.0.0.1:1",
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
