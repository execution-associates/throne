// What a cloud machine tells the person: a notification in their browsers of what waits in the
// Inbox, and alerts on jobs to channels of theirs. Throne's own devices, gate, channels and rules
// (server/src/push.ts, alerts.ts, jobs/alerts.ts); the key that a browser's subscription is bound to
// is this machine's own, made with the first.
//
// What is to be told later is a row and an alarm, as everything here is: a timer is gone with the
// machine. Quiet hours are only that: what comes in them is told as they end, if it still waits.
import type { Db } from "@throne/chat-server/pg"
import { askLink, inboxItems, type Notice, type PushKind, type Terminal } from "@throne/protocol"
import { Schema } from "effect"
import { action, ActionError, type ThroneAction } from "../../../server/src/actions.ts"
import type { AgentAsks } from "../../../server/src/agent-asks.ts"
import { Alerts } from "../../../server/src/alerts.ts"
import { alertActions } from "../../../server/src/api-alerts.ts"
import { settingsActions } from "../../../server/src/api-settings.ts"
import { route } from "../../../server/src/http.ts"
import { AdminPush, PushGate, sentTags } from "../../../server/src/push.ts"
import type { Chat } from "../../../server/src/chat.ts"
import type { Sealer } from "../../../server/src/sealer.ts"

export const phoneNeedsMachine =
  "Notifications in throne's iPhone app come from a throne on a machine of your own. In the cloud, turn them on in a browser."

/** An ask that is answered at once buzzes nobody. */
const settleMs = 6000

const Clock = Schema.String.check(Schema.isPattern(/^([01]\d|2[0-3]):[0-5]\d$/))
const Quiet = Schema.Struct({ from: Clock, to: Clock, zone: Schema.String })
type Quiet = typeof Quiet.Type
interface Offer {
  readonly kind: PushKind
  readonly notice: Notice
  readonly at: number
}

const clockIn = (zone: string, at: number) => {
  const [h = 0, m = 0, s = 0] = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  })
    .format(at)
    .split(":")
    .map(Number)
  return h * 3600 + m * 60 + s
}
/** When it may be told: now, or as the quiet hours it is in end. */
export function tellAt(quiet: Quiet | undefined, at: number): number {
  if (!quiet) return at
  const seconds = (clock: string) => {
    const [h = 0, m = 0] = clock.split(":").map(Number)
    return h * 3600 + m * 60
  }
  const now = clockIn(quiet.zone, at)
  const from = seconds(quiet.from)
  const to = seconds(quiet.to)
  const inside = from <= to ? now >= from && now < to : now >= from || now < to
  return inside ? at + ((to - now + 86_400) % 86_400) * 1000 : at
}

export interface NoticesDeps {
  readonly db: Db
  readonly sealer: Sealer
  /** The bots' chat: the person in it is who has the devices, and its own notifications go to them too. */
  readonly chat: Chat
  readonly asks: () => AgentAsks
  /** The agents: one that is stopped at a question is in the Inbox as well. */
  readonly terminals: () => ReadonlyArray<Terminal>
  /** Work that goes on after what began it was answered. */
  readonly hold: (work: Promise<unknown>) => void
}

/** The Settings actions that are about notifications. */
const settings = new Set([
  "get_push",
  "add_push_device",
  "set_push_kinds",
  "test_push_device",
  "remove_push_device",
])
/** What of a bot's health there is nobody to have. */
const bots = new Set(["set_bot_alerts", "hold_bot", "release_bot", "dismiss_bot_alert"])

