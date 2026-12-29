// What is pushed into a cloud machine and where it goes: throne's own webhooks, routes and
// deliveries (server/src/push/). There is no bot, no Duet and no Claude project to send to here, so a
// route goes to an agent (agents/heard.ts), to a job, or only to the log.
import type { Db } from "@throne/chat-server/pg"
import { ActionError, runAction, type ThroneAction } from "../../../server/src/actions.ts"
import type { Seal } from "../../../server/src/agent-secrets.ts"
import { asksModel } from "../../../server/src/decisions/rules.ts"
import type { Runtime } from "../../../server/src/gateway/events/model.ts"
import { Backlog } from "../../../server/src/gateway/events/store.ts"
import { route } from "../../../server/src/http.ts"
import { HookLimiter } from "../../../server/src/jobs/hook.ts"
import { JobError } from "../../../server/src/jobs/store.ts"
import type { EventLog } from "../../../server/src/log/log.ts"
import { pushActions } from "../../../server/src/push/actions.ts"
import { Away, PushDelivery } from "../../../server/src/push/deliver.ts"
import { servePushHook } from "../../../server/src/push/hook.ts"
import { jobHooks } from "../../../server/src/push/jobs.ts"
import { PushError, PushStore } from "../../../server/src/push/store.ts"
import { mayTake, resume, unwatch, watch, watching } from "../../../server/src/push/watch.ts"
import { type Here, openPath } from "../address.ts"
import type { Jobs } from "../jobs/jobs.ts"

/** How often an event whose subscription ended is asked for again: its server may have been signed in to since. */
const stillMs = 10 * 60_000

const onlyJobs =
  "Bots, Duet and Claude projects are not reached from the cloud: here a push goes to an agent, a job, or only to the log. From a machine of your own it goes to any of them."
const noProject = async (): Promise<never> => {
  throw new ActionError(onlyJobs, 409)
}

export interface PushesDeps {
  readonly db: Db
  readonly sealer: Seal
  readonly log: EventLog
  readonly site: string
  readonly here: Here
  readonly jobs: () => Jobs
  readonly events: () => Runtime
  /** What may be an agent's to hear came. */
  readonly came: () => void
}

export function cloudPushes(deps: PushesDeps) {
  const { db, log } = deps
  const store = new PushStore(db, log, deps.sealer, Date.now, undefined, {
    waiting: 1000,
    day: 5000,
  })
  const limits = {
    limiter: new HookLimiter(),
    door: new HookLimiter({ perMinute: 600, burst: 100 }),
  }
  // Only for a caller that proved itself is an alarm set, and before it is told that it was taken.
  const proven: PushStore = Object.assign(Object.create(store) as PushStore, {
    acceptInTurn: (...given: Parameters<PushStore["acceptInTurn"]>) =>
      deps.jobs().changing(() => store.acceptInTurn(...given)),
  })
  const hook = (request: Request, id: string) =>
    servePushHook(request, id, { store: proven, ...limits })
  const delivery = new PushDelivery(
    store,
    {
      bot: async () => {
        throw new Away("bots are not in the cloud yet")
      },
      duet: noProject,
      project: noProject,
      job: (id, run, input) =>
        deps
          .jobs()
          .start(id, { trigger_kind: "push", id: run, input })
          .catch((error: unknown) => {
            const waits =
              error instanceof JobError && (error.status === 409 || error.status === 503)
            // A limit of the day's (limits.ts): what came waits for it.
            if (error instanceof JobError && error.status === 429)
              throw new Away(error.message, 600_000)
            throw waits ? new Away(error.message, 10_000) : error
          }),
    },
    () => true,
  )
  const actions: ReadonlyArray<ThroneAction> = pushActions({
    store,
    acting: (caller) => log.acting(caller),
    target: async (principal) => {
      const found = await deps.events().target(principal)
      return found?.kind === "agent" ? found : undefined
    },
    project: noProject,
    job: async (given) => {
      const { id, name } = await deps.jobs().store.must(given)
      return { id, name }
    },
    badModel: async (decision) =>
      asksModel(decision) ? "decision models are not in the cloud yet: use plain rules" : undefined,
    watch: (source, caller) => watch(deps.events(), caller, source),
    mayTake: (source, caller) => mayTake(deps.events(), caller, source),
    unwatch: (source) => unwatch(deps.events(), source),
    watching: (source) => watching(deps.events(), source),
    hook,
    bound: () => hooks.boundJobs(),
    rest: {
      log,
      bots: async () => [],
      jobHooks: async () =>
        (await deps.jobs().store.list()).flatMap((job) =>
          job.triggers.flatMap((one) =>
            one.kind === "webhook"
              ? [
                  {
                    id: one.id,
                    job: { id: job.id, name: job.name },
                    bot: null,
                    auth: one.auth ?? "bearer",
                    path: `/hooks/jobs/${one.id}`,
                    enabled: one.enabled && job.enabled,
                    last: one.last_fired,
                  },
                ]
              : [],
          ),
        ),
    },
    // Whatever changes a delivery is followed by a look at what is due (jobs.ts, `changing`).
    poke: deps.came,
    url: (path) => deps.site + openPath(path, deps.here),
  }).map((one) => ({
    ...one,
    run: async (args: never) => {
      const { to } = (args ?? {}) as { to?: Record<string, unknown> | null }
      if (
        to &&
        Object.entries(to).some(
          ([kind, given]) => kind !== "job" && kind !== "agent" && given !== undefined,
        )
      )
        throw new ActionError(onlyJobs, 409)
      return one.run(args)
    },
  }))
  const hooks = jobHooks({
    store,
    create: (input) =>
      runAction(
        actions.find((one) => one.name === "create_push")!,
        { ...input },
      ),
  })
  return {
    store,
    delivery,
    hooks: {
      ...hooks,
      names: async (ids: ReadonlyArray<string>) =>
        new Map(
          (await store.sources())
            .filter((one) => ids.includes(one.id))
            .map((one) => [one.id, one.name] as const),
        ),
    },
    take: async (id: string, item: Parameters<PushStore["accept"]>[1]) => {
      const source = await store.source(id)
      if (!source?.enabled) return
      try {
        await store.accept(source, item)
      } catch (error) {
        // The server keeps it, and is asked again later (gateway/events/source.ts).
        throw error instanceof PushError ? new Backlog() : error
      }
    },
    actions,
    routes: [route("/hooks/in/:source", ({ request }, { source }) => hook(request, source ?? ""))],
    /** When a delivery is next to be sent, and in a while when an event's subscription stands still. */
    next: async (): Promise<number | undefined> => {
      const row = await db.get<{ at: number | null }>(
        `SELECT min(CASE WHEN d.lease_until>d.due THEN d.lease_until ELSE d.due END) AS at
           FROM push_deliveries d JOIN push_routes r ON r.id=d.route
           WHERE d.state='waiting' AND d.payload IS NOT NULL AND r.enabled=1 AND r.mode='live' AND r.paused_at IS NULL
             AND r.target->>'kind'='job'`,
      )
      const still = await db.get(
        "SELECT 1 AS n FROM push_sources p JOIN mcp_event_subscriptions s ON s.id='push_' || p.id WHERE p.enabled=1 AND s.state IN ('blocked','terminated','paused') LIMIT 1",
      )
      const times = [row?.at, still && Date.now() + stillMs].filter(
        (one) => typeof one === "number",
      )
      return times.length > 0 ? Math.min(...times) : undefined
    },
    tick: async (): Promise<void> => {
      await delivery.tick()
      deps.came()
      await resume(deps.events(), await store.sources())
    },
    prune: () => store.prune(),
  }
}
