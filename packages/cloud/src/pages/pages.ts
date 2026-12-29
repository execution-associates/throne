// Pages on a cloud machine: throne's own open_page, page state, events, messages and Library
// (server/src/pages.ts and beside it), over the machine's files.
//
// A page is somebody's HTML, and is trusted with nothing. It is only ever answered with a sandbox
// without its own origin (page-document.ts), so it reads no cookie of the site's, and what it asks of
// the site is another site's request, which `ask.ts` refuses. Its files are reached without a
// sign-in, as its frame has no cookie to send, by the token in their address (page-assets.ts) on the
// machine that the address names.
import type { Db } from "@throne/chat-server/pg"
import { createHash } from "node:crypto"
import type { ThroneAction } from "../../../server/src/actions.ts"
import { readUiState } from "../../../server/src/api-settings.ts"
import { type Admitted, route } from "../../../server/src/http.ts"
import { libraryActions } from "../../../server/src/library.ts"
import { pageFilesPath } from "../../../server/src/page-assets.ts"
import { PageEvents } from "../../../server/src/page-events.ts"
import { openFileStream, PageMessages } from "../../../server/src/page-messages.ts"
import { PageState } from "../../../server/src/page-state.ts"
import {
  pageActions,
  pageEventsConfig,
  type PageOwner,
  pageRoute,
} from "../../../server/src/pages.ts"
import { framesPath } from "../address.ts"
import { type CloudFilesPart, roomFor } from "../files/files.ts"
import { home } from "../files/store.ts"

/** The pane of the pages that an MCP client opens, who has no agent's of its own. */
const client: PageOwner = {
  page: "claude.ai",
  title: "claude.ai",
  address: "",
  machine: null,
  cwd: home,
}

const note = ` This throne is in the cloud: give html (the whole document, up to 25 MB) with a title, and it is kept as a file and shown; the same title again replaces it. Or give the path of a file in ${home} (write_file). Without session or terminal the page is in the Library, under claude.ai. What it sends is held for you: read it with page_events. A page here cannot be shared by a public link yet.`

export interface PagesDeps {
  readonly db: Db
  readonly files: CloudFilesPart
  /** This machine's name in the address of a page's frame. */
  readonly machine: string
  /** An agent's own pane, by its address; an MCP client has none. */
  readonly ownerAt?: (address: string) => PageOwner | undefined
}

export function cloudPages(deps: PagesDeps): {
  readonly actions: ReadonlyArray<ThroneAction>
  readonly routes: ReadonlyArray<ReturnType<typeof route>>
  /** What a page that was closed leaves behind goes. */
  readonly forget: (page: string, id?: string, ownerRef?: string) => Promise<void>
} {
  const { db, files } = deps
  const state = new PageState(db)
  const messages = new PageMessages()
  const events = new PageEvents({
    db,
    // Nothing is typed into anyone's terminal here: what comes waits to be read.
    push: false,
    config: (page, id) => pageEventsConfig(db, page, id),
    title: async (page, id) => (await readUiState(db)).panes?.[page]?.pages?.[id]?.title,
  })
  const answer = (entry: Admitted, anonymous: boolean) =>
    pageRoute(
      entry.request,
      {
        store: db,
        call: files.call,
        messages,
        sink: events,
        state,
        anonymous,
        framesPath: framesPath(deps.machine),
      },
      entry.caller?.email || "owner",
    )
  return {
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
        ownerAt: (address) => deps.ownerAt?.(address),
        sessionTerminal: async () => undefined,
        here: {
          caller: client,
          // In a folder of its own: a page may load what is beside it.
          keep: (title, html) =>
            roomFor(async () => {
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
      }),
    ],
    routes: [
      route("/api/files/opened", ({ request }) => openFileStream(request, files.files, messages)),
      route("/api/pages/*", (entry) => answer(entry, false)),
      route(`${pageFilesPath}*`, (entry) => answer(entry, entry.caller === undefined)),
      // Drawn by a browser on a machine; the Library shows a page's name without one.
      route("/api/page-pictures/*", () => new Response("no picture of this page", { status: 404 })),
      route("/api/shares", ({ request }) =>
        request.method === "GET"
          ? Response.json({ shares: [] })
          : Response.json(
              { error: "Pages and docs of a throne in the cloud cannot be shared by a link yet." },
              { status: 409 },
            ),
      ),
    ],
  }
}
