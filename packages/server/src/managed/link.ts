// The link, for as long as this machine has an identity (identity.ts): the socket to the relay
// and the apps on it. The identity file is looked at twice a second, so what the machine's shell
// decides, a device removed or the link ended, closes what it must within a second.
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { assistantMessageLimit, closed, defaultTimes, type KeyPair, tokenHash } from "@throne/link"
import { snapshot } from "./owner.ts"
import { invitationFor, wait } from "./guests.ts"
import { type Identity, IdentityFile, isSame, keysOf, whose } from "./identity.ts"
import { personRule } from "../people.ts"
import { policyLines } from "./policy.ts"
import { RelayLink } from "./relay.ts"
import { admit, pair } from "./pairing.ts"
import { thisProcess, type Writer } from "./running.ts"
import { type ManagedDeps, ManagedSession, type SessionView, type Trust } from "./session.ts"
import { Tickets } from "./tickets.ts"

/** Channels that may be open at once; a relay that makes up more gets no more. */
const channelLimit = 32
/** Per machine, across all grants. Small waits share space with files and pictures. */
const assistantCalls = 16
const assistantBytes = 24 * 1024 * 1024
/**
 * Apps that may come in a second, and at once. Each costs this process some milliseconds of
 * arithmetic, which throne's own page, jobs and bots wait for. An app opens one channel and
 * keeps it, so nobody honest comes near this.
 */
const opensPerSecond = 8
const opensAtOnce = 16
/** So many turned away in a second is a relay to leave alone for a while. */
const floodLimit = 100
const floodPauseMs = 60_000
/** How long after it was let in a browser may open without showing the passkey again. */
const firstMs = 60_000
/** How often a connected machine asks which assistants were let go at the site. */
const goneMs = 10 * 60_000
/** How often the status file is written, at most. */
const statusMs = 1000

export interface LinkStatus {
  readonly connected: boolean
  readonly since: number
  readonly sessions: ReadonlyArray<SessionView>
}
/** The status file: the status as it was, and who said so. An older throne wrote no `server`. */
export type LinkStatusFile = LinkStatus & { readonly server?: Writer | undefined }

