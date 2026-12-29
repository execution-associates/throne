// Connected apps on a cloud machine: throne's own gateway (server/src/gateway/), its servers'
// tools, prompts, resources, sign-ins and events. A server is reached over HTTPS at a public address
// (guard.ts gives the machine no other network); one that is a program needs a machine to run it.
import type { Db } from "@throne/chat-server/pg"
import { ActionError, type ThroneAction } from "../../../server/src/actions.ts"
import { gatewayActions } from "../../../server/src/gateway/actions.ts"
import { Gateway } from "../../../server/src/gateway/catalog.ts"
import { receive } from "../../../server/src/gateway/events/inbound.ts"
import { managedActions } from "../../../server/src/gateway/events/management.ts"
import type { Runtime, Target } from "../../../server/src/gateway/events/model.ts"
import { policy, policyActions } from "../../../server/src/gateway/events/policy.ts"
import { consume } from "../../../server/src/gateway/events/source.ts"
import { Supervisor } from "../../../server/src/gateway/events/supervisor.ts"
import { gatewayContext, gatewayRoute } from "../../../server/src/gateway/http.ts"
import { HookLimiter } from "../../../server/src/jobs/hook.ts"
import { route } from "../../../server/src/http.ts"
import type { EventLog } from "../../../server/src/log/log.ts"
import type { PushItem } from "../../../server/src/push/model.ts"
import { SecretError } from "../../../server/src/secrets.ts"
import { type Here, openPath } from "../address.ts"
import type { Host } from "../jobs/host.ts"
import { isPublic } from "../public.ts"
import { answersAtMost } from "../../../server/src/gateway/protocol.ts"
import { schemasOn } from "../schema-isolate.ts"
import { codeOn } from "./codemode-sandbox.ts"

export const programsNeedMachine =
  "An MCP server that is a program started over stdio needs a machine of your own to run on. In the cloud, connect one that is reached at an https address."
const note = " This throne is in the cloud: a server is reached at a public https address."
/** Of skills there are only the ones that connected servers offer: a folder of them needs a disk. */
const onMachine = new Set([
  "list_gateway_skills",
  "set_gateway_skill_roots",
  // Where events may be sent out to, and who asks how often, is the deployment's to say here.
  "set_mcp_event_policy",
])

/** How often a server that can only be asked is asked for its events. */
const pollMs = 60_000

const publicUrl = (value: string | undefined) => {
  const url = value === undefined ? null : URL.parse(value)
  if (url && !isPublic(url))
    throw new ActionError("a throne in the cloud reaches public addresses only")
}
const plain = (value: string | undefined) => {
  if (value && /^(op:\/\/|env:|secret:)/.test(value))
    throw new ActionError(
      "Give the credential itself: a reference to it is read on a machine of your own.",
    )
}

export interface AppsDeps {
  readonly db: Db
  /** The site's origin, where a sign-in comes back to. */
  readonly site: string
  readonly here: Here
  readonly host: Pick<Host, "code" | "schema">
  readonly log: EventLog
  /** Takes every secret's value out of what goes to a model (secrets.ts). */
  readonly hidden: (answer: Response) => Promise<Response>
  /** Takes an event for a push source (notices/pushes.ts). */
  readonly push: (source: string, item: PushItem) => Promise<unknown>
  /** Does work, the machine being woken again should it be cut off; what is due next is asked after. */
  readonly changing: <A>(work: () => Promise<A>) => Promise<A>
  /** The live agent or bot that a principal names. */
  readonly target: (principal: string) => Promise<Target | undefined>
  /** An event waits for an agent. */
  readonly came: () => void
  /** The app is another now, or gone: what was allowed of the one before is not of this one. */
  readonly replaced: (server: string) => Promise<void>
}

export interface AppsPart {
  readonly gateway: Gateway
  readonly events: Runtime
  readonly actions: ReadonlyArray<ThroneAction>
  readonly routes: ReadonlyArray<ReturnType<typeof route>>
  readonly begin: () => Promise<void>
  /** When a subscription is next to be looked at. */
  readonly next: () => Promise<number | undefined>
  readonly tick: () => Promise<void>
  /** Forgets the sign-ins that nobody finished in time. */
  readonly prune: () => Promise<void>
}

