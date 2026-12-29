import { checkSchemas, type SchemaCheck } from "./schema-check.ts"

globalThis.addEventListener("message", ({ data }: MessageEvent<SchemaCheck>) => {
  try {
    postMessage(checkSchemas(data))
  } catch {
    // Never return peer-supplied schema fragments, arguments, or compiler errors.
    postMessage(false)
  }
})
postMessage("ready")