export function cloudNotices(deps: NoticesDeps) {
  const { db } = deps
  const kept = async <A>(key: string): Promise<A | undefined> => {
    const row = await db.get<{ value: string }>("SELECT value FROM kv WHERE key=?", key)
    return row && (JSON.parse(row.value) as A)
  }
  const keep = (key: string, value: unknown) =>
    db.run(
      "INSERT INTO kv(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      key,
      JSON.stringify(value),
    )
  const push = new AdminPush(deps.chat)
  const inbox = async () =>
    inboxItems({
      terminals: deps.terminals(),
      asks: [
        ...(await deps.chat.store.listAsks(await deps.chat.adminPersonId(), "open")),
        ...(await deps.asks().openForInbox()),
      ],
      bots: [],
    })
  const gate = new PushGate({
    inbox,
    send: (kind, notice) => push.send(kind, notice),
    close: (tags) => push.close(tags),
    sent: sentTags(db),
  })
  const alerts = new Alerts({
    db,
    sealer: deps.sealer,
    fleet: () => ({ core: "cloud", connected: false, terminals: [] }),
    launchedAt: () => undefined,
    launchError: () => undefined,
    log: (line) => console.log(line),
  })

  const offersKey = "cloud_offers"
  const quietKey = "cloud_quiet"
  const offers = async () => (await kept<ReadonlyArray<Offer>>(offersKey)) ?? []
  const offer = (kind: PushKind, notice: Notice) =>
    db.tx(async () => {
      const at = tellAt(await kept<Quiet>(quietKey), Date.now() + settleMs)
      const rest = (await offers()).filter((one) => one.notice.tag !== notice.tag)
      await keep(offersKey, [...rest, { kind, notice, at }].slice(-200))
    })

  const actions: ReadonlyArray<ThroneAction> = [
    ...settingsActions({ store: db, push } as never).filter((one) => settings.has(one.name)),
    ...alertActions(alerts).filter((one) => !bots.has(one.name)),
    action({
      name: "get_quiet_hours",
      description:
        "The hours in which this throne in the cloud notifies nobody: from and to as HH:MM in a time zone; null when there are none. What comes meanwhile is told as they end, if it still waits in the Inbox.",
      method: "GET",
      path: "push/quiet",
      run: async () => ({ quiet: (await kept<Quiet | null>(quietKey)) ?? null }),
    }),
    action({
      name: "set_quiet_hours",
      description:
        "Set the hours in which this throne in the cloud notifies nobody: quiet as {from, to, zone}, such as 22:00, 07:00 and America/Los_Angeles; null for none.",
      method: "PUT",
      path: "push/quiet",
      input: Schema.Struct({ quiet: Schema.NullOr(Quiet) }),
      run: async ({ quiet }) => {
        if (quiet) {
          try {
            clockIn(quiet.zone, 0)
          } catch {
            throw new ActionError(`${quiet.zone} is not a time zone`)
          }
          if (quiet.from === quiet.to) throw new ActionError("from and to are not the same time")
        }
        await db.tx(async () => {
          await keep(quietKey, quiet)
          // What a bot says is told by the chat, which has the hours of each person in it.
          await deps.chat.store.updateSettings(await deps.chat.adminPersonId(), {
            time_zone: quiet?.zone ?? null,
            quiet_hours: quiet ? { start: quiet.from, end: quiet.to } : null,
          })
          const now = Date.now()
          await keep(
            offersKey,
            (await offers()).map((one) => ({ ...one, at: tellAt(quiet ?? undefined, now) })),
          )
        })
        return { quiet }
      },
    }),
  ]
  return {
    alerts,
    push,
    inbox,
    actions,
    routes: [
      route("/api/push/apns", () => Response.json({ error: phoneNeedsMachine }, { status: 409 })),
    ],
    /** An ask was filed: the person's devices are told, once it has stayed a moment. */
    asked: async (id: string, permission = false): Promise<void> => {
      const asks = deps.asks()
      if (await asks.quiet(id)) return
      const ask = await asks.get(id)
      await offer(permission ? "agent_permission" : "agent_question", {
        title: ask.alert
          ? "Throne alert"
          : `${ask.agent.title} ${permission ? "needs your permission" : "asks"}`,
        body: ask.question,
        tag: `ask:${ask.id}`,
        url: askLink(ask.id),
      })
    },
    /** Whether a device takes one of the chat's own notifications: by its kind, and only while it waits in the Inbox. */
    accepts: async (device: string, payload: { type: string; ask_id?: string }): Promise<boolean> =>
      (await push.accepts(device, payload as never)) &&
      ((await push.kindsOf(device)) === undefined ||
        (payload.ask_id !== undefined && (await gate.allows(`ask:${payload.ask_id}`)))),
    /** After an ask was answered or dropped: what left the Inbox is closed on the devices. */
    sweep: () => gate.sweep(),
    /** Alerts are sent beside what set them off, and tried again for a minute. */
    settled: () => deps.hold(alerts.settle()),
    next: async (): Promise<number | undefined> => {
      const all = await offers()
      return all.length > 0 ? Math.min(...all.map((one) => one.at)) : undefined
    },
    tick: async (): Promise<void> => {
      const now = Date.now()
      const due = await db.tx(async () => {
        const all = await offers()
        const ready = all.filter((one) => one.at <= now)
        // Taken first: told once at most, as a buzz too many is worse than one that got lost.
        if (ready.length > 0)
          await keep(
            offersKey,
            all.filter((one) => one.at > now),
          )
        return ready
      })
      for (const { kind, notice } of due)
        // The gate looks whether it still waits in the Inbox.
        await gate.send(kind, notice).catch((error: unknown) => {
          console.log(`notices: not sent: ${error instanceof Error ? error.name : "failed"}`)
        })
      await gate.sweep()
    },
  }
}
