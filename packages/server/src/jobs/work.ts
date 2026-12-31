// All revision filesystem operations belong to the same account as the code
// in them. In particular the server never follows links in a build cache.
import { agentLauncher, agentMachine } from "../agent-machine.ts"
import { buildRevision, built, checkOf, copyBuild, dropBuild, refreshSdk } from "./build.ts"
import { mkdirSync, rmSync, statSync } from "node:fs"

const operations = {
  session: async (folder: string, configDir: string | undefined, session: string | null) => {
    const { importClaudeSession } = await import("../omp-bots.ts")
    return importClaudeSession(folder, configDir ?? undefined, session)
  },
  hasSession: (path: string) => statSync(path, { throwIfNoEntry: false })?.isFile() === true,
  ports: async (pid: number) => (await import("./services.ts")).openPorts(pid),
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
  const proc = Bun.spawn([...agentLauncher.split(" "), "exec /usr/local/bin/throne job-work"], {
    cwd: "/",
    env: {},
    stdin: new Response(JSON.stringify({ key, args })),
    stdout: "pipe",
    stderr: "ignore",
  })
  const [code, text] = await Promise.all([proc.exited, new Response(proc.stdout).text()])
  if (code !== 0) throw new Error(`Could not ${key} as the work user`)
  return JSON.parse(text).result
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
