import type { Fields } from "./protocol.ts"
export type SandboxResult = (
  | { status: "completed"; result: unknown }
  | { status: "error"; error: string }
) & { logs: string[] }
export type FromWorker =
  | { type: "done"; result: SandboxResult }
  | { type: "calls"; calls: { id: number; name: string; args: Fields }[]; logs: string[] }
export const limit = 1024 * 1024
export function bounded(json: string) {
  if (Buffer.byteLength(json) > limit) throw new Error("Sandbox message exceeds 1 MiB")
  return json
}
export interface Definition {
  name: string
  server: string
  originalName: string
  description: string
  inputSchema: unknown
}
/** What an upstream tool said when it failed, which the code may read. */
export class ToolError extends Error {}
/** Tool calls one execution may make. */
export const callsMost = 32
/** Executions at once, of everyone's. */
export const atOnce = 4
