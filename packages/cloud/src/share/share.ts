// Sharing a page by a link: throne's half. The person shares one on throne's page, or an agent asks them
// to in the Inbox and it goes out on their yes. The files are read here and handed on (line.ts), and then
// nothing of it runs here. What is shared is kept there alone, and is asked for as somebody looks.
import type { Db } from "@throne/chat-server/pg"
import { Schema } from "effect"
import { createHash } from "node:crypto"
import { posix } from "node:path"
import { action, ActionError, type ThroneAction } from "../../../server/src/actions.ts"
import { AskError, type AgentAsks, type Asker } from "../../../server/src/agent-asks.ts"
import { readUiState } from "../../../server/src/api-settings.ts"
import { type Admitted, route } from "../../../server/src/http.ts"
import type { DocStore } from "../../../server/src/docs.ts"
import { docScope, needsShareApproval, type Config } from "../../../server/src/shares.ts"
import type { PageOwner } from "../../../server/src/pages.ts"
import { excluded } from "../../../server/src/share-publish.ts"
import { client } from "../pages/pages.ts"
import { askingAgent } from "../apps/secrets.ts"
import { speaker } from "../agents/who.ts"
import { type Mask, maskText } from "../../../server/src/mask.ts"
import type { FileRow, FileStore } from "../files/store.ts"
import { home } from "../files/store.ts"
import {
  documentBytes,
  fileBytes,
  files as mostFiles,
  type Shared,
  type SharedFile,
  type Shares,
} from "./line.ts"

/** The machine's way to it, through its guard, which adds whose it is and what it may. */
export interface ShareWay {
  shareMost(): Promise<{ pages: number; bytes: number; opened: number } | null>
  shareBegin(
    of: Omit<Parameters<Shares["begin"]>[0], "machine" | "most">,
  ): ReturnType<Shares["begin"]>
  sharePut(
    of: Omit<Parameters<Shares["put"]>[0], "machine">,
    bytes: Uint8Array,
  ): ReturnType<Shares["put"]>
  shareFinish(of: Omit<Parameters<Shares["finish"]>[0], "machine">): ReturnType<Shares["finish"]>
  shareHide(page: string): Promise<Shared | null>
  shareEnd(page: string): Promise<void>
  shareList(): Promise<ReadonlyArray<Shared>>
}

/** What a page is made of. Whatever else lies beside it stays here, and programs above all. */
const types: Readonly<Record<string, string>> = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  json: "application/json",
  txt: "text/plain; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  mp3: "audio/mpeg",
  ogg: "audio/ogg",
  wav: "audio/wav",
  mp4: "video/mp4",
  webm: "video/webm",
}
const typeOf = (path: string) => types[posix.extname(path).slice(1).toLowerCase()]
const sha = (of: string | Uint8Array) => createHash("sha256").update(of).digest("hex")

/** What a page would load from another address: shared, it can't. */
const elsewhere = (text: string): boolean =>
  /(?:\bsrc|\bposter)\s*=\s*["']?\s*(?:https?:)?\/\/|<link\b[^<>]*\bhref\s*=\s*["']?\s*(?:https?:)?\/\/|\burl\(\s*["']?\s*(?:https?:)?\/\/|@import\s+["'](?:https?:)?\/\/|\bfrom\s*["'](?:https?:)?\/\//i.test(
    text,
  )

export const nowhere = "Sharing is not configured on this machine."
const why = {
  missing: "A file is missing from the upload. Share it again to send the files.",
  superseded: "A later change replaced this upload.",
  full: "As many pages are shared as may be at once. End one first, in Connections.",
  large: "This page is larger than a shared one may be.",
  stopped: "This page was stopped by the people who run this site, and can't be shared.",
  held: "Somebody at this site has to look at this page first. Until then it can't be shared again.",
  waits:
    "What you changed or ended after a report waits until somebody at this site has looked at it. Until then this can't be shared.",
  today: "As much was shared in a day as may be. It goes on within 24 hours.",
  off: "Nothing can be shared just now. Try again later.",
} as const
const sourceKey = "cloud:share-sources"
const pendingKey = "cloud:share-asks"
const direct = "upload:"
const endedSince = "Not shared: sharing was ended."
const checking = {
  pending: true,
  message:
    "Throne is checking whether the link was published. Check the shared links again in a moment.",
} as const
export const retryDelay = (attempts: number) => Math.min(300_000, 5000 * 2 ** Math.min(attempts, 6))
/** Questions that may be open at once. */
const mostAsked = 100
/** Names of keys that are written as what a web page may have (`excluded` has the others). */
const keys =
  /(?:service[-_ ]?account|client[-_ ]?secret|private[-_ ]?key|api[-_ ]?keys?|passwords?)[^/]*\.(?:json|txt|csv)$/i
