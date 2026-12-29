// Every doc, written out whole, so another program can take in what the
// Library holds. Nothing here changes or marks a row: the export only reads,
// and a second export is the same as the first (but for its time).
//
// The folder it writes:
//   manifest.json      when, throne's version, counts, each file's sha256
//   docs.json          each doc's throne id, title, who made it, when, and its files
//   docs/<id>.md       a doc's text as Markdown
//   docs/<id>.history/<n>.md   each saved version, oldest first
//
// Every doc carries its throne id, so whoever imports it can skip what it
// already holds and import only what is missing.
import type { Db } from "@throne/chat-server/pg"
import { createHash } from "node:crypto"
import { join } from "node:path"
import { action, type ThroneAction } from "./actions.ts"
import { mkdir, writeFile } from "./disk.ts"
import { throneVersion } from "./version.ts"

export interface ExportCounts {
  readonly docs: number
  readonly docVersions: number
}

export interface ExportManifest {
  readonly exportedAt: string
  readonly throne: string
  readonly counts: ExportCounts
  /** Each file's path in the folder and its sha256. */
  readonly files: Record<string, string>
}

const groupBy = <A>(rows: ReadonlyArray<A>, key: (row: A) => string): Map<string, Array<A>> => {
  const groups = new Map<string, Array<A>>()
  for (const row of rows) {
    const k = key(row)
    const group = groups.get(k)
    if (group) group.push(row)
    else groups.set(k, [row])
  }
  return groups
}

/** A doc id as a file name: throne's ids are already safe, but nothing outside the folder. */
const fileId = (id: string) => id.replace(/[^A-Za-z0-9._-]/g, "_")

/** Writes the export into `dir` (made if missing) and answers its manifest. */
export async function exportDocs(
  db: Db,
  dir: string,
  now: () => number = Date.now,
): Promise<ExportManifest> {
  await mkdir(join(dir, "docs"), { recursive: true })
  const files: Record<string, string> = {}
  const write = async (path: string, text: string) => {
    const full = join(dir, path)
    await mkdir(join(full, ".."), { recursive: true })
    await writeFile(full, text)
    files[path] = createHash("sha256").update(text).digest("hex")
  }
  const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`

  const docs = await db.all<{
    id: string
    title: string
    created_by: string
    agent: string | null
    created_at: string
    updated_at: string
    deleted: number
    archived: number
    text: string | null
  }>(
    "SELECT id, title, created_by, agent, created_at, updated_at, deleted, archived, text FROM docs ORDER BY created_at, id",
  )
  const snapshots = await db.all<{
    doc_id: string
    n: number
    text: string
    by: string
    at: string
    reason: string
  }>("SELECT doc_id, n, text, by, at, reason FROM doc_snapshots ORDER BY doc_id, n")
  const snapshotsOf = groupBy(snapshots, (one) => one.doc_id)
  const index: object[] = []
  for (const doc of docs) {
    const name = fileId(doc.id)
    await write(`docs/${name}.md`, doc.text ?? "")
    const history: object[] = []
    for (const one of snapshotsOf.get(doc.id) ?? []) {
      const path = `docs/${name}.history/${one.n}.md`
      await write(path, one.text)
      history.push({ n: one.n, file: path, by: one.by, at: one.at, reason: one.reason })
    }
    index.push({
      throneId: doc.id,
      title: doc.title,
      createdBy: doc.created_by,
      ...(doc.agent === null ? {} : { agent: doc.agent }),
      createdAt: doc.created_at,
      updatedAt: doc.updated_at,
      archived: doc.archived !== 0,
      deleted: doc.deleted !== 0,
      file: `docs/${name}.md`,
      history,
    })
  }
  await write("docs.json", json(index))

  const manifest: ExportManifest = {
    exportedAt: new Date(now()).toISOString(),
    throne: throneVersion,
    counts: {
      docs: docs.length,
      docVersions: snapshots.length,
    },
    files,
  }
  // The manifest names every other file, so it is written last and names none of its own.
  await writeFile(join(dir, "manifest.json"), json(manifest))
  return manifest
}

export const exportDocsTool = "export_docs"

/**
 * `export_docs`: writes the export to a new folder under `root`
 * (`<state>/exports`) and answers where, with its counts. The local listener's
 * only (api-server-settings.ts): the folder is on this machine, and the export
 * holds every doc.
 */
export function exportActions(deps: {
  readonly db: Db
  readonly root: string
  readonly now?: () => number
}): ReadonlyArray<ThroneAction> {
  const now = deps.now ?? Date.now
  return [
    action({
      name: exportDocsTool,
      description:
        "Export every doc in the Library as Markdown with its throne id and its saved versions, for another program to import. Writes a new folder on this machine and answers its path (dir) and counts; manifest.json there lists each file with its sha256. Reads only: nothing in throne is changed or marked. Only on this machine's local listener.",
      method: "POST",
      path: "export/docs",
      run: async () => {
        const stamp = new Date(now()).toISOString().replace(/[:.]/g, "-")
        const dir = join(deps.root, `docs-${stamp}`)
        const manifest = await exportDocs(deps.db, dir, now)
        return {
          dir,
          exportedAt: manifest.exportedAt,
          counts: manifest.counts,
          files: Object.keys(manifest.files).length + 1,
        }
      },
    }),
  ]
}
