import { expect, test } from "vitest"
import { hostedRoute, machinePath } from "./address.ts"

test("hosted machine links have one top-level slug and an optional deep link", () => {
  expect(hostedRoute("/desk-1--home-abc123/agent/t1")).toEqual({
    slug: "desk-1--home-abc123",
    deep: "/agent/t1",
  })
  expect(hostedRoute("/desk-abc123/")?.slug).toBe("desk-abc123")
  expect(hostedRoute("/open/connect")).toEqual({ slug: undefined, deep: undefined })
  const longest = `${"a".repeat(64)}-abc123`
  expect(machinePath(longest)).toBe(`/${longest}/`)
  expect(machinePath(`a${longest}`)).toBeUndefined()
})

test.each([
  "/m/desk-abc123/",
  "/m/cloud/api/jobs",
  "/desk/",
  "/desk-ABC123/",
  "/desk-abc12/",
  "/desk-abc1234/",
  "/desk--home--work-abc123/",
  "/desk--home-work-abc123/",
  "/desk%2Dabc123/",
])("%s is neither a machine address nor an open page", (path) => {
  expect(hostedRoute(path)).toBeNull()
})
