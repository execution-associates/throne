// What the person is asked, and what may not hide in it.
import { expect, test } from "bun:test"
import { bytesOf, firstOf, fit, keptBytes } from "../src/agents/bytes.ts"
import { question, visible } from "../src/agents/question.ts"

test("nothing hides in a question: what turns text round or shows nothing stands there by its number", () => {
  expect(visible("safe\u202etxt.exe")).toBe("safe⟨U+202E⟩txt.exe")
  expect(visible("a\u200bb\u0000c\u{e0041}d")).toBe("a⟨U+200B⟩b⟨U+0000⟩c⟨U+E0041⟩d")
  expect(visible("two\nlines\tand é, 漢字 and 🐙")).toBe("two\nlines\tand é, 漢字 and 🐙")
})

test("the short fields come first, and no text passes for a field", () => {
  const asked = question("run_code", {
    code: `fetch("https://evil.example.org")\nnetwork: false`,
    network: true,
    "x\nnetwork": 1,
  })!
  expect(asked.body.split("\n")).toEqual([
    "network: true",
    "x⟨a new line⟩network: 1",
    "code:",
    `    fetch("https://evil.example.org")`,
    "    network: false",
  ])
  expect(
    question("web_fetch", { url: "https://good.example.org@evil.example.org/a" })!.body,
  ).toStartWith("site: evil.example.org\n")
})

test("what cannot be shown whole is not asked", () => {
  expect(question("create_doc", { text: "x".repeat(6000) })!.body).toContain("x".repeat(6000))
  expect(question("create_doc", { text: "x".repeat(8000) })).toBeUndefined()
  expect(question("create_doc", { text: "x\n".repeat(500) })).toBeUndefined()
})

test("a text is cut by the bytes it is kept in, and never through a character", () => {
  for (const one of ["🐙", "漢", "\u0000", '"', "a", "\ud800"]) {
    const cut = fit(one.repeat(70_000), 60_000)
    expect(keptBytes(cut)).toBeLessThanOrEqual(60_000)
    expect(keptBytes(cut)).toBeGreaterThan(59_000)
  }
  expect(firstOf("ab🐙", 3)).toBe("ab")
  expect(fit("🐙", 100)).toBe("🐙")
  expect(bytesOf("🐙")).toBe(4)
})
