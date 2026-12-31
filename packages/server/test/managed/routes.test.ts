// Every route, and whether the link carries it. The journey asks the running throne for all of
// its actions and has each of them decided on; here is what the decisions rest on.
import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { personActions } from "@throne/chat-server"
import { action, notActions } from "../../src/actions.ts"
import { botAccess } from "../../src/bot-tools.ts"
import {
  decide,
  linkAccess,
  linkRoutes,
  linkSocket,
  linkSockets,
  refusedRoutes,
  undecided,
} from "../../src/managed/routes.ts"

const actions = [
  action({ name: "list_docs", description: "", method: "GET", path: "docs", run: () => 0 }),
  action({
    name: "update_doc",
    description: "",
    method: "PATCH",
    path: "docs/:id",
    run: () => 0,
  }),
  action({
    name: "read_secret",
    description: "",
    method: "GET",
    path: "secrets/read",
    run: () => 0,
  }),
  action({ name: "brand_new", description: "", method: "GET", path: "brand/new", run: () => 0 }),
]
const why = (method: string, path: string) => {
  const decision = decide(method, path, actions)
  return decision.ok ? decision.url.pathname + decision.url.search : decision.why
}

test("only what is listed as open goes through, however its address is spelled", () => {
  expect(why("GET", "/api/docs?a=1")).toBe("/api/docs?a=1")
  // A HEAD is its own question, which the page asks of a page alone.
  expect(why("HEAD", "/api/docs")).toBe("unknown")
  expect(why("HEAD", "/api/file/raw?path=/x")).toBe("unknown")
  expect(why("HEAD", "/api/pages/t1/p1")).toBe("/api/pages/t1/p1")
  expect(why("PATCH", "/api/docs/a%2Fb")).toBe("/api/docs/a%2Fb")
  expect(why("POST", "/api/docs")).toBe("unknown")
  // One nobody decided on is refused, and so is every spelling of one that was refused.
  expect(why("GET", "/api/brand/new")).toBe("undecided")
  for (const path of [
    "/api/secrets/read",
    "/api//secrets/read",
    "/api/%73ecrets/read",
    "/api/secrets/read/",
    "/api/docs/../secrets/read",
    "/api/docs/%2e%2e/secrets/read",
  ])
    expect(why("GET", path)).toBe("secret")
  for (const path of [
    "",
    "/",
    "/mcp",
    "/bot-mcp",
    "/gw/x",
    "/llm/v1/messages",
    "/hooks/in/src_x",
    "/api",
    "/api/",
    "//elsewhere/api/docs",
    "https://elsewhere/api/docs",
    "\\\\elsewhere/api/docs",
    "/api/%",
    "/page-files/x",
  ])
    expect(why("GET", path)).toBe("unknown")
})

test("the routes that are no actions: each is on the list or refused by name", () => {
  /** A parameter by any name. */
  const plain = (path: string) => path.replaceAll(/:\w+/g, ":")
  const listed = (path: string) =>
    path in refusedRoutes ||
    linkRoutes.some((one) => plain(one.path) === plain(path) || one.path.startsWith(`${path}/`))
  // The fleet is an action too, whose stream has the same address.
  for (const { path } of notActions)
    if (path !== "fleet") expect({ path, decided: listed(path) }).toEqual({ path, decided: true })
  for (const one of personActions)
    expect({ path: one.path, decided: listed(`chat/${one.path}`) }).toEqual({
      path: one.path,
      decided: true,
    })
})

