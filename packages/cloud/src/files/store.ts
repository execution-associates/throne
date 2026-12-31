// A cloud machine's files: the pages an agent or a client writes, what a person attaches, a pasted
// screenshot, an export. They are rows of the machine's own database, in pieces.
//
// Why there and not in R2: a bucket is one for every machine, so whose file is whose would be a rule
// of ours, checked at each read, and the contents would have to be sealed for it to hold. Here
// another machine's files cannot be named at all, as nothing else of its database can. A write is
// in one transaction with what points at it, and the files go when the machine does. R2 costs less
// by the gigabyte, but bills every read and write apart, and at the size a machine may keep
// (`most`) the difference is a few cents a month. Should a machine be let keep gigabytes, R2 under
// the machine's id, sealed with its key, is the way, behind this same class.
import type { Db } from "@throne/chat-server/pg"

/** The schema of it, as sqlite.ts makes a database. */
export const fileTables = [
  `CREATE TABLE cloud_files (
  "path" TEXT PRIMARY KEY,
  "id" TEXT NOT NULL,
  "size" INTEGER NOT NULL,
  "modified" INTEGER NOT NULL
)`,
  `CREATE TABLE cloud_file_parts (
  "file" TEXT NOT NULL,
  "n" INTEGER NOT NULL,
  "bytes" BLOB NOT NULL,
  PRIMARY KEY ("file","n")
)`,
]

/** A row is two megabytes at most there. */
export const partSize = 1 << 20
export const limits = {
  /** All of a machine's files together. */
  most: 256 * (1 << 20),
  file: 64 * (1 << 20),
  /** Small ones are not free either: each is two rows. */
  count: 10_000,
} as const
/** The folder all of them are in, which is also what `~` and a relative path are from. */
export const home = "/files"

// Outside /files, so a person cannot name, move or overwrite a partial upload.
const staging = "/keeping"

export class NoRoom extends Error {}
const failure = (code: string, path: string) =>
  Object.assign(new Error(`${code}: ${path}`), { code })

export interface FileRow {
  readonly path: string
  readonly id: string
  readonly size: number
  readonly modified: number
}

/** A name in it, already written out plainly (`normalize`): no `..`, no link, nothing to resolve. */
const good = (path: string) =>
  path.startsWith(`${home}/`) &&
  path.length <= 1024 &&
  !/[\0\\]/.test(path) &&
  path
    .split("/")
    .slice(1)
    .every((part) => part !== "" && part !== "." && part !== "..")
// All that begins with `dir/`: "0" is what comes after "/".
const below = (dir: string): [string, string] => [`${dir}/`, `${dir}0`]

export class FileStore {
  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  file(path: string): Promise<FileRow | undefined> {
    return path.startsWith(`${home}/`) ? this.row(path) : Promise.resolve(undefined)
  }
  private row(path: string): Promise<FileRow | undefined> {
    return this.db.get<FileRow>("SELECT * FROM cloud_files WHERE path=?", path)
  }
  /** Whether it is a folder: one that holds something. The first is always there. */
  async folder(path: string): Promise<boolean> {
    if (path === home) return true
    if (!path.startsWith(`${home}/`)) return false
    return !!(await this.db.get(
      "SELECT 1 AS n FROM cloud_files WHERE path>? AND path<? LIMIT 1",
      ...below(path),
    ))
  }
  under(dir: string): Promise<FileRow[]> {
    if (dir !== home && !dir.startsWith(`${home}/`)) return Promise.resolve([])
    return this.db.all<FileRow>(
      "SELECT * FROM cloud_files WHERE path>? AND path<? ORDER BY path",
      ...below(dir),
    )
  }
  async used(): Promise<{ bytes: number; files: number }> {
    return (await this.db.get<{ bytes: number; files: number }>(
      "SELECT COALESCE(sum(size),0) AS bytes, count(*) AS files FROM cloud_files",
    ))!
  }

  /** One piece of a file, or an error when it was replaced since `row` was read. */
  async part(row: FileRow, n: number): Promise<Uint8Array> {
    const found = await this.db.get<{ bytes: Uint8Array }>(
      "SELECT bytes FROM cloud_file_parts WHERE file=? AND n=?",
      row.id,
      n,
    )
    if (!found) throw failure("ESTALE", row.path)
    return found.bytes
  }
  /** Its bytes from `start` to `end` inclusive. */
  async read(row: FileRow, start = 0, end = row.size - 1): Promise<Uint8Array> {
    const out = new Uint8Array(Math.max(0, Math.min(end, row.size - 1) - start + 1))
    for (let at = start; at < start + out.length;) {
      const n = Math.floor(at / partSize)
      const piece = (await this.part(row, n)).subarray(at - n * partSize)
      out.set(piece.subarray(0, start + out.length - at), at - start)
      at = (n + 1) * partSize
    }
    return out
  }

  /** Whether `more` bytes, and a file more, have room. In the transaction that writes them. */
  private async room(path: string, size: number, more: number, another: boolean): Promise<void> {
    if (size > limits.file)
      throw new NoRoom(`a file here is at most ${limits.file >> 20} MB: ${path}`)
    const used = await this.used()
    if (used.bytes + more > limits.most)
      throw new NoRoom(`this machine keeps at most ${limits.most >> 20} MB of files; delete some`)
    if (another && used.files >= limits.count)
      throw new NoRoom(`this machine keeps at most ${limits.count} files; delete some`)
  }
  private async clear(path: string): Promise<void> {
    if (!good(path)) throw failure("EINVAL", path)
    if (await this.folder(path)) throw failure("EISDIR", path)
    for (let at = path.lastIndexOf("/"); at > home.length; at = path.lastIndexOf("/", at - 1))
      if (await this.file(path.slice(0, at))) throw failure("ENOTDIR", path)
  }
  /** Later than it was, or a page would not be seen to have changed. */
  private stamp(had: FileRow | undefined): number {
    return Math.max(this.now(), (had?.modified ?? 0) + 1)
  }

