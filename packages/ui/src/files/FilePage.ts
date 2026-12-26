// A file at an address of throne's own, `/file?path=…&host=…`, to save or look at: where
// a link to one leads from throne inside Claude (embed/links.ts). Its bytes are refused
// to a link from another site (the server's guard.ts), so the person asks for them here,
// by a press: no other site can have a file saved by linking to it.
import type { Html } from "@effect/ui/html"
import { ButtonLink } from "../ui/Button.ts"
import { HeaderBar } from "../ui/HeaderBar.ts"
import { rawUrl } from "./FilesFace.ts"

export const FilePage = <M>(h: Html.H<M>, search = window.location.search) => {
  const asked = new URLSearchParams(search)
  const path = asked.get("path") ?? ""
  const host = asked.get("host")
  return h.div.class("view flex h-full min-h-0 flex-col").children(
    HeaderBar(h, {
      title: path.slice(path.lastIndexOf("/") + 1) || "File",
      meta: host === null ? [] : [host],
    }),
    h.div.class("flex flex-col items-start gap-4 p-4").children(
      h.p
        .class("text-13 break-all text-muted")
        .children(path === "" ? "This link names no file." : path),
      path !== "" &&
        h.div.class("flex flex-wrap gap-3").children(
          ButtonLink(h, rawUrl(host, path, true), {
            kind: "primary",
            icon: "download",
            label: "Download",
            hook: "file-download",
          }).attr("download", ""),
          ButtonLink(h, rawUrl(host, path), { label: "Open" })
            .attr("target", "_blank")
            .attr("rel", "noopener noreferrer"),
        ),
    ),
  )
}
