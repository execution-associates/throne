// What Claude may do with throne's page while it is open beside a conversation:
// go to another of its pages, scroll it, and read what is on it. The page offers
// these as an MCP App's own tools, each done in one call from the words the person
// said, and tells Claude where they are and what they see each time that changes.
// None presses a button or fills a field: what changes throne stays with throne's
// own tools and the person.
import { Option } from "effect"
import { AppRoute, placeOf } from "../routes.ts"
import { find, score, type Named } from "./find.ts"
import { ask, type ToolAnswer } from "./host.ts"
import { differs, picture } from "./picture.ts"
import { elementOf, glow, inView, outline, scroller, stage, withText } from "./outline.ts"

const paths =
  "/now, /agents, /agent/ID (a machine's: /agent/laptop~t7), /agent/ID/changes, /bots, /bot/NAME, /bot/NAME/(chat|jobs|setup), /jobs, /jobs/NAME (its UI when it has one, else its overview), /jobs/NAME/(ui|overview|code|runs|triggers|settings), /jobs/webhooks, /scripts, /services, /runs, /library, /library/ID (a doc), /library/page/OWNER/ID (a page an agent opened), /connections, /connections/(apps|secrets|access|skills|gateway), /connections/apps/ID, /connections/throne/(browser|calendar|cloudflare), /log, /settings, /settings/(appearance|agents|models|notifications|server)"

const reads = { readOnlyHint: true, openWorldHint: false } as const
const tool = (
  name: string,
  description: string,
  properties: Record<string, object>,
  required: ReadonlyArray<string> = [],
) => ({
  name,
  description,
  inputSchema: { type: "object", properties, required, additionalProperties: false },
  annotations: reads,
})

export const viewTools = [
  tool(
    "go_to",
    'Moves the open throne page, in one call: `to` is the person\'s own words ("intake feed job", "code tab"), a path (/jobs/NAME) or a ref. No need to look anything up first. Answers where it landed and what is in view. When several things answer to the words it stays and lists them.',
    {
      to: {
        type: "string",
        description: `A name as the person said it, matched against the links on the page and throne's agents, bots, jobs, docs and Library pages, or a view of the agent on screen (Agent, Files, an open tab); or a ref such as e12; or a path: ${paths}`,
      },
    },
    ["to"],
  ),
  tool(
    "scroll",
    "Scrolls the open throne page: `to` is down, up, top, bottom, a ref, or the words of something on the page, which is brought to the middle and marked for a moment. Answers what is in view.",
    { to: { type: "string", description: "down, up, top, bottom, a ref such as e12, or words" } },
    ["to"],
  ),
  tool(
    "look",
    "Outlines the open throne page: its headings, links, tabs and controls, in order, each with a ref, its role and name, and whether it is in view. It has no plain text and nothing typed into a field.",
    { filter: { type: "string", description: "Only what has these words in its name or role" } },
  ),
  tool(
    "screenshot",
    "A picture of the open throne page as the person sees it now, for a problem with how it looks. To know what is on it, look is quicker.",
    {},
  ),
  tool(
    "where_am_i",
    "Which throne page the person has open, its tabs, and the main things in view.",
    {},
  ),
]