/** The person's folders themselves: whatever is in them, nobody made it as one page. */
const wholes: ReadonlySet<string> = new Set([home, `${home}/pages`])
/** Names for somebody to read: the first of them, and how many more there are. */
const shownNames = 20
const named = (paths: ReadonlyArray<string>, most = shownNames): string => {
  // An agent chose them, and they stand in a question: as names, and as nothing else.
  const all = paths.slice(0, most).map((one) => `\`${one.replace(/[`\s]+/g, " ")}\``)
  return all.join(", ") + (paths.length > most ? ` and ${paths.length - most} more` : "")
}

interface Which {
  /** The pane that it is in, and its id there. */
  readonly pane: string
  readonly id: string
}
interface Proposal extends Which {
  readonly sum: string
  readonly private?: boolean
  readonly prior: string | null
  readonly ended?: boolean
  readonly retryAt?: number
  readonly attempts?: number
  /** All bytes were sent. Only this finish may be repeated after a lost reply. */
  readonly finishing?: string
  /** What the person reads of it while it waits. */
  readonly title?: string
}
/** A first publish that the sharing site hasn't answered: tried again until it does, or cancelled. */
interface Waiting extends Which {
  readonly page: string
  readonly title: string
  readonly private: boolean
}
interface Ready extends Which {
  readonly key: string
  readonly title: string
  readonly files: ReadonlyArray<
    SharedFile & ({ readonly row: FileRow } | { readonly bytes: Uint8Array })
  >
  /** One sum for all of it, its title too: what somebody said yes to is what goes out. */
  readonly sum: string
  /** The folder that they are from, or the one file. */
  readonly from: string
  /** What lies there and stays here. */
  readonly left: ReadonlyArray<string>
  readonly elsewhere: boolean
}
export interface SharedView extends Shared, Partial<Which> {}

export class CloudShares {
  /** Those that go out now, for whoever asks what is shared. */
  private going: Promise<unknown> = Promise.resolve()
  private retryAt: number | undefined
  readonly next = async () => this.retryAt
  constructor(
    private readonly deps: {
      readonly during: <A>(work: () => Promise<A>) => Promise<A>
      readonly db: Db
      readonly docs: DocStore
      readonly store: FileStore
      /** None: there is no place to share at. */
      readonly way: ShareWay | undefined
      readonly asks: () => AgentAsks
      readonly filed: (id: string) => void
      readonly ownerAt: (address: string) => PageOwner | undefined
      /** The agent as one that asks: its session is who hears the answer. */
      readonly asker: (address: string) => Asker
      /** The values of the machine's secrets; undefined while they are not known. */
      readonly secrets: () => ReadonlyArray<Mask> | undefined
    },
  ) {}

  private key({ pane, id }: Which): string {
    return sha(JSON.stringify([pane, id]))
  }
  /** To share with. What is shared can be seen and ended also where no more may be. */
  private async way(): Promise<{ readonly way: ShareWay; readonly bytes: number }> {
    const { way } = this.deps
    const most = await way?.shareMost()
    if (!way || !most) throw new ActionError(nowhere, 409)
    if (most.pages === 0)
      throw new ActionError(
        "Sharing pages isn't part of what this machine has. What you can send is the page's file, from Files.",
        409,
      )
    return { way, bytes: most.bytes }
  }

  configured() {
    if (!this.deps.way) throw new ActionError(nowhere, 409)
  }

