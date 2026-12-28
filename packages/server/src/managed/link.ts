// The link, for as long as this machine has an identity (identity.ts): the socket to the relay
// and the apps on it. The identity file is looked at twice a second, so what the machine's shell
// decides, a device removed or the link ended, closes what it must within a second.
import { mkdirSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { closed } from "@throne/link"
import { type Identity, IdentityFile, keysOf } from "./identity.ts"
import { policyLines } from "./policy.ts"
import { RelayLink } from "./relay.ts"
import { type ManagedDeps, ManagedSession, type SessionView } from "./session.ts"

/** Channels that may be open at once; a relay that makes up more gets no more. */
const channelLimit = 32

export interface LinkStatus {
  readonly connected: boolean
  readonly since: number
  readonly sessions: ReadonlyArray<SessionView>
}

export class ManagedLink {
  private readonly file: IdentityFile
  private stamp = ""
  private identity: Identity | undefined
  private relay: RelayLink | undefined
  private readonly sessions = new Map<number, ManagedSession>()
  private readonly timers: Array<ReturnType<typeof setInterval>>
  private since = Date.now()

  constructor(
    private readonly dir: string,
    private readonly deps: ManagedDeps,
  ) {
    this.file = new IdentityFile(dir)
    this.publish()
    this.look()
    this.timers = [
      setInterval(() => this.look(), 500),
      setInterval(() => {
        for (const session of this.sessions.values()) session.tick()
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
    const stamp = this.file.stamp()
    if (stamp === this.stamp) return
    this.stamp = stamp
    let next: Identity | undefined
    try {
      next = this.file.read()
    } catch (error) {
      // One that cannot be read lets nobody in.
      console.error(`throne: ${error instanceof Error ? error.message : "no identity"}`)
    }
    const before = this.identity
    this.identity = next
    if (
      before &&
      next &&
      before.site === next.site &&
      before.token === next.token &&
      before.secret === next.secret
    ) {
      const kept = new Set(next.devices.map((one) => one.key))
      for (const session of this.sessions.values())
        if (session.device && !kept.has(session.device.key)) session.end("revoked")
      return
    }
    for (const session of this.sessions.values()) session.end("revoked")
    this.relay?.stop()
    this.relay = next && this.dial(next)
    this.tell()
  }

  private dial(identity: Identity): RelayLink {
    const drop = () => {
      const all = [...this.sessions.values()]
      this.sessions.clear()
      for (const session of all) session.gone()
    }
    const relay = new RelayLink(identity.site, "machine", `${identity.machine}.${identity.token}`, {
      open: (channel) => {
        this.sessions.get(channel)?.gone()
        if (this.sessions.size >= channelLimit) return relay.close(channel, closed.refused)
        const now = this.identity
        if (!now) return relay.close(channel, closed.ended)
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
            keysOf(now),
            () => this.identity?.devices ?? [],
            this.deps,
            () => this.tell(),
          ),
        )
      },
      data: (channel, payload) => this.sessions.get(channel)?.receive(payload),
      close: (channel) => this.sessions.get(channel)?.gone(),
      state: () => {
        this.since = Date.now()
        drop()
        this.tell()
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

  /** For `throne devices`, which another process runs. */
  private tell() {
    try {
      mkdirSync(this.dir, { recursive: true, mode: 0o700 })
      const file = join(this.dir, "status.json")
      writeFileSync(`${file}.new`, JSON.stringify(this.status()), { mode: 0o600 })
      renameSync(`${file}.new`, file)
    } catch {}
  }

  stop() {
    for (const timer of this.timers) clearInterval(timer)
    for (const session of this.sessions.values()) session.gone()
    this.relay?.stop()
  }
}
