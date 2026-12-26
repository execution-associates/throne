// What Claude may do with throne's page while it is open beside a conversation:
// go to another of its pages, and read which one it is on. The page offers these
// as an MCP App's own tools, and tells Claude where the person is each time that
// changes. Neither presses anything: what changes throne stays with throne's own
// tools and the person.
import { Option } from "effect"
import { AppRoute, placeOf } from "../routes.ts"
import { ask, type ToolAnswer } from "./host.ts"

const paths =
  "/now, /agents, /agent/<address>, /agent/<address>/changes, /bots, /bot/<name>, /bot/<name>/<chat|jobs|terminal|setup>, /plan, /plan/<areas|blocked|tasks|review>, /plan/project/<id>, /plan/task/<id>, /jobs, /jobs/<name>, /jobs/<name>/<ui|code|runs|triggers|settings>, /jobs/webhooks, /runs, /runs/<id>, /library, /library/<id>, /log, /settings or /settings/<appearance|agents|models|notifications|connections|server>. A machine's agent has ~ for the slash: /agent/laptop~t7."

export const viewTools = [
  {
    name: "go_to",
    description: `Moves the throne page the person has open to another of its pages, and answers where it landed. Use it instead of opening throne again. It does not check that an agent, bot or job of that name exists: take addresses and names from throne's own tools. Pages: ${paths}`,
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "The page, such as /jobs or /agent/t7." },
      },
      required: ["path"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "where_am_i",
    description:
      "Which page of throne the person has open: its path, and the agent, bot, job, task or other thing it is about.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
] as const

/** A page of throne's, or undefined for an address that is none. */
export const pageAt = (path: unknown): AppRoute | undefined => {
  if (typeof path !== "string" || path.length > 300 || !/^\/(?!\/)[^\s\\#]*$/.test(path))
    return undefined
  const route = Option.getOrUndefined(AppRoute.parse(AppRoute.base() + path))
  return route === undefined || route._tag === "NotFound" ? undefined : route
}

const here = () => (window.location.hash.startsWith("#/") ? window.location.hash.slice(1) : "/now")

/** Where the page is: its path, and what that is of. */
const where = () => {
  const path = here()
  const route = pageAt(path)
  return { path, page: route === undefined ? { kind: "unknown" } : placeOf(route) }
}

const refused = (text: string): ToolAnswer => ({ isError: true, content: [{ type: "text", text }] })
const told = (value: Record<string, unknown>) => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
  structuredContent: value,
})

/** How long the page is given to follow an address, and an old one's redirect. */
const settleMs = 400

/** Runs one of the page's tools. `idle` says why the page cannot, while it cannot. */
export const runViewTool = async (
  name: unknown,
  args: Record<string, unknown>,
  idle: string,
): Promise<ToolAnswer> => {
  if (name !== "go_to" && name !== "where_am_i") return refused(`no such tool: ${String(name)}`)
  if (idle !== "") return refused(idle)
  if (name === "where_am_i") return told(where())
  if (pageAt(args.path) === undefined)
    return refused(`throne has no page ${JSON.stringify(args.path)}. Its pages: ${paths}`)
  const before = here()
  window.location.hash = String(args.path)
  // A timer, not a frame: a panel out of sight draws none.
  await new Promise((resolve) => setTimeout(resolve, settleMs))
  const at = where()
  return at.path === before && args.path !== before
    ? refused(`The page stayed at ${before}: it may hold something the person has not saved.`)
    : told(at)
}

/** Tells Claude where the person is, now and whenever that changes. */
export const reportPlace = (): void => {
  let last = ""
  let timer: ReturnType<typeof setTimeout> | undefined
  const report = () => {
    const at = where()
    if (at.path === last) return
    last = at.path
    void ask("ui/update-model-context", {
      content: [{ type: "text", text: `The person's throne page is at ${at.path}` }],
      structuredContent: at,
    }).catch(() => undefined)
  }
  const soon = () => {
    clearTimeout(timer)
    timer = setTimeout(report, settleMs)
  }
  // The router moves through these two, which no event tells of.
  for (const move of ["pushState", "replaceState"] as const) {
    const native = history[move].bind(history)
    history[move] = (...args) => {
      native(...args)
      soon()
    }
  }
  window.addEventListener("popstate", soon)
  soon()
}