  /** A Doc goes out as text. Neither raw HTML nor links in its Markdown run in a visitor's browser. */
  private async document(id: string, most: number): Promise<Ready> {
    const { title, text } = await this.deps.docs.read(id).catch(() => {
      throw new ActionError("No such doc.", 404)
    })
    const secrets = this.deps.secrets()
    if (!secrets)
      throw new ActionError("Throne can't check this doc for secrets yet. Try again.", 409)
    const source = `${title}\n${text}`
    if (maskText(source, secrets) !== source)
      throw new ActionError("This doc contains a secret. Take it out before sharing.", 409)
    const escape = (value: string) =>
      value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    const bytes = new TextEncoder().encode(
      `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title><style>body{font:18px/1.6 system-ui;max-width:44rem;margin:3rem auto;padding:0 1rem;overflow-wrap:anywhere;white-space:pre-wrap}</style><h1>${escape(title)}</h1>${escape(text)}`,
    )
    if (bytes.length > Math.min(most, documentBytes)) throw new ActionError(why.large, 409)
    const hash = sha(bytes)
    const which = { pane: docScope, id }
    return {
      ...which,
      key: this.key(which),
      title,
      files: [{ path: "index.html", hash, size: bytes.length, type: types.html!, bytes }],
      sum: hash,
      from: title,
      left: [],
      elsewhere: false,
    }
  }

  /** Reads what a page would be shared as; nothing goes out. */
  private async ready({ pane, id }: Which, most: number): Promise<Ready> {
    if (pane === docScope) return this.document(id, most)
    const page = (await readUiState(this.deps.db)).panes?.[pane]?.pages?.[id]
    if (!page) throw new ActionError("there is no such page", 404)
    if (!("path" in page))
      throw new ActionError("That page is another site's address: send that address itself.", 409)
    const { store } = this.deps
    const folder = await store.folder(page.path)
    if (folder && wholes.has(page.path))
      throw new ActionError(
        `${page.path} holds more than one page. Put this page and what it needs into a folder of its own, and open that.`,
        409,
      )
    // One that `open_page` was given as HTML has a folder of its own. Of any other single file nobody
    // said that what lies beside it is the page's.
    const own = posix.dirname(page.path)
    const root = folder ? page.path : own.startsWith(`${home}/pages/`) ? own : undefined
    const secrets = this.deps.secrets()
    if (!secrets)
      throw new ActionError("Throne can't tell yet whether a secret is in it. Try again.", 409)
    const rows = root === undefined ? [await store.file(page.path)] : await store.under(root)
    const all = rows.flatMap((row) => {
      if (!row) return []
      const path =
        root === undefined || (!folder && row.path === page.path)
          ? "index.html"
          : row.path.slice(root.length + 1)
      return [{ row, path }]
    })
    const good = all.filter(
      ({ path }) =>
        typeOf(path) !== undefined && !path.split("/").some(excluded) && !keys.test(path),
    )
    for (const label of [page.title, ...good.map(({ path }) => path)]) {
      if (maskText(label, secrets) !== label)
        throw new ActionError(
          "A page title or file name contains a secret. Rename it before sharing.",
          409,
        )
    }
    if (!good.some(({ path }) => path === "index.html"))
      throw new ActionError("a page to share is an HTML file, or a folder with an index.html", 409)
    if (good.length > mostFiles)
      throw new ActionError(`a shared page has at most ${mostFiles} files`, 409)
    // Before any of it is read.
    if (good.reduce((sum, { row }) => sum + row.size, 0) > most)
      throw new ActionError(why.large, 409)
    const files: Array<SharedFile & { row: FileRow }> = []
    let away = false
    // One after the other: together they could be more than there is memory for.
    for (const { row, path } of good) {
      if (row.size > fileBytes) throw new ActionError(`${path} is larger than 25 MB`, 409)
      if (row.size > documentBytes && /\.html?$/i.test(path))
        throw new ActionError(
          `${path} is larger than 5 MB, which is as large as a document may be`,
          409,
        )
      const bytes = await store.read(row)
      const raw = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      const match = secrets.find(({ value }) => value !== "" && raw.includes(value))
      if (match)
        throw new ActionError(
          `A file contains the value of your secret ${match.name}. Take it out before sharing.`,
          409,
        )
      if (/\.(html?|css|m?js|json|txt|csv|svg)$/i.test(path)) {
        const text = new TextDecoder().decode(bytes)
        // As a tool's answer is looked through before a model has it.
        const found = secrets.find((one) => maskText(text, [one]) !== text)
        if (found)
          throw new ActionError(
            `${path} has the value of your secret ${found.name} in it, so it can't be shared. Take it out first.`,
            409,
          )
        away ||= elsewhere(text)
      }
      files.push({ path, hash: sha(bytes), size: row.size, type: typeOf(path)!, row })
    }
    const sum = sha(JSON.stringify([page.title, ...files.map(({ path, hash }) => [path, hash])]))
    const which = { pane, id }
    return {
      ...which,
      key: this.key(which),
      title: page.title,
      files,
      from: root ?? page.path,
      sum,
      left: all.filter((one) => !good.includes(one)).map(({ path }) => path),
      elsewhere: away,
    }
  }

