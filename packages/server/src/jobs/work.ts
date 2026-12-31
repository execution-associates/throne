// All revision filesystem operations belong to the same account as the code
// in them. In particular the server never follows links in a build cache.
import { agentLauncher, agentMachine } from "../agent-machine.ts"
import { Schema as S } from "effect"
import { DecisionInput } from "../decisions/actions.ts"
import { badGraph } from "./graph.ts"
import { checkCodeCap, checkFile } from "./hook-check.ts"
import {
  type Build,
  buildRevision,
  built,
  checkOf,
  copyBuild,
  dropBuild,
  refreshSdk,
} from "./build.ts"
import { join } from "node:path"
import { mkdirSync, rmSync, statSync } from "node:fs"

const operations = {
  session: async (folder: string, configDir: string | undefined, session: string | null) => {
    const { importClaudeSession } = await import("../omp-bots.ts")
    return importClaudeSession(folder, configDir ?? undefined, session)
  },
  hasSession: (path: string) => statSync(path, { throwIfNoEntry: false })?.isFile() === true,
  ports: async (pid: number) => (await import("./services.ts")).openPorts(pid, true),
  omp: async (model: string) => {
    const { prepareOmpExtension } = await import("../omp-live.ts")
    const { prepareOmpBotOverlay } = await import("../omp-bots.ts")
    return {
      extension: await prepareOmpExtension(),
      overlay: await prepareOmpBotOverlay(undefined, model),
    }
  },
  buildRevision: (dir: string, spec: Parameters<typeof buildRevision>[1], lock?: string) =>
    buildRevision(dir, spec, lock ?? undefined),
  built: (dir: string, lock: string | undefined) => built(dir, lock ?? undefined),
  checkOf,
  copyBuild,
  dropBuild,
  refreshSdk,
  makeData: (dir: string) => {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
  },
  dropData: (dir: string) => rmSync(dir, { recursive: true, force: true }),
}
export async function jobWork<K extends keyof typeof operations>(
  key: K,
  ...args: Parameters<(typeof operations)[K]>
): Promise<Awaited<ReturnType<(typeof operations)[K]>>> {
  if (!agentMachine) return Reflect.apply(operations[key], undefined, args)
  const run = async () => {
    // The shell says its process id, which the worker keeps, so that one that
    // does not answer can be ended from its own account.
    const launch = "echo $$; exec /usr/local/bin/throne job-work"
    const proc = Bun.spawn([...agentLauncher.split(" "), launch], {
      cwd: "/",
      env: {},
      stdin: new Response(JSON.stringify({ key, args })),
      stdout: "pipe",
      stderr: "ignore",
    })
    // A build has four steps of up to three minutes each (build.ts).
    const ms =
      key === "buildRevision" ? 780_000 : key === "checkOf" || key === "ports" ? 10_000 : 30_000
    const decode = async (code: number, said: string) => {
      const text = said.slice(said.indexOf("\n") + 1)
      if (code !== 0) throw new Error(`Could not ${key} as the work user`)
      const { result } = JSON.parse(text)
      if (key === "buildRevision")
        return workerBuild(
          result,
          (args[1] as Parameters<typeof buildRevision>[1]).pipeline === true,
        )
      if (key === "checkOf") return result === null ? undefined : workerCheck(result)
      if (
        key === "ports" &&
        (!Array.isArray(result) ||
          !result.every((port) => Number.isInteger(port) && port > 0 && port <= 65535))
      )
        throw new Error("Invalid service ports from the work user")
      return result
    }
    const limit = key === "buildRevision" ? 8 * MiB : MiB
    return waitForWorker(proc, ms, limit, decode, endWorker)
  }
  return key === "buildRevision" ? buildRevision.inTurn(run) : run()
}

// A stopped worker takes no signal through sudo, but SIGKILL from its own
// account ends it. What it said is untrusted: only a process id is read, and
// whatever that names is signalled as `agents`.
export const workerPid = (said: string) => /^([1-9][0-9]{0,9})\n/.exec(said)?.[1]
function endWorker(said: string) {
  const pid = workerPid(said)
  if (!pid || pid === "1") return
  Bun.spawn([...agentLauncher.split(" "), `kill -KILL ${pid}`], {
    cwd: "/",
    env: {},
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
    timeout: 10_000,
  }).unref()
}

// The launcher may be unable to signal its child, or a descendant may keep
// stdout open after it exits. Neither cleanup nor EOF can hold a build turn.
export async function waitForWorker<T>(
  proc: Pick<Bun.Subprocess<"ignore", "pipe", "ignore">, "stdout" | "exited" | "kill">,
  ms: number,
  limit: number,
  decode: (code: number, text: string) => Promise<T>,
  /** Called at the deadline with what it had said by then. */
  late: (said: string) => void = () => {},
): Promise<T> {
  const reader = proc.stdout.getReader()
  const chunks: Uint8Array[] = []
  let timer: ReturnType<typeof setTimeout> | undefined
  let expired = false
  try {
    return await Promise.race([
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          expired = true
          late(Buffer.concat(chunks).toString("utf8"))
          reject(new Error("Job worker timed out"))
        }, ms)
      }),
      Promise.all([proc.exited, readWorker(reader, limit, chunks)]).then(([code, text]) => {
        // Cancelling the pipe can resolve a pending read with partial output.
        if (expired) throw new Error("Job worker timed out")
        return decode(code, text)
      }),
    ])
  } catch (error) {
    // sudo passes SIGTERM on to the worker; SIGKILL, later, only ends sudo.
    const kill = (signal: "SIGTERM" | "SIGKILL") => {
      try {
        proc.kill(signal)
      } catch {
        /* The launcher may already be gone. */
      }
    }
    kill("SIGTERM")
    setTimeout(() => kill("SIGKILL"), 2000).unref()
    void reader.cancel().catch(() => {})
    throw error
  } finally {
    clearTimeout(timer)
  }
}

