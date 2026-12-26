// Every name throne's page inside Claude can be sent to (packages/ui/src/embed/find.ts):
// agents, bots, jobs, Plan's things and docs, each with its page. The lists the UI
// itself reads run to megabytes over the connector; this is the names alone.
export type Name = readonly [kind: string, name: string, path: string]

type Row = Record<string, unknown>

const at = (...parts: ReadonlyArray<unknown>) =>
  `/${parts.map((one) => encodeURIComponent(String(one))).join("/")}`
const rowsOf = (body: Row, key: string) => (Array.isArray(body[key]) ? (body[key] as Row[]) : [])
const live = (one: Row) => one.archived !== true && one.closedAt == null

const lists: ReadonlyArray<readonly [path: string, names: (body: Row) => ReadonlyArray<Name>]> = [
  [
    "/api/fleet",
    (body) =>
      rowsOf(body, "terminals").map((one) => {
        const title = String(one.title || one.name || one.program || one.address)
        return [
          "agent",
          title,
          at("agent", one.name ?? String(one.address).replaceAll("/", "~")),
        ] as const
      }),
  ],
  [
    "/api/bots",
    (body) => rowsOf(body, "bots").map((one) => ["bot", String(one.name), at("bot", one.name)]),
  ],
  [
    "/api/jobs",
    (body) => rowsOf(body, "jobs").map((one) => ["job", String(one.name), at("jobs", one.name)]),
  ],
  [
    "/api/plan",
    (body) => [
      ...rowsOf(body, "areas")
        .filter(live)
        .map((one) => ["area", String(one.name), at("plan", "area", one.id)] as const),
      ...rowsOf(body, "projects")
        .filter(live)
        .map((one) => ["project", String(one.name), at("plan", "project", one.id)] as const),
      ...rowsOf(body, "tasks")
        .filter(live)
        .map((one) => ["task", String(one.title), at("plan", "task", one.id)] as const),
    ],
  ],
  [
    "/api/docs",
    (body) =>
      rowsOf(body, "docs")
        .filter(live)
        .map((one) => ["doc", String(one.title), at("library", one.id)]),
  ],
  [
    "/api/library/pages",
    (body) =>
      rowsOf(body, "pages").map((one) => [
        "page",
        String(one.title),
        at("library", "page", one.page, one.id),
      ]),
  ],
  [
    "/api/parked",
    (body) =>
      rowsOf(body, "parked").map((one) => ["archived", String(one.title), at("parked", one.id)]),
  ],
]

/** The names, from the UI's own routes. A list that fails is left out, and said. */
export const namesOf = async (
  read: (path: string) => Promise<Response>,
): Promise<{ readonly names: ReadonlyArray<Name>; readonly missing: ReadonlyArray<string> }> => {
  const missing: string[] = []
  const found = await Promise.all(
    lists.map(async ([path, names]) => {
      try {
        const answer = await read(path)
        if (!answer.ok) throw new Error(String(answer.status))
        return names((await answer.json()) as Row)
      } catch {
        missing.push(path.slice("/api/".length))
        return []
      }
    }),
  )
  return { names: found.flat(), missing }
}