  /** `scripts`: whether its own may run; left out, as it was chosen before, and else they do. */
  private async publish(
    which: Which,
    sum: string,
    scripts?: boolean,
    proposal?: Proposal,
    ask?: string,
  ): Promise<Shared | typeof checking> {
    const { way, bytes } = await this.way()
    const ready = await this.ready(which, bytes)
    if (ready.sum !== sum)
      throw new ActionError(
        "The page changed after you were asked, so it was not shared. Look at it and share it again.",
        409,
      )
    const of = { page: ready.key, version: crypto.randomUUID() }
    const active = await way.shareList()
    const old = active.find((one) => one.page === ready.key)
    if (proposal?.prior !== undefined && (old?.version ?? null) !== proposal.prior)
      throw new ActionError("Sharing changed since the question was asked. Ask again.", 409)
    const runs = scripts ?? old?.scripts !== "off"
    const begun = await way.shareBegin({
      ...of,
      title: ready.title,
      files: ready.files.map(({ path, hash, size, type }) => ({ path, hash, size, type })),
      scripts: runs,
      private: proposal?.private ?? false,
    })
    if ("no" in begun) throw new ActionError(why[begun.no], 409)
    const wanted = new Set(begun.missing)
    for (const file of ready.files)
      if (wanted.delete(file.hash))
        await way.sharePut(
          { ...of, hash: file.hash },
          "bytes" in file ? file.bytes : await this.deps.store.read(file.row),
        )
    // The publisher knows only opaque keys. Retain the original id even after the tab and Library entry go.
    // Save before finish, so a lost reply cannot leave a live link without its id. Prune at each upload.
    const sources = await this.sources()
    const next = Object.fromEntries(
      active.flatMap(({ page }) => (sources[page] ? [[page, sources[page]]] : [])),
    )
    for (const pending of Object.values(await this.pending())) {
      if (pending.finishing) next[this.key(pending)] = { pane: pending.pane, id: pending.id }
    }
    next[ready.key] = { pane: ready.pane, id: ready.id }
    await this.deps.db.run(
      "INSERT INTO kv(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      sourceKey,
      JSON.stringify(next),
    )
    // Every path records the version before the commit RPC, including a press in the UI.
    const id = ask ?? direct + ready.key
    const sent = {
      pane: which.pane,
      id: which.id,
      sum,
      prior: old?.version ?? null,
      ...proposal,
      title: ready.title,
      finishing: of.version,
    }
    await this.keep(id, sent)
    return this.finish(id, sent)
  }
  private wake(at: number) {
    this.retryAt = Math.min(this.retryAt ?? at, at)
  }
  private async finish(id: string, sent: Proposal): Promise<Shared | typeof checking> {
    const way = this.deps.way!
    const page = this.key(sent)
    const version = sent.finishing!
    const done = await way.shareFinish({ page, version }).catch(async () => {
      // A lost acknowledgement can still be confirmed without starting another upload.
      const rows = await way.shareList().catch(() => [])
      return rows.find((row) => row.page === page && row.version === version)
    })
    if (!done) {
      const attempts = sent.attempts ?? 0
      const retryAt = Date.now() + retryDelay(attempts)
      await this.keep(id, { ...sent, attempts: attempts + 1, retryAt })
      this.wake(retryAt)
      return checking
    }
    await this.keep(id, undefined)
    if ("no" in done) throw new ActionError(why[done.no], 409)
    return done
  }
  /** One at a time: two of one page would each finish the other's. */
  private go<A>(work: () => Promise<A>): Promise<A> {
    const next = this.going.then(work, work)
    this.going = next.catch(() => undefined)
    return next
  }

