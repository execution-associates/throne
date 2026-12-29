import { afterEach, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { refusedOffLocal } from "../src/api-server-settings.ts"
import { botAccess } from "../src/bot-tools.ts"
import { runAction } from "../src/actions.ts"
import { DocStore } from "../src/docs.ts"
import { exportActions, exportDocs, exportDocsTool } from "../src/docs-export.ts"
import { memoryStore } from "../src/store.ts"

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const clean of cleanups.splice(0)) await clean()
})

async function filled() {
  const db = await memoryStore()
  const docs = new DocStore(db, { writer: true })
  cleanups.push(async () => {
    await docs.close()
    await db.close()
  })
  const doc = await docs.create({ title: "Notes", text: "# Notes\n\nFirst.", by: "owner" })
  await docs.update(doc.id, { text: "# Notes\n\nSecond.", revision: doc.revision, by: "owner" })
  return { db, doc }
}

const count = async (db: Awaited<ReturnType<typeof memoryStore>>, table: string) =>
  Number((await db.get<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`))?.n ?? -1)

test("the export holds every doc with its throne id, counts match the tables, nothing is changed", async () => {
  const { db, doc } = await filled()
  const dir = mkdtempSync(join(tmpdir(), "throne-export-"))
  const before = await db.all("SELECT * FROM docs")
  const manifest = await exportDocs(db, dir, () => Date.parse("2026-12-19T12:00:00Z"))

  expect(manifest.counts).toEqual({
    docs: await count(db, "docs"),
    docVersions: await count(db, "doc_snapshots"),
  })
  // The export only reads.
  expect(await db.all("SELECT * FROM docs")).toEqual(before)

  const index = JSON.parse(readFileSync(join(dir, "docs.json"), "utf8")) as Array<{
    throneId: string
    file: string
    history: Array<{ file: string }>
  }>
  const entry = index.find((one) => one.throneId === doc.id)!
  expect(readFileSync(join(dir, entry.file), "utf8")).toContain("Second.")
  expect(entry.history.length).toBe(manifest.counts.docVersions)

  // Each file's checksum is the file's own.
  const written = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as typeof manifest
  expect(written.counts).toEqual(manifest.counts)
  for (const [path, sum] of Object.entries(written.files)) {
    expect(
      createHash("sha256")
        .update(readFileSync(join(dir, path)))
        .digest("hex"),
    ).toBe(sum)
  }
})

test("the export action writes a new folder, answers counts, and is the local listener's alone", async () => {
  const { db } = await filled()
  const root = mkdtempSync(join(tmpdir(), "throne-exports-"))
  const [exporter] = exportActions({ db, root, now: () => Date.parse("2026-12-19T12:00:00Z") })
  const answered = (await runAction(exporter!, {})) as { dir: string; counts: { docs: number } }
  expect(answered.dir.startsWith(root)).toBe(true)
  expect(answered.counts.docs).toBe(1)
  expect(refusedOffLocal("access", exportDocsTool)).toBe(true)
  expect(refusedOffLocal("local", exportDocsTool)).toBe(false)
  expect(botAccess[exportDocsTool]).toBe("admin")
})
