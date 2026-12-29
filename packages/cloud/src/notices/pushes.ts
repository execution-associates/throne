// What is pushed into a cloud machine and where it goes: throne's own webhooks, routes and
// deliveries (server/src/push/). There is no Duet and no Claude project to send to here, so a route goes
// to an agent (agents/heard.ts), to a bot (bots/bots.ts), to a job, or only to the log.
import { nextFire, parseCron } from "@throne/chat-server"
import type { Db } from "@throne/chat-server/pg"
import { ActionError, runAction, type ThroneAction } from "../../../server/src/actions.ts"
import type { Seal } from "../../../server/src/agent-secrets.ts"
import { type Decision, decideItem, stateOf } from "../../../server/src/decisions/rules.ts"
import type { Decided, Questions } from "../../../server/src/decisions/model.ts"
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
import { patienceMs, PushTrouble, type Telling } from "../../../server/src/push/trouble.ts"
import { mayTake, resume, unwatch, watch, watching } from "../../../server/src/push/watch.ts"
import { type Here, openPath } from "../address.ts"
import { type CloudBots, Crowded } from "../bots/bots.ts"
import type { Jobs } from "../jobs/jobs.ts"

/** How often an event whose subscription ended is asked for again: its server may have been signed in to since. */
const stillMs = 10 * 60_000
/** How often what waits or failed is looked at at most, while the machine is awake. */
const checkMs = 10 * 60_000

