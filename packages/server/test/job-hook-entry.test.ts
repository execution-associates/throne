// Public callbacks still pass through the host/origin guard.
import { expect, test } from "bun:test"
import { Health } from "../src/healthz.ts"
import { listenerEntry } from "../src/listener-entry.ts"
import type { PageTokens } from "../src/page-assets.ts"

const health = new Health(async () => undefined)

const enter = (
  method: string,
  path: string,
  role: "access" | "local" | "bots" = "access",
  headers: Record<string, string> = {},
) => {
  const url = new URL(`https://throne.example${path}`)
  return listenerEntry(
    new Request(url, {
      method,
      headers: { host: url.host, ...headers },
      ...(method === "POST" ? { body: "{}" } : {}),
    }),
    url,
    role,
    { health, verify: async () => undefined },
  )
}

test("only exact MCP Events POSTs bypass Access and never enter on the bot listener", async () => {
  const path = `/hooks/mcp-events/${"a".repeat(41)}_-`
  expect(await enter("POST", path)).toEqual({ caller: undefined })
  expect(await enter("POST", path, "local", { host: "localhost" })).toEqual({ caller: undefined })
  expect(await enter("POST", path, "local", { host: "bad.invalid" })).toMatchObject({ status: 421 })
  expect(await enter("POST", path, "bots")).toMatchObject({ status: 404 })
  expect(await enter("POST", path, "access", { origin: "https://other.example" })).toMatchObject({
    status: 403,
  })
  for (const method of ["GET", "OPTIONS", "PUT", "DELETE"])
    expect(await enter(method, path)).toMatchObject({ status: 403 })
  for (const other of [
    path.slice(0, -1),
    path + "a",
    path + "/",
    path + "/child",
    path.replace("_", "+"),
    path.replace("_", "%5F"),
  ])
    expect(await enter("POST", other)).toMatchObject({ status: 403 })
})

test("a job's webhook enters the Access listener without an assertion, not neighboring paths", async () => {
  expect(await enter("POST", "/hooks/jobs/trg_65bfdd06705f4f4b")).toEqual({ caller: undefined })
  for (const [method, path] of [
    ["GET", "/hooks/jobs/trg_65bfdd06705f4f4b"],
    ["POST", "/hooks/jobs/abc"],
    ["POST", "/hooks/jobs/trg_x/../../api/secrets/values"],
    ["POST", "/hooks/bots/stub/job"],
    ["POST", "/api/jobs"],
  ] as const) {
    expect(await enter(method, path)).toMatchObject({ status: 403 })
  }
})

test("a GET enters for a job's webhook whose own check takes it, and any other is what no webhook is", async () => {
  const takes = "trg_65bfdd06705f4f4b"
  const asked: string[] = []
  const get = async (path: string, method = "GET", role: "access" | "bots" = "access") => {
    const url = new URL(`https://throne.example${path}`)
    const got = await listenerEntry(
      new Request(url, { method, headers: { host: url.host } }),
      url,
      role,
      {
        health,
        verify: async () => undefined,
        takesGet: async (trigger) => (asked.push(trigger), trigger === takes),
      },
    )
    return got instanceof Response
      ? [got.status, await got.text(), [...got.headers].toSorted()]
      : got
  }
  expect(await get(`/hooks/jobs/${takes}?hub.challenge=1`)).toEqual({ caller: undefined })
  expect(await get(`/hooks/jobs/${takes}`, "HEAD")).toEqual({ caller: undefined })
  // One that has no such check, and one that isn't there, are the same as an address that is none.
  const none = await get("/hooks/jobs/abc")
  expect(none).toEqual([403, "forbidden", []])
  expect(await get("/hooks/jobs/trg_0000000000000000")).toEqual(none)
  expect(asked).toEqual([takes, takes, "trg_0000000000000000"])
  for (const path of [
    `/hooks/jobs/${takes}/`,
    `/hooks/jobs/${takes}/x`,
    `/hooks/in/${takes}`,
    `/hooks/bots/${takes}/x`,
    `/api/jobs/${takes}`,
  ])
    expect([path, await get(path)]).toEqual([path, none])
  for (const method of ["PUT", "DELETE", "OPTIONS", "PATCH"])
    expect([method, await get(`/hooks/jobs/${takes}`, method)]).toEqual([method, none])
  expect(asked).toHaveLength(3)
})

test("a page's file enters on its token, naming a caller only when Access's cookie proves one", async () => {
  const person = { email: "person@example.test", commonName: "" }
  const enterPage = (cookie?: string, live = true) => {
    const url = new URL("https://throne.example/page-files/agent/aa/~token/index.html")
    return listenerEntry(
      new Request(url, { headers: { host: url.host, ...(cookie ? { cookie } : {}) } }),
      url,
      "access",
      {
        health,
        verify: async (token) => (token === "signed" ? person : undefined),
        assetTokens: { asset: () => (live ? {} : undefined) } as unknown as PageTokens,
      },
    )
  }
  expect(await enterPage()).toEqual({ caller: undefined })
  expect(await enterPage("CF_Authorization=forged")).toEqual({ caller: undefined })
  expect(await enterPage("a=b; CF_Authorization=signed")).toEqual({ caller: person })
  expect(await enterPage(undefined, false)).toMatchObject({ status: 403 })
})
