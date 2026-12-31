// One of the Library's pages at an address of its own, whether or not its agent is
// still there: where a link to a page leads from outside throne. Inside
// Claude it is the page too, written in place (embed/whole.ts).
import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { PageView, type PageSaid } from "../agent/PageView.ts"
import { AccessPageState, PostPageEvent } from "../commands.ts"
import { docsRoute, href } from "../routes.ts"
import { HeaderBar } from "../ui/HeaderBar.ts"
import { offers } from "../machines/machines.ts"
import { ShareDialog } from "../share/ShareDialog.ts"
import { listLibraryPages, openPage, StoredPage } from "./client.ts"

const Message = UiSchema.TaggedEnum({
  Found: { page: Schema.NullOr(StoredPage) },
  Failed: { reason: Schema.String },
  ClosedShare: {},
  // What the page in its frame says, as App.ts hears it from an agent's tab.
  EmittedPageEvent: {
    eventId: Schema.optionalKey(Schema.String),
    page: Schema.String,
    id: Schema.String,
    body: Schema.String,
  },
  RequestedPageState: {
    page: Schema.String,
    id: Schema.String,
    frame: Schema.String,
    requestId: Schema.Union([Schema.Number, Schema.String]),
    body: Schema.String,
  },
})

const FindPage = Command.make(
  "docs/FindLibraryPage",
  { args: { owner: Schema.String, id: Schema.String } },
  ({ owner, id }) =>
    Effect.promise(async () => {
      const got = await listLibraryPages()
      if (!got.ok) return Message.Failed({ reason: got.reason })
      return Message.Found({
        page:
          got.value.find((one) => one.page === owner && one.id === id) ??
          // Taken out of the Library with its tab still open, it is served all the same.
          (await openPage(owner, id)),
      })
    }),
)

export const LibraryPage = Html.component({
  name: "LibraryPage",
  props: Schema.Struct({ owner: Schema.String, id: Schema.String }),
  model: Schema.Struct({
    /** Null: the Library has no such page. */
    page: Schema.optionalKey(Schema.NullOr(StoredPage)),
    error: Schema.NullOr(Schema.String),
  }),
  message: Message,
}).make({
  init: ($) => $.set({ error: null }).run(FindPage.make({ ...$.props })),
  update: {
    Found: ($, { page }) => $.set({ page, error: null }),
    Failed: ($, { reason }) => $.set({ error: reason }),
    ClosedShare: ($) => $.model,
    EmittedPageEvent: ($, said) => $.run(PostPageEvent.make(said)),
    RequestedPageState: ($, asked) => $.run(AccessPageState.make(asked)),
  },
  view: (h, { page, error }) =>
    h.div.class("view flex h-full min-h-0 flex-col").children(
      HeaderBar(h, {
        // Nothing until its name is known: Claude, reading this one, waits for a title (embed/drive.ts).
        title: page?.title ?? (page === null ? "This page is gone" : error === null ? "" : "Page"),
        meta: page?.owner ? [page.owner] : [],
        back: { href: href(docsRoute), label: "Library" },
        controls: [
          page != null &&
            offers("GET shares") &&
            ShareDialog(h, {
              key: JSON.stringify([page.page, page.id]),
              props: {
                page: page.page,
                id: page.id,
                title: page.title,
                address: page.url !== undefined,
              },
              onEmit: { Closed: () => Message.ClosedShare() },
            }),
        ],
      }),
      error !== null && h.p.class("p-4 text-13 text-bad").attr("role", "alert").children(error),
      page === null &&
        h.p.class("p-4 text-13 text-muted").children("The Library no longer keeps this page."),
      page &&
        PageView(h as unknown as Html.H<PageSaid>, page.page, page.id, {
          title: page.title,
          ...(page.url === undefined ? {} : { url: page.url }),
        }),
    ),
})
