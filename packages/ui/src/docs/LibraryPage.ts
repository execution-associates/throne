// One of the Library's pages at an address of its own, as its still picture:
// where throne inside Claude goes for a page, whether or not its agent is still there.
import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { docsRoute, href } from "../routes.ts"
import { HeaderBar } from "../ui/HeaderBar.ts"
import { listLibraryPages, StoredPage } from "./client.ts"
import { PageStill } from "./PagePicture.ts"

const Message = UiSchema.TaggedEnum({
  Found: { page: Schema.NullOr(StoredPage) },
  Failed: { reason: Schema.String },
})

const FindPage = Command.make(
  "docs/FindLibraryPage",
  { args: { owner: Schema.String, id: Schema.String } },
  ({ owner, id }) =>
    Effect.promise(async () => {
      const got = await listLibraryPages()
      return got.ok
        ? Message.Found({
            page: got.value.find((one) => one.page === owner && one.id === id) ?? null,
          })
        : Message.Failed({ reason: got.reason })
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
  },
  view: (h, { page, error }) =>
    h.div.class("view flex h-full min-h-0 flex-col").children(
      HeaderBar(h, {
        title: page?.title ?? (page === null ? "This page is gone" : "Page"),
        meta: page?.owner ? [page.owner] : [],
        back: { href: href(docsRoute), label: "Library" },
      }),
      error !== null && h.p.class("p-4 text-13 text-bad").attr("role", "alert").children(error),
      page === null &&
        h.p.class("p-4 text-13 text-muted").children("The Library no longer keeps this page."),
      page && PageStill(h, { owner: page.page, id: page.id, title: page.title, url: page.url }),
    ),
})
