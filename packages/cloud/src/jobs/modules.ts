// A job's files as the modules of an isolate (host.ts), beside the kit every job has
// (scripts/job-kit.ts). What cannot be there is said by file, in words for whoever wrote it.
import { isBuiltin } from "node:module"
import { filesOf, type JobSpec } from "../../../server/src/jobs/spec.ts"
import { importsIn, javascript, Unreadable } from "./read.ts"

/** One file as the isolate has it. */
export type Module =
  | { readonly js: string }
  | { readonly json: unknown }
  | { readonly text: string }
export type Modules = Readonly<Record<string, Module>>

const elsewhere = "Run this job on a machine of your own for that."
/** Node's own that need neither a disk, nor a program, nor an open port. */
const given = new Set(
  "assert async_hooks buffer crypto diagnostics_channel events http https os path path/posix path/win32 perf_hooks process punycode querystring stream stream/promises stream/web string_decoder timers timers/promises url util util/types zlib".split(
    " ",
  ),
)

/** What `name`, imported by a job's file `from`, is in its isolate. */
function found(name: string, from: string, files: Readonly<Record<string, string>>): string {
  const up = "../".repeat(from.split("/").length)
  const no = (why: string) => new Unreadable(why)
  if (/^\.{0,2}\//.test(name)) {
    const at = new URL(name, `file:///${from}`).pathname.slice(1)
    const file = [at, `${at}.ts`, `${at}.js`, `${at}/index.ts`].find((one) => one in files)
    if (file === undefined || name.startsWith("/")) throw no(`there is no file ${name}`)
    return `${up}job/${file}`
  }
  if (
    name === "throne" ||
    name === "throne/webhook" ||
    name === "effect" ||
    /^effect\/[A-Za-z/-]+$/.test(name)
  )
    return `${up}kit/${name}.js`
  if (/^bun(:|$)/.test(name))
    throw no(`${name} is Bun's, and a job in the cloud does not run on Bun. ${elsewhere}`)
  const node = name.replace(/^node:/, "")
  if (given.has(node)) return `node:${node}`
  if (isBuiltin(name) || name.startsWith("node:"))
    throw no(
      `${name} needs a machine: a job in the cloud has no disk to keep files on, starts programs by throne's Command.run alone and opens no ports. ${elsewhere}`,
    )
  if (name.startsWith("cloudflare:")) throw no(`${name} is not given to a job`)
  throw no(
    `there is no package ${name} here: a job has effect, throne, its own files and Node's own modules`,
  )
}

/** Throws Unreadable, the file named first. */
export function modulesOf(spec: Pick<JobSpec, "code" | "files">): Modules {
  const files = filesOf(spec)
  const made: Record<string, Module> = {}
  for (const [path, text] of Object.entries(files)) {
    const name = `job/${path}`
    try {
      if (path.endsWith(".json")) made[name] = { json: JSON.parse(text) }
      else if (/\.[cm]?[jt]s$/.test(path)) {
        let js = javascript(text)
        // From the end, so that what is before stays where it was.
        for (const one of [...importsIn(js)].reverse())
          js = `${js.slice(0, one.from)}${JSON.stringify(found(one.module, path, files))}${js.slice(one.to)}`
        made[name] = { js }
      } else made[name] = { text }
    } catch (error) {
      throw new Unreadable(`${path}: ${error instanceof Error ? error.message : error}`)
    }
  }
  return made
}
