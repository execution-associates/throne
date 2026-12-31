// Chat, inside throne: bots' inboxes, people, conversations, asks and jobs, on
// throne's own database and served by throne's own listeners. Nothing goes
// over the network between them: throne's UI reaches chat's People API as
// the administrator, each bot's session reaches chat's MCP with the bot's
// token, throne types chat's events into the bot's terminal, and provisioning
// calls chat's store directly.
import { userInfo } from "node:os"
import {
  type App,
  type AppOptions,
  createApp,
  type DeviceAuth,
  Notifier,
  type PushOptions,
  Runner,
  Store,
  type StoreOptions,
} from "@throne/chat-server"
import type { Db } from "@throne/chat-server/pg"
import { atTheDoor, type Person } from "./people.ts"

// Includes the old /hooks/bots/<bot>/<job> addresses of migrated jobs.
export const botPrefixes = ["/bot/v1", "/hooks/jobs", "/hooks/bots"] as const

export interface ChatOptions extends StoreOptions, AppOptions, PushOptions {
  /** throne's database, with chat's tables brought up to date (openStore). */
  readonly db: Db
  /** Where attachments are kept: `<dataDir>/attachments`. */
  readonly dataDir: string
  /** The person the administrator is, by id or name, when throne cannot tell. */
  readonly adminPerson?: string | undefined
  /** How often the loops run (5 s); 0 starts no timer. */
  readonly runnerTickMs?: number
  readonly log?: (line: string) => void
}

/** Throne cannot tell which chat person its administrator is. */
export class AdminUnknown extends Error {}

const ADMIN_PERSON = "lasso_admin_person"
const ADMIN_DEVICE = "lasso_admin_device"

const errorJson = (status: number, code: string, message: string): Response =>
  Response.json({ error: { code, message } }, { status })

export class Chat {
  readonly store: Store
  readonly app: App
  readonly notifier: Notifier
  readonly runner: Runner

  constructor(private readonly options: ChatOptions) {
    this.store = new Store(options.db, options)
    this.notifier = new Notifier(this.store, options)
    this.app = createApp(this.store, this.notifier, options)
    this.runner = new Runner(
      this.store,
      this.notifier,
      options.runnerTickMs ?? 5000,
      30 * 86_400_000,
    )
    this.runner.start()
  }

  private async put(key: string, value: string): Promise<void> {
    await this.store.db.run(
      "INSERT INTO chat_settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      key,
      value,
    )
  }

  /**
   * The person throne's administrator is in chat, recorded once: the one
   * named by `adminPerson`, else the one person who owns bots, else a new
   * person when nobody owns any. One transaction: two callers at once find
   * or make the same one.
   */
  adminPersonId(): Promise<string> {
    const store = this.store
    return store.tx(async () => {
      const overview = await store.overview()
      const recorded = await store.setting(ADMIN_PERSON)
      if (recorded && overview.people.some((p) => p.id === recorded)) return recorded
      let id: string
      const named = this.options.adminPerson
      if (named) {
        const found = overview.people.filter((p) => p.id === named || p.name === named)
        if (found.length !== 1 || !found[0]) {
          throw new AdminUnknown(`no one person in chat is ${named}`)
        }
        id = found[0].id
      } else {
        const owners = [...new Set(overview.grants.filter((g) => g.owner).map((g) => g.person_id))]
        if (owners.length > 1) {
          throw new AdminUnknown(
            "several people own bots in chat; set THRONE_ADMIN_PERSON to the one throne's administrator is",
          )
        }
        id = owners[0] ?? (await store.addPerson(userInfo().username || "admin")).id
      }
      await this.put(ADMIN_PERSON, id)
      return id
    })
  }

  /** The administrator as a chat caller: their person and throne's own device for them. */
  admin(): Promise<DeviceAuth> {
    return this.store.tx(async () => {
      const personId = await this.adminPersonId()
      const deviceId = await this.store.setting(ADMIN_DEVICE)
      if (deviceId) {
        const auth = { personId, deviceId }
        if (await this.store.deviceStands(auth)) return auth
      }
      // A device of the administrator's that is throne: its token is never kept,
      // since throne never presents one.
      const made = await this.store.addDevice(personId, "throne")
      await this.put(ADMIN_DEVICE, made.id)
      const auth = { personId, deviceId: made.id }
      if (!(await this.store.deviceStands(auth))) {
        throw new AdminUnknown("the administrator's chat person is disabled")
      }
      return auth
    })
  }

