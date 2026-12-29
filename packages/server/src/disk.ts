// The disk of the machine throne runs on, as its files, pages, pasted files and exports use it: all
// that those modules ask of node's file system and Bun's. A throne that has no disk puts a module
// with the same exports in this one's place.
import { lstat, open, opendir, readlink, realpath, stat } from "node:fs/promises"
import { join } from "node:path"

export { homedir } from "node:os"
export { link, mkdir, open, readdir, rm, stat, unlink, writeFile } from "node:fs/promises"

/** One window of a file: its whole size, and the bytes from `start` to `end` inclusive. */
export interface FileBytes {
  /** The physical site folder when the caller requested containment. */
  readonly root?: string
  /** With `root`, the physical file, every link followed. */
  readonly resolved?: string
  readonly size: number
  readonly mtime: number
  read(start: number, end: number): Promise<Uint8Array>
}

/** Whether a physical path is below a physical folder. */
export const inside = (root: string, file: string) =>
  file.startsWith(root === "/" ? root : `${root}/`)

/** What is at a path, or undefined when that cannot be told. */
export async function kindHere(path: string): Promise<"dir" | "file" | "none" | undefined> {
  try {
    return (await stat(path)).isDirectory() ? "dir" : "file"
  } catch (error) {
    const code = (error as { code?: string }).code
    return code === "ENOENT" || code === "ENOTDIR" ? "none" : undefined
  }
}

/** A file's bytes; with `folder`, only of one that is physically in it. */
export async function openHere(path: string, folder?: string): Promise<FileBytes | undefined> {
  const root = folder ? await realpath(folder) : undefined
  const resolved = root ? await realpath(path) : path
  if (root && !inside(root, resolved)) return undefined
  const file = Bun.file(resolved)
  const stat = await file.stat().catch(() => undefined)
  if (!stat || !stat.isFile()) return undefined
  return {
    ...(root ? { root, resolved } : {}),
    size: stat.size,
    mtime: stat.mtimeMs,
    read: async (start, end) => {
      if (!root) return new Uint8Array(await file.slice(start, end + 1).arrayBuffer())
      // Pin the file and check the descriptor before reading, even if a
      // folder was replaced between the version check and the read.
      const handle = await open(resolved, "r")
      try {
        const pinned = await handle.stat()
        const actual =
          process.platform === "linux"
            ? await readlink(`/proc/self/fd/${handle.fd}`)
            : await realpath(resolved)
        if (
          !pinned.isFile() ||
          actual !== resolved ||
          pinned.dev !== stat.dev ||
          pinned.ino !== stat.ino
        )
          throw new Error("site file changed during read")
        return new Uint8Array(
          await Bun.file(handle.fd)
            .slice(start, end + 1)
            .arrayBuffer(),
        )
      } finally {
        await handle.close()
      }
    },
  }
}

/** A file as a response's body, whole or its bytes from `start` to `end` inclusive. */
export const bodyHere = (path: string, start?: number, end?: number): BodyInit =>
  start === undefined || end === undefined ? Bun.file(path) : Bun.file(path).slice(start, end + 1)

/** What its name says a file is. */
export const typeOf = (path: string): string => Bun.file(path).type

/** How much a folder holds, and when any of it last changed: enough to tell that something did. */
export async function sizeHere(root: string): Promise<{ size: number; newest: number }> {
  let size = 0
  let newest = 0
  const pending = [root]
  let left = 2000
  while (pending.length && left > 0) {
    const dir = pending.pop()!
    // Some runtimes open lazily, so an unreadable folder may fail on
    // the iterator's first read as well as on opendir itself.
    try {
      for await (const entry of await opendir(dir)) {
        if (--left < 0) break
        const file = join(dir, entry.name)
        if (entry.isDirectory() && entry.name !== "node_modules" && !entry.name.startsWith("."))
          pending.push(file)
        if (!entry.isFile()) continue
        const stat = await lstat(file).catch(() => undefined)
        if (!stat?.isFile()) continue
        size += stat.size
        newest = Math.max(newest, stat.mtimeMs)
      }
    } catch {
      continue
    }
  }
  return { size, newest }
}
