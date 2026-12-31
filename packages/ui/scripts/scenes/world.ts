// What the site's landing page shows throne doing: a made-up afternoon of a few agents, frame by
// frame. The data is made up; what draws it is throne itself (scripts/scenes.ts).
import type { Fleet, GatewayView, Terminal } from "@throne/protocol"
import type { Ask } from "../../src/domain/chat.ts"

/** The clock on the wall of every frame. */
export const now = Date.parse("2026-12-28T17:20:00Z")
const ago = (minutes: number) => now - minutes * 60_000

export interface Frame {
  readonly route?: string
  readonly fleet: Fleet
  readonly asks?: ReadonlyArray<Ask>
  /** An agent's conversation, as Claude Code's transcript has it. */
  readonly transcript?: ReadonlyArray<unknown>
  /** The apps behind throne's gateway, as Connections lists them. */
  readonly apps?: ReadonlyArray<GatewayView>
  /** What is on the page once it is drawn, where it is neither a list of rows nor a conversation. */
  readonly ready?: string
  /** A heading whose whole part of the page is left out. */
  readonly without?: string
}

type State = "working" | "done" | "quiet"
interface Agent {
  readonly at: string
  readonly title: string
  readonly project: string
  readonly state: State
  /** Minutes in that state. */
  readonly for: number
  readonly says?: string
  readonly model?: string
  readonly program?: "claude" | "omp"
  /** The agent that started it. */
  readonly parent?: string
  /** What Claude Code asks leave to run. */
  readonly permission?: string
}

const terminal = (one: Agent): Terminal => ({
  address: one.at,
  name: one.at,
  title: one.title,
  cwd: `/home/ada/.throne/checkouts/${one.project}/${one.at.replace("/", "-")}`,
  program: one.program ?? "claude",
  live: true,
  status:
    one.permission !== undefined
      ? { state: "blocked", kind: "permission", msg: one.permission }
      : one.state === "quiet"
        ? null
        : { state: one.state, kind: null, msg: one.says ?? null },
  statusMs: ago(one.for),
  turn: one.state === "done" ? 1 : 0,
  labels: {
    "throne.kind": "agent",
    ...(one.parent ? { "throne.parent": one.parent } : {}),
    ...(one.model ? { "throne.model": one.model } : {}),
    ...(one.program === "omp" ? { "throne.harness": "omp" } : {}),
  },
  cols: 120,
  rows: 40,
  createdMs: ago(90),
  project: one.project,
  ...(one.parent ? { parent: one.parent } : {}),
})

const fleet = (agents: ReadonlyArray<Agent>): Fleet => ({
  core: "studio",
  connected: true,
  terminals: agents.map(terminal),
})

const ask = (
  of: Agent,
  question: string,
  why: string,
  options: ReadonlyArray<string>,
  minutes = 0,
): Ask =>
  ({
    id: `aask_${of.at.replace("/", "-")}`,
    bot: "",
    question,
    why,
    category: "other",
    options: options.map((label, at) => ({ id: String(at + 1), label })),
    allow_other: false,
    state: "open",
    revision: 1,
    created_at: new Date(ago(minutes) - 4000).toISOString(),
    agent: { address: of.at, title: of.title, page: `/agent/${of.at}`, source: "tool" },
  }) as unknown as Ask

