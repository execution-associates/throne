// The guard of one account's cloud machine. Cloudflare may run many objects of a class in one
// isolate, where they share what modules keep in memory, and throne's modules are written for one
// person. So the machine is not an object of this Worker's: the guard loads throne's program into an
// isolate for this account alone, with a database of its own beside the guard's.
import { DurableObject } from "cloudflare:workers"
import { createHash, hkdfSync } from "node:crypto"
import program from "./throne.txt"

export interface Env {
  readonly GUARDS: DurableObjectNamespace<Guard>
  readonly LOADER: WorkerLoader
  /** What each machine's own sealing key is made from: 32 bytes or more, in base64. */
  readonly SEALING_KEY: string
}

const version = createHash("sha256").update(program).digest("hex").slice(0, 16)

export class Guard extends DurableObject<Env> {
  private machine(): { fetch(request: Request): Promise<Response> } {
    return this.ctx.facets.get("throne", () => {
      const id = this.ctx.id.toString()
      const worker = this.env.LOADER.get(`${id}:${version}`, () => ({
        ...settings,
        mainModule: "throne.js",
        modules: { "throne.js": program },
        env: { SEALING_KEY: sealingKey(this.env.SEALING_KEY, id) },
      }))
      return { class: worker.getDurableObjectClass("Machine") }
    })
  }

  override fetch(request: Request): Promise<Response> {
    return this.machine().fetch(request)
  }
}

/** Each machine's own, so that the one all are made from stays here. */
const sealingKey = (from: string, machine: string): string => {
  const key = Buffer.from(from, "base64")
  if (key.length < 32) throw new Error("SEALING_KEY is not 32 bytes or more in base64")
  return Buffer.from(hkdfSync("sha256", key, machine, "throne cloud machine", 32)).toString(
    "base64",
  )
}

const settings = {
  compatibilityDate: "2026-12-17",
  compatibilityFlags: ["nodejs_compat", "fetch_redirect_error"],
}
