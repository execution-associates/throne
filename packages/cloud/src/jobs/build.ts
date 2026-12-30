// In the place of the server's jobs/build.ts, whose folders, `bun install` and processes are not
// here: a revision is its files as JavaScript, kept in memory while it is used and made again from
// the database after. Its types are not checked, for which a machine has tsc.
import { AsyncLocalStorage } from "node:async_hooks"
import { basename, dirname } from "node:path"
import { createHash } from "node:crypto"
import type { Build } from "../../../server/src/jobs/build.ts"
import { formerlyWritten } from "../../../server/src/jobs/former-name.ts"
import { checkFile } from "../../../server/src/jobs/hook-check.ts"
import { checkFilesOf, filesOf, type JobSpec } from "../../../server/src/jobs/spec.ts"
import { badGraph, type Graph } from "../../../server/src/jobs/graph.ts"
import type { Decision } from "../../../server/src/decisions/rules.ts"
import { notHere } from "./pipelines.ts"
import type { Host } from "./host.ts"
import { type Modules, modulesOf } from "./modules.ts"
export type { Build }

/** What the scripts run on: the machine says it as it starts. */
let host: Pick<Host, "read" | "part" | "check"> | undefined
export const runOn = (one: typeof host): void => {
  host = one
}
export const hosted = () => {
  if (!host) throw new Error("scripts cannot run here yet")
  return host
}

/** Why a rule can't ask what it asks, by the machine this is. */
let badDecision: (decision: Decision) => string | undefined = () => undefined
export const judgedBy = (by: typeof badDecision) => void (badDecision = by)

export interface Ready {
  /** The same for the same code of the same job, whatever its revision. */
  readonly id: string
  readonly modules: Modules
}
/** A run that was let go on is what a script is loaded for, and not a save. */
export const underway = new AsyncLocalStorage<true>()
const ready = new Map<string, Ready>()
const most = 100
const keep = (dir: string, one: Ready): Ready => {
  ready.delete(dir)
  ready.set(dir, one)
  if (ready.size > most) ready.delete(ready.keys().next().value!)
  return one
}
export const readyIn = (dir: string): Ready | undefined => ready.get(dir)

/** Why a job cannot be here, whatever its code; undefined when it can. */
export function refused(spec: JobSpec): string | undefined {
  if (spec.service)
    return "services do not run in the cloud: a service is a program that is kept going, which needs a machine of your own"
  const packages = Object.keys(spec.dependencies ?? {})
  return packages.length === 0
    ? undefined
    : `a job in the cloud takes no npm packages (${packages.join(", ")}): it has effect, throne, its own files and Node's own modules`
}

/** The isolate's own words around an error are nothing to whoever wrote the script. */
const plainly = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error))
    .replace(/^Failed to start Worker:\s*(Uncaught )?/, "")
    .replaceAll("file:///bundle/job/", "")

const codeId = (job: string, modules: Ready["modules"]) =>
  `${job}:${createHash("sha256").update(JSON.stringify(modules)).digest("hex").slice(0, 32)}`
const ids = new Map<string, string>()
/**
 * What a revision's script is loaded under, without loading it (host.ts counts by it); undefined where
 * it can't be made out, and building it says why.
 */
export const idOfRevision = (job: string, revision: number, spec: JobSpec): string | undefined => {
  const key = `${job}:${revision}`
  let id = ids.get(key)
  if (id !== undefined) return id
  try {
    id = codeId(job, modulesOf(spec))
  } catch {
    return undefined
  }
  ids.set(key, id)
  if (ids.size > most) ids.delete(ids.keys().next().value!)
  return id
}

/** Makes `dir` hold the revision: read, and loaded once for its contract, with nothing to call. */
export async function buildRevision(dir: string, spec: JobSpec): Promise<Build> {
  const at = Date.now()
  const no = (error: string): Build => ({ ok: false, at, error })
  const why = refused(spec) ?? formerlyWritten(filesOf(spec))
  if (why !== undefined) return no(why)
  let one: Ready
  try {
    const modules = modulesOf(spec)
    const job = /^r\d+$/.test(basename(dir)) ? basename(dirname(dir)) : "check"
    one = { id: codeId(job, modules), modules }
  } catch (error) {
    return no(plainly(error))
  }
  try {
    const said = JSON.parse(
      await hosted().read(
        one.id,
        async () => one.modules,
        underway.getStore() !== true,
        spec.pipeline === true,
      ),
    )
    const made = { ok: true, at, lock: "", resolved: {} } as const
    if (!spec.pipeline) {
      keep(dir, one)
      return { ...made, contract: said as NonNullable<Build["contract"]> }
    }
    const graph = said as Graph
    const bad = badGraph(graph) ?? notHere(graph, badDecision)
    if (bad !== undefined) return no(`its wiring: ${bad}`)
    keep(dir, one)
    return { ...made, graph }
  } catch (error) {
    return no(`its ${spec.pipeline ? "wiring" : "contract"}: ${plainly(error)}`)
  }
}

/** Where its check of who calls is, for whoever runs it (host.ts); undefined where it has none. */
export const checkOf = (dir: string): string | undefined =>
  ready.get(dir)?.modules[`job/${checkFile}`] === undefined ? undefined : dir
/**
 * What a job's check of who calls is loaded from. It is a stranger who asks: nothing of the job itself is
 * loaded for it, and its files are read once for each revision.
 */
export const checkIn = (job: string, revision: number, spec: JobSpec): Ready | undefined => {
  if (spec.files?.[checkFile] === undefined) return undefined
  const key = `check:${job}:${revision}`
  const had = checks.get(key)
  if (had) return had
  const files = checkFilesOf(filesOf(spec))
  const all = modulesOf({
    code: "",
    files: Object.fromEntries(files.map((one) => [one, spec.files![one]!])),
  })
  const { "job/main.ts": _, ...modules } = all
  const made = { id: codeId(job, modules), modules }
  checks.set(key, made)
  if (checks.size > most) checks.delete(checks.keys().next().value!)
  return made
}
const checks = new Map<string, Ready>()

export const built = (dir: string): boolean => ready.has(dir)
export const copyBuild = (from: string, to: string): void => void keep(to, ready.get(from)!)
export const dropBuild = (dir: string): void => void ready.delete(dir)
/** The library comes with the isolate, not with the revision. */
export const refreshSdk = (): void => {}
