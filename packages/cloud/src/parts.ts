// What a cloud machine has beside its docs and jobs (machine.ts), put together: its agents and their
// asks, its files and pages, its secrets, the apps it is connected to, and what it tells the person.
import type { Db } from "@throne/chat-server/pg"
import type { ThroneAction } from "../../server/src/actions.ts"
import { pruneNative } from "../../server/src/gateway/events/native.ts"
import { owner } from "../../server/src/gateway/registry.ts"
import type { route } from "../../server/src/http.ts"
import { EventLog } from "../../server/src/log/log.ts"
import type { Mask } from "../../server/src/mask.ts"
import type { Sealer } from "../../server/src/sealer.ts"
import { sealSecrets } from "../../server/src/secrets.ts"
import { Agents } from "./agents/agents.ts"
import { wayOn } from "./agents/own.ts"
import { Heard } from "./agents/heard.ts"
import type { AgentHost } from "./agents/host.ts"
import { type AppsPart, cloudApps } from "./apps/apps.ts"
import type { Own } from "./browser/own.ts"
import type { Shell } from "./shell/shell.ts"
import { cloudSecrets, type SecretsPart } from "./apps/secrets.ts"
import { appTools } from "./apps/tools.ts"
import type { Telling } from "../../server/src/push/trouble.ts"
import { Chores } from "./chores.ts"
import { type CloudBots, cloudBots } from "./bots/bots.ts"
import { cloudFiles } from "./files/files.ts"
import type { FileStore } from "./files/store.ts"
import type { Most } from "./limits.ts"
import type { Host } from "./jobs/host.ts"
import type { Here } from "./address.ts"
import type { Beside, Jobs } from "./jobs/jobs.ts"
import { cloudNotices } from "./notices/notices.ts"
import { cloudPushes } from "./notices/pushes.ts"
import { cloudPages } from "./pages/pages.ts"
import { CloudShares } from "./share/share.ts"

export interface PartsDeps {
  readonly docs: import("../../server/src/docs.ts").DocStore
  readonly db: Db
  readonly sealer: Sealer
  readonly here: Here
  readonly site: string
  /** The origin that pages' frames are loaded from. */
  readonly pages: string
  readonly host: Pick<Host, "code" | "schema" | "mayAgent" | "mayTurn" | "mayDecide" | "atLimit">
  readonly most: Most
  readonly net: AgentHost
  readonly shell?: Shell
  /** Whether agents have a browser. */
  readonly browser: boolean
  /** The person's own Chrome, where the deployment has the extension for it. */
  readonly own?: Own
  /** Whether a page can be shared by a link. */
  readonly shares: boolean
  /** Every action the machine serves, which are its agents' tools. */
  readonly actions: () => ReadonlyArray<ThroneAction>
  readonly hold: (work: Promise<unknown>) => void
  readonly jobs: () => Jobs
  /** Why nothing more can be kept now. */
  readonly full: () => string | undefined
}
export interface Parts {
  readonly log: EventLog
  readonly inbox: ReturnType<typeof cloudNotices>["inbox"]
  readonly agents: Agents
  readonly bots: CloudBots
  readonly secrets: SecretsPart
  readonly apps: AppsPart
  /** What jobs have to do with. */
  readonly beside: Beside
  readonly chores: Chores
  /** Does what may make, change or answer an ask. */
  readonly answering: <A>(work: () => Promise<A>) => Promise<A>
  /** Before anything is answered. */
  readonly begin: () => Promise<void>
  /** Goes on with what was cut off, once all of the machine is there. */
  readonly goOn: () => Promise<void>
  readonly files: FileStore
  readonly actions: ReadonlyArray<ThroneAction>
  readonly routes: ReadonlyArray<ReturnType<typeof route>>
}

/** Who throne's own alerts are from. */
const throneItself = { address: "", title: "Throne" }

