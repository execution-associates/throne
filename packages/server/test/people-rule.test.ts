// Whom what runs now is done for is the request's to say (src/people.ts). A loop, a job or a turn may
// have been started in the middle of somebody's request, and would be theirs for good: it asks `whom()`.
// So each file that asks `whoAsks()` or `atTheDoor()` is named here, with why it runs inside a request.
import { expect, test } from "bun:test"
import { join } from "node:path"

const allowed: Readonly<Record<string, ReadonlyArray<string>>> = {
  whoAsks: [
    // `runProgram` and `worksFor`: what somebody has started works for them.
    "main.ts",
    "people.ts",
  ],
  atTheDoor: [
    // What may be done (`refusedHere`).
    "people-routes.ts",
    "people.ts",
    // Whether the owner is on their own link, for their claude.ai sessions: a tool's or a route's call.
    "claude-own-sessions.ts",
    // Whose settings, devices and chat a request reads and writes.
    "api-settings.ts",
    "chat.ts",
    "push.ts",
  ],
  // The same, by the key that somebody's own is kept under.
  ownKey: ["api-settings.ts", "parked.ts", "people.ts", "pins.ts"],
}

test("only what runs inside a request asks whose it is", async () => {
  const src = join(import.meta.dir, "../src")
  const files = [...new Bun.Glob("**/*.ts").scanSync(src)]
  for (const [ask, where] of Object.entries(allowed)) {
    const asking: string[] = []
    for (const file of files)
      if (new RegExp(`\\b${ask}\\b`).test(await Bun.file(join(src, file)).text())) asking.push(file)
    expect({ ask, asking: asking.sort() }).toEqual({ ask, asking: where.toSorted() })
  }
})