  /** An empty file to fill with patch() and publish with replace(). */
  async stage(): Promise<string> {
    const id = crypto.randomUUID()
    const path = `${staging}/${id}`
    await this.db.tx(async () => {
      await this.room(path, 0, 0, true)
      await this.db.run(
        "INSERT INTO cloud_files(path,id,size,modified) VALUES(?,?,0,?)",
        path,
        id,
        this.now(),
      )
    })
    return path
  }
  async discardStaged(): Promise<void> {
    await this.remove(staging)
  }

  /** Writes a file whole, in the place of one that is there unless it is to be a new one. */
  write(path: string, bytes: Uint8Array, asNew = false): Promise<void> {
    return this.db.tx(async () => {
      await this.clear(path)
      const had = await this.file(path)
      if (had && asNew) throw failure("EEXIST", path)
      await this.room(path, bytes.length, bytes.length - (had?.size ?? 0), !had)
      if (had) await this.db.run("DELETE FROM cloud_file_parts WHERE file=?", had.id)
      const id = crypto.randomUUID()
      for (let n = 0; n * partSize < bytes.length; n++)
        await this.db.run(
          "INSERT INTO cloud_file_parts(file,n,bytes) VALUES(?,?,?)",
          id,
          n,
          bytes.slice(n * partSize, (n + 1) * partSize),
        )
      await this.db.run(
        "INSERT INTO cloud_files(path,id,size,modified) VALUES(?,?,?,?) ON CONFLICT(path) DO UPDATE SET id=excluded.id,size=excluded.size,modified=excluded.modified",
        path,
        id,
        bytes.length,
        this.stamp(had),
      )
    })
  }
  /** Puts bytes at a place of a file that is there, up to one piece, for one that comes in parts. */
  patch(path: string, at: number, bytes: Uint8Array): Promise<void> {
    return this.db.tx(async () => {
      const had = await this.row(path)
      if (!had) throw failure("ENOENT", path)
      const n = Math.floor(at / partSize)
      const from = at - n * partSize
      if (at > had.size || from + bytes.length > partSize) throw failure("EINVAL", path)
      const size = Math.max(had.size, at + bytes.length)
      await this.room(path, size, size - had.size, false)
      const old = had.size > n * partSize ? await this.part(had, n) : new Uint8Array()
      const piece = new Uint8Array(Math.max(old.length, from + bytes.length))
      piece.set(old)
      piece.set(bytes, from)
      await this.db.run(
        "INSERT INTO cloud_file_parts(file,n,bytes) VALUES(?,?,?) ON CONFLICT(file,n) DO UPDATE SET bytes=excluded.bytes",
        had.id,
        n,
        piece,
      )
      await this.db.run(
        "UPDATE cloud_files SET size=?,modified=? WHERE path=?",
        size,
        this.stamp(had),
        path,
      )
    })
  }
  /** Gives a file another name, which nothing has. */
  rename(from: string, to: string): Promise<void> {
    return this.db.tx(async () => {
      await this.clear(to)
      if (await this.file(to)) throw failure("EEXIST", to)
      const { changes } = await this.db.run("UPDATE cloud_files SET path=? WHERE path=?", to, from)
      if (changes === 0) throw failure("ENOENT", from)
    })
  }
  /** Gives a file the name of another, whose place it takes when there is one. */
  replace(from: string, to: string): Promise<void> {
    return this.db.tx(async () => {
      await this.clear(to)
      const had = await this.file(to)
      if (had) {
        await this.db.run("DELETE FROM cloud_file_parts WHERE file=?", had.id)
        await this.db.run("DELETE FROM cloud_files WHERE path=?", to)
      }
      const { changes } = await this.db.run(
        "UPDATE cloud_files SET path=?,modified=? WHERE path=?",
        to,
        this.stamp(had),
        from,
      )
      if (changes === 0) throw failure("ENOENT", from)
    })
  }
  /** Gives a folder another name, with all that is in it. */
  async move(from: string, to: string): Promise<void> {
    await this.db.tx(async () => {
      if (!good(to) || (await this.folder(to)) || (await this.file(to))) throw failure("EEXIST", to)
      await this.db.run(
        "UPDATE cloud_files SET path=? || substr(path,?) WHERE path>? AND path<?",
        to,
        from.length + 1,
        ...below(from),
      )
    })
  }
  /** Deletes a file, or a folder with all that is in it; answers how many files went. */
  remove(path: string): Promise<number> {
    return this.db.tx(async () => {
      const which = "path=? OR (path>? AND path<?)"
      await this.db.run(
        `DELETE FROM cloud_file_parts WHERE file IN (SELECT id FROM cloud_files WHERE ${which})`,
        path,
        ...below(path),
      )
      return (await this.db.run(`DELETE FROM cloud_files WHERE ${which}`, path, ...below(path)))
        .changes
    })
  }
}
