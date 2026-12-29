import { afterEach, expect, test, vi } from "vitest"
import { readRegistry } from "./npm.ts"

afterEach(() => vi.unstubAllGlobals())
const asks = (path: string, init: RequestInit = {}) =>
  new Request(`http://registry.npmjs.org${path}`, init)

test("the registry is read as nobody, there alone, and never written to", async () => {
  const sent: Array<[string, RequestInit]> = []
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    sent.push([url, init])
    return new Response("{}", { headers: { "content-length": "999" } })
  })
  const accept = "application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8, */*"
  const got = await readRegistry(
    asks("/@scope%2fone?write=true", {
      headers: { accept, authorization: "Bearer npm_x", cookie: "a=b", "npm-command": "install" },
    }),
  )
  expect(await got.text()).toBe("{}")
  expect(got.headers.has("content-length")).toBe(false)
  const [[url, init]] = sent as [[string, RequestInit]]
  expect(url).toBe("https://registry.npmjs.org/@scope%2fone?write=true")
  expect(init.headers).toEqual({ accept })
  expect(init).toMatchObject({
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
  })
  // An address can't turn it to another host, nor a header make the browser ask first.
  await readRegistry(asks("//evil.example/x", { headers: { accept: `a"${"b".repeat(200)}` } }))
  expect(new URL(sent[1]![0]).host).toBe("registry.npmjs.org")
  expect(sent[1]![1].headers).toEqual({})
  for (const method of ["PUT", "POST", "DELETE"])
    expect((await readRegistry(asks("/one", { method }))).status).toBe(405)
  expect(sent).toHaveLength(2)
})

test("npm reads where an archive is as the registry says it, and others where they can have it", async () => {
  const says = '{"dist":{"tarball":"https://registry.npmjs.org/one/-/one-1.0.0.tgz"}}'
  vi.stubGlobal("fetch", async () => Response.json(JSON.parse(says)))
  const read = async (agent: string) =>
    (await readRegistry(asks("/one", { headers: { "user-agent": agent } }))).text()
  expect(await read("npm/11.2.0 node/v24.0.0 linux arm64")).toBe(says)
  expect(await read("pnpm/10.0.0 npm/? node/v24.0.0")).toBe(says.replace("https", "http"))
})

test("an answer ends where it is too large or takes too long", async () => {
  vi.stubGlobal(
    "fetch",
    async () =>
      new Response(new Uint8Array(3000), {
        headers: { "content-type": "application/octet-stream" },
      }),
  )
  await expect(
    (await readRegistry(asks("/one"), { bytes: 2999, ms: 1000 })).arrayBuffer(),
  ).rejects.toThrow("too large")
  expect(
    (await (await readRegistry(asks("/one"), { bytes: 3000, ms: 1000 })).arrayBuffer()).byteLength,
  ).toBe(3000)
  vi.stubGlobal(
    "fetch",
    (_: string, { signal }: RequestInit) =>
      new Promise((_done, fail) => signal!.addEventListener("abort", () => fail(signal!.reason))),
  )
  await expect(readRegistry(asks("/one"), { bytes: 9, ms: 20 })).rejects.toThrow()
})
