// Everything that can be asked for is in the table of who may (src/people-routes.ts), read out of the
// sources of both thrones: one that is in no list fails here, and is refused to all but the owner.
import { expect, test } from "bun:test"
import { join } from "node:path"
import { action, runAction } from "../src/actions.ts"
import { httpHandler, route } from "../src/http.ts"
import { assistantTools } from "../src/managed/assistant.ts"
import { asWorker, fromDoor } from "../src/people.ts"
import {
  actionsHere,
  guarded,
  refusedHere,
  routesHere,
  socketsHere,
  toolsHere,
} from "../src/people-routes.ts"

const packages = join(import.meta.dir, "../..")
const sources = await Promise.all(
  ["server/src", "cloud/src"].flatMap((folder) =>
    [...new Bun.Glob("**/*.ts").scanSync(join(packages, folder))]
      .filter((file) => file !== "people-routes.ts")
      .map((file) => Bun.file(join(packages, folder, file)).text()),
  ),
)
const found = (pattern: RegExp) =>
  [...new Set(sources.flatMap((text) => [...text.matchAll(pattern)].map((one) => one[1]!)))].sort()
const missing = (names: ReadonlyArray<string>, list: ReadonlyMap<string, unknown>) =>
  names.filter((name) => !list.has(name))

const ann = { id: "a".repeat(20), name: "Ann", owner: false }

test("every action, route and socket is decided on", () => {
  const actions = found(/\baction\(\{\s*name: "(\w+)"/g)
  expect(actions.length).toBeGreaterThan(250)
  expect(missing(actions, actionsHere)).toEqual([])
  const routes = found(/\broute\(\s*["`]((?:\/|\$\{)[^"`]*)["`]/g)
    .flatMap((path) =>
      path.startsWith("${prefix}")
        ? ["/bot/v1/*", "/hooks/jobs/*", "/hooks/bots/*"]
        : [path.replace("${pageFilesPath}", "/page-files/")],
    )
    // The actions' own, which go by their names.
    .filter((path) => !path.includes("${"))
  expect(routes.length).toBeGreaterThan(40)
  expect(missing(routes, routesHere)).toEqual([])
  expect(missing(found(/["`/](\/ws\/[\w-]+)/g), socketsHere)).toEqual([])
})

test("what the cloud's guard answers before any route is decided on too", async () => {
  const guard = await Bun.file(join(packages, "cloud/src/guard.ts")).text()
  // Also one that is written as a pattern.
  const paths = [...guard.replaceAll("\\", "").matchAll(/["^](\/api\/[\w/-]+)/g)].map(
    (one) => one[1]!,
  )
  expect(paths).toContain("/api/browser")
  expect(missing([...paths, "/api/browser/forget"], routesHere)).toEqual([])
})

test("what is in no list, or one person's own, is the owner's alone; all else is everybody's", async () => {
  const asked = (name: string) =>
    action({ name, description: "", method: "GET", path: name, run: () => "done" })
  expect(await runAction(asked("brand_new"), {})).toBe("done")
  await fromDoor(ann, async () => {
    await expect(runAction(asked("brand_new"), {})).rejects.toThrow("Only the owner")
    await expect(runAction(asked("get_quiet_hours"), {})).rejects.toThrow("Only the owner")
    expect(await runAction(asked("list_docs"), {})).toBe("done")
    expect(refusedHere(socketsHere, "/ws/brand-new")).toBeDefined()
  })
})

test("a route is asked for whoever the door says, however many ask at once, and by nothing they send", async () => {
  const handle = httpHandler([
    route("/api/fleet", async () => {
      await Bun.sleep(2)
      return Response.json(refusedHere(actionsHere, "get_quiet_hours") ?? "owner")
    }),
    route("/api/draft", () => Response.json("draft")),
  ])
  const ask = async (path: string, who?: typeof ann) => {
    const request = new Request(`http://throne${path}`, {
      headers: { "x-throne-who": "owner", "throne-who": "owner", person: "owner" },
    })
    const answer = await handle({
      request,
      url: new URL(request.url),
      caller: undefined,
      ...(who ? { who, link: true as const } : {}),
    })
    return [answer.status, JSON.stringify(await answer.json())]
  }
  const all = await Promise.all(
    Array.from({ length: 40 }, (_, n) => ask("/api/fleet", n % 2 ? ann : undefined)),
  )
  for (const [n, [status, said]] of all.entries()) {
    expect(status).toBe(200)
    expect({ n, owner: said === '"owner"' }).toEqual({ n, owner: n % 2 === 0 })
  }
  expect((await ask("/api/draft"))[0]).toBe(200)
  expect((await ask("/api/draft", ann))[0]).toBe(403)
})

test("an agent that works for somebody else loses nothing of what it may do", async () => {
  const asked = (name: string) =>
    action({ name, description: "", method: "GET", path: name, run: () => "done" })
  await asWorker(ann, async () => {
    expect(await runAction(asked("pin_agent"), {})).toBe("done")
    expect(await runAction(asked("brand_new"), {})).toBe("done")
  })
  const handle = httpHandler([route("/api/draft", () => Response.json("draft"))])
  const request = new Request("http://throne/api/draft")
  const entry = { request, url: new URL(request.url), caller: undefined }
  expect((await handle({ ...entry, who: ann })).status).toBe(200)
})

test("a tool that is no action is decided on too, and one in no list is the owner's alone", async () => {
  const names = found(
    /\{\s*name: "(\w+)",\s*(?:title: [^\n]*\n\s*)?description:(?:(?!\bname:)[\s\S])*?inputSchema/g,
  )
  expect(names).toContain("inbox_answer")
  expect(names.filter((name) => !actionsHere.has(name) && !toolsHere.has(name))).toEqual([])
  const tool = (name: string) => guarded({ name, run: async () => "done" })
  await fromDoor(ann, async () => {
    expect(await tool("ask_user").run()).toBe("done")
    for (const name of ["open_throne", "brand_new"])
      await expect(tool(name).run()).rejects.toThrow("Only the owner")
  })
  expect(await tool("brand_new").run()).toBe("done")
})

test("a guest's assistant is offered no tool that would refuse them", () => {
  // Its list is closed (managed/assistant.ts): chat's own tools, all refused to a guest, are not on it.
  const offered = Object.keys(assistantTools)
  expect(offered.length).toBeGreaterThan(15)
  expect(
    offered.filter((name) => (actionsHere.get(name) ?? toolsHere.get(name)) === "later"),
  ).toEqual([])
  expect(offered.filter((name) => name.startsWith("chat_"))).toEqual([])
})