/** A page of throne's, or undefined for an address that is none. */
export const pageAt = (path: unknown): AppRoute | undefined => {
  if (typeof path !== "string" || path.length > 300 || !/^\/(?!\/)[^\s\\#]*$/.test(path))
    return undefined
  const route = Option.getOrUndefined(AppRoute.parse(AppRoute.base() + path))
  return route === undefined || route._tag === "NotFound" ? undefined : route
}

const pages: ReadonlyArray<Named> = (
  [
    ["Inbox", "/now"],
    ["Now", "/now"],
    ["Home", "/now"],
    ["Agents", "/agents"],
    ["Bots", "/bots"],
    ["Jobs", "/jobs"],
    ["Pipelines", "/jobs"],
    ["Scripts", "/scripts"],
    ["Services", "/services"],
    ["Runs", "/runs"],
    ["Webhooks", "/jobs/webhooks"],
    ["Library", "/library"],
    ["Docs", "/library"],
    ["Log", "/log"],
    ["Connections", "/connections"],
    ["Apps", "/connections"],
    ["MCP gateway", "/connections"],
    ["Secrets", "/connections/secrets"],
    ["Access", "/connections/access"],
    ["Skills", "/connections/skills"],
    ["Settings", "/settings"],
    ["Appearance settings", "/settings/appearance"],
    ["Agents settings", "/settings/agents"],
    ["Models settings", "/settings/models"],
    ["Notifications settings", "/settings/notifications"],
    ["Server settings", "/settings/server"],
  ] as const
).map(([name, path]) => ({ kind: "page", name, path }))

const here = () => (window.location.hash.startsWith("#/") ? window.location.hash.slice(1) : "/now")
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Where the page is and what the person sees of it, in few enough words to send each time. */
const summary = () => {
  const path = here()
  const route = pageAt(path)
  const at = route === undefined ? { kind: "unknown" as const } : placeOf(route)
  // The address calls an agent's main view "terminal" whichever of the two it shows.
  const place =
    (at.kind === "agent" || at.kind === "bot") && at.tab === "terminal"
      ? { ...at, tab: document.querySelector("main .xterm") ? "terminal" : "chat" }
      : at
  const items = outline()
  const tabs = items.filter(
    ({ role, element }) => role === "tab" || (role === "link" && element.closest("nav") !== null),
  )
  const isTab = new Set(tabs)
  const seen = items.filter(
    (one) =>
      !isTab.has(one) && ["heading", "link"].includes(one.role) && one.element.tagName !== "H1",
  )
  const visible = seen.filter(({ element }) => inView(element))
  return {
    path,
    page: place,
    title: items.find(({ element }) => element.tagName === "H1")?.name ?? "",
    ...(tabs.length > 0
      ? { tabs: tabs.slice(0, 12).map(({ name, on }) => (on ? `${name} (open)` : name)) }
      : {}),
    in_view: visible.slice(0, 20).map(({ ref, role, name }) => `${ref} ${role} ${name}`),
  }
}
type Summary = ReturnType<typeof summary>

const refused = (text: string): ToolAnswer => ({ isError: true, content: [{ type: "text", text }] })
const told = (value: object): ToolAnswer => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
  structuredContent: value,
})

/** Waits for a page to be drawn: until what is on it stays the same, two seconds at most. */
const settled = async (): Promise<Summary> => {
  // Timers, not frames: a panel out of sight draws none.
  await pause(300)
  let before = ""
  for (let tries = 0; ; tries++) {
    const now = summary()
    const text = JSON.stringify(now)
    if ((text === before && now.title !== "") || tries >= 11) return now
    before = text
    await pause(150)
  }
}

const chatView = /^(?:(?:go )?back to )?(?:the |its )?(?:chat|agent|conversation)$/i
const sideView = /^(?:the |its )?(?:files|asks)(?: tab| view)?$/i

export interface Names {
  readonly names: ReadonlyArray<readonly [kind: string, name: string, path: string]>
  readonly missing: ReadonlyArray<string>
}
const namesMs = 60_000
const pictureMs = 15_000