export function cloudApps(deps: AppsDeps): AppsPart {
  const { db, site } = deps
  codeOn(deps.host)
  // All of a machine shares 128 MB, and an answer is there as text and as what was read of it.
  answersAtMost(8 << 20, 24 << 20)
  schemasOn(deps.host)
  const calls = new HookLimiter({ perMinute: 60, burst: 60 })
  const gateway = new Gateway(db, {
    origins: () => [site],
    ownCallbacks: true,
    home: deps.here.machine,
    resolve: async () => {
      throw new SecretError("a reference is read on a machine of your own")
    },
  })
  gateway.log = deps.log
  const events: Runtime = {
    db,
    log: deps.log,
    gateway,
    push: deps.push,
    // A stream held open would keep the machine there all day for the few events that come.
    takes: ["webhook", "poll"],
    most: { pages: 20, ms: 10_000, soonestMs: pollMs },
    hookPath: (one) => openPath(`/hooks/mcp-events/${one}`, deps.here),
    // The person is known by the site, not by an address of theirs.
    admins: () => [],
    held: () => true,
    connected: () => true,
    target: deps.target,
    poke: () => {
      void deps.changing(async () => {}).catch(() => {})
      deps.came()
    },
    abort: (id) => supervisor.abort(id),
  }
  gateway.eventRuntime = events
  const supervisor = new Supervisor(events, consume)

  return {
    gateway,
    events,
    actions: [
      ...gatewayActions(gateway),
      ...[...policyActions(events), ...managedActions(events)].map((one) =>
        one.method === "GET"
          ? one
          : { ...one, run: (args: never) => deps.changing(async () => one.run(args)) },
      ),
    ]
      .filter((one) => !onMachine.has(one.name))
      .map((one) =>
        one.name === "set_gateway_server" || one.name === "detect_gateway_auth"
          ? {
              ...one,
              description: one.description + note,
              run: async (args: never) => {
                const given = args as {
                  transport?: string
                  command?: string
                  url?: string
                  bearer?: string
                  clientSecret?: string
                  headers?: Record<string, string>
                }
                if (given.transport === "stdio" || given.command)
                  throw new ActionError(programsNeedMachine, 409)
                publicUrl(given.url)
                for (const value of [
                  given.bearer,
                  given.clientSecret,
                  ...Object.values(given.headers ?? {}),
                ])
                  plain(value)
                const { id } = args as { id: string }
                const was = gateway.registry.all().find((s) => s.id === id)
                const answer = await one.run(args)
                if (
                  one.name === "set_gateway_server" &&
                  was &&
                  was.url !== gateway.registry.get(id).url
                )
                  await deps.replaced(id)
                return answer
              },
            }
          : one.name === "remove_gateway_server"
            ? {
                ...one,
                run: async (args: never) => {
                  const answer = await one.run(args)
                  await deps.replaced((args as { id: string }).id)
                  return answer
                },
              }
            : one,
      ),
    routes: [
      // What an agent or a client reaches a connected server at, and where a sign-in comes back to.
      route("/gw/*", async ({ request }) =>
        deps.hidden(await gatewayRoute(request, gateway, gatewayContext.getStore())),
      ),
      route("/hooks/mcp-events/:route", async ({ request }, { route: one }) => {
        if (request.method !== "POST") return new Response("not found", { status: 404 })
        // Its address is only the server's to know, so this is what that one server may send.
        const wait = calls.take(one ?? "")
        if (wait > 0)
          return new Response(null, { status: 429, headers: { "retry-after": String(wait) } })
        const answer = await receive(events, request, one ?? "")
        // Only for one that proved itself is an alarm set, and before it is told so.
        if (answer.ok) await deps.changing(async () => {})
        return answer
      }),
    ],
    begin: async () => {
      await gateway.registry.load()
      // No page sets these here: a server delivers to the site, and one that is asked is asked now and then.
      const now = await policy(events)
      if (now.callbackOrigin !== site || !(now.pollFloorMs >= pollMs))
        await db.run(
          "UPDATE mcp_event_policy SET policy=?, revision=revision+1 WHERE id=1",
          JSON.stringify({
            ...now,
            callbackOrigin: site,
            pollFloorMs: Math.max(pollMs, now.pollFloorMs || 0),
          }),
        )
    },
    prune: () => gateway.credentials.prune(),
    next: async () => {
      const row = await db.get<{ at: number | null }>(
        "SELECT min(CASE WHEN lease_until>due THEN lease_until ELSE due END) AS at FROM mcp_event_subscriptions WHERE state IN ('active','starting','cleanup')",
      )
      return row?.at ?? undefined
    },
    tick: async () => {
      await supervisor.once()
      deps.came()
    },
  }
}
