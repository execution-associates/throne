import { expect, test } from "bun:test"
import { listenerEntry } from "../src/listener-entry.ts"
import { Health } from "../src/healthz.ts"
import { accessHeader } from "../src/access.ts"

const identity = { email: "member@example.test", commonName: "" }
const health = new Health(async () => undefined)
async function route(
  role: "bots" | "access" | "local",
  headers: Record<string, string> = {},
  path = "/ws/docs/doc_A",
) {
  const url = new URL(path, "http://localhost:8290")
  const request = new Request(url, {
    headers: { host: url.host, upgrade: "websocket", origin: url.origin, ...headers },
  })
  return listenerEntry(request, url, role, {
    health,
    verify: async (token) => (token === "valid" ? identity : undefined),
  })
}

test("Docs upgrades use the listener's origin guard and Access identity and never enter through bots", async () => {
  for (const path of ["/ws/docs/", "/ws/docs/doc_A"]) {
    expect(await route("bots", {}, path)).toMatchObject({ status: 404 })
    expect(await route("access", {}, path)).toMatchObject({ status: 403 })
    expect(await route("local", { origin: "https://elsewhere.example" }, path)).toMatchObject({
      status: 403,
    })
    expect(
      await route("access", { origin: "https://elsewhere.example", [accessHeader]: "valid" }, path),
    ).toMatchObject({ status: 403 })
  }
  expect(await route("access", { [accessHeader]: "valid" })).toMatchObject({
    socket: { doc: "doc_A", caller: identity.email },
  })
  expect(await route("local")).toMatchObject({ socket: { doc: "doc_A", caller: "owner" } })
})

test("the page's streams over one socket: throne's own page alone, on the listeners a page is on", async () => {
  const at = "/ws/live"
  const status = async (...args: Parameters<typeof route>) => {
    const got = await route(...args)
    return got instanceof Response ? got.status : got
  }
  const valid = { [accessHeader]: "valid" }
  expect(await status("local", {}, at)).toEqual({ caller: undefined, live: {} })
  // Behind Access it ends with the assertion, or within the hour, and never at once.
  const minute = 60_000
  for (const [until, least, most] of [
    [undefined, 55, 55],
    [Date.now() + 10 * minute, 10, 10],
    [Date.now() + 24 * 60 * minute, 55, 55],
    [Date.now() - 30_000, 0.5, 0.5],
  ] as const) {
    const url = new URL(at, "http://localhost:8290")
    const headers = { host: url.host, origin: url.origin, upgrade: "websocket", ...valid }
    const got = await listenerEntry(new Request(url, { headers }), url, "access", {
      health,
      verify: async () => ({ ...identity, ...(until === undefined ? {} : { until }) }),
    })
    const { live } = got as { live: { until: number } }
    expect((live.until - Date.now()) / minute).toBeWithin(least - 0.1, most + 0.1)
  }
  expect(await status("bots", {}, at)).toBe(404)
  for (const [role, more] of [
    ["local", {}],
    ["access", valid],
  ] as const) {
    // Another site's page, another program's on this machine, one in a frame without an origin.
    for (const origin of [
      "https://elsewhere.example",
      "http://localhost:9999",
      "null",
      "no address",
    ])
      expect(await status(role, { ...more, origin }, at)).toBe(403)
    // Nobody says whose page it is.
    const bare = new Request(`http://localhost:8290${at}`, {
      headers: { host: "localhost:8290", upgrade: "websocket", ...more },
    })
    const got = await listenerEntry(bare, new URL(bare.url), role, {
      health,
      verify: async (token) => (token === "valid" ? identity : undefined),
    })
    expect(got).toMatchObject({ status: 403 })
  }
  // A name of somebody else's that leads here (DNS rebinding): its page's origin is that name, too.
  const rebound = { host: "elsewhere.example:8290", origin: "http://elsewhere.example:8290" }
  expect(await status("local", rebound, at)).toBe(421)
  expect(await status("bots", rebound, at)).toBe(404)
  // Behind Access the name is no wall, and the assertion is.
  expect(await status("access", rebound, at)).toBe(403)
  expect(await status("access", {}, at)).toBe(403)
  // And no other address is it.
  for (const path of ["/ws/live/", "/ws/live/x", "/ws/lives"])
    expect(await status("local", {}, path)).toEqual({ caller: undefined })
})

test("a recorder GET is local only, and no page can start one", async () => {
  const url = new URL("http://localhost:8290/api/mic?t=t1")
  const recorder = { "x-throne-mic": "1" }
  const get = (role: "local" | "bots" | "access", headers: Record<string, string>) =>
    listenerEntry(new Request(url, { headers: { host: url.host, ...headers } }), url, role, {
      health,
      verify: async () => identity,
    })
  expect(await get("local", recorder)).toEqual({ caller: undefined })
  for (const role of ["access", "bots"] as const)
    expect(await get(role, recorder)).toMatchObject({ status: 404 })
  for (const headers of [
    {},
    { origin: "https://elsewhere.example" },
    { origin: url.origin },
    { "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate" },
    { "sec-fetch-site": "same-site" },
  ]) {
    expect(
      await get("local", Object.keys(headers).length ? { ...recorder, ...headers } : {}),
    ).toMatchObject({ status: 403 })
  }
})