export async function parts(deps: PartsDeps): Promise<Parts> {
  const { db, sealer, here, site, jobs, hold } = deps
  // A connected app's token, a calendar's password: what throne keeps in the clear on a machine that
  // is the person's own. A sign-in under way is looked into where it lies, and seals its own secrets.
  sealSecrets({
    seal: (plain) => sealer.seal(plain),
    open: (sealed) => sealer.open(sealed),
    plain: (name) => name.startsWith("oauth-pending:"),
  })
  /** Known once the agents are there; nothing is answered before that. */
  let modelKeys = (): ReadonlyArray<Mask> => []
  const secrets = cloudSecrets(db, sealer, () => modelKeys())
  const log = new EventLog(db, secrets.known)
  const show = (frame: string) => deps.net.tell("opened", frame)
  const came = () => heard.look()
  const files = cloudFiles(db, show, (address) => agents.ownerAt(address) !== undefined)
  const shares = new CloudShares({
    during: (work) => jobs().during(work),
    db,
    docs: deps.docs,
    store: files.store,
    way: deps.shares ? deps.net : undefined,
    asks: () => agents.asks.asks,
    filed: (id) => agents.asks.filed?.(id),
    ownerAt: (address) => agents.ownerAt(address),
    asker: (address) => agents.asker(address),
    secrets: secrets.known,
  })
  if (deps.shares)
    deps.docs.onChange((id, change) => {
      if (change.origin === "delete") hold(jobs().during(() => shares.deleted(id)))
    })
  const pages = cloudPages({
    db,
    shares,
    files,
    here,
    site,
    pages: deps.pages,
    show,
    ownerAt: (address) => agents.ownerAt(address),
    came,
  })
  /** Throne's own alerts, in the person's Inbox. */
  const tell: Telling = {
    raise: async (ask) => {
      const made = await agents.asks.asks.create(throneItself, { ...ask, alert: true })
      if (made.created) db.afterCommit(() => agents.asks.filed?.(made.ask.id))
    },
    open: (prefix) =>
      db.all<{ id: string; key: string }>(
        "SELECT id, dedupe_key AS key FROM agent_asks WHERE terminal='' AND state='open' AND substr(dedupe_key,1,?)=?",
        prefix.length,
        prefix,
      ),
    withdraw: (id) =>
      agents.asks.asks.withdraw(throneItself, id, "it goes on").catch(() => undefined),
  }
  const pushes = cloudPushes({
    db,
    sealer,
    log,
    site,
    here,
    jobs,
    events: () => apps.events,
    bots: () => bots,
    tell,
    decide: (state, questions) => agents.judge(state, questions),
    badDecision: (decision) => agents.badDecision(decision),
    unjudged: ({ id, name }, why) =>
      hold(
        (async () => {
          // Said once a day of each: a stranger may send any number.
          const { changes } = await db.run(
            "INSERT INTO about(name,value) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value WHERE about.value<>excluded.value",
            `unjudged:${id}`,
            new Date().toISOString().slice(0, 10),
          )
          if (changes === 0) return
          const { ask, created } = await agents.asks.asks.create(throneItself, {
            question: `What came in by ${JSON.stringify(name)} could not be judged, and is held`,
            why: `${why}. Its rule keeps some of what comes from going on, so nothing goes on unjudged. It is asked about again; what is not judged in the end is with that webhook's deliveries as failed, where you can send it on.`,
            alert: true,
            dedupe_key: `unjudged:${id}`,
          })
          if (created) agents.asks.filed?.(ask.id)
        })().catch((error: unknown) => console.log(`pushes: not told: ${String(error)}`)),
      ),
    came,
    hold,
  })
  const apps = cloudApps({
    db,
    site,
    here,
    host: deps.host,
    log,
    hidden: secrets.hiddenAnswer,
    push: pushes.take,
    changing: (work) => jobs().changing(work),
    target: async (principal) => agents.target(principal),
    came,
    replaced: (server) => agents.replaced(server),
  })
  const bots = cloudBots({
    db,
    files: files.store,
    agents: () => agents,
    jobs,
    mayTurn: () => deps.host.mayTurn(),
    show: (frame) => deps.net.tell("chat", frame),
    changing: (work) => jobs().changing(work),
    hold,
    asked: () => hold(notices.sweep()),
    unplug: async (owner) => {
      for (const one of await pushes.store.sources())
        if (one.owner === owner) {
          await db.run("DELETE FROM mcp_event_subscriptions WHERE id=?", `push_${one.id}`)
          await pushes.store.removeSource(one.id)
        }
      // What it took of other servers' events, and which apps it was given.
      await db.run(
        "DELETE FROM mcp_event_subscriptions WHERE target->>'kind'='bot' AND 'bot:' || (target->>'name')=?",
        owner,
      )
      await db.run("DELETE FROM gateway_grants WHERE principal=?", owner)
      await db.run("DELETE FROM gateway_custom WHERE principal=?", owner)
    },
    site,
    sealer,
    accepts: (device, payload) => notices.accepts(device, payload),
  })
  const notices = cloudNotices({
    db,
    sealer,
    chat: bots.chat,
    asks: () => agents.asks.asks,
    terminals: () => agents.terminals(),
    hold,
  })
  const answering: Parts["answering"] = async (work) => {
    const answer = await jobs().asking(work)
    hold(notices.sweep())
    return answer
  }
  // Keep a dismissal across wakes until an included model answers again.
  const creditKey = "cloud-model-credit"
  const agents = await Agents.open({
    db,
    push: (kind, notice) => notices.push.send(kind, notice),
    log,
    secrets,
    sealer,
    net: deps.net,
    ours: [deps.site, deps.pages],
    ...(deps.shell ? { shell: deps.shell } : {}),
    browser: deps.browser,
    ...(deps.own ? { own: deps.own } : {}),
    shares: deps.shares,
    answered: (ask) => (deps.shares ? jobs().during(() => shares.settled(ask)) : Promise.resolve()),
    keepPicture: async (bytes) => {
      const path = `/files/browser/${new Date().toISOString().replaceAll(/[:.]/g, "-")}.jpg`
      await files.store.write(path, bytes)
      return path
    },
    full: deps.full,
    most: deps.most,
    mayAgent: () => deps.host.mayAgent(),
    mayTurn: () => deps.host.mayTurn(),
    mayDecide: () => deps.host.mayDecide(),
    crowded: () => hold(deps.host.atLimit("agents_at_once").catch(() => undefined)),
    // A bot's are those that are granted to it by its name, as everywhere (apps/secrets.ts, `asAgent`).
    apps: (address, bot) =>
      appTools(apps.gateway, {
        ...owner,
        ...(bot !== undefined
          ? { principal: `bot:${bot}` }
          : address === ""
            ? {}
            : { principal: `agent:${address}` }),
      }),
    credit: (reason) =>
      db.tx(async () => {
        if (reason === null) {
          const reset = await db.run("DELETE FROM kv WHERE key=?", creditKey)
          if (reset.changes)
            for (const { id } of await tell.open(creditKey)) await tell.withdraw(id)
        } else {
          const first = await db.run(
            "INSERT INTO kv(key,value) VALUES(?,'1') ON CONFLICT(key) DO NOTHING",
            creditKey,
          )
          if (first.changes)
            await tell.raise({ question: reason, why: wayOn, dedupe_key: creditKey })
        }
      }),
    filed: (...ask) => hold(jobs().changing(() => notices.asked(...ask))),
    forgetPage: pages.forget,
    free: () => heard.look(),
    changing: (work) => jobs().changing(work),
    asking: answering,
    hold,
    idle: (agent) => jobs().happened("agent_idle", agent),
    bots: () => bots,
    actions: deps.actions,
  })
  modelKeys = () => agents.keys()
  const heard = new Heard({
    db,
    terminals: () => agents.terminals(),
    send: (address, text, ifState) => agents.send(address, text, ifState),
    events: apps.events,
    wake: bots.wake,
    pages: pages.events,
    pushes: pushes.delivery,
    // It looks for what there is to say. An agent that is told something says so itself.
    hold: (work) => hold(jobs().during(() => work)),
  })
  /** One that changes when there is next something to do. */
  const timed = (all: ReadonlyArray<ThroneAction>): ReadonlyArray<ThroneAction> =>
    all.map((one) =>
      one.method === "GET"
        ? one
        : { ...one, run: (args: never) => jobs().changing(async () => one.run(args)) },
    )
  return {
    log,
    files: files.store,
    inbox: notices.inbox,
    agents,
    bots,
    secrets,
    apps,
    beside: {
      judge: (state, questions) => agents.judge(state, questions),
      badDecision: (decision) => agents.badDecision(decision),
      pushes: pushes.store,
      tell,
      pushTo: pushes.hooks.pushTo,
      bindHooks: pushes.hooks.bindHooks,
      hookNames: pushes.hooks.names,
      alerts: notices.alerts,
      alerted: notices.settled,
    },
    chores: new Chores(
      db,
      log,
      // The events first: what comes in by one may be pushed on at once.
      [
        { name: "sharing", next: shares.next, tick: () => shares.goOn() },
        { name: "events", next: apps.next, tick: apps.tick },
        { name: "pushes", next: pushes.next, tick: pushes.tick },
        {
          name: "agents",
          next: async () => (await agents.at()) ?? undefined,
          tick: () => agents.tick(),
        },
        { name: "chat", next: bots.next, tick: bots.tick },
        { name: "heard", next: () => heard.next(), tick: () => heard.pass() },
        { name: "notices", next: notices.next, tick: notices.tick },
      ],
      [pushes.prune, () => pruneNative(db), apps.prune, bots.tidy],
    ),
    answering,
    begin: async () => {
      await secrets.begin()
      await bots.begin()
      await apps.begin()
    },
    goOn: async () => {
      await agents.begin()
      await bots.finishAll()
      heard.look()
      if (deps.shares) hold(jobs().during(() => shares.goOn()))
    },
    actions: [
      ...agents.actions.map(bots.served),
      ...bots.actions,
      ...files.actions,
      ...pages.actions,
      ...(deps.shares ? shares.actions : []),
      ...apps.actions,
      ...timed(pushes.actions),
      ...timed(notices.actions),
    ],
    routes: [
      ...bots.routes,
      ...secrets.routes,
      ...files.routes,
      ...pages.routes,
      ...(deps.shares ? shares.routes : []),
      ...apps.routes,
      ...pushes.routes,
      ...notices.routes,
    ],
  }
}