// ---- the desk: Now, and what needs a person ----
const checkout: Agent = {
  at: "t4",
  title: "New checkout",
  project: "storefront",
  state: "working",
  for: 26,
  says: "Running the last of the tests",
}
const login: Agent = {
  at: "t7",
  title: "Flaky login test",
  project: "api",
  state: "working",
  for: 11,
  says: "Repeating the test until it fails",
}
const docs: Agent = {
  at: "mini/t2",
  title: "Docs for webhooks",
  project: "docs",
  state: "working",
  for: 18,
  says: "Writing the page on retries",
}
const search: Agent = {
  at: "t9",
  title: "Faster search",
  project: "storefront",
  state: "working",
  for: 34,
  says: "Trying the new index on real queries",
}
const as = (one: Agent, state: State, says: string, minutes = 0): Agent => ({
  ...one,
  state,
  says,
  for: minutes,
})
const asksShip = ask(
  checkout,
  "Every test passes. Ship the new checkout?",
  "Merging puts it live.",
  ["Ship it", "Show me first"],
)
const asksLogin = ask(
  login,
  "Found it: two sign-ins at once end the first one. Fix the bug, or only the test?",
  "The test was right to fail.",
  ["Fix the bug", "Only the test"],
)
/** What each answer comes to: under way, and then done. */
const first = {
  1: ["Merging, then watching it go live", "The new checkout is live."],
  2: ["Opening it beside the old one", "Both versions are open, side by side."],
} as const
const second = {
  1: ["Locking the session, one sign-in at a time", "Fixed. A hundred runs, all green."],
  2: ["Making the test wait its turn", "The test is steady. The bug is in your list."],
} as const

export const desk: Record<string, Frame> = {
  start: { fleet: fleet([checkout, login, docs, search]) },
  ask: {
    fleet: fleet([as(checkout, "done", "Every test passes."), login, docs, search]),
    asks: [asksShip],
  },
}
for (const a of [1, 2] as const) {
  desk[`${a}`] = { fleet: fleet([as(checkout, "working", first[a][0]), login, docs, search]) }
  const landed = as(checkout, "done", first[a][1])
  desk[`${a}-ask`] = {
    fleet: fleet([landed, as(login, "done", "Found it."), docs, search]),
    asks: [asksLogin],
  }
  for (const b of [1, 2] as const) {
    desk[`${a}-${b}`] = {
      fleet: fleet([landed, as(login, "working", second[b][0]), docs, search]),
    }
    desk[`${a}-${b}-end`] = {
      fleet: fleet([landed, as(login, "done", second[b][1]), docs, search]),
    }
  }
}

// ---- the phone: an agent that may not go on by itself ----
const release: Agent = {
  at: "t12",
  title: "Release 2.4",
  project: "api",
  state: "working",
  for: 6,
  says: "Writing the release notes",
}
export const phone: Record<string, Frame> = {
  ask: {
    fleet: fleet([
      { ...release, for: 1, permission: "Bash: git push origin v2.4.0" },
      docs,
      search,
    ]),
  },
  allow: { fleet: fleet([as(release, "working", "Pushing v2.4.0"), docs, search]) },
  end: { fleet: fleet([as(release, "done", "2.4 is out."), docs, search]) },
  deny: { fleet: fleet([as(release, "done", "Left it alone. Nothing was pushed."), docs, search]) },
}

// ---- the assistant: throne while somebody else drives it ----
const failing: Agent = {
  at: "t15",
  title: "Fix the failing test",
  project: "api",
  state: "working",
  for: 0,
  says: "Reading why the invoice test fails",
}
const helper: Agent = {
  at: "t16",
  title: "Check the other rounding",
  project: "api",
  state: "working",
  for: 0,
  says: "Looking for the same mistake elsewhere",
  parent: "t15",
}
const three = [as(checkout, "done", "The new checkout is live.", 4), docs, search]
export const assistant: Record<string, Frame> = {
  start: { fleet: fleet(three) },
  started: { fleet: fleet([failing, ...three]) },
  leads: {
    fleet: fleet([
      as(failing, "working", "Rounding each line, then the total", 1),
      helper,
      ...three,
    ]),
  },
  end: {
    fleet: fleet([
      as(failing, "done", "Green again. The pull request is open."),
      as(helper, "done", "Nothing else rounds twice."),
      ...three,
    ]),
  },
}

