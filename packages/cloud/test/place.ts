// What shows shared pages to anybody, played by the test as far as a machine sees of it
// (src/share/line.ts): it keeps what it is given, and shows it to nobody.
import type { Begins, SharedFile } from "../src/share/line.ts"

interface Kept {
  readonly private: boolean
  readonly title: string
  readonly files: ReadonlyArray<SharedFile>
  readonly version: string
  readonly at: number
  readonly scripts: "none" | "off" | "run"
}
export const bytes = new Map<string, string>()
const begun = new Map<string, Begins>()
export const uploading = (title: string) => [...begun.values()].some((one) => one.title === title)
export const shown = new Map<string, Kept>()
export const place = {
  /** What was asked of it, in order. */
  calls: [] as string[],
  /** Why it takes nothing. */
  no: undefined as string | undefined,
  down: false,
  loseFinish: false,
  refuseFinish: false,
  missing: false,
  lostReply: false,
  /** A finish waits for this. */
  held: undefined as Promise<void> | undefined,
  versions: [] as string[],
}
const view = (at: string) => {
  const of = shown.get(at)!
  return {
    page: at.split("/")[1]!,
    title: of.title,
    private: of.private,
    url: `https://${at.split("/")[1]!.slice(0, 12)}.shared.example/secret/`,
    state: "shown",
    scripts: of.scripts,
    version: of.version,
    at: of.at,
    opened: { today: 3, all: 12 },
  }
}
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: async (request) => {
    const what = new URL(request.url).pathname.slice(1)
    const of = (await request.json()) as any
    place.calls.push(what)
    if (place.down) return new Response("down", { status: 503 })
    const at = `${of.machine}/${of.page}`
    if (what === "begin") {
      if (place.no) return Response.json({ no: place.no })
      if (
        !shown.has(at) &&
        [...shown.keys()].filter((one) => one.startsWith(of.machine)).length >= of.most.pages
      )
        return Response.json({ no: "full" })
      begun.set(`${at}/${of.version}`, of)
      return Response.json({
        missing: of.files
          .map((one: SharedFile) => one.hash)
          .filter((one: string) => !bytes.has(one)),
      })
    }
    if (what === "put") bytes.set(of.hash, of.text)
    if (what === "hide" || what === "end") {
      for (const key of begun.keys()) if (key.startsWith(`${at}/`)) begun.delete(key)
    }
    if (what === "hide") {
      const row = shown.get(at)
      if (!row) return Response.json(null)
      shown.set(at, { ...row, private: true })
      return Response.json(view(at))
    }
    if (what === "finish") {
      place.versions.push(of.version)
      await place.held
      if (place.refuseFinish) return new Response("not ready", { status: 503 })
      if (place.missing) return Response.json({ no: "missing" })
      if (shown.get(at)?.version === of.version) return Response.json(view(at))
      if (!begun.has(`${at}/${of.version}`)) return Response.json({ no: "superseded" })
      const { title, files, version, scripts } = begun.get(`${at}/${of.version}`)!
      if (files.some(({ hash }) => !bytes.has(hash))) return new Response("lacks", { status: 500 })
      const has = files.some(({ hash }) => bytes.get(hash)!.includes("<script"))
      shown.set(at, {
        private: begun.get(`${at}/${of.version}`)!.private === true,
        title,
        files,
        version,
        at: Date.now(),
        scripts: !has ? "none" : scripts ? "run" : "off",
      })
      begun.delete(`${at}/${of.version}`)
      if (place.lostReply) return new Response("lost", { status: 503 })
      if (place.loseFinish) {
        place.loseFinish = false
        place.down = true
        return new Response("reply lost", { status: 503 })
      }
      return Response.json(view(at))
    }
    if (what === "end") shown.delete(at)
    if (what === "forget")
      for (const one of shown.keys()) if (one.startsWith(of.machine)) shown.delete(one)
    return Response.json(
      what === "list"
        ? [...shown.keys()].filter((one) => one.startsWith(of.machine)).map(view)
        : null,
    )
  },
})
server.unref()
/** What the deployment is given for it (running.ts). */
export const placed = { SHARED: `http://127.0.0.1:${server.port}` }
