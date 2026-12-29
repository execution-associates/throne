import { expect, test } from "vitest"
import { onSite, whyFrom } from "./why.ts"

test("a site's reason is its words, with a way that stays on the site", () => {
  const why = { title: "Closed", text: "Until Monday.", path: "/hours?from=open", label: "Hours" }
  expect(whyFrom(why)).toEqual(why)
  expect(onSite(why.path, "https://site.example")).toBe("https://site.example/hours?from=open")
  for (const path of [
    "https://evil.example/",
    "//evil.example",
    "/\\evil.example",
    "javascript:x",
    "",
  ]) {
    expect(whyFrom({ ...why, path }), path).toEqual({ title: "Closed", text: "Until Monday." })
    expect(onSite(path, "https://site.example"), path).toBeUndefined()
  }
})

test("a site that says none, or none that can be read, has none", () => {
  for (const given of [undefined, null, {}, "Closed", { title: "Closed" }, { title: 1, text: 2 }])
    expect(whyFrom(given)).toBeUndefined()
})
