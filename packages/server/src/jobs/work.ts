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
    const proc = Bun.spawn([...agentLauncher.split(" "), "exec /usr/local/bin/throne job-work"], {
      cwd: "/",
      env: {},
      stdin: new Response(JSON.stringify({ key, args })),
      stdout: "pipe",
      stderr: "ignore",
      ...(key === "checkOf" ? { timeout: 10_000 } : {}),
    })
    try {
      const [code, text] = await Promise.all([
        proc.exited,
        workerText(proc.stdout, key === "buildRevision" ? 8 * MiB : MiB),
      ])
      if (code !== 0) throw new Error(`Could not ${key} as the work user`)
      const { result } = JSON.parse(text)
      if (key === "buildRevision")
        return workerBuild(
          result,
          (args[1] as Parameters<typeof buildRevision>[1]).pipeline === true,
        )
      if (key === "checkOf" && result !== undefined) return workerCheck(result)
      return result
    } catch (error) {
      proc.kill()
      await proc.exited
      throw error
    }
  }
  return key === "buildRevision" ? buildRevision.inTurn(run) : run()
}

const MiB = 1024 * 1024
/** Bound the pipe before parsing anything the work account sends. */
export async function workerText(stream: ReadableStream<Uint8Array>, limit: number) {
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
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
  await Bun.write(Bun.stdout, JSON.stringify({ result }))
}
