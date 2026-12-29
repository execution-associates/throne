// A job's revision as a folder throne runs it in: its main.ts, throne's SDK
// (sdk/, as the package `throne`), a package.json of what it imports,
// and those packages installed by Bun. The first build of a revision
// resolves its packages and keeps the bun.lock it wrote with the revision
// (job_versions.build); any later build of it (another machine, a state
// folder emptied) installs from that lock, so a revision's runs all run the
// same packages.
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { isBuiltin } from "node:module"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import coreModule from "./sdk/core.ts" with { type: "text" }
import runtimeModule from "./sdk/runtime.ts" with { type: "text" }
import webhookModule from "./sdk/webhook.ts" with { type: "text" }
import effectPackage from "effect/package.json" with { type: "json" }
import rootPackage from "../../../../package.json" with { type: "json" }
import libraryModule from "./sdk/index.ts" with { type: "text" }
import { checkFilesOf, filesOf, importNames, type JobSpec } from "./spec.ts"
import { loadCheck } from "./checks.ts"
import { checkCodeCap, checkFile } from "./hook-check.ts"
import { badGraph } from "./graph.ts"
import type { Contract, Graph } from "./sdk/core.ts"
import { builtMark, formerlyWritten, sdkFolder, sdkPackage, starterFile } from "./former-name.ts"

/** The library, what it is made on, and what starts it here: their source, imported as text. */
const sources = Object.entries({
  // What starts it comes first: it notes what the script uses, also as the script loads.
  "index.ts": `import "./runtime.ts"\n${libraryModule as unknown as string}`,
  "core.ts": coreModule,
  "runtime.ts": runtimeModule,
  "webhook.ts": webhookModule,
} as unknown as Record<string, string>)
/** What a job is built with: one Effect for every job, and what checks its types as it is saved. */
const tools = {
  effect: effectPackage.version,
  "@types/bun": Bun.version,
  typescript: rootPackage.devDependencies.typescript,
}

export interface Build {
  readonly ok: boolean
  readonly at: number
  /** What went wrong: the script's syntax, or bun install's own words. */
  readonly error?: string
  readonly lock?: string
  /** Each package as installed. */
  readonly resolved?: Readonly<Record<string, string>>
  /** A pipeline's: what its main.ts wires (graph.ts). */
  readonly graph?: Graph
  /** A script's or a service's: what it takes and gives. */
  readonly contract?: Contract
}

/** Bun, to run a script or install its packages: throne's own binary as bun when compiled. */
export function bun(): { command: ReadonlyArray<string>; env: Record<string, string> } {
  const compiled = process.argv[1]?.startsWith("/$bunfs") ?? false
  return compiled
    ? { command: [process.execPath], env: { BUN_BE_BUN: "1" } }
    : { command: [process.execPath], env: {} }
}

