// A job's own check of who calls its webhook, in its isolate (host.ts, `check`): with no network, no
// words of its own to say anywhere, and what throne gives it of cryptography (sdk/webhook.ts).
import "./alone.ts"
import { WorkerEntrypoint } from "cloudflare:workers"
import { createHmac } from "node:crypto"
import { __judge } from "../../../server/src/jobs/sdk/webhook.ts"
import type { CheckCall } from "../../../server/src/jobs/hook-check.ts"

Object.assign(globalThis, {
  caches: undefined,
  __throneHmac: (
    algorithm: string,
    encoding: "hex" | "base64",
    secret: string | Uint8Array,
    ...message: Array<string | Uint8Array>
  ) => {
    if (!["sha1", "sha256", "sha512"].includes(algorithm) || !["hex", "base64"].includes(encoding))
      throw new Error("signed knows sha256, sha1 and sha512, in hex or base64")
    // A text comes as JSON (sdk/webhook.ts, `handed`).
    const bytes = (one: string | Uint8Array) =>
      typeof one === "string" ? new TextEncoder().encode(JSON.parse(one) as string) : one
    const hmac = createHmac(algorithm, bytes(secret))
    for (const one of message) hmac.update(bytes(one))
    return hmac.digest(encoding)
  },
})
for (const name of ["log", "info", "debug", "warn", "error", "trace", "dir", "table"] as const)
  console[name] = () => {}

export const checkWorker = (check: unknown) =>
  class extends WorkerEntrypoint {
    check({ request, bytes, secrets }: Omit<CheckCall, "code">): string {
      const body = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)
      return __judge(check, { ...request, body, bytes }, secrets)
    }
  }
