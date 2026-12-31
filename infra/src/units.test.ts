import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { join } from "node:path"
import { installKind, unit } from "./units.ts"

const templates = join(import.meta.dir, "../../deploy/host")
const worker = { user: "worker", home: "/home/worker", uid: 1001 }
const dir = `${worker.home}/.local/share/throne`
// The complete units rendered by v13.20.0 for this account.
const digest = {
  "throne-tap": "58b00eb8c2dd39bdf23804e697c1d520aa4f6960152979e29c0ee19e28c8aeea",
  "throne-llm": "3fc2f650f01d1596eb3aa84c9d5a5ee78277d631514e1b680dc5595594b66e2f",
}

for (const published of [false, true]) {
  const kind = installKind(published, worker, dir)
  const origin = published ? "installer" : "source"
  test(`${origin} keeps both proxy units byte-identical to v13.20.0`, () => {
    for (const name of ["throne-tap", "throne-llm"] as const) {
      expect(
        createHash("sha256")
          .update(unit(templates, name, worker, dir, kind))
          .digest("hex"),
      ).toBe(digest[name])
    }
  })

  test(`${kind} sets the server's installation kind and restart policy`, () => {
    expect(kind).toBe(published ? "service" : "source")
    const server = unit(templates, "throne", worker, dir, kind)
    expect(server).toContain(`Environment=THRONE_INSTALL_KIND=${kind}\n`)
    expect(server).toContain(published ? "Restart=always\n" : "Restart=on-failure\n")
    expect(server.includes("StartLimitIntervalSec=0\n")).toBe(published)
  })
}

test("unsupported published installs still render the server without managed updates", () => {
  for (const [account, path] of [
    [{ ...worker, user: "first.last" }, dir],
    [{ ...worker, home: "/home/user@example" }, "/home/user@example/.local/share/throne"],
    [{ ...worker, uid: 0 }, dir],
    [worker, "/opt/throne"],
  ] as const) {
    const kind = installKind(true, account, path)
    expect(kind).toBe("unsupported")
    const server = unit(templates, "throne", account, path, kind)
    expect(server).toContain("Environment=THRONE_INSTALL_KIND=unsupported\n")
    expect(server).toContain(`User=${account.user}\n`)
    expect(server).toContain(`ExecStart=${path}/throne\n`)
    expect(server).toContain("Restart=on-failure\n")
    expect(server).not.toContain("StartLimitIntervalSec=0")
    expect(installKind(false, account, path)).toBe("source")
  }
})