/** The script's syntax, checked without running it: an error's text, or undefined. */
export function syntaxError(code: string): string | undefined {
  try {
    // Read, and not turned to JavaScript: that would run a macro of it, here in throne's own process.
    new Bun.Transpiler({ loader: "ts" }).scanImports(code)
    return undefined
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

/**
 * The packages a revision installs: those it names, and any it imports without
 * naming, at their latest. A built-in (`fs`) is none, though npm has packages of
 * those names; a lock written when they were installed too still gets them, or
 * it would not match and the revision could not be built again.
 */
export function dependenciesOf(spec: JobSpec, lock?: string): Record<string, string> {
  const named = { ...spec.dependencies }
  for (const name of importNames(spec.code)) {
    if (isBuiltin(name) && !lock?.includes(`"${name}": "latest"`)) continue
    named[name] ??= "latest"
  }
  return named
}

/** Whether `dir` holds this build, ready to run. */
export const built = (dir: string, lock: string | undefined): boolean =>
  existsSync(join(dir, builtMark)) && readFileSync(join(dir, builtMark), "utf8") === (lock ?? "")

/** Makes `to` the folder that `from` is, as it was built. */
export function copyBuild(from: string, to: string): void {
  dropBuild(to)
  // Linked, not copied: a file in a revision's folder is only ever replaced whole.
  const done = Bun.spawnSync(["cp", "-al", from, to], { stderr: "ignore" })
  if (done.exitCode === 0) return
  dropBuild(to)
  cpSync(from, to, { recursive: true, verbatimSymlinks: true })
}

export const dropBuild = (dir: string): void => rmSync(dir, { recursive: true, force: true })

/**
 * Gives a folder built by another throne this one's SDK: the SDK and throne
 * speak to each other, so it is throne's version that counts, not the revision's.
 */
export function refreshSdk(dir: string): void {
  // One from before the library runs with the SDK it has.
  if (!existsSync(join(dir, sdkFolder))) return
  for (const [name, source] of sources)
    for (const file of [join(dir, sdkFolder, name), join(dir, "node_modules", sdkPackage, name)]) {
      if (existsSync(file) && readFileSync(file, "utf8") === source) continue
      // Renamed into place: another run of the revision may be reading it.
      const next = `${file}.${process.pid}`
      writeFileSync(next, source)
      renameSync(next, file)
    }
}

/**
 * What a main.ts says of itself: a pipeline's graph, or the contract of a script
 * or a service. It is only loaded, its run never begun, and gets no secret, no
 * token and nothing of throne's to call.
 */
async function readOf(
  dir: string,
  pipeline: boolean,
): Promise<{ graph: Graph } | { contract: Contract } | { error: string }> {
  const runner = bun()
  const file = join(dir, ".graph.json")
  const said = join(dir, ".said")
  const proc = Bun.spawn([...runner.command, starterFile], {
    cwd: dir,
    stdout: "ignore",
    // To a file: what it leaves running may keep a pipe open for ever.
    stderr: Bun.file(said),
    timeout: 20_000,
    env: {
      HOME: homedir(),
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      THRONE_GRAPH_FILE: file,
      ...runner.env,
    },
  })
  const code = await proc.exited
  const err = await Bun.file(said).text()
  const what = pipeline ? "its wiring" : "its contract"
  if (code !== 0) return { error: `${what}: ${err.trim().slice(-4000) || `exited ${code}`}` }
  const read = JSON.parse(readFileSync(file, "utf8")) as Graph & Contract
  if (!pipeline) return { contract: read }
  const graph: Graph = read
  const bad = badGraph(graph)
  return bad === undefined ? { graph } : { error: `its wiring: ${bad}` }
}

/** What its types say is wrong, file and line first; undefined when nothing is. */
async function mistyped(dir: string, timeoutMs: number): Promise<string | undefined> {
  // With Bun, as everything here: a host need have no node.
  const runner = bun()
  const tsc = join(dir, "node_modules", "typescript", "bin", "tsc")
  const proc = Bun.spawn([...runner.command, tsc, "--noEmit", "-p", "."], {
    cwd: dir,
    stdout: "pipe",
    stderr: "pipe",
    timeout: timeoutMs,
    env: {
      HOME: homedir(),
      PATH: `${dirname(process.execPath)}:${process.env.PATH ?? ""}`,
      ...runner.env,
    },
  })
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return code === 0 ? undefined : (out + err).trim().slice(0, 6000) || `tsc exited ${code}`
}

/** What its files import that is not there, by bundling them without running anything. */
async function unresolved(dir: string, timeoutMs: number): Promise<string | undefined> {
  const runner = bun()
  const into = join(dir, ".checked")
  const argv = [...runner.command, "build", "./main.ts", "--target=bun", `--outdir=${into}`]
  const proc = Bun.spawn(argv, {
    cwd: dir,
    stdout: "ignore",
    stderr: "pipe",
    timeout: timeoutMs,
    env: { HOME: homedir(), PATH: process.env.PATH ?? "/usr/bin:/bin", ...runner.env },
  })
  const [err, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited])
  rmSync(into, { recursive: true, force: true })
  return code === 0 ? undefined : err.trim().slice(-4000) || `bun build exited ${code}`
}

const checkProgram = ".webhook.json"
/** Its check of who calls, for checks.ts to run: its files as JavaScript; undefined where it has none. */
export const checkOf = (dir: string): string | undefined => {
  const file = join(dir, checkProgram)
  return existsSync(file) ? readFileSync(file, "utf8") : undefined
}
/**
 * Makes the check ready, and answers why it can't be. Nothing bundles it: each of its files is turned to
 * JavaScript by itself, with macros off, and what one imports is looked up among them and nowhere else
 * (check-worker.ts). So no way of naming a file or a module reaches this machine.
 */
async function makeCheck(
  dir: string,
  spec: JobSpec,
  timeoutMs: number,
): Promise<string | undefined> {
  const runner = bun()
  const files: Record<string, string> = {}
  for (const file of checkFilesOf(filesOf(spec))) {
    const proc = Bun.spawn(
      [...runner.command, "build", "--no-bundle", "--no-macros", "--target=browser", `./${file}`],
      {
        cwd: dir,
        stdout: "pipe",
        stderr: "pipe",
        timeout: timeoutMs,
        env: { HOME: homedir(), PATH: process.env.PATH ?? "/usr/bin:/bin", ...runner.env },
      },
    )
    const [out, err, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ])
    if (code !== 0) return `${file}: ${err.trim().slice(-4000) || `bun build exited ${code}`}`
    files[file] = out
  }
  const program = checkProgramOf(files)
  if (Buffer.byteLength(program) > checkCodeCap)
    return `${checkFile} comes to over ${checkCodeCap / 1024} KB with the files it imports: it is loaded for whoever calls, so keep it small`
  try {
    await loadCheck(program)
  } catch (error) {
    return `${checkFile}: ${error instanceof Error ? error.message : error}`
  }
  writeFileSync(join(dir, checkProgram), program)
  return undefined
}
/** The program as the check's thread takes it: beside its files, throne's own module for it. */
const checkProgramOf = (files: Readonly<Record<string, string>>): string =>
  JSON.stringify({ files, library: checkLibrary() })