  private async sources(): Promise<Record<string, Which>> {
    const row = await this.deps.db.get<{ value: string }>(
      "SELECT value FROM kv WHERE key=?",
      sourceKey,
    )
    return row ? (JSON.parse(row.value) as Record<string, Which>) : {}
  }
  /** What is shared, with where each page is while it is still in a pane. */
  async list(): Promise<ReadonlyArray<SharedView>> {
    const { way, db } = this.deps
    if (!way) return []
    await this.going
    const all = await way.shareList().catch((error: unknown) => {
      console.error("what is shared was not read:", String(error))
      throw new ActionError("What is shared can't be read just now. Try again in a moment.", 502)
    })
    if (all.length === 0) return []
    const panes = Object.entries((await readUiState(db)).panes ?? {})
    const where = new Map(
      panes.flatMap(([pane, { pages }]) =>
        Object.keys(pages ?? {}).map((id) => [this.key({ pane, id }), { pane, id }] as const),
      ),
    )
    const sources = await this.sources()
    return all.map((one) => ({ ...one, ...(where.get(one.page) ?? sources[one.page]) }))
  }

  /** First publishes that wait for their retry. `listed`: those that have a link after all. */
  private async waiting(listed: ReadonlyArray<Shared>): Promise<ReadonlyArray<Waiting>> {
    await this.going
    return this.waitingNow(listed)
  }
  private async waitingNow(listed: ReadonlyArray<Shared>): Promise<ReadonlyArray<Waiting>> {
    const all = new Map<string, Waiting>()
    for (const of of Object.values(await this.pending())) {
      const page = this.key(of)
      if (!of.finishing || of.ended || of.prior !== null) continue
      if (listed.some((one) => one.page === page)) continue
      const { pane, id, title = "A page" } = of
      all.set(page, { page, pane, id, title, private: !!of.private })
    }
    return [...all.values()]
  }
  /** For whoever looks: what waits is told also while the site doesn't answer. */
  private async overview() {
    const can = await this.way().then(
      () => true,
      () => false,
    )
    try {
      const shared = await this.list()
      return { can, shared, waiting: await this.waiting(shared) }
    } catch (error) {
      const waiting = await this.waiting([])
      if (!(error instanceof ActionError) || waiting.length === 0) throw error
      return { can, shared: [], waiting, unread: error.message }
    }
  }

  // ---- an agent asks -------------------------------------------------------------------------

  private async pending(): Promise<Record<string, Proposal>> {
    const row = await this.deps.db.get<{ value: string }>(
      "SELECT value FROM kv WHERE key=?",
      pendingKey,
    )
    return row ? (JSON.parse(row.value) as Record<string, Proposal>) : {}
  }
  private async keep(id: string, of: Proposal | undefined): Promise<void> {
    await this.deps.db.tx(async () => {
      const { [id]: _, ...others } = await this.pending()
      const next = { ...others, ...(of ? { [id]: of } : {}) }
      await this.deps.db.run(
        "INSERT INTO kv(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        pendingKey,
        JSON.stringify(next),
      )
    })
  }
  private async ask(id: string): Promise<object> {
    const who = askingAgent()
    if (!who)
      return this.requestLink(client.page, id.replace(/^p:/, ""), { visibility: "public" }, client)
    const owner = this.deps.ownerAt(who)
    if (!owner) throw new ActionError("No such agent.", 404)
    return this.requestLink(owner.page, id.replace(/^p:/, ""), { visibility: "public" }, owner)
  }

