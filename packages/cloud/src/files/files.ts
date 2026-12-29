// The Files tab, pasted files and exports on a cloud machine: throne's own (server/src/files.ts,
// paste.ts, docs-export.ts), over the machine's files. There is one machine here, and what throne
// asks of its shell is asked of the store.
import type { Db } from "@throne/chat-server/pg"
import { posix } from "node:path"
import { Schema } from "effect"
import { action, ActionError, type ThroneAction } from "../../../server/src/actions.ts"
import { exportActions } from "../../../server/src/docs-export.ts"
import { serveFileRaw } from "../../../server/src/file-media.ts"
import {
  type Call,
  type FileEntry,
  fileActions,
  Files,
  type OpenRequest,
} from "../../../server/src/files.ts"
import { route } from "../../../server/src/http.ts"
import { PasteUploads, servePasteFile } from "../../../server/src/paste.ts"
import { atItself } from "../apps/secrets.ts"
import type { Show } from "../pages/messages.ts"
import { filesAre } from "./disk.ts"
import { FileStore, home, limits, NoRoom } from "./store.ts"

/** The most text a file is shown and changed as. */
const textMost = 8 << 20

const elsewhere = () =>
  new ActionError("this throne is in the cloud and has no other machine: leave host out")

/** herdr-core's two calls that throne reads and writes a text file with. */
const callOn = (store: FileStore): Call =>
  (async (method: string, params: Record<string, unknown>) => {
    if (params.on !== undefined) throw elsewhere()
    const path = String(params.path)
    if (method === "file.read") {
      const row = await store.file(path)
      const problem = (kind: string) => Object.assign(new Error(kind), { kind })
      if (!row) throw problem("not_found")
      if (row.size > textMost) throw problem("not_text")
      try {
        return {
          text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
            await store.read(row),
          ),
        }
      } catch {
        throw problem("not_text")
      }
    }
    if (method === "file.write")
      return store.write(path, Buffer.from(String(params.data), "base64"))
    throw new ActionError(`${method} needs a machine`)
  }) as Call

export class CloudFiles extends Files {
  constructor(
    private readonly store: FileStore,
    call: Call,
    private readonly show: Show,
  ) {
    super(call)
  }
  /** The open pages are the guard's to tell (pages/messages.ts). */
  override open(request: Omit<OpenRequest, "seq">): Promise<number> {
    return this.show(`data: ${JSON.stringify({ ...request, seq: Date.now() })}\n\n`)
  }
  protected override async entriesOf(host: string | null, dir: string) {
    if (host !== null) throw elsewhere()
    // What is there to see from outside it.
    if (dir === "/") return [{ name: home.slice(1), dir: true, link: false, ignored: false }]
    if (!(await this.store.folder(dir))) return undefined
    const found = new Map<string, FileEntry>()
    for (const { path } of await this.store.under(dir)) {
      const [name, ...rest] = path.slice(dir.length + 1).split("/")
      found.set(name!, { name: name!, dir: rest.length > 0, link: false, ignored: false })
    }
    return [...found.values()]
  }
  protected override async located(host: string | null, start: string) {
    if (host !== null) throw elsewhere()
    const typed = start === "~" ? home : start.startsWith("~/") ? home + start.slice(1) : start
    const path = posix.normalize(typed).replace(/(?<=.)\/$/, "")
    return { path, kind: path === "/" ? "dir" : ((await this.kind(null, path)) ?? "none") }
  }
  protected override async linksOf(host: string | null, file: string) {
    if (host !== null) throw elsewhere()
    return { link: false, folder: posix.dirname(file) }
  }
}

/** Says plainly what a write was refused for, where throne's own modules know only of a disk. */
export async function roomFor<A>(work: () => Promise<A>): Promise<A> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof NoRoom) throw new ActionError(error.message, 413)
    const { code } = error as { code?: string }
    if (code === "EINVAL")
      throw new ActionError(`a file here is in ${home}, such as ${home}/notes/today.md`)
    if (code === "EISDIR") throw new ActionError("a folder has that name")
    if (code === "ENOTDIR") throw new ActionError("a file has the name of one of its folders")
    throw error
  }
}

export interface CloudFilesPart {
  readonly store: FileStore
  readonly files: CloudFiles
  readonly call: Call
  readonly actions: ReadonlyArray<ThroneAction>
  readonly routes: ReadonlyArray<ReturnType<typeof route>>
}

const note = ` This throne is in the cloud: its files are its own, in ${home}, which ~ and a relative path are from, ${limits.most >> 20} MB in all and ${limits.file >> 20} MB each. Nothing runs there, and there is no other machine (leave host out).`

export function cloudFiles(
  db: Db,
  show: Show,
  /** Where an agent is, whose Files a file is shown in. */
  agentAt: (address: string) => boolean,
): CloudFilesPart {
  const store = new FileStore(db)
  filesAre(store)
  const call = callOn(store)
  const files = new CloudFiles(store, call, show)
  const uploads = new PasteUploads({ call })
  const at = (address: string) => ({ address, machine: null, cwd: home })
  const tooBig = () => Response.json({ error: "file too large" }, { status: 413 })
  const taken = async (work: () => Promise<Response>) => {
    try {
      return await roomFor(work)
    } catch (error) {
      if (error instanceof ActionError)
        return Response.json({ error: error.message }, { status: error.status })
      throw error
    }
  }
  return {
    store,
    files,
    call,
    actions: [
      ...fileActions({
        files,
        sessionTerminal: async () => undefined,
        terminalAt: (address) => (agentAt(address) ? at(address) : undefined),
      })
        .map((one) => (one.name === "open_file" ? atItself(one) : one))
        .map((one) => ({
          ...one,
          description: one.description + note,
          run: (args: never) =>
            roomFor(async () => {
              const given = args as { path: string; from?: string }
              return one.run(
                (one.name === "find_path"
                  ? { from: home, ...given }
                  : posix.isAbsolute(given.path)
                    ? given
                    : { ...given, path: posix.join(home, given.path) }) as never,
              )
            }),
        })),
      action({
        name: "delete_file",
        description:
          "Delete a file of this throne's in the cloud, or a folder with all that is in it. It cannot be undone. Answers how many files went and how much room is taken.",
        method: "DELETE",
        path: "file",
        input: Schema.Struct({ path: Schema.String }),
        run: async ({ path }) => {
          const full = posix.join(posix.isAbsolute(path) ? "/" : home, path).replace(/\/$/, "")
          if (!full.startsWith(`${home}/`)) throw new ActionError(`a file here is in ${home}`)
          const deleted = await store.remove(full)
          if (deleted === 0) throw new ActionError(`no file ${full}`, 404)
          return { deleted, used: { ...(await store.used()), most: limits.most } }
        },
      }),
      ...exportActions({ db, root: `${home}/exports` }).map((one) => ({
        ...one,
        run: (args: never) => roomFor(async () => one.run(args)),
      })),
    ],
    routes: [
      route("/api/file/raw", ({ request, url }) => serveFileRaw(request, url, call)),
      route("/api/paste-file", ({ request, url }) => {
        // Read whole: what is larger comes in parts.
        const size = request.headers.get("content-length")
        if (size === null)
          return Response.json({ error: "say how large it is (content-length)" }, { status: 411 })
        if (Number(size) > limits.file / 2) return tooBig()
        return taken(() => servePasteFile(request, url, { call }))
      }),
      route("/api/paste-file/*", ({ request, url }) =>
        Number(url.searchParams.get("size")) > limits.file
          ? tooBig()
          : taken(() => uploads.serve(request, url)),
      ),
    ],
  }
}
