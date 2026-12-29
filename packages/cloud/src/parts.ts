// What a cloud machine has beside its docs, asks and jobs (machine.ts), put together: its files and
// pages, its secrets, the apps it is connected to, and what it tells the person.
import type { Db } from "@throne/chat-server/pg"
import type { ThroneAction } from "../../server/src/actions.ts"
import { AgentAsks } from "../../server/src/agent-asks.ts"
import { pruneNative } from "../../server/src/gateway/events/native.ts"
import type { route } from "../../server/src/http.ts"
import { EventLog } from "../../server/src/log/log.ts"
import type { Sealer } from "../../server/src/sealer.ts"
import { sealSecrets } from "../../server/src/secrets.ts"
import { type AppsPart, cloudApps } from "./apps/apps.ts"
import { asPage, cloudSecrets, type SecretsPart } from "./apps/secrets.ts"
import { cloudFiles } from "./files/files.ts"
import type { Host } from "./jobs/host.ts"
import type { Beside, Jobs } from "./jobs/jobs.ts"
import { cloudNotices } from "./notices/notices.ts"
import { cloudPushes } from "./notices/pushes.ts"
import { cloudPages } from "./pages/pages.ts"

export interface PartsDeps {
  readonly db: Db
  readonly sealer: Sealer
  readonly machine: string
  readonly site: string
  readonly host: Pick<Host, "code">
  readonly hold: (work: Promise<unknown>) => void
  readonly jobs: () => Jobs
}
export interface Parts {
  readonly log: EventLog
  readonly asks: AgentAsks
  readonly secrets: SecretsPart
  readonly apps: AppsPart
  /** What jobs have to do with. */
  readonly beside: Beside
  /** Runs an action as the person's page asked for it. */
  readonly asking: <A>(run: () => Promise<A>) => Promise<A>
  /** Does what may make, change or answer an ask. */
  readonly answering: <A>(work: () => Promise<A>) => Promise<A>
  /** Tells the person's devices of an ask. */
  readonly filed: (ask: string) => void
  /** Before anything is answered. */
  readonly begin: () => Promise<void>
  readonly actions: ReadonlyArray<ThroneAction>
  readonly routes: ReadonlyArray<ReturnType<typeof route>>
}

const dayMs = 86_400_000

export function parts(deps: PartsDeps): Parts {
  const { db, sealer, machine, site, jobs, hold } = deps
  // A connected app's token, a calendar's password: what throne keeps in the clear on a machine that
  // is the person's own. A sign-in under way is looked into where it lies, and lasts a day.
  sealSecrets({
    seal: (plain) => sealer.seal(plain),
    open: (sealed) => sealer.open(sealed),
    plain: (name) => name.startsWith("oauth-pending:"),
  })
  const secrets = cloudSecrets(db, sealer)
  const log = new EventLog(db, secrets.known)
  const asks = new AgentAsks(db)
  const files = cloudFiles(db)
  const pages = cloudPages({ db, files, machine })
  const pushes = cloudPushes({ db, sealer, log, site, machine, jobs, events: () => apps.events })
  const apps = cloudApps({
    db,
    site,
    machine,
    host: deps.host,
    log,
    push: pushes.take,
    changing: (work) => jobs().changing(work),
  })
  const notices = cloudNotices({
    db,
    sealer,
    site,
    asks: () => asks,
    hold,
    forgetPage: pages.forget,
  })
  /** One that changes when there is next something to do. */
  const timed = (all: ReadonlyArray<ThroneAction>): ReadonlyArray<ThroneAction> =>
    all.map((one) =>
      one.method === "GET"
        ? one
        : { ...one, run: (args: never) => jobs().changing(async () => one.run(args)) },
    )
  let tidied = 0
  return {
    log,
    asks,
    secrets,
    apps,
    beside: {
      pushTo: pushes.hooks.pushTo,
      bindHooks: pushes.hooks.bindHooks,
      hookNames: pushes.hooks.names,
      alerts: notices.alerts,
      alerted: notices.settled,
      next: () => Promise.all([apps.next(), pushes.next(), notices.next()]),
      tick: async () => {
        for (const work of [apps.tick, pushes.tick, notices.tick])
          await work().catch((error: unknown) =>
            console.log(`a part did not look: ${error instanceof Error ? error.message : error}`),
          )
        if (Date.now() - tidied < dayMs) return
        tidied = Date.now()
        await Promise.allSettled([pushes.prune(), log.prune(), pruneNative(db)])
      },
    },
    asking: asPage,
    answering: async (work) => {
      const answer = await jobs().asking(work)
      hold(notices.sweep())
      return answer
    },
    filed: (ask) => hold(jobs().changing(() => notices.asked(ask))),
    begin: async () => {
      await secrets.begin()
      await apps.begin()
    },
    actions: [
      ...files.actions,
      ...pages.actions,
      ...apps.actions,
      ...timed(pushes.actions),
      ...timed(notices.actions),
    ],
    routes: [
      ...secrets.routes,
      ...files.routes,
      ...pages.routes,
      ...apps.routes,
      ...pushes.routes,
      ...notices.routes,
    ],
  }
}
