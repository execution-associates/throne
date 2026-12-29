// The guard of one account's cloud machine. Cloudflare may run many objects of a class in one
// isolate, where they share what modules keep in memory, and throne's modules are written for one
// person. So the machine is not an object of this Worker's: the guard loads throne's program into an
// isolate for this account alone, with a database of its own beside the guard's.
//
// It holds the machine's alarm too: an object inside another (a facet) can set none.
import { DurableObject } from "cloudflare:workers"
import { createHash } from "node:crypto"
import { sealingKey } from "./address.ts"
import { Ledger } from "./agents/ledger.ts"
import { askModel, type ModelCall, type ModelEnv } from "./agents/model.ts"
import { endLive, joinLive, type Live, tellLive } from "./agents/pages.ts"
import { runtime } from "./settings.ts"
import program from "./throne.txt"

export interface Env extends ModelEnv {
  readonly GUARDS: DurableObjectNamespace<Guard>
  readonly LOADER: WorkerLoader
  /** What each machine's own sealing key is made from: 32 bytes or more, in base64. */
  readonly SEALING_KEY: string
  /** The origin of the site that its machines are reached at. */
  readonly SITE: string
  /** The origin that pages' frames are loaded from, if the site gives them one; it serves nothing else. */
  readonly PAGES?: string
  /**
   * How often one caller may knock at one machine unknown, at a webhook or for a page's files.
   * Without them only the machine itself says when it is too much.
   */
  readonly HOOKS_LIMIT?: Limit
  readonly FRAMES_LIMIT?: Limit
}
/** Cloudflare's rate limiting binding. */
export interface Limit {
  limit(of: { key: string }): Promise<{ success: boolean }>
}

const version = createHash("sha256")
  .update(JSON.stringify(runtime))
  .update(program)
  .digest("hex")
  .slice(0, 16)
/** When to look again at a machine that could not say. */
const againMs = 60_000

export class Guard extends DurableObject<Env> {
  private readonly ledger = new Ledger(this.ctx.storage, this.env)
  /** The calls to models under way here, and what ends each. */
  private readonly calls = new Map<string, AbortController>()

  private machine() {
    return this.ctx.facets.get("throne", () => {
      const id = this.ctx.id.toString()
      // Its settings are part of the name: an isolate that is there is never given others.
      const site = new URL(this.env.SITE).origin
      const pages = new URL(this.env.PAGES ?? site).origin
      const worker = this.env.LOADER.get(`${id}:${version}:${site}:${pages}`, () => ({
        ...runtime,
        mainModule: "throne.js",
        modules: { "throne.js": program },
        env: {
          SEALING_KEY: sealingKey(this.env.SEALING_KEY, id),
          MACHINE: id,
          SITE: site,
          PAGES: pages,
          HOST: this.ctx.exports.Host({ props: { machine: id } }),
          AGENTS: this.ctx.exports.AgentHost({ props: { machine: id } }),
        },
        // What it fetches is what somebody typed or a connected app said: public addresses alone.
        globalOutbound: this.ctx.exports.Net({}),
      }))
      return { class: worker.getDurableObjectClass("Machine") }
    })
  }

  override async fetch(request: Request): Promise<Response> {
    return (
      (await joinLive(request, this.ctx, () => this.machine().fleet())) ??
      this.machine().fetch(request)
    )
  }

  // What the machine's agents ask through their host (agents/host.ts).
  ask(call: ModelCall): Promise<Response> {
    const stop = new AbortController()
    this.calls.set(call.id, stop)
    return askModel(this.env, call, {
      machine: this.ctx.id.toString(),
      ledger: this.ledger,
      net: this.ctx.exports.Net({}) as { fetch(request: Request): Promise<Response> },
      stop,
      over: () => this.calls.delete(call.id),
    })
  }
  /** Nobody waits for this call, or for any: each is ended, and counted by whoever has it. */
  async left(id?: string): Promise<void> {
    const live = new Set(this.calls.keys())
    for (const [one, stop] of this.calls) if (id === undefined || one === id) stop.abort()
    await this.ledger.left(id, live)
  }
  /** Ends every stream that a page of this account holds, now: whoever signed out hears no more. */
  async endStreams(): Promise<void> {
    endLive(this.ctx)
    await this.machine().endStreams()
  }
  tell(live: Live, frame: string): number {
    return tellLive(this.ctx, live, frame)
  }
  /** A page that left. Being told so is all there is to do. */
  webSocketClose(): void {}

  /** When the machine is to be woken next: its own word alone (jobs/host.ts). */
  async lookAt(at: number | null): Promise<void> {
    const soonest = Math.min(at ?? Infinity, this.ledger.owes() ?? Infinity)
    if (soonest === Infinity) await this.ctx.storage.deleteAlarm()
    else await this.ctx.storage.setAlarm(soonest)
  }

  override async alarm(): Promise<void> {
    // Set first: the machine sets its own in the course of it, and this one stands if it cannot.
    await this.ctx.storage.setAlarm(Date.now() + againMs)
    // The meter is told beside it: one that does not answer holds nothing up.
    this.ctx.waitUntil(this.ledger.tell())
    try {
      await this.machine().tick()
    } catch (error) {
      console.error("the machine did not look:", String(error))
    }
  }
}