/** The tools, over a way to ask throne for every name it has. */
export const driver = (askNames: () => Promise<Names>) => {
  let kept: { readonly at: number; readonly names: Promise<Names> } | undefined
  /** The names, asked for no earlier than `since`. */
  const names = (since: number) => {
    if (kept && kept.at >= since) return kept.names
    const asked = askNames()
    kept = { at: Date.now(), names: asked }
    asked.catch(() => (kept = undefined))
    return asked
  }

  const go = async (path: string): Promise<ToolAnswer> => {
    const before = here()
    window.location.hash = path
    const at = await settled()
    return at.path === before && path !== before
      ? refused(`The page stayed at ${before}: it may hold something the person has not saved.`)
      : told(at)
  }

  /** An agent's own views, switched where they stand: they have no address. */
  const views = () =>
    [
      ...document.querySelectorAll<HTMLElement>(
        "main .pane-switch-item > button:first-child, main .pane-tablist [role=tab]",
      ),
    ].map((element) => ({
      element,
      name: (element.getAttribute("aria-label") ?? element.innerText).replace(/\s+/g, " ").trim(),
    }))
  const view = async (to: string): Promise<ToolAnswer | undefined> => {
    const path = here()
    if (!/^\/(?:agent|bot)\//.test(path)) return undefined
    const main = chatView.test(to)
    if (sideView.test(to))
      // The side area may be put away, its tabs with it.
      document.querySelector<HTMLElement>("main .pane-toggle[aria-pressed=false]")?.click()
    await pause(50)
    const all = views()
    const agent = all.find(({ element }) => element.closest(".pane-switch-item") !== null)
    // Wide enough for both, the chat is beside its tabs all along.
    if (main && !agent) return path.startsWith("/agent/") ? told(summary()) : undefined
    const named = all.map(({ name }, at) => ({ kind: "tab", name, path: String(at), here: true }))
    const found = main ? undefined : find(to, named)
    const target = main ? agent : found && "one" in found ? all[Number(found.one.path)] : undefined
    if (!target) return undefined
    target.element.click()
    await pause(150)
    return told({ showing: target.name, ...(await settled()) })
  }

  const goTo = async (to: string): Promise<ToolAnswer> => {
    if (to.startsWith("/"))
      return pageAt(to) === undefined
        ? refused(`throne has no page ${JSON.stringify(to)}. Its pages: ${paths}`)
        : go(to)
    if (/^e\d+$/.test(to)) {
      const element = elementOf(to)
      if (!element) return refused(`${to} is no longer on the page: look again.`)
      const path = outline(document.body).find((one) => one.element === element)?.path
      return path === undefined
        ? refused(`${to} is not a link to a page. scroll can show it; pressing it is the person's.`)
        : go(path)
    }
    // What every agent has is likelier meant than a thing elsewhere of that name.
    if (chatView.test(to) || sideView.test(to)) {
      const shown = await view(to)
      if (shown) return shown
    }
    const main = stage()
    const links = outline(document.body).flatMap(({ name, path, element }): Named[] =>
      path === undefined ? [] : [{ kind: "link", name, path, here: main.contains(element) }],
    )
    const began = Date.now()
    const among = async (since: number) => {
      const all = await names(since)
      const listed = all.names.map(([kind, name, path]) => ({ kind, name, path }))
      return { missing: all.missing, found: find(to, [...links, ...pages, ...listed]) }
    }
    let { found, missing } = await among(began - namesMs)
    // Something made a moment ago is not in the names kept from before.
    if ("nearest" in found) ({ found, missing } = await among(began))
    // An open tab last: a page has an address of its own, better than its tab.
    if ("nearest" in found) {
      const shown = await view(to)
      if (shown) return shown
    }
    if ("one" in found) return go(found.one.path)
    const list = (some: ReadonlyArray<Named>) =>
      some.map(({ kind, name, path }) => ({ kind, name, path }))
    const unread = missing.length > 0 ? { could_not_read: missing } : {}
    if ("many" in found)
      return told({ moved: false, several: list(found.many), at: here(), ...unread })
    return refused(
      `Nothing in throne answers to ${JSON.stringify(to)}. ${JSON.stringify({ nearest: list(found.nearest), ...unread })}`,
    )
  }

  const scroll = async (to: string): Promise<ToolAnswer> => {
    const way = to.toLowerCase()
    if (["down", "up", "top", "bottom"].includes(way)) {
      const box = scroller()
      if (!box) return told({ scrolled: false, why: "all of it is in view", ...summary() })
      const before = box.scrollTop
      const far = box.scrollHeight
      const by = { down: 0.85 * box.clientHeight, up: -0.85 * box.clientHeight, top: -far }
      box.scrollBy({ top: by[way as "down"] ?? far, behavior: "instant" })
      await pause(200)
      return told({
        scrolled: Math.abs(box.scrollTop - before) > 1,
        ...(Math.abs(box.scrollTop - before) > 1 ? {} : { why: "it goes no further" }),
        ...summary(),
      })
    }
    const items = outline()
    const best = items
      .map((one) => ({ one, points: score(to, { kind: one.role, name: one.name, path: "" }) }))
      .sort((a, b) => b.points - a.points)[0]
    const element = /^e\d+$/.test(to)
      ? elementOf(to)
      : best && best.points >= 60
        ? best.one.element
        : withText(to)
    if (!element) return refused(`Nothing on this page answers to ${JSON.stringify(to)}.`)
    element.scrollIntoView({ block: "center", behavior: "instant" })
    glow(element)
    await pause(200)
    const target = items.find((one) => one.element === element)
    return told({
      scrolled: true,
      ...(target ? { target: `${target.ref} ${target.role} ${target.name}` } : {}),
      ...summary(),
    })
  }

  const look = (filter: string): ToolAnswer => {
    const wanted = filter.toLowerCase()
    const items = outline().filter(({ role, name }) =>
      `${role} ${name}`.toLowerCase().includes(wanted),
    )
    const most = 120
    const lines = items
      .slice(0, most)
      .map(
        ({ ref, role, name, path, on, element }) =>
          `${ref} ${role} ${JSON.stringify(name)}${path ? ` -> ${path}` : ""}${on ? " (on)" : ""}${inView(element) ? "" : " (out of view)"}`,
      )
    const rest = items.length - lines.length
    const more = rest > 0 ? [`and ${rest} more: narrow it with filter`] : []
    return {
      content: [{ type: "text", text: [`at ${here()}`, ...lines, ...more].join("\n") }],
    }
  }

  return {
    /** Asks for the names ahead of the first use. */
    warm: () => void names(Date.now() - namesMs).catch(() => undefined),
    /** Runs one tool. `idle` says why the page cannot, while it cannot. */
    run: async (
      name: unknown,
      args: Record<string, unknown>,
      idle: string,
    ): Promise<ToolAnswer> => {
      if (!viewTools.some((one) => one.name === name))
        return refused(`no such tool: ${String(name)}`)
      if (idle !== "") return refused(idle)
      if (name === "where_am_i") return told(summary())
      if (name === "screenshot") {
        // A browser all but stops a tab nobody looks at, and Claude's own wait would run out.
        if (document.hidden)
          return refused(
            "The person's Claude tab is in the background, so its page is not being drawn. Ask them to bring it to the front, then try again.",
          )
        const taken = await Promise.race([picture(), pause(pictureMs).then(() => "late" as const)])
        if (taken === "late")
          return refused("The picture took too long to draw. look says what is on the page.")
        return taken === undefined
          ? refused("The panel is out of sight, so there is nothing to picture.")
          : {
              content: [
                {
                  type: "text",
                  text: `throne at ${here()}, ${taken.width}x${taken.height}. ${differs}`,
                },
                { type: "image", data: taken.data, mimeType: "image/jpeg" },
              ],
            }
      }
      if (name === "look") return look(typeof args.filter === "string" ? args.filter.trim() : "")
      // `path` is what go_to first took, and a conversation may still know it so.
      const to = args.to ?? args.path
      if (typeof to !== "string" || to.trim() === "") return refused("`to` says where")
      return name === "go_to" ? goTo(to.trim()) : scroll(to.trim())
    },
  }
}

/** Tells Claude where the person is and what they see, now and whenever they move or scroll. */
export const reportPlace = (): void => {
  let last = ""
  let turn = 0
  const report = (at: Summary) => {
    const text = JSON.stringify(at)
    if (text === last) return
    last = text
    void ask("ui/update-model-context", {
      content: [{ type: "text", text: `The person's open throne page: ${text}` }],
      structuredContent: at,
    }).catch(() => undefined)
  }
  const moved = () => {
    const mine = ++turn
    void settled().then((at) => mine === turn && report(at))
  }
  // The router moves through these two, which no event tells of.
  for (const move of ["pushState", "replaceState"] as const) {
    const native = history[move].bind(history)
    history[move] = (...args) => {
      native(...args)
      moved()
    }
  }
  window.addEventListener("popstate", moved)
  let still: ReturnType<typeof setTimeout> | undefined
  document.addEventListener(
    "scroll",
    () => {
      clearTimeout(still)
      still = setTimeout(() => report(summary()), 700)
    },
    { capture: true, passive: true },
  )
  moved()
}