  async links(pane: string, doc?: string) {
    const rows = await this.list()
    return rows.flatMap((one) => {
      const id = doc ?? one.id
      if (!id || one.page !== this.key({ pane: doc ? docScope : pane, id })) return []
      return [
        {
          id,
          ...(doc ? { doc } : {}),
          title: one.title,
          url: one.url,
          visibility: one.private ? "private" : "public",
          status: one.state === "shown" ? "live" : one.state,
          version: one.version,
          opened: one.opened.all,
          people: doc ? 0 : {},
          viewers: doc ? 0 : [],
        },
      ]
    })
  }
  /** A first upload has no prior version. After an end, that same absence must not authorize it again. */
  private async invalidate(page: string) {
    let cancelled = false
    for (const [id, pending] of Object.entries(await this.pending())) {
      if (this.key(pending) !== page) continue
      cancelled = true
      if (id.startsWith(direct)) await this.keep(id, undefined)
      else {
        // Nothing can replay after this point. The question is seen to now, or later (`settled`).
        const { finishing: _, retryAt: __, attempts: ___, ...rest } = pending
        await this.keep(id, { ...rest, ended: true })
        await this.tidy(id)
      }
    }
    return cancelled
  }
  /** The question of what was ended: taken back, or told why its yes shared nothing. Never throws. */
  private async tidy(id: string): Promise<void> {
    try {
      const asks = this.deps.asks()
      const gone = (error: unknown) => {
        if (error instanceof AskError && error.status === 404) return undefined
        throw error
      }
      const ask = await asks.get(id).catch(gone)
      if (ask && (ask.state === "open" || ask.state === "dropped"))
        await asks.withdraw(ask.agent, id, "Sharing was cancelled.")
      // It may have been answered meanwhile.
      const now = ask && (await asks.get(id))
      if (now?.state === "answered" && now.answer?.choice === "share")
        await asks.reportFailure(id, endedSince)
      await this.keep(id, undefined)
    } catch (error) {
      console.error("the question of an ended page was not seen to:", String(error))
      this.wake(Date.now() + 60_000)
    }
  }
  private async end(page: string) {
    const waited = (await this.waitingNow([])).some((one) => one.page === page)
    await this.invalidate(page)
    await this.deps.way!.shareEnd(page).catch((error: unknown) => {
      if (!waited) throw error
      console.error("a cancelled publish was not ended at the site:", String(error))
      throw new ActionError(
        "Publishing is cancelled. The sharing site did not answer, so if a link was made it will be listed once the site answers. End it there.",
        502,
      )
    })
    const sources = await this.sources()
    if (sources[page]) {
      delete sources[page]
      await this.deps.db.run(
        "UPDATE kv SET value=? WHERE key=?",
        JSON.stringify(sources),
        sourceKey,
      )
    }
  }
  async endLink(pane: string, id: string) {
    return this.go(async () => {
      const page = this.key({ pane, id })
      const uploading = Object.values(await this.pending()).some((one) => this.key(one) === page)
      if (!uploading && !(await this.deps.way!.shareList()).some((one) => one.page === page))
        return false
      await this.end(page)
      return true
    })
  }
  async requestLink(pane: string, id: string, options: Partial<Config>, owner: PageOwner) {
    if (
      options.visibility === "people" ||
      Object.keys(options.people ?? {}).length ||
      options.anonymousWrite ||
      options.pushAnonymous ||
      options.account ||
      options.host
    )
      throw new ActionError(
        "This machine supports private and public read-only links on its sharing host.",
      )
    const result = await this.go(async () => {
      const key = this.key({ pane, id })
      if (options.visibility === "private") {
        // No upload budget, open tab, or readable source is needed to revoke access.
        const cancelled = await this.invalidate(key)
        const hidden = await this.deps.way!.shareHide(key)
        if (hidden) return hidden
        if (cancelled) return { ok: true, visibility: "private" }
      }
      const { way, bytes } = await this.way()
      const ready = await this.ready({ pane, id }, bytes)
      const old = (await way.shareList()).find((one) => one.page === key)
      const before = old ? (old.private ? "private" : "public") : undefined
      const after = options.visibility ?? before ?? "private"
      const proposal = {
        pane,
        id,
        sum: ready.sum,
        private: after === "private",
        prior: old?.version ?? null,
      }
      if (!needsShareApproval(pane === docScope, before, after))
        return this.deps.during(() => this.publish(proposal, ready.sum, undefined, proposal))
      return this.file(
        ready,
        owner.address
          ? this.deps.asker(owner.address)
          : { address: "", title: pane === docScope ? "Share Doc" : "Share Page" },
        proposal,
      )
    })
    // An answer can arrive between filing the question and storing its proposal.
    if ("ask_id" in result) await this.settled(result.ask_id)
    return result
  }
  private async file(ready: Ready, asker: Asker, proposal: Proposal) {
    const doc = ready.pane === docScope
    // A yes is to what was asked about. Of another state of the page it is another question.
    const open = Object.entries(await this.pending()).filter(([id]) => !id.startsWith(direct))
    if (open.length >= mostAsked)
      throw new ActionError("Too many questions about pages are open. Wait for an answer.", 429)
    for (const [old, of] of open)
      if (
        this.key(of) === ready.key &&
        (of.sum !== ready.sum || !!of.private !== !!proposal.private || of.prior !== proposal.prior)
      )
        // One that can't be taken back stays, and its yes shares nothing but what it was about.
        await this.deps
          .asks()
          .withdraw(asker, old, "The page changed, and it is asked again.")
          .catch(() => undefined)
    const notes = [
      proposal.private
        ? "The link will be private. Visitors cannot open it."
        : "Anybody who has the link can see it, as it is now. A later change goes out only when it is shared again. End it at any time, in the page's tab or in Connections.",
      doc
        ? "This is a read-only copy of the doc as it is now."
        : ready.files.length > 1
          ? `It is ${ready.files.length} files from the folder ${named([ready.from])}: ${named(ready.files.map(({ path }) => path))}.${
              ready.files.length > shownNames
                ? " All of their names are in the page's tab, under Share."
                : ""
            }`
          : `It is the file ${named([ready.from])}.`,
      ready.left.length > 0
        ? `These beside it stay here, as they are no part of a web page or may hold a key: ${named(ready.left)}.`
        : "",
      ready.elsewhere ? "What it loads from other addresses won't show there." : "",
    ].filter(Boolean)
    // Generic ask_user keys are caller-controlled. Reuse only asks that this publisher filed itself.
    for (const [id, prior] of open) {
      if (
        this.key(prior) !== ready.key ||
        prior.ended ||
        prior.sum !== proposal.sum ||
        !!prior.private !== !!proposal.private ||
        prior.prior !== proposal.prior
      )
        continue
      const existing = await this.deps.asks().get(id)
      if (existing.state === "open" && existing.agent.address === asker.address)
        return {
          ask_id: id,
          waiting: "Waiting for Inbox approval. Check list_shares for the result.",
        }
    }
    const { ask, created } = await this.deps.asks().create(asker, {
      question: `Share the ${doc ? "doc" : "page"} "${ready.title}" ${proposal.private ? "privately" : "by a link"}?`,
      why: notes.join(" "),
      options: [
        { id: "share", label: "Share it" },
        { id: "no", label: "Not now" },
      ],
      allow_other: false,
    })
    await this.keep(ask.id, proposal)
    if (created) this.deps.filed(ask.id)
    return {
      ask_id: ask.id,
      waiting: !asker.address
        ? "Waiting for Inbox approval. Check list_shares for the result."
        : "The person is asked. You hear their answer as a message; when it is yes, list_shared_pages has the link to give them.",
      ...(ready.elsewhere
        ? {
            note: "It loads something from another address. Shared, it can't: put that into the page first.",
          }
        : {}),
    }
  }
  /**
   * A question was settled: on a yes to one of these the page goes out. Before the agent hears of the
   * answer, so that the link is there when it looks.
   */
  async settled(ask: string): Promise<void> {
    return this.go(async () => {
      const of = (await this.pending())[ask]
      if (!of) return
      if (of.ended) return this.tidy(ask)
      if (of.retryAt && of.retryAt > Date.now()) {
        this.wake(of.retryAt)
        return
      }
      const manual = ask.startsWith(direct)
      if (!manual) {
        const { state, answer, reopen_until: again } = await this.deps.asks().get(ask)
        if (state === "open" || (state !== "answered" && again !== undefined)) return
        if (state !== "answered" || answer?.choice !== "share") return this.keep(ask, undefined)
      }
      try {
        if (of.finishing) await this.finish(ask, of)
        else await this.publish(of, of.sum, undefined, of, ask)
      } catch (error) {
        await this.keep(ask, undefined)
        const failed =
          error instanceof ActionError ? error.message : "It could not be shared just now."
        if (manual) {
          const made = await this.deps
            .asks()
            .create(
              { address: "", title: "Sharing" },
              { alert: true, question: `Not shared: ${failed}` },
            )
          if (made.created) this.deps.filed(made.ask.id)
        } else await this.deps.asks().reportFailure(ask, `Not shared: ${failed}`)
      }
    })
  }
  /** The source index survives a crash between committing a Doc deletion and receiving its callback. */
  async deleted(id: string) {
    return this.go(async () => {
      const key = this.key({ pane: docScope, id })
      if ((await this.sources())[key]) await this.end(key)
    }).catch(() => {
      this.wake(Date.now() + 5000)
    })
  }
  async goOn(): Promise<void> {
    if (!this.deps.way) return
    this.retryAt = undefined
    for (const { pane, id } of Object.values(await this.sources())) {
      if (
        pane === docScope &&
        !(await this.deps.db.get("SELECT 1 FROM docs WHERE id=? AND deleted=0", id))
      )
        await this.deleted(id)
    }
    for (const ask of Object.keys(await this.pending()))
      await this.settled(ask).catch(() => {
        this.wake(Date.now() + 5000)
      })
  }

