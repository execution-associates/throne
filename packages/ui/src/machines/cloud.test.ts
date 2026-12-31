import { expect, test, vi } from "vitest"
import { openCloud } from "./cloud.ts"
import { Machines } from "./machines.ts"
import type { CloudSite, Host } from "../linked/host.ts"

test("a tab left open with nobody signed in any more says so, and leads to the sign-in", async () => {
  document.body.innerHTML = '<div id="gate"></div><div id="app"></div>'
  // Deleted meanwhile: the site has no machine to tell of, and knows nobody who asks.
  const unlock = vi.fn()
  const request = vi.fn(
    async () => new Response(null, { status: 401, headers: { "throne-site": "signed_out" } }),
  )
  const site = {
    about: async () => null,
    fetch: request,
    unlock,
    touch: async () => {},
    lock: async () => {},
  } as unknown as CloudSite
  const all = new Machines({ load: async () => ({ order: [], names: {} }), save: async () => {} })
  await all.load()
  const given = {
    id: "m1",
    slug: "sky-abc123",
    name: "Cloud",
    open: false,
    times: { idle: 1, longest: 1 },
  }
  const cloud = openCloud(site, given, { name: "browser" } as Host, all, {
    opened: () => {},
    leave: () => {},
    signOut: () => {},
    lock: () => {},
  })
  cloud.inFront("m1")
  document.dispatchEvent(new Event("visibilitychange"))
  const gate = () => document.getElementById("gate")!.textContent
  await vi.waitFor(() => expect(gate()).toContain("You are no longer signed in"))
  expect(request).toHaveBeenCalledWith(
    "/sky-abc123/api/offers",
    expect.objectContaining({ headers: { "throne-machine": "m1" } }),
  )
  expect(all.get("m1")?.reach).toMatchObject({ at: "locked", signedOut: true })
  expect(gate()).not.toContain("Your agents went on")
  const sign = [...document.querySelectorAll("button")].find(
    (one) => one.textContent === "Sign in",
  )!
  sign.click()
  expect(unlock).toHaveBeenCalled()
})