  /**
   * The chat person of somebody who was let in, made at their first use: every bot to talk to, and none
   * theirs, so its permission prompts stay the owner's.
   */
  personFor(who: Person): Promise<string> {
    if (who.owner) return this.adminPersonId()
    const store = this.store
    return store.tx(async () => {
      const key = `person:${who.id}`
      const recorded = await store.setting(key)
      const overview = await store.overview()
      const id = overview.people.some((one) => one.id === recorded)
        ? recorded!
        : (await store.addPerson(who.name || "Somebody")).id
      if (id !== recorded) await this.put(key, id)
      else await store.db.run("UPDATE chat_people SET name = ? WHERE id = ?", who.name, id)
      const has = new Set(
        overview.grants.filter((one) => one.person_id === id).map((one) => one.bot),
      )
      await this.put(`direct:${id}`, "1")
      for (const bot of overview.bots)
        if (!has.has(bot.name)) await store.grant(id, bot.name, false)
      return id
    })
  }

  /**
   * Ends what somebody who is not let in any more has in the chat: a bot's open question to them
   * becomes the owner's, so that none waits for good, and they talk to no bot from now on.
   */
  async removePerson(id: string): Promise<void> {
    const person = await this.store.setting(`person:${id}`)
    if (!person) return
    await this.put(`direct:${person}`, "")
    const owner = await this.adminPersonId()
    const { grants } = await this.store.overview()
    for (const { bot, person_id } of grants) {
      if (person_id !== person) continue
      await this.store.handOverAsks(person, owner, bot)
      await this.store.revokeGrant(person, bot)
    }
    // Their devices end with their access, and what each was to be told at.
    const { db } = this.store
    for (const { id } of await db.all<{ id: string }>(
      "SELECT id FROM chat_devices WHERE person_id = ? AND revoked_at IS NULL",
      person,
    )) {
      await db.run("DELETE FROM chat_push_subscriptions WHERE device_id = ?", id)
      await this.store.revokeDevice(id)
    }
  }

  /** Whoever is at the door as a chat caller: the administrator, or the person of who was let in. */
  private caller(): Promise<DeviceAuth> {
    const who = atTheDoor()
    if (who.owner) return this.admin()
    return this.store.tx(async () => {
      const personId = await this.personFor(who)
      const key = `device:${who.id}`
      const deviceId = await this.store.setting(key)
      if (deviceId && (await this.store.deviceStands({ personId, deviceId })))
        return { personId, deviceId }
      const made = await this.store.addDevice(personId, "throne")
      await this.put(key, made.id)
      return { personId, deviceId: made.id }
    })
  }

  /** `/api/chat/<rest>`: the People API as whoever is at the door. */
  async serveAdmin(request: Request, rest: string): Promise<Response> {
    let auth: DeviceAuth
    try {
      auth = await this.caller()
    } catch (error) {
      if (error instanceof AdminUnknown) return errorJson(503, "admin_unknown", error.message)
      throw error
    }
    return this.app.person(
      request,
      auth,
      rest.split("/").filter((part) => part !== ""),
    )
  }

  /**
   * What a bot reaches with its own token: MCP over HTTP, the plain bot API
   * and jobs' webhooks. Undefined for any other path. `/mcp`
   * is chat's only for a bot token; every other `/mcp` is throne's.
   */
  serveBot(request: Request, url: URL): Promise<Response> | undefined {
    const path = url.pathname
    const bot =
      botPrefixes.some((prefix) => path.startsWith(`${prefix}/`)) ||
      (path === "/mcp" && (request.headers.get("authorization") ?? "").startsWith("Bearer pb_"))
    return bot ? this.app.fetch(request) : undefined
  }

  /**
   * A bot's inbox, granted to the administrator as its owner, and the token
   * its session presents. `keep`, a token the bot already holds, is kept while
   * it is still this bot's; otherwise a new one replaces whatever it had.
   */
  inbox(name: string, keep?: string): Promise<string> {
    const store = this.store
    return store.tx(async () => {
      const owner = await this.adminPersonId()
      let token: string
      if (keep && (await store.authBot(keep))?.botName === name) token = keep
      else {
        const exists = (await store.overview()).bots.some((bot) => bot.name === name)
        token = exists ? (await store.rotateBotToken(name)).token : (await store.addBot(name)).token
      }
      await store.grant(owner, name, true)
      return token
    })
  }

  async close(): Promise<void> {
    await this.runner.stop()
    this.app.close()
  }
}