  readonly actions: ReadonlyArray<ThroneAction> = [
    action({
      name: "share_page",
      description:
        "Share a page of yours (open_page) by a public link. The first upload and opening a private link need Inbox approval. Updating an already public page publishes immediately without a new question. page: its id. A shared page can load nothing from other addresses and send nothing: put all it needs into it.",
      method: "POST",
      path: "shared/ask",
      input: Schema.Struct({ page: Schema.String }),
      run: ({ page }) => this.ask(page),
    }),
    action({
      name: "list_shared_pages",
      description:
        "The pages that are shared by a link: each with its url, how often it was opened, and its state (shown; held until somebody at the site has looked at it; stopped by them). waiting: first publishes that the site has not answered yet; end_shared_page cancels one.",
      method: "GET",
      path: "shared",
      run: () => this.overview(),
    }),
    action({
      name: "end_shared_page",
      description:
        "End the sharing of a page: its link opens nothing any more. page: as list_shared_pages names it.",
      method: "POST",
      path: "shared/end",
      input: Schema.Struct({ page: Schema.String }),
      run: async ({ page }) => {
        await this.go(() => this.end(page))
        return { ok: true }
      },
    }),
  ]
  /** The person's own press needs no question. Nobody else gets by without one. */
  readonly routes = [
    route("/api/shared/page", async ({ request }: Admitted) => {
      const { method } = request
      if (method !== "POST" && method !== "GET")
        return Response.json({ error: "GET or POST only" }, { status: 405 })
      if (speaker().by !== "person")
        return Response.json(
          { error: "Only the person shares a page without being asked." },
          { status: 403 },
        )
      const given = (
        method === "GET"
          ? Object.fromEntries(new URL(request.url).searchParams)
          : await request.json().catch(() => ({}))
      ) as { pane?: unknown; id?: unknown; sum?: unknown; scripts?: unknown }
      const which = { pane: String(given.pane), id: String(given.id) }
      try {
        // What would go out, for them to look at first; `sum` says it was this.
        if (method === "GET") {
          const { title, files, from, sum, left, elsewhere } = await this.ready(
            which,
            (await this.way()).bytes,
          )
          return Response.json({
            title,
            files: files.map(({ path }) => path),
            from,
            sum,
            left,
            elsewhere,
          })
        }
        const result = await this.deps.during(() =>
          this.go(() =>
            this.publish(
              which,
              String(given.sum),
              typeof given.scripts === "boolean" ? given.scripts : undefined,
            ),
          ),
        )
        return Response.json(result, { status: "pending" in result ? 202 : 200 })
      } catch (error) {
        if (error instanceof ActionError)
          return Response.json({ error: error.message }, { status: error.status })
        console.error("a page was not shared:", String(error))
        return Response.json(
          { error: "It could not be shared just now. Try again in a moment." },
          { status: 502 },
        )
      }
    }),
  ]
}
