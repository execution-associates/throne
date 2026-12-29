// The guard of one account's cloud machine. Cloudflare may run many objects of a class in one
// isolate, where they share what modules keep in memory, and throne's modules are written for one
// person. So the machine is not an object of this Worker's: the guard loads throne's program into an
// isolate for this account alone, with a database of its own beside the guard's.
//
// It holds the machine's alarm too: an object inside another (a facet) can set none.
import { DurableObject } from "cloudflare:workers"
import { createHash, hkdfSync } from "node:crypto"
import { runtime } from "./settings.ts"
import program from "./throne.txt"

export interface Env {
  readonly GUARDS: DurableObjectNamespace<Guard>
  readonly LOADER: WorkerLoader
  /** What each machine's own sealing key is made from: 32 bytes or more, in base64. */
  readonly SEALING_KEY: string
}

const version = createHash("sha256")
  .update(JSON.stringify(runtime))
  .update(program)
  .digest("hex")
  .slice(0, 16)
/** When to look again at a machine that could not say. */
const againMs = 60_000

export class Guard extends DurableObject<Env> {
  private machine() {
    return this.ctx.facets.get("throne", () => {
      const id = this.ctx.id.toString()
      const worker = this.env.LOADER.get(`${id}:${version}`, () => ({
        ...runtime,
        mainModule: "throne.js",
        modules: { "throne.js": program },
        env: {
          SEALING_KEY: sealingKey(this.env.SEALING_KEY, id),
          MACHINE: id,
          HOST: this.ctx.exports.Host({ props: { machine: id } }),
        },
        // What it fetches is what somebody typed or a connected app said: public addresses alone.
        globalOutbound: this.ctx.exports.Net({}),
      }))
      return { class: worker.getDurableObjectClass("Machine") }
    })
  }

  override fetch(request: Request): Response | Promise<Response> {
    // Said here: a machine that rests is not woken to say it.
    if (this.gone()) return gone()
    if (this.resting())
      return Response.json({ error: "this machine is switched off for now" }, { status: 503 })
    return this.machine().fetch(request)
  }

  /** Deleted, for good: nothing takes this mark away, and nothing wakes a machine that has it. */
  private gone(): boolean {
    return this.ctx.storage.kv.get<boolean>("gone") === true
  }
  private resting(): boolean {
    return this.ctx.storage.kv.get<boolean>("resting") === true
  }

  /** Stops all that the machine does, or lets it go on; what it keeps stays as it is. */
  async rest(on: boolean): Promise<void> {
    if (this.gone() || on === this.resting()) return
    if (on) {
      this.ctx.storage.kv.put("resting", true)
      await this.ctx.storage.deleteAlarm()
      this.ctx.facets.abort("throne", new Error("this machine is switched off for now"))
    } else {
      this.ctx.storage.kv.delete("resting")
      // It says itself what is due, and when to look again.
      await this.ctx.storage.setAlarm(Date.now())
    }
  }

  /** All that the machine keeps, as a file for its person (export.ts); also of one that rests. */
  async everything(): Promise<Response> {
    if (this.gone()) return gone()
    return this.machine().everything()
  }

  /** Nothing of the machine is left but that it is over, so that nothing under way begins another. */
  async forget(): Promise<void> {
    // Before, so that nothing begins it anew meanwhile, and after, since that deletes this too.
    this.ctx.storage.kv.put("gone", true)
    this.ctx.facets.delete("throne")
    await this.ctx.storage.deleteAlarm()
    await this.ctx.storage.deleteAll()
    this.ctx.storage.kv.put("gone", true)
  }

  /** When the machine is to be woken next: its own word alone (jobs/host.ts). */
  async lookAt(at: number | null): Promise<void> {
    if (this.gone() || this.resting()) return
    if (at === null) await this.ctx.storage.deleteAlarm()
    else await this.ctx.storage.setAlarm(at)
  }

  override async alarm(): Promise<void> {
    if (this.gone() || this.resting()) return
    // Set first: the machine sets its own in the course of it, and this one stands if it cannot.
    await this.ctx.storage.setAlarm(Date.now() + againMs)
    try {
      await this.machine().tick()
    } catch (error) {
      console.error("the machine did not look:", String(error))
    }
  }
}

const gone = () => Response.json({ error: "this machine was deleted" }, { status: 410 })

/** Each machine's own, so that the one all are made from stays here. */
const sealingKey = (from: string, machine: string): string => {
  const key = Buffer.from(from, "base64")
  if (key.length < 32) throw new Error("SEALING_KEY is not 32 bytes or more in base64")
  return Buffer.from(hkdfSync("sha256", key, machine, "throne cloud machine", 32)).toString(
    "base64",
  )
}