const MiB = 1024 * 1024
/** Bound the pipe before parsing anything the work account sends. */
export async function workerText(stream: ReadableStream<Uint8Array>, limit: number) {
  return readWorker(stream.getReader(), limit)
}
async function readWorker(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  limit: number,
  chunks: Uint8Array[] = [],
) {
  let bytes = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) return Buffer.concat(chunks, bytes).toString("utf8")
    bytes += value.byteLength
    if (bytes > limit) {
      void reader.cancel().catch(() => {})
      throw new Error("Job worker output is too large")
    }
    chunks.push(value)
  }
}

const optional = S.optionalKey
const strings = S.Record(S.String, S.String)
const contract = S.Struct({
  input: optional(S.Unknown),
  output: optional(S.Unknown),
  emits: optional(S.Unknown),
})
const part = { id: S.String, name: S.String }
const seconds = (minimum: number) => S.Int.check(S.isGreaterThanOrEqualTo(minimum))
const graph = S.Struct({
  contracts: optional(S.Record(S.String, contract)),
  own: optional(contract),
  nodes: S.Array(
    S.Union([
      S.Struct({
        ...part,
        kind: S.Literals(["service", "script", "pipeline"]),
        at_once: optional(S.Int),
        title: optional(S.String),
      }),
      S.Struct({
        ...part,
        kind: S.Literal("schedule"),
        config: S.Union([
          S.Struct({ every_seconds: seconds(10) }),
          S.Struct({ cron: S.String, time_zone: S.String }),
        ]),
      }),
      S.Struct({ ...part, kind: S.Literal("event"), match: strings }),
      S.Struct({
        ...part,
        kind: S.Literal("decide"),
        rules: S.Struct({
          ...DecisionInput.fields,
          model: optional(S.String),
          questions: optional(DecisionInput.fields.questions),
          context: optional(S.Union([S.String, S.Struct({ script: S.String })])),
        }),
      }),
      S.Struct({
        ...part,
        kind: S.Literals([
          "started",
          "webhook",
          "merge",
          "duet",
          "bot",
          "project",
          "input",
          "output",
        ]),
      }),
    ]),
  ),
  edges: S.Array(
    S.Struct({
      from: S.String,
      to: S.String,
      on: optional(DecisionInput.fields.otherwise),
      where: DecisionInput.fields.rules.value.fields.item,
      gather: optional(
        S.Struct({ by: S.String, quiet_seconds: seconds(1), most_seconds: seconds(1) }),
      ),
      digest: optional(S.Struct({ times: S.Array(S.String), zone: S.String })),
      instructions: optional(S.String),
      expect: optional(
        S.Struct({ within_seconds: optional(seconds(10)), every_seconds: optional(seconds(60)) }),
      ),
    }),
  ),
})
const success = { ok: S.Literal(true), at: S.Int, lock: S.String, resolved: strings }
const decodePipeline = S.decodeUnknownSync(S.Struct({ ...success, graph }))
const decodeScript = S.decodeUnknownSync(S.Struct({ ...success, contract }))
const decodeFailure = S.decodeUnknownSync(
  S.Struct({ ok: S.Literal(false), at: S.Int, error: S.String }),
)
const strict = { onExcessProperty: "error" } as const

/** Only a validated build can be saved with the revision. */
export function workerBuild(value: unknown, pipeline: boolean): Build {
  try {
    if (typeof value === "object" && value && "ok" in value && value.ok === false)
      return decodeFailure(value, strict)
    if (!value || typeof value !== "object") throw new Error()
    const body = "graph" in value ? value.graph : "contract" in value ? value.contract : null
    if (!body || Buffer.byteLength(JSON.stringify(body)) > MiB) throw new Error()
    const built = pipeline ? decodePipeline(value, strict) : decodeScript(value, strict)
    if ("graph" in built) {
      const { nodes, edges } = built.graph
      const ids = new Set(nodes.map((node) => node.id))
      if (
        ids.size !== nodes.length ||
        ids.has("") ||
        edges.some((edge) => !ids.has(edge.from) || !ids.has(edge.to)) ||
        badGraph(built.graph)
      )
        throw new Error()
    }
    return built
  } catch {
    return { ok: false, at: Date.now(), error: "Invalid job build from the work user" }
  }
}

const decodeCheck = S.decodeUnknownSync(S.Struct({ files: strings }))
export async function workerCheck(code: unknown): Promise<string> {
  if (typeof code !== "string" || Buffer.byteLength(code) > checkCodeCap)
    throw new Error("Invalid webhook code from the work user")
  const { files } = decodeCheck(JSON.parse(code), strict)
  if (!Object.hasOwn(files, checkFile)) throw new Error("Missing webhook.ts")
  const { loadCheck } = await import("./checks.ts")
  await loadCheck(code)
  return code
}

export async function runJobWork() {
  const { key, args } = (await Bun.stdin.json()) as {
    key: keyof typeof operations
    args: unknown[]
  }
  if (!Object.hasOwn(operations, key)) throw new Error("Unknown job operation")
  const result = await Reflect.apply(operations[key], undefined, args)
  // existsSync also returns false on permission errors. Only a confirmed
  // missing check may be remembered for the life of the revision.
  if (key === "checkOf" && result === undefined) {
    if (statSync(join(args[0] as string, ".webhook.json"), { throwIfNoEntry: false }))
      throw new Error("Could not read webhook.ts")
    await Bun.write(Bun.stdout, JSON.stringify({ result: null }))
    return
  }
  await Bun.write(Bun.stdout, JSON.stringify({ result }))
}
