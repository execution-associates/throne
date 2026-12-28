// What throne shows of a page inside Claude where it cannot be the page itself: its
// picture, which the server draws (page-pictures.ts), or for an address, which throne
// never opens and Claude's panel cannot load, the way to it.
import type { Html } from "effect/ui/html"
import { linked } from "../linked/marker.ts"

/** A page's picture, from the address its file is served at. */
export const pictureOf = (src: string, size: "card" | "whole"): string =>
  `${src.replace(/^\/api\/pages\//, "/api/page-pictures/")}?size=${size}`

export const PageStill = <M>(
  h: Html.H<M>,
  page: {
    readonly owner: string
    readonly id: string
    readonly title: string
    readonly url: string
  },
) =>
  h.div
    .key(`still-${page.owner}-${page.id}`)
    .class("page-still flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto p-4")
    .children(
      h.p
        .class("text-13 text-muted")
        .children(
          `This page is a web address, which ${linked() ? "this app" : "Claude's panel"} cannot show.`,
        ),
      h.a
        .class("text-13 text-accent underline")
        .attr("href", page.url)
        .attr("target", "_blank")
        .attr("rel", "noopener noreferrer")
        .children("Open the page"),
    )
