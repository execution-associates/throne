// The cloud machines' Worker for a deployment to upload as it is: `bun run build:cloud` puts it in
// .dev/cloud. worker.js is its module and has the two texts beside it as modules of their own;
// settings.json says how it is to run. What else it needs is in src/guard.ts, `Env`: a namespace of
// Durable Objects of the class Guard, on SQLite, a Worker Loader, and SEALING_KEY. It answers nobody
// but whoever has a binding to its entrypoint `Door`, so it is given no address.
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { build, settings } from "./build.ts"
import { jobKit } from "./job-kit.ts"

const src = join(import.meta.dir, "../src")
const out = join(import.meta.dir, "../../../.dev/cloud")
const [worker, throne, kit] = await Promise.all([
  build({ entry: join(src, "worker.ts"), mode: "production" }),
  build({ entry: join(src, "machine.ts"), mode: "production" }),
  jobKit(),
])
rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })
for (const [name, text] of Object.entries({
  "worker.js": worker,
  "throne.txt": throne,
  "job-kit.txt": kit,
  "settings.json": `${JSON.stringify(settings, null, 2)}\n`,
}))
  writeFileSync(join(out, name), text)
console.log(out)