test("never over the link: secrets' values, who reaches throne, new machines, and updates", () => {
  for (const [method, path, reason] of [
    ["GET", "/api/mic", "agents"],
    ["GET", "/api/secrets/values", "secret"],
    ["POST", "/api/shares", "trust"],
    ["GET", "/api/cloudflare", "trust"],
    ["POST", "/api/job-sdk/step", "agents"],
    ["POST", "/api/chat-queue/mine/take", "agents"],
  ] as const)
    expect(why(method, path)).toBe(reason)
  for (const name of ["read_secret", "read_login", "reveal_bot_env", "unmask_secret", "set_secret"])
    expect(linkAccess[name]).toBe("secret")
  for (const name of [
    "set_access_settings",
    "connect_access",
    "update_access",
    "add_machine",
    "remove_machine",
    "set_server_settings",
  ])
    expect(linkAccess[name]).toBe("trust")
  expect(linkAccess.update_claude_updates).toBe("updates")
  expect(why("GET", "/api/agent-asks/ask_1/wait")).toBe("unknown")
  expect(why("POST", "/api/draft/mine/result")).toBe("unknown")
})

test("every action the bots' table knows is decided on here", () => {
  expect(undecided(Object.keys(botAccess))).toEqual([])
})

test("sockets have a list of their own: each one throne serves is on it, and nothing like them", () => {
  // The addresses throne opens a socket at, from the two places that do.
  const served = new Set(
    ["main.ts", "listener-entry.ts"].flatMap((file) => {
      const source = readFileSync(join(import.meta.dir, "../../src", file), "utf8")
      return [...source.matchAll(/(?:"|\/\^)((?:\\?\/)ws(?:\\?\/)[^"$]*?)(?:"|\$|\/\()/g)].map(
        ([, at]) =>
          at!
            .replaceAll("\\", "")
            .replace(/\(\[\^\/\]\+\)|\/$/, (end) => (end === "/" ? "" : ":doc")),
      )
    }),
  )
  expect([...served].map((at) => at.replace(/^\/ws\/docs$/, "/ws/docs/:doc")).sort()).toEqual(
    expect.arrayContaining(Object.keys(linkSockets).sort()),
  )
  for (const at of served)
    expect(Object.keys(linkSockets).some((one) => one === at || one.startsWith(`${at}/`))).toBe(
      true,
    )
  const open = (path: string) => linkSocket(new URL(path, "https://throne"))
  expect(["/ws/term?t=t1", "/ws/mods?t=t1", "/ws/docs/doc_1"].map(open)).toEqual([true, true, true])
  expect(
    [
      "/ws",
      "/ws/",
      "/ws/term/x",
      "/ws/termx",
      "/ws/docs",
      "/ws/docs/a/b",
      "/ws/other",
      "/ws/live",
    ].map(open),
  ).toEqual(Array(8).fill(false))
})

test("the checked-in decisions name every route by method, and none that throne answers is left to chance", () => {
  const lines = readFileSync(join(import.meta.dir, "policy.txt"), "utf8")
    .trim()
    .split("\n")
  expect(new Set(lines.map((line) => line.split(" ").slice(0, 2).join(" "))).size).toBe(
    lines.length,
  )
  for (const line of lines)
    expect(line).toMatch(
      /^\/\S* (?:GET|HEAD|POST|PUT|PATCH|DELETE) (?:open|refused: [a-z]+(?:, open to guests)?)$/,
    )
  // Nobody has yet to decide on an action, and nothing outside /api is ever open.
  expect(lines.filter((line) => line.endsWith("undecided"))).toEqual([])
  expect(lines.filter((line) => line.endsWith("open") && !line.startsWith("/api/"))).toEqual([])
})

test("each place that files an ask of throne's own is decided on: whether its yes does something", () => {
  const root = join(import.meta.dir, "../../src")
  const found = [...new Bun.Glob("**/*.ts").scanSync(root)]
    .flatMap((file) => {
      const calls = readFileSync(join(root, file), "utf8").match(/(?:[aA]sks|agentAsks)\.create\(/g)
      return calls ? [`${file} ${calls.length}`] : []
    })
    .sort()
  expect(found).toEqual([
    // An agent's: the answer is typed to it.
    "agent-asks-http.ts 2",
    // Alerts, which only say something.
    "main.ts 3",
    // An agent's own permission prompt, which the link may answer (answer_permission).
    "permission-asks.ts 1",
    // A yes shares: refused over the link (main.ts, `acts`).
    "shares.ts 1",
  ])
})
