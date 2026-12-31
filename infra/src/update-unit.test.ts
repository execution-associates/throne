import { expect, test } from "bun:test"
import { updateFiles } from "./update-unit.ts"

test("the grant starts exactly one fixed unprivileged unit", () => {
  const files = updateFiles("worker", "/home/worker")
  expect(files.find((f) => f.id === "Grant")?.content).toBe(
    "worker ALL=(root) NOPASSWD: NOSETENV: /usr/bin/systemctl start --no-block throne-update.service\n",
  )
  const unit = files.find((f) => f.id === "Unit")!.content
  expect(unit).toContain("User=worker\n")
  expect(unit).toContain("Restart=on-failure\nRestartSec=5s\n")
  expect(unit).toContain("NoNewPrivileges=yes\n")
  expect(unit).toContain("ExecStart=/usr/local/sbin/throne-update\n")
  expect(() => updateFiles("root", "/root")).toThrow()
  expect(() => updateFiles("worker ALL", "/home/worker")).toThrow()
  expect(() => updateFiles("worker", "/home/worker\nUser=root")).toThrow()
})
