import { expect, test } from "vitest"
import { typed } from "./typed.ts"

/** A terminal by a clock of the test's own: what it shows and runs from each moment on. */
const terminal = (after: ReadonlyArray<readonly [ms: number, program: string, screen: string]>) => {
  let clock = 0
  let sent: number | undefined
  const asked: string[] = []
  const now = () => {
    const since = sent === undefined ? -1 : clock - sent
    return after.findLast(([ms]) => ms <= since) ?? ([0, "sh", "~ ⇒"] as const)
  }
  const ask = async (method: string) => {
    asked.push(method)
    if (method === "terminal.send") sent = clock
    const [, name, text] = now()
    return method === "terminal.read" ? { text: `${text}\n\n\n` } : { foreground: { name } }
  }
  return {
    asked,
    at: () => clock,
    go: (seconds: number, text?: string) =>
      typed(
        ask as never,
        { terminal: "t1", seconds, ...(text === undefined ? {} : { text }) },
        async (ms) => void (clock += ms),
        () => clock,
      ),
  }
}

test("the screen comes back as the command has ended, and not at its prompt from before", async () => {
  const one = terminal([
    [0, "sh", "~ ⇒ apk add x"],
    [100, "apk", "~ ⇒ apk add x\n(1/1)"],
    [3000, "sh", "~ ⇒ apk add x\n(1/1)\nOK\n~ ⇒"],
  ])
  expect(await one.go(8, "apk add x")).toEqual({
    text: "~ ⇒ apk add x\n(1/1)\nOK\n~ ⇒",
    ended: true,
  })
  expect(one.at()).toBeGreaterThanOrEqual(3000)
  expect(one.at()).toBeLessThan(4000)
})

test("a script is the shell by its name, and has ended when there is a prompt again", async () => {
  const one = terminal([
    [0, "sh", "~ ⇒ sh count.sh"],
    [100, "sh", "~ ⇒ sh count.sh\n1"],
    [1100, "sh", "~ ⇒ sh count.sh\n1\n2"],
    [2100, "sh", "~ ⇒ sh count.sh\n1\n2\n~ ⇒"],
  ])
  expect(await one.go(8, "sh count.sh")).toMatchObject({ ended: true })
  expect(one.at()).toBeGreaterThanOrEqual(2100)
})

test("what goes on is answered in time, and what waits for keys once it has drawn", async () => {
  const slow = terminal([[0, "make", "~ ⇒ make\ncc one.c"]])
  expect(await slow.go(5, "make")).toMatchObject({ ended: false })
  expect(slow.at()).toBeGreaterThanOrEqual(5000)
  expect(slow.at()).toBeLessThan(5500)
  const editor = terminal([[0, "vi", "~\n~\nnotes.txt"]])
  expect(await editor.go(60, "vi notes.txt")).toEqual({ text: "~\n~\nnotes.txt", ended: false })
  expect(editor.at()).toBeLessThan(2000)
})

test("without a line nothing is typed", async () => {
  const one = terminal([])
  expect(await one.go(60)).toEqual({ text: "~ ⇒", ended: true })
  expect(one.asked).not.toContain("terminal.send")
  expect(one.at()).toBeLessThan(1000)
})
