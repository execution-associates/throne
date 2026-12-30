import { afterEach, expect, test, vi } from "vitest"
import type { Heard } from "./worker.ts"

/** A worker that says it has begun, and answers nothing else. */
class Silent extends EventTarget {
  static all: Silent[] = []
  constructor() {
    super()
    Silent.all.push(this)
  }
  postMessage(asked: object) {
    if ("begin" in asked) this.says({ begun: true })
  }
  says(data: Heard) {
    queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", { data })))
  }
  terminate() {}
}
afterEach(() => vi.unstubAllGlobals())

test("nobody waits for the disk of a Linux that has stopped", async () => {
  vi.stubGlobal("Worker", Silent)
  const { startLinux } = await import("./boot.ts")
  const linux = await startLinux({
    files: "/shell/1/",
    disk: "d",
    key: new Uint8Array(64),
    anew: false,
    relay: undefined,
  })
  let settled = 0
  void linux.settle().then(() => settled++)
  await new Promise((done) => setTimeout(done, 20))
  expect(settled).toBe(0)
  Silent.all[0]!.says({ over: "panic" })
  await linux.exited
  // Asked before it stopped, and after.
  void linux.settle().then(() => settled++)
  await new Promise((done) => setTimeout(done, 20))
  expect(settled).toBe(2)
})
