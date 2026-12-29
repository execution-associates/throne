// What `bun run dev --own-data` serves: a database of the checkout's own, in
// its sandbox's throwaway Postgres, with throne's tables and a few samples to
// try a change on. Run by scripts/dev.ts with that Postgres's URL and the
// folder for the sample pages; prints the database's URL and when it was made
// (ms). It is kept from one run to the next, so what was tried is still there,
// and made again when the tables' steps changed (a step not yet released can
// be edited or renumbered, which a kept database would miss) or when making it
// was cut short.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { connectDb } from "../packages/chat/server/src/pg.ts"
import { DocStore } from "../packages/server/src/docs.ts"
import { keepLibraryPage } from "../packages/server/src/library.ts"
import { migrateAll } from "../packages/server/src/store.ts"

const [server, folder] = process.argv.slice(2)
if (!server || !folder) throw new Error("dev-data: give the Postgres URL and a folder")
const name = "throne_dev"

const steps = Bun.hash(
  ["../packages/server/src/schema.ts", "../packages/chat/server/src/db.ts"]
    .map((file) => readFileSync(join(import.meta.dir, file), "utf8"))
    .join(""),
).toString(16)

const address = new URL(server)
address.pathname = `/${name}`
const admin = new Bun.SQL(server, { max: 1 })

/** When the kept database was made, or undefined when there is none these steps made whole. */
const kept = async (): Promise<string | undefined> => {
  const [there] = await admin`SELECT 1 FROM pg_database WHERE datname = ${name}`
  if (!there) return undefined
  const sql = new Bun.SQL(address.href, { max: 1 })
  try {
    const [row] = await sql`SELECT value FROM kv WHERE key = 'dev_made'`
    const [of, at] = String(row?.value ?? "").split(" ")
    return of === steps ? at : undefined
  } catch (error) {
    // No tables yet: its making was cut short. Anything else is no reason to drop it.
    if ((error as { errno?: string }).errno === "42P01") return undefined
    throw error
  } finally {
    await sql.close()
  }
}

let since = await kept()
if (since === undefined) {
  await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
  await admin.unsafe(`CREATE DATABASE ${name}`)
  const db = await connectDb(address.href)
  await migrateAll(db)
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
  // Last: without it the next run makes the database again.
  since = String(Date.now())
  await db.run("INSERT INTO kv(key,value) VALUES('dev_made',?)", `${steps} ${since}`)
}
console.log(address.href, since)
// The samples' DocStore keeps timers of its own.
process.exit(0)
