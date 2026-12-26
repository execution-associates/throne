// A page an agent opened, as its still picture: what throne shows of it inside
// Claude, whose panel frames nothing. The server draws it (page-pictures.ts); an
// address has none, since throne never opens one. The link leads to the page itself.
import { Mount } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { pageUrl } from "../agent/page-bridge.ts"

/** A page's picture, from the address its file is served at. */
export const pictureOf = (src: string, size: "card" | "whole"): string =>
  `${src.replace(/^\/api\/pages\//, "/api/page-pictures/")}?size=${size}`

const PagePicture = Mount.makeStream(
  "PagePicture",
  { args: { src: Schema.String, title: Schema.String } },
  (node: HTMLElement, { src, title }) =>
    Stream.callback<never>(() =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const note = document.createElement("p")
          note.className = "text-13 text-muted"
          note.textContent = "Drawing its picture…"
          const picture = document.createElement("img")
          picture.className = "h-auto w-full rounded-surface border border-line"
          picture.alt = `${title}, as it looks now`
          picture.hidden = true
          picture.addEventListener("load", () => {
            picture.hidden = false
            note.remove()
          })
          picture.addEventListener("error", () => {
            picture.remove()
            note.textContent = "There is no picture of this page."
          })
          picture.src = src
          node.append(note, picture)
          return () => node.replaceChildren()
        }),
        (stop) => Effect.sync(stop),
      ),
    ),
)

export const PageStill = <M>(
  h: Html.H<M>,
  page: {
    readonly owner: string
    readonly id: string
    readonly title: string
    readonly url?: string | undefined
  },
) =>
  h.div
    .key(`still-${page.owner}-${page.id}`)
    .class("page-still flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto p-4")
    .children(
      h.div.class("flex flex-wrap items-center gap-x-3 gap-y-1 text-13 text-muted").children(
        h.span.children(
          page.url === undefined
            ? "A still picture: the page itself opens in your browser."
            : "Throne takes no picture of an address: it may be private or need a login.",
        ),
        h.a
          .class("text-accent underline")
          .attr("href", page.url ?? pageUrl(page.owner, page.id))
          .attr("target", "_blank")
          .attr("rel", "noopener noreferrer")
          .children("Open the page"),
      ),
      page.url === undefined &&
        h.div.class("flex flex-col gap-3").onMount(
          PagePicture({
            src: pictureOf(pageUrl(page.owner, page.id), "whole"),
            title: page.title,
          }),
        ),
    )
