// What `bun run dev --own-data` serves: a database of the checkout's own, in
// its sandbox's throwaway Postgres, with throne's tables and a few samples to
// try a change on. Run by scripts/dev.ts with that Postgres's URL and the
// folder for the sample pages; prints the database's URL. Kept from one run to
// the next while the sandbox runs, so what was tried is still there.
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { connectDb } from "../packages/chat/server/src/pg.ts"
import { DocStore } from "../packages/server/src/docs.ts"
import { keepLibraryPage } from "../packages/server/src/library.ts"
import { migrateAll } from "../packages/server/src/store.ts"

const [server, folder] = process.argv.slice(2)
if (!server || !folder) throw new Error("dev-data: give the Postgres URL and a folder")
const name = "throne_dev"

const admin = new Bun.SQL(server, { max: 1 })
const [there] = await admin`SELECT 1 FROM pg_database WHERE datname = ${name}`
if (!there) await admin.unsafe(`CREATE DATABASE ${name}`)
await admin.close()

const address = new URL(server)
address.pathname = `/${name}`
const db = await connectDb(address.href)
await migrateAll(db)
const { changes } = await db.run(
  "INSERT INTO kv(key,value) VALUES('dev_samples','1') ON CONFLICT DO NOTHING",
)
if (changes > 0) {
  const docs = new DocStore(db)
  for (const title of ["Launch proposal", "Meeting notes", "Trip plan"])
    await docs.create({
      title,
      by: "owner",
      text: `# ${title}\n\nA sample doc.\n\n- One\n- Two\n`,
    })
  mkdirSync(folder, { recursive: true })
  for (const [n, title] of ["Harbour report", "Tide map"].entries()) {
    const path = join(folder, `sample-${n + 1}.html`)
    writeFileSync(path, `<!doctype html><title>${title}</title><h1>${title}</h1><p>A sample page.`)
    await keepLibraryPage(
      db,
      "sample",
      `00000000000${n + 1}`,
      { path, title, openedAt: Date.now() - (n + 1) * 3_600_000 },
      "Sample agent",
    )
  }
}
console.log(address.href)
// The samples' DocStore keeps timers of its own.
process.exit(0)
