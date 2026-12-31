// What throne itself connects to, listed under Apps after the MCP servers: the calendar, Cloudflare
// and, where agents are in the cloud, their browser. Each row leads to a page of its own.
import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { request } from "../api.ts"
import { BuiltIn, builtInRoute, href } from "../routes.ts"
import { loadCalendar } from "../settings/client.ts"
import { hasRow, settingsRowOf } from "../settings/rows.ts"
import { Icon } from "../icons.ts"
import { Mark } from "../ui.ts"

const Standing = Schema.Struct({
  /** Null: it could not be read. */
  calendar: Schema.NullOr(Schema.Boolean),
  cloudflare: Schema.NullOr(Schema.Boolean),
})
export const BuiltInsMessage = UiSchema.TaggedEnum({ Read: { standing: Standing } })
const decodeAccounts = Schema.decodeUnknownOption(
  Schema.Struct({ accounts: Schema.Array(Schema.Unknown) }),
)
export const ReadBuiltIns = Command.make("connections/ReadBuiltIns", {}, () =>
  Effect.promise(async () => {
    const [calendar, shares] = await Promise.all([
      hasRow("connections", "calendar") ? loadCalendar() : null,
      hasRow("connections", "cloudflare") ? request("GET", "/api/shares") : null,
    ])
    const accounts = shares?.ok ? decodeAccounts(shares.body) : undefined
    return BuiltInsMessage.Read({
      standing: {
        calendar: calendar?.ok ? calendar.value.url !== "" : null,
        cloudflare: accounts?._tag === "Some" ? accounts.value.accounts.length > 0 : null,
      },
    })
  }),
)

const about: Record<BuiltIn, string> = {
  "shared-pages": "Links to shared pages and docs",
  "own-chrome": "Sites you allow in this browser",
  browser: "Where your agents open websites",
  calendar: "The next meeting, on Now",
  cloudflare: "Sharing Pages and Docs",
}

export const BuiltIns = Html.component({
  name: "BuiltIns",
  props: Schema.Struct({ query: Schema.String }),
  model: Schema.Struct({ standing: Schema.NullOr(Standing) }),
  message: BuiltInsMessage,
  restore: false,
}).make({
  init: ($) => $.set({ standing: null }).run(ReadBuiltIns.make()),
  update: { Read: ($, { standing }) => $.set({ standing }) },
  view: (h, { standing }) => {
    const query = h.props.query.trim().toLowerCase()
    const rows = BuiltIn.literals.flatMap((id) => {
      const row = settingsRowOf("connections", id)
      return row !== undefined &&
        hasRow("connections", id) &&
        `${row.title} ${about[id]} ${row.words.join(" ")}`.toLowerCase().includes(query)
        ? [{ id, title: row.title }]
        : []
    })
    return h.div.class("min-w-0").children(
      rows.length > 0 && [
        h.h3
          .key("heading")
          .class("pt-3 pb-1 text-11 font-medium tracking-wide text-muted uppercase")
          .children("Built into Throne"),
        h.ul.key("rows").children(
          rows.map(({ id, title }) => {
            const set =
              id === "browser"
                ? true
                : id === "own-chrome" || id === "shared-pages"
                  ? null
                  : standing?.[id]
            return h.li.key(id).children(
              h.a
                .class(
                  "row-link flex min-h-row min-w-0 items-center gap-2 border-t border-faint text-13 no-underline hover:bg-hover",
                )
                .attr("href", href(builtInRoute(id)))
                .children(
                  Mark(h, set === true ? "connected" : "quiet", false),
                  h.span.class("truncate-1 mr-auto font-medium text-strong").children(title),
                  h.span
                    .class("truncate-1 text-12 text-muted")
                    .children(set === false ? "Not set up" : about[id]),
                  Icon(h, "onward", { small: true }),
                ),
            )
          }),
        ),
      ],
    )
  },
})