// ---- the chat: one conversation, whichever model has it ----
const said = (model: string): ReadonlyArray<unknown> => {
  const base = { sessionId: "s1", cwd: "/home/ada/storefront", version: "2.1.358" }
  const at = (n: number) => new Date(ago(6) + n * 20_000).toISOString()
  return [
    {
      ...base,
      type: "user",
      uuid: "u1",
      timestamp: at(0),
      message: {
        role: "user",
        content: "The cart forgets a coupon after a refresh. Find out why and fix it.",
      },
    },
    {
      ...base,
      type: "assistant",
      uuid: "a1",
      timestamp: at(1),
      message: {
        id: "m1",
        role: "assistant",
        model,
        content: [
          { type: "text", text: "I'll look at where the cart is saved first." },
          {
            type: "tool_use",
            id: "x1",
            name: "Read",
            input: { file_path: "/home/ada/storefront/src/cart.ts" },
          },
        ],
      },
    },
    {
      ...base,
      type: "user",
      uuid: "u2",
      timestamp: at(2),
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "x1", content: "export const save = …" }],
      },
    },
    {
      ...base,
      type: "assistant",
      uuid: "a2",
      timestamp: at(3),
      message: {
        id: "m2",
        role: "assistant",
        model,
        content: [
          {
            type: "tool_use",
            id: "x2",
            name: "Edit",
            input: {
              file_path: "/home/ada/storefront/src/cart.ts",
              old_string: "save({ items })",
              new_string: "save({ items, coupon })",
            },
          },
          {
            type: "tool_use",
            id: "x3",
            name: "Bash",
            input: { command: "bun test cart", description: "Run the cart's tests" },
          },
        ],
      },
    },
    {
      ...base,
      type: "user",
      uuid: "u3",
      timestamp: at(4),
      message: {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "x2", content: "Updated" },
          { type: "tool_result", tool_use_id: "x3", content: "14 pass, 0 fail" },
        ],
      },
    },
    {
      ...base,
      type: "assistant",
      uuid: "a3",
      timestamp: at(5),
      message: {
        id: "m3",
        role: "assistant",
        model,
        content: [
          {
            type: "text",
            text: "Fixed. The cart saved its items and left the coupon out, so a refresh lost it. It saves both now, and a new test covers it.",
          },
        ],
      },
    },
  ]
}
const cart: Agent = {
  at: "t4",
  title: "Coupon in the cart",
  project: "storefront",
  state: "done",
  for: 1,
  says: "Fixed.",
}
/** Claude Code has its own; every other model here is Oh My Pi's. */
const chatOn = (model: string, program: "claude" | "omp"): Frame => ({
  route: "/agent/t4",
  fleet: fleet([{ ...cart, model, program }]),
  transcript: said(model),
})
export const chat: Record<string, Frame> = {
  claude: chatOn("claude-opus-5-6", "claude"),
  codex: chatOn("openai-codex/gpt-6.1-sol", "omp"),
  own: chatOn("example/qwen4-coder", "omp"),
}

// ---- connections: the apps that all of them reach ----
const app = (
  id: string,
  name: string,
  host: string,
  toolCount: number,
  synced: number,
  status: GatewayView["status"] = "connected",
): GatewayView => ({
  id,
  name,
  description: "",
  url: `https://${host}.example.com/mcp`,
  enabled: true,
  auth: "oauth",
  mode: "shared",
  createdAt: ago(9000),
  updatedAt: ago(9000),
  secretSet: status === "connected",
  clientSecretSet: false,
  status,
  message: status === "needs_auth" ? "Credentials required" : status,
  toolCount,
  promptCount: 0,
  lastSync: status === "connected" ? ago(synced) : null,
})
const appsWith = (bank: GatewayView): Frame => ({
  route: "/connections",
  fleet: fleet([checkout, login, docs, search]),
  apps: [
    app("email", "Email", "mail", 14, 3),
    app("calendar", "Calendar", "calendar", 9, 6),
    app("files", "Files", "files", 11, 12),
    app("crm", "CRM", "crm", 18, 4),
    app("accounting", "Accounting", "books", 22, 8),
    bank,
    app("website", "Website", "www", 7, 25),
  ],
  ready: ".gw-row",
  // What throne connects to by itself goes by the names of the services themselves.
  without: "Built into Throne",
})
export const connections: Record<string, Frame> = {
  signin: appsWith(app("bank", "Bank feed", "bank", 0, 0, "needs_auth")),
  in: appsWith(app("bank", "Bank feed", "bank", 6, 0)),
}