const onlyJobs =
  "Duet and Claude projects are not reached from the cloud: here a push goes to an agent, a bot, a job, or only to the log. From a machine of your own it goes to any of them."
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
  readonly bots: () => CloudBots
  /** Asks a model what a rule asks in words (agents/decisions.ts), and why it can't be. */
  readonly decide: (state: unknown, questions: Questions) => Promise<Decided>
  readonly badDecision: (decision: Decision) => string | undefined
  /** What came by a route is held, as it could not be judged. */
  readonly unjudged: (route: { id: string; name: string }, why: string) => void
  /** What may be an agent's to hear came. */
  readonly came: () => void
  /** Throne's own alerts, in the person's Inbox. */
  readonly tell: Telling
  readonly hold: (work: Promise<unknown>) => void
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
      bot: (id, event) =>
        deps
          .bots()
          .push(id, event)
          .catch((error: unknown) => {
            throw error instanceof Crowded ? new Away(error.message, 600_000) : error
          }),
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
      // A rule that lets only some of it on is no door that a stranger opens by not being judged.
      unjudged: ({ rules, otherwise }) =>
        otherwise === "deliver" && rules.every((one) => one.outcome === "deliver")
          ? "deliver"
          : "hold",
      held: (route, why) => deps.unjudged(route, why),
      // Plain rules are looked at here as well: what asks no model is never sent to one.
      decide: (item, decision, { source, target, excluded }) =>
        decideItem(item, decision, async () => {
          if (excluded) throw new Error("it is kept from every model outside")
          return deps.decide(
            { ...stateOf(item, decision.context), source, target },
            decision.questions,
          )
        }),
    },
    () => true,
  )
  // What waits too long, for a bot that is stopped or full, or failed for good, is told as on a machine.
  const trouble = new PushTrouble(store, {
    ...deps.tell,
    // One that the person closed is not told again each time that the machine wakes.
    raise: async (ask) => {
      const told =
        ask.dedupe_key.startsWith("push-waiting:") &&
        (await db.get(
          "SELECT 1 AS n FROM agent_asks WHERE terminal='' AND dedupe_key=? AND state NOT IN ('open','withdrawn') AND created_ms>?",
          ask.dedupe_key,
          Date.now() - 86_400_000,
        ))
      if (!told) await deps.tell.raise(ask)
    },
  })
  let checked = 0
  const check = async () => {
    checked = Date.now()
    await trouble.check()
  }
  /** When something is late or has failed that was not looked at since: what lasts wakes nothing again and again. */
  const untold = async (): Promise<number | undefined> => {
    const row = await db.get<{ late: number | null; failed: number | null }>(
      `SELECT min(CASE WHEN d.state='waiting' AND d.waiting_since+?>=? THEN d.waiting_since END) AS late,
              min(CASE WHEN d.state='failed' AND d.settled>? THEN d.settled END) AS failed
         FROM push_deliveries d JOIN push_routes r ON r.id=d.route
         WHERE d.state IN ('waiting','failed') AND r.enabled=1 AND r.mode='live' AND r.paused_at IS NULL AND r.target->>'kind' IN ('job','bot')`,
      patienceMs,
      checked,
      Math.max(checked, Date.now() - checkMs),
    )
    if (typeof row?.failed === "number") return row.failed
    return typeof row?.late === "number" ? row.late + patienceMs + 1 : undefined
  }
  const actions: ReadonlyArray<ThroneAction> = pushActions({
    store,
    acting: (caller) => log.acting(caller),
    target: async (principal) => {
      const found = await deps.events().target(principal)
      return found?.kind === "agent" || found?.kind === "bot" ? found : undefined
    },
    project: noProject,
    job: async (given) => {
      const { id, name } = await deps.jobs().store.must(given)
      return { id, name }
    },
    badModel: async (decision) => deps.badDecision(decision),
    watch: (source, caller) => watch(deps.events(), caller, source),
    mayTake: (source, caller) => mayTake(deps.events(), caller, source),
    unwatch: (source) => unwatch(deps.events(), source),
    watching: (source) => watching(deps.events(), source),
    hook,
    bound: () => hooks.boundJobs(),
    rest: {
      log,
      bots: async () => (await deps.bots().chat.store.overview()).bots.map((one) => one.name),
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
          ([kind, given]) =>
            kind !== "job" && kind !== "agent" && kind !== "bot" && given !== undefined,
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
  /** When what a digest gathered is next sent; now, where it is not known yet which time passed last. */
  const digestAt = async (): Promise<number | undefined> => {
    const routes = await db.all<{ digest: { times: string[]; zone: string }; slot: string | null }>(
      "SELECT digest, slot FROM push_routes r WHERE enabled=1 AND digest IS NOT NULL AND (slot IS NULL OR EXISTS (SELECT 1 FROM push_deliveries d WHERE d.route=r.id AND d.state='digest'))",
    )
    const now = Date.now()
    const times = routes.flatMap(({ digest: { times, zone }, slot }) =>
      slot === null
        ? [now]
        : times.flatMap((one) => {
            const [hour, minute] = one.split(":")
            return nextFire(parseCron(`${Number(minute)} ${Number(hour)} * * *`), now, zone) ?? []
          }),
    )
    return times.length > 0 ? Math.min(...times) : undefined
  }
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
             AND r.target->>'kind' IN ('job','bot')`,
      )
      const still = await db.get(
        "SELECT 1 AS n FROM push_sources p JOIN mcp_event_subscriptions s ON s.id='push_' || p.id WHERE p.enabled=1 AND s.state IN ('blocked','terminated','paused') LIMIT 1",
      )
      const deciding = await db.get<{ at: number | null }>(
        `SELECT min(d.lease_until) AS at FROM push_deliveries d JOIN push_routes r ON r.id=d.route
           WHERE d.state='deciding' AND r.enabled=1 AND r.paused_at IS NULL AND (r.held_to IS NULL OR d.id>r.held_to)`,
      )
      const tellAt = await untold()
      const times = [
        row?.at,
        tellAt,
        deciding?.at,
        await digestAt(),
        still && Date.now() + stillMs,
      ].filter((one) => typeof one === "number")
      return times.length > 0 ? Math.min(...times) : undefined
    },
    tick: async (): Promise<void> => {
      // What takes long, a judgement or a send, holds up nothing else: it is looked at again once it is over.
      await delivery.start()
      if (Date.now() - checked > checkMs) await check()
      else if (((await untold()) ?? Infinity) <= Date.now()) await check()
      deps.hold(delivery.settled().then(() => deps.jobs().during(async () => {})))
      deps.came()
      await resume(deps.events(), await store.sources())
    },
    prune: async () => {
      await store.prune()
      await check()
    },
  }
}
