// In the place of the server's disk.ts: throne's own file modules over the machine's files (store.ts).
// There are no links and nobody else's files, so a path written out plainly is where a file is.
import { basename, posix } from "node:path"
import type * as disk from "../../../server/src/disk.ts"
import { type FileRow, type FileStore, home, partSize } from "./store.ts"

let kept: FileStore | undefined
/** Which files these are. Once, as the machine starts: it is alone in its isolate. */
export const filesAre = (store: FileStore): void => {
  kept = store
}
const files = (): FileStore => {
  if (!kept) throw new Error("the files are not there yet")
  return kept
}
const plain = (path: string) => {
  const full = posix.normalize(path)
  return full.length > 1 && full.endsWith("/") ? full.slice(0, -1) : full
}
const none = (path: string) =>
  Object.assign(new Error(`ENOENT: no such file: ${path}`), { code: "ENOENT" })

export const homedir = () => home
export const inside: typeof disk.inside = (root, file) => file.startsWith(`${root}/`)

export async function kindHere(path: string): ReturnType<typeof disk.kindHere> {
  if (await files().file(plain(path))) return "file"
  return (await files().folder(plain(path))) ? "dir" : "none"
}

const bytesOf = (row: FileRow, root?: string): disk.FileBytes => ({
  ...(root === undefined ? {} : { root, resolved: row.path }),
  size: row.size,
  mtime: row.modified,
  read: (start, end) => files().read(row, start, end),
})
export async function openHere(path: string, folder?: string): Promise<disk.FileBytes | undefined> {
  const root = folder === undefined ? undefined : plain(folder)
  const full = plain(path)
  if (root !== undefined && !inside(root, full)) return undefined
  const row = await files().file(full)
  return row && bytesOf(row, root)
}

/** Piece by piece as it is taken, so that a film is never whole in memory. */
export function bodyHere(path: string, start = 0, end = Number.POSITIVE_INFINITY): BodyInit {
  let row: FileRow | undefined
  let at = start
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      row ??= await files().file(plain(path))
      if (!row) throw none(path)
      const last = Math.min(end, row.size - 1)
      if (at <= last) {
        const until = Math.min(last, (Math.floor(at / partSize) + 1) * partSize - 1)
        controller.enqueue(await files().read(row, at, until))
        at = until + 1
      }
      if (at > last) controller.close()
    },
  })
}

const text = "; charset=utf-8"
const types: Readonly<Record<string, string>> = {
  html: `text/html${text}`,
  htm: `text/html${text}`,
  css: `text/css${text}`,
  js: `text/javascript${text}`,
  cjs: `text/javascript${text}`,
  mjs: `text/javascript${text}`,
  json: "application/json",
  map: "application/json",
  csv: `text/csv${text}`,
  tsv: `text/tab-separated-values${text}`,
  txt: `text/plain${text}`,
  md: `text/markdown${text}`,
  vtt: `text/vtt${text}`,
  xml: "application/xml",
  wasm: "application/wasm",
  svg: "image/svg+xml",
  png: "image/png",
  apng: "image/apng",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  bmp: "image/bmp",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  eot: "application/vnd.ms-fontobject",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  wav: "audio/wav",
  flac: "audio/flac",
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  pdf: "application/pdf",
  gltf: "model/gltf+json",
  glb: "model/gltf-binary",
}
export const typeOf = (path: string): string =>
  types[posix.extname(path).slice(1).toLowerCase()] ?? "application/octet-stream"

export async function sizeHere(root: string): Promise<{ size: number; newest: number }> {
  let size = 0
  let newest = 0
  for (const row of await files().under(plain(root))) {
    const folders = row.path.slice(root.length + 1).split("/")
    folders.pop()
    if (folders.some((one) => one === "node_modules" || one.startsWith("."))) continue
    size += row.size
    newest = Math.max(newest, row.modified)
  }
  return { size, newest }
}

// ---- node's file system, as far as paste.ts and docs-export.ts use it -------------------------

export async function mkdir(_path: string, _options?: object): Promise<void> {}
export async function stat(path: string) {
  const row = await files().file(plain(path))
  if (!row) throw none(path)
  return { size: row.size, mtimeMs: row.modified, isFile: () => true, isDirectory: () => false }
}
export async function readdir(path: string): Promise<string[]> {
  const dir = plain(path)
  return [
    ...new Set(
      (await files().under(dir)).map((one) => one.path.slice(dir.length + 1).split("/")[0]!),
    ),
  ]
}
export const writeFile = (
  path: string,
  data: string | Uint8Array,
  options?: { mode?: number; flag?: string },
): Promise<void> =>
  files().write(
    plain(path),
    typeof data === "string" ? new TextEncoder().encode(data) : data,
    options?.flag === "wx",
  )
export async function rm(path: string, options?: { force?: boolean }): Promise<void> {
  if ((await files().remove(plain(path))) === 0 && !options?.force) throw none(path)
}
/** What a link to a file is followed by here is the first name's end (`unlink`), so this moves it. */
export async function link(from: string, to: string): Promise<void> {
  await files().rename(plain(from), plain(to))
}
/** After a `link` there is nothing left to take away. */
export const unlink = (path: string): Promise<void> => rm(path, { force: true })

/** A file that is written part by part, a piece of it at a time in memory. */
export async function open(path: string, _flags: string) {
  const full = plain(path)
  const row = await files().file(full)
  if (!row) throw none(basename(full))
  let from = 0
  let held: Uint8Array[] = []
  let size = 0
  const flush = async () => {
    if (size === 0) return
    const bytes = new Uint8Array(size)
    let at = 0
    for (const one of held) {
      bytes.set(one, at)
      at += one.length
    }
    held = []
    size = 0
    await files().patch(full, from, bytes)
  }
  return {
    async write(bytes: Uint8Array, offset: number, length: number, position: number) {
      if (size > 0 && position !== from + size) await flush()
      if (size === 0) from = position
      // To the end of its piece at most; the caller comes again with the rest.
      const take = Math.min(length, partSize - (position % partSize))
      held.push(bytes.slice(offset, offset + take))
      size += take
      if ((from + size) % partSize === 0) await flush()
      return { bytesWritten: take }
    },
    close: flush,
  }
}