export class ManagedLink {
  private readonly file: IdentityFile
  private readonly tickets: Tickets
  private readonly trust: Trust
  private stamp = ""
  private identity: Identity | undefined
  private relay: RelayLink | undefined
  private readonly sessions = new Map<number, ManagedSession>()
  // Pollable model requests can outlive every channel that asked after them.
  private readonly grants = new Map<string, AbortController>()
  private assistantRequests = 0
  private assistantWaiting = 0
  private assistantHeld = 0
  private readonly room = new Set<() => void>()
  private readonly timers: Array<ReturnType<typeof setInterval>>
  private since = Date.now()
  private keys: KeyPair | undefined
  private opens = opensAtOnce
  private refilled = Date.now()
  private turnedAway = 0
  private told = 0
  private inviting = false
  private telling: ReturnType<typeof setTimeout> | undefined
  private syncAfter = 0
  private syncing = false
  private guestNotice: string | undefined
  private async syncGuests(identity: Identity) {
    if (this.syncing || (!identity.sharing && !identity.people?.length && !this.syncAfter)) return
    this.syncing = true
    const guests = snapshot(identity)
    const previous = this.guestNotice
    this.guestNotice =
      previous ??
      "Waiting for the site to confirm the list. Refresh to check before sending a link."
    this.syncAfter = Date.now() + 15000
    try {
      const result = await fetch(`${identity.site}/api/link/machine/guests`, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(10000),
        headers: {
          authorization: `Bearer ${identity.machine}.${identity.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ guests }),
      })
      this.guestNotice = result.ok
        ? undefined
        : result.status === 429
          ? "The site’s invitation limit has been reached. Cancel the invitation or try again tomorrow."
          : "The site did not confirm the list. Check that sharing is enabled there and refresh."
      if (result.ok) this.syncAfter = identity.sharing || guests.length ? Date.now() + 60000 : 0
      await result.body?.cancel()
    } catch {
      this.guestNotice = "The site could not be reached. This machine will try again."
    } finally {
      this.syncing = false
      if (this.identity !== identity) {
        this.syncAfter = 1
        this.guestNotice = "The list changed. Refresh to check that the site has it."
      }
    }
  }
  private askedGone = 0
  /** Who is let in as throne has yet to write it down. */
  private unsaid: Identity | "none" | undefined
  private lists = 0
  private stopped = false
  private readonly writer = thisProcess()

  constructor(
    private readonly dir: string,
    private readonly deps: ManagedDeps,
  ) {
    this.file = new IdentityFile(dir)
    this.tickets = new Tickets(
      () => (deps.now ?? Date.now)(),
      () => this.identity?.times ?? defaultTimes,
      join(dir, "sessions.json"),
    )
    this.trust = this.trustOf()
    this.publish()
    this.look()
    // Also a machine that left its site while throne was down: whoever was let in is so no more.
    this.sayIfGone()
    this.timers = [
      setInterval(() => this.look(), 500),
      setInterval(() => {
        for (const session of this.sessions.values()) session.tick()
        if (this.identity && Date.now() >= this.syncAfter) void this.syncGuests(this.identity)
        if (this.relay?.connected && Date.now() - this.askedGone >= goneMs) void this.letGo()
      }, 1000),
    ]
  }

  status(): LinkStatus {
    return {
      connected: this.relay?.connected ?? false,
      since: this.since,
      sessions: [...this.sessions.values()].flatMap((one) => one.view() ?? []),
    }
  }

  private look() {
    const owed = this.unsaid
    if (owed !== undefined) this.say(owed === "none" ? undefined : owed)
    const stamp = this.file.stamp()
    if (stamp === this.stamp) return
    this.stamp = stamp
    let next: Identity | undefined
    try {
      next = this.file.read()
      this.say(next)
    } catch (error) {
      // One that cannot be read lets nobody in.
      console.error(`throne: ${error instanceof Error ? error.message : "no identity"}`)
    }
    const before = this.identity
    this.identity = next
    for (const [key, grant] of this.grants) {
      if (
        before &&
        next &&
        isSame(before, next) &&
        !next.appsOnly &&
        next.devices.some(
          (one) =>
            one.kind === "assistant" &&
            one.level === "full" &&
            one.key === key &&
            whose(next, one)?.owner,
        )
      )
        continue
      this.grants.delete(key)
      grant.abort()
    }
    if (next && (next.sharing || before?.sharing || before?.people?.length || next.people?.length))
      void this.syncGuests(next)
    if (before && next && isSame(before, next)) {
      this.tickets.keep(new Set(next.devices.map((one) => one.id)))
      for (const session of this.sessions.values()) {
        if (!session.device) continue
        const now =
          next.devices.find((one) => one.key === session.device!.key) ??
          this.trust.pending(session.device.key)
        // Also where it became another's: whom it asks for is said as it opens.
        if (!now || now.person !== session.device.person || !whose(next, now))
          session.end("revoked")
        else if (next.appsOnly && session.device.kind) session.end("apps-only")
      }
      this.relay?.now()
      return
    }
    for (const session of this.sessions.values()) session.end("revoked")
    this.relay?.stop()
    this.keys = next && keysOf(next)
    this.relay = next && this.dial(next)
    this.tell()
  }

  /**
   * Who is let in beside the owner, for whom throne counts what they start. Never said of a file that
   * cannot be read, which would make all of theirs the owner's for good.
   */
  private say(identity: Identity | undefined) {
    const others = (identity?.people ?? []).filter(({ id }) => personRule.test(id))
    this.unsaid = undefined
    const list = ++this.lists
    this.deps.letIn(others).catch((error: unknown) => {
      // Said again at the next look, unless something newer was said meanwhile.
      if (list === this.lists) this.unsaid = identity ?? "none"
      console.error(`throne: who is let in was not written down: ${String(error)}`)
    })
  }

  private sayIfGone() {
    try {
      if (this.file.read() === undefined) this.say(undefined)
    } catch {
      // look() has said that it cannot be read.
    }
  }

  /**
   * Takes away the assistants that their person disconnected at the site, which deleted their keys.
   * The site names each by the hash of its key. All that its word can do here is take an assistant
   * away: a browser or an app is not its to name, and it lets nobody in.
   */
  private async letGo(): Promise<void> {
    this.askedGone = Date.now()
    const { identity } = this
    if (!identity) return
    const site = `${identity.site}/api/link/machine/gone`
    const as = { authorization: `Bearer ${identity.machine}.${identity.token}` }
    try {
      const answer = await fetch(site, {
        headers: as,
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      })
      // A site that says nothing of the kind.
      if (!answer.ok) return
      const { keys } = (await answer.json()) as { keys?: unknown }
      const gone = new Set(Array.isArray(keys) ? keys.slice(0, 1000).map(String) : [])
      if (gone.size === 0) return
      this.file.change((now) =>
        now && isSame(now, identity)
          ? {
              ...now,
              devices: now.devices.filter(
                (one) => one.kind !== "assistant" || !gone.has(tokenHash(one.key)),
              ),
            }
          : now,
      )
      this.look()
      await fetch(site, {
        method: "POST",
        headers: { ...as, "content-type": "application/json" },
        body: JSON.stringify({ keys: [...gone] }),
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      })
    } catch {
      // Asked again later.
    }
  }

  /** Whether another app may come now. A flood of them ends the socket it comes on for a while. */
  private admits(relay: RelayLink): boolean {
    const now = Date.now()
    const passed = now - this.refilled
    if (passed >= 1000) this.turnedAway = 0
    this.opens = Math.min(opensAtOnce, this.opens + (passed / 1000) * opensPerSecond)
    this.refilled = passed >= 1000 || this.opens >= 1 ? now : this.refilled
    if (this.opens >= 1) {
      this.opens--
      return true
    }
    if (++this.turnedAway >= floodLimit) {
      this.turnedAway = 0
      relay.pause(floodPauseMs)
    }
    return false
  }

  /** What a session asks of this machine's decisions, always as they are now. */
  private trustOf = (): Trust => ({
    times: () => this.identity?.times ?? defaultTimes,
    setTimes: (times) => {
      this.file.change((now) => now && { ...now, times })
      this.look()
    },
    lock: (span) => {
      this.tickets.drop(span)
      for (const session of this.sessions.values()) if (session.opens(span)) session.end("idle")
    },
    devices: () => {
      // One that was let in a moment ago comes before the file is looked at again.
      this.look()
      return this.identity?.devices ?? []
    },
    whose: (device) => this.identity && whose(this.identity, device),
    appsOnly: () => this.identity?.appsOnly === true,
    tickets: this.tickets,
    first: ({ id, first }, ticket) => {
      const now = (this.deps.now ?? Date.now)()
      if (first?.hash !== tokenHash(ticket) || now - first.at >= firstMs) return undefined
      // Spent in the file before anything opens by it, so that no restart and no second channel
      // finds it there again.
      let spent = false
      this.file.change((kept) => {
        const device = kept?.devices.find((one) => one.id === id)
        if (!kept || device?.first?.hash !== first.hash) return kept
        spent = true
        const { first: _spent, ...rest } = device
        return { ...kept, devices: kept.devices.map((one) => (one === device ? rest : one)) }
      })
      return spent ? { device: id, started: first.at, active: first.at } : undefined
    },
    grantSignal: (key) => {
      let grant = this.grants.get(key)
      if (!grant) this.grants.set(key, (grant = new AbortController()))
      return grant.signal
    },
    reserveAssistant: () => {
      if (this.assistantWaiting >= assistantCalls) return undefined
      this.assistantWaiting++
      let active = false
      let released = false
      let held = 0
      const resize = (bytes: number, waiting = false) => {
        // Reserve one full message for an answer waiting for the receiver to drain.
        const limit = waiting ? assistantBytes : assistantBytes - assistantMessageLimit
        const delta = bytes - held
        if (delta > 0 && this.assistantHeld + delta > limit) return false
        this.assistantHeld += delta
        held = bytes
        if (delta < 0) for (const wake of this.room) wake()
        return true
      }
      return {
        // Fragments, the joined request, and the decoded arguments.
        acceptPart: (bytes) => resize(held + 3 * bytes),
        start: () => {
          if (this.assistantRequests >= assistantCalls) return false
          this.assistantWaiting--
          this.assistantRequests++
          active = true
          return true
        },
        // Replace the request with its serialized answer and outgoing frames.
        answer: async (bytes, signal) => {
          if (resize(2 * bytes)) return true
          if (!resize(bytes, true) || signal.aborted) return false
          return new Promise<boolean>((resolve) => {
            const finish = (ok: boolean) => {
              this.room.delete(wake)
              clearTimeout(timer)
              signal.removeEventListener("abort", cancel)
              resolve(ok)
            }
            const wake = () => {
              if (resize(2 * bytes)) finish(true)
            }
            const cancel = () => finish(false)
            const timer = setTimeout(cancel, 15_000)
            signal.addEventListener("abort", cancel, { once: true })
            this.room.add(wake)
          })
        },
        release: () => {
          if (released) return
          released = true
          resize(0)
          if (active) this.assistantRequests--
          else this.assistantWaiting--
        },
      }
    },
    confirm: (device) => {
      for (const session of this.sessions.values())
        if (session.pendingAssistant === device) return session.confirmAssistant(device)
      return false
    },
    pending: (key) => {
      for (const session of this.sessions.values()) {
        const device = session.pendingAssistant
        if (device?.key === key) return device
      }
      return undefined
    },
    assistant: (device) => {
      const { identity } = this
      if (!identity) throw new Error("this machine is on no site")
      this.file.admit(identity, identity, device)
    },
    guestStatus: () => this.guestNotice,
    current: () => {
      this.look()
      return this.identity
    },
    change: (apply) => {
      this.file.change((now) => {
        if (!now) throw new Error()
        return apply(now)
      })
      this.look()
    },
    invited: () => {
      this.look()
      const now = (this.deps.now ?? Date.now)()
      return (
        this.identity?.sharing === true &&
        (this.identity.invitations ?? []).some((one) => one.until > now)
      )
    },
    invitation: (mac, binding) =>
      this.identity && invitationFor(this.identity, mac, binding, (this.deps.now ?? Date.now)()),
    waits: (invitation, asked) => {
      this.file.change((now) => now && wait(now, invitation, asked, (this.deps.now ?? Date.now)()))
      this.look()
    },
    invite: (screen, signal) => {
      const { identity, keys } = this
      if (this.inviting || !identity || !keys) return undefined
      this.inviting = true
      return pair(
        identity,
        keys,
        screen,
        (paired) => admit(this.file, identity, identity, paired),
        {
          signal,
        },
      ).finally(() => (this.inviting = false))
    },
  })

  private dial(identity: Identity): RelayLink {
    const drop = () => {
      const all = [...this.sessions.values()]
      this.sessions.clear()
      for (const session of all) session.gone()
    }
    const relay = new RelayLink(identity.site, "machine", `${identity.machine}.${identity.token}`, {
      open: (channel) => {
        // Not even answered: an answer to each would be a flood of our own.
        if (!this.admits(relay)) return
        this.sessions.get(channel)?.gone()
        if (this.sessions.size >= channelLimit) return relay.close(channel, closed.refused)
        const { identity: now, keys } = this
        if (!now || !keys) return relay.close(channel, closed.ended)
        this.sessions.set(
          channel,
          new ManagedSession(
            {
              send: (payload) => relay.send(channel, payload),
              close: (code) => {
                this.sessions.delete(channel)
                relay.close(channel, code)
                this.tell()
              },
            },
            now,
            keys,
            this.trust,
            this.deps,
            () => this.tell(),
          ),
        )
      },
      data: (channel, payload) => this.sessions.get(channel)?.receive(payload),
      close: (channel) => this.sessions.get(channel)?.gone(),
      state: (connected) => {
        this.since = Date.now()
        drop()
        this.tell()
        if (connected) void this.letGo()
      },
    })
    return relay
  }

  /** Every route of this throne with what the link makes of it, for `throne devices routes`. */
  private publish() {
    try {
      mkdirSync(this.dir, { recursive: true, mode: 0o700 })
      const lines = policyLines(this.deps.registered(), this.deps.actions())
      writeFileSync(join(this.dir, "routes.txt"), `${lines.join("\n")}\n`, { mode: 0o600 })
    } catch {}
  }

  /** For `throne devices`, which another process runs: soon, and once however much changes. */
  private tell() {
    if (this.stopped) return
    this.telling ??= setTimeout(
      () => {
        this.telling = undefined
        this.told = Date.now()
        try {
          mkdirSync(this.dir, { recursive: true, mode: 0o700 })
          const file = join(this.dir, "status.json")
          const said: LinkStatusFile = { ...this.status(), server: this.writer }
          writeFileSync(`${file}.new`, JSON.stringify(said), { mode: 0o600 })
          renameSync(`${file}.new`, file)
        } catch {}
      },
      Math.max(0, this.told + statusMs - Date.now()),
    )
  }

  stop() {
    this.stopped = true
    for (const grant of this.grants.values()) grant.abort()
    this.grants.clear()
    for (const timer of this.timers) clearInterval(timer)
    clearTimeout(this.telling)
    // The process outlives its link while the rest shuts down: nothing is connected from now.
    try {
      rmSync(join(this.dir, "status.json"), { force: true })
    } catch {}
    for (const session of this.sessions.values()) session.gone()
    this.relay?.stop()
    this.tickets.stop()
  }
}
