// Pages on a cloud machine: throne's own open_page, page state, events, messages and Library
// (server/src/pages.ts and beside it), over the machine's files.
//
// A page is somebody's HTML, and is trusted with nothing. It is only ever answered with a sandbox
// without its own origin (page-document.ts), so it reads no cookie of the site's, and what it asks of
// the site is another site's request, which `ask.ts` refuses. Its files are reached without a
// sign-in, as its frame has no cookie to send, by the token in their address (page-assets.ts) on the
// machine that the address names. None of it keeps in what the page itself has: over WebRTC it can
// send that to anyone, so an agent is asked about each page it opens (agents/tools.ts, `everyTime`).
import type { Db } from "@throne/chat-server/pg"
import { createHash } from "node:crypto"
import { ActionError, type ThroneAction } from "../../../server/src/actions.ts"
import { readUiState } from "../../../server/src/api-settings.ts"
import { type Admitted, route } from "../../../server/src/http.ts"
import { libraryActions } from "../../../server/src/library.ts"
import { pageFilesPath } from "../../../server/src/page-assets.ts"
import { PageEvents } from "../../../server/src/page-events.ts"
import { PageState } from "../../../server/src/page-state.ts"
import {
  type Frames,
  pageActions,
  pageEventsConfig,
  type PageOwner,
  pageRoute,
} from "../../../server/src/pages.ts"
import { framePath, type Here } from "../address.ts"
import { atItself } from "../apps/secrets.ts"
import { type CloudFilesPart, roomFor } from "../files/files.ts"
import { home } from "../files/store.ts"
import { CloudMessages, type Show } from "./messages.ts"

/** The pane of the pages that an MCP client opens, who has no agent's of its own. */
export const client: PageOwner = {
  page: "claude.ai",
  title: "claude.ai",
  address: "",
  machine: null,
  cwd: home,
}

const note = ` This throne is in the cloud: give html (the whole document, up to 5 MB) with a title, and it is kept as a file and shown; the same title again replaces it. Or give the path of a file in ${home} (write_file). An agent of this throne has it beside itself, and hears its events by itself. Opened by an MCP client, without terminal, it is in the Library under claude.ai, and what it sends is held: read it with page_events.`

export interface PagesDeps {
  readonly shares: import("../../../server/src/pages.ts").LinkSharing
  readonly db: Db
  readonly files: CloudFilesPart
  /** The site's origin, and the one that frames are loaded from. */
  readonly site: string
  readonly pages: string
  /** What the address of a page's frame names this machine by. */
  readonly here: Here
  /** An agent's own pane, by its address; an MCP client has none. */
  readonly ownerAt: (address: string) => PageOwner | undefined
  readonly show: Show
  /** An event waits for an agent. */
  readonly came: () => void
}

export function cloudPages(deps: PagesDeps): {
  readonly actions: ReadonlyArray<ThroneAction>
  readonly routes: ReadonlyArray<ReturnType<typeof route>>
  /** What a page that was closed leaves behind goes. */
  readonly forget: (page: string, id?: string, ownerRef?: string) => Promise<void>
  readonly events: PageEvents
} {
  const { db, files } = deps
  const state = new PageState(db)
  const messages = new CloudMessages(deps.show)
  const events = new PageEvents({
    db,
    changed: deps.came,
    config: (page, id) => pageEventsConfig(db, page, id),
    title: async (page, id) => (await readUiState(db)).panes?.[page]?.pages?.[id]?.title,
  })
  const frames: Frames = {
    at: (path) => (deps.pages === deps.site ? "" : deps.pages) + framePath(path, deps.here),
    most: 5 << 20,
    ...(deps.pages === deps.site ? {} : { shell: deps.site }),
  }
  const answer = (entry: Admitted, anonymous: boolean) =>
    pageRoute(
      entry.request,
      {
        store: db,
        call: files.call,
        messages,
        // An MCP client is told nothing by itself: what its pages say is held until it reads it.
        sink: { accept: (event) => events.accept(event, event.page === client.page) },
        state,
        anonymous,
        frames,
      },
      entry.caller?.email || "owner",
    )
  return {
    events,
    forget: async (page, id, ownerRef) => {
      await events.forget(page, id, ownerRef)
      if (id === undefined) await state.forget(page, undefined, ownerRef)
    },
    actions: [
      ...libraryActions(db, events.forget.bind(events)),
      ...pageActions({
        store: db,
        files: files.files,
        state,
        messages,
        events,
        ownerAt: deps.ownerAt,
        sessionTerminal: async () => undefined,
        here: {
          caller: client,
          sharing: deps.shares,
          // In a folder of its own: a page may load what is beside it.
          keep: (title, html) =>
            roomFor(async () => {
              if (Buffer.byteLength(html) > 5 << 20)
                throw new ActionError("a page here is at most 5 MB of HTML", 413)
              const plain = title
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, "-")
                .replace(/^-|-$/g, "")
                .slice(0, 60)
              const mark = createHash("sha256").update(title).digest("hex").slice(0, 8)
              const path = `${home}/pages/${plain ? `${plain}-` : ""}${mark}/index.html`
              await files.store.write(path, new TextEncoder().encode(html))
              return path
            }),
          note,
        },
      }).map(atItself),
    ],
    routes: [
      route("/api/pages/*", (entry) => answer(entry, false)),
      route(`${pageFilesPath}*`, (entry) => answer(entry, entry.caller === undefined)),
      // Drawn by a browser on a machine; the Library shows a page's name without one.
      route("/api/page-pictures/*", () => new Response("no picture of this page", { status: 404 })),
      route("/api/shares", ({ request }) =>
        request.method === "GET"
          ? Response.json({ shares: [] })
          : Response.json(
              { error: "Use the sharing tools to share a page or doc here." },
              { status: 409 },
            ),
      ),
    ],
  }
}