let library: string | undefined
const checkLibrary = (): string =>
  (library ??= new Bun.Transpiler({ loader: "ts" }).transformSync(
    webhookModule as unknown as string,
  ))

/**
 * Makes `dir` the revision's folder. With `lock` (the revision was built
 * before) its packages are installed from it and nothing else.
 */
export const buildRevision = (...given: Parameters<typeof buildAlone>): Promise<Build> => {
  // A few at a time: each checks its types, and many at once would starve what runs.
  return limited(() => buildAlone(...given))
}
const most = 4
let going = 0
const queue: Array<() => void> = []
async function limited<T>(work: () => Promise<T>): Promise<T> {
  if (going >= most) await new Promise<void>((resolve) => queue.push(resolve))
  else going++
  try {
    return await work()
  } finally {
    const next = queue.shift()
    if (next) next()
    else going--
  }
}
async function buildAlone(
  dir: string,
  spec: JobSpec,
  lock?: string,
  timeoutMs = 180_000,
): Promise<Build> {
  const at = Date.now()
  const wrong = syntaxError(spec.code)
  if (wrong) return { ok: false, at, error: `main.ts: ${wrong}` }
  const former = formerlyWritten(filesOf(spec))
  if (former !== undefined) return { ok: false, at, error: former }
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(join(dir, sdkFolder), { recursive: true })
  for (const [path, text] of Object.entries(filesOf(spec))) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
  for (const [name, source] of sources) writeFileSync(join(dir, sdkFolder, name), source)
  writeFileSync(
    join(dir, sdkFolder, "package.json"),
    JSON.stringify({
      name: sdkPackage,
      private: true,
      type: "module",
      exports: { ".": "./index.ts", "./runtime": "./runtime.ts", "./webhook": "./webhook.ts" },
    }),
  )
  // One file for all three: throne only reads what main.ts says as it is saved, and runs it after.
  // The runtime is imported as the library imports it: one of its own would know nothing
  // of where the library's fibers are.
  // A service is not awaited: while a module waits, Bun only prints an error thrown
  // in a callback, and the service would go on with it, not end and be started again.
  writeFileSync(
    join(dir, starterFile),
    `import definition from "./main.ts"\nimport { __main } from "${sdkPackage}/runtime"\n${spec.service ? "void" : "await"} __main(definition, ${JSON.stringify(spec.pipeline ? "pipeline" : spec.service ? "service" : "script")})\n`,
  )
  const dependencies = dependenciesOf(spec, lock)
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify(
      {
        name: `${sdkPackage}-job`,
        private: true,
        type: "module",
        dependencies: { ...dependencies, ...tools, [sdkPackage]: `file:./${sdkFolder}` },
      },
      null,
      2,
    ),
  )
  writeFileSync(
    join(dir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "esnext",
        module: "preserve",
        moduleResolution: "bundler",
        strict: true,
        noEmit: true,
        allowImportingTsExtensions: true,
        skipLibCheck: true,
        types: ["bun"],
      },
    }),
  )
  if (lock !== undefined) writeFileSync(join(dir, "bun.lock"), lock)
  const runner = bun()
  const proc = Bun.spawn(
    // No package runs a script of its own as it installs.
    [
      ...runner.command,
      "install",
      "--ignore-scripts",
      ...(lock === undefined ? [] : ["--frozen-lockfile"]),
    ],
    {
      cwd: dir,
      stdout: "pipe",
      stderr: "pipe",
      env: {
        HOME: homedir(),
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        LANG: process.env.LANG ?? "C.UTF-8",
        ...runner.env,
      },
    },
  )
  const killer = setTimeout(() => proc.kill("SIGKILL"), timeoutMs)
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  clearTimeout(killer)
  if (code !== 0) {
    return {
      ok: false,
      at,
      error: `bun install: ${(err || out).trim().slice(-4000) || `exited ${code}`}`,
    }
  }
  if (lock === undefined) {
    const missing = await unresolved(dir, timeoutMs)
    if (missing !== undefined) return { ok: false, at, error: missing }
    const wrongly = await mistyped(dir, timeoutMs)
    if (wrongly !== undefined) return { ok: false, at, error: `its types: ${wrongly}` }
  }
  const written = existsSync(join(dir, "bun.lock"))
    ? readFileSync(join(dir, "bun.lock"), "utf8")
    : ""
  const resolved: Record<string, string> = {}
  for (const name of Object.keys(dependencies)) {
    try {
      const meta = JSON.parse(readFileSync(join(dir, "node_modules", name, "package.json"), "utf8"))
      resolved[name] = String(meta.version)
    } catch {}
  }
  if (checkFile in filesOf(spec)) {
    const why = await makeCheck(dir, spec, timeoutMs)
    if (why !== undefined) return { ok: false, at, error: why }
  }
  const wired = await readOf(dir, spec.pipeline === true)
  if ("error" in wired) return { ok: false, at, error: wired.error }
  writeFileSync(join(dir, builtMark), written)
  return { ok: true, at, lock: written, resolved, ...wired }
}
