// The ways to a bot from outside that a throne in the cloud has (packages/cloud/src/bots/channels.ts):
// Telegram and Slack, and who wrote there. Whoever does is answered once the person lets them in.
import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { request } from "../api.ts"
import { State } from "../settings/parts.ts"
import { Button } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { Hint } from "../ui/FormRow.ts"
import { Loading } from "../ui/Loading.ts"
import { Panel, PanelStack } from "../ui/Panel.ts"

const Kind = Schema.Literals(["telegram", "slack"])
const names = { telegram: "Telegram", slack: "Slack" } as const
const Channel = Schema.Struct({
  id: Schema.String,
  kind: Kind,
  name: Schema.String,
  problem: Schema.NullOr(Schema.String),
  /** What Slack is told to send its events to. */
  url: Schema.NullOr(Schema.String),
  callers: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      state: Schema.Literals(["asked", "in", "out"]),
    }),
  ),
})
const Channels = Schema.Array(Channel)

export const BotChannelsMessage = UiSchema.TaggedEnum({
  Loaded: { channels: Channels },
  Failed: { reason: Schema.String },
  PickedKind: { kind: Kind },
  Typed: { field: Schema.Literals(["token", "signing"]), value: Schema.String },
  ClickedConnect: {},
  Connected: {},
  ClickedRemove: { id: Schema.String },
  ClickedLet: { id: Schema.String, caller: Schema.String, in: Schema.Boolean },
})
const M = BotChannelsMessage

const at = (bot: string, rest = "") => `/api/bots/${encodeURIComponent(bot)}/channels${rest}`
export const LoadBotChannels = Command.make(
  "bot/LoadChannels",
  { args: { bot: Schema.String } },
  ({ bot }) =>
    Effect.promise(async () => {
      const answer = await request("GET", at(bot))
      if (!answer.ok) return M.Failed({ reason: answer.reason })
      try {
        const { channels } = answer.body as { channels: unknown }
        return M.Loaded({ channels: Schema.decodeUnknownSync(Channels)(channels) })
      } catch {
        return M.Failed({ reason: "throne's answer made no sense" })
      }
    }),
)
export const ChangeBotChannels = Command.make(
  "bot/ChangeChannels",
  { args: { method: Schema.String, path: Schema.String, body: Schema.Unknown } },
  ({ method, path, body }) =>
    Effect.promise(async () => {
      const answer = await request(method, path, body ?? undefined)
      return answer.ok ? M.Connected() : M.Failed({ reason: answer.reason })
    }),
)

export const BotChannels = Html.component({
  name: "BotChannels",
  props: Schema.Struct({ bot: Schema.String }),
  model: Schema.Struct({
    channels: Schema.NullOr(Channels),
    kind: Kind,
    token: Schema.String,
    signing: Schema.String,
    busy: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  }),
  message: BotChannelsMessage,
  // What is typed here is a secret: a page that is gone back to has none of it.
  restore: false,
}).make({
  init: ($) =>
    $.set({
      channels: null,
      kind: "telegram",
      token: "",
      signing: "",
      busy: false,
      error: null,
    }).run(LoadBotChannels.make({ bot: $.props.bot })),
  update: {
    Loaded: ($, { channels }) => $.evolve({ channels }),
    Failed: ($, { reason }) => $.evolve({ busy: false, error: reason }),
    PickedKind: ($, { kind }) => $.evolve({ kind, token: "", signing: "", error: null }),
    Typed: ($, { field, value }) => $.evolve({ [field]: value }),
    ClickedConnect: ($) => {
      const { kind, token, signing, busy } = $.model
      if (busy || token.trim() === "") return $.model
      return $.evolve({ busy: true, error: null }).run(
        ChangeBotChannels.make({
          method: "POST",
          path: at($.props.bot),
          body: { kind, token, ...(kind === "slack" ? { signing_secret: signing } : {}) },
        }),
      )
    },
    Connected: ($) =>
      $.evolve({ busy: false, token: "", signing: "", error: null }).run(
        LoadBotChannels.make({ bot: $.props.bot }),
      ),
    ClickedRemove: ($, { id }) =>
      $.run(
        ChangeBotChannels.make({ method: "DELETE", path: at($.props.bot, `/${id}`), body: null }),
      ),
    ClickedLet: ($, { id, caller, in: may }) =>
      $.run(
        ChangeBotChannels.make({
          method: "PUT",
          path: at($.props.bot, `/${id}/callers`),
          body: { caller, in: may },
        }),
      ),
  },
  view: (h, model) => {
    const { bot } = h.props
    if (model.channels === null)
      return Panel(
        h,
        { title: "Channels" },
        model.error === null
          ? Loading(h, "Loading its channels…")
          : h.p.class("text-13 text-bad").attr("role", "alert").children(model.error),
      )
    const secret = (field: "token" | "signing", label: string) =>
      h.label
        .key(field)
        .class("flex min-w-0 flex-col gap-1 text-12 font-medium text-strong")
        .children(
          label,
          h.input
            .class(fieldClass("font-mono"))
            .attr("type", "password")
            .attr("autocomplete", "off")
            .value(model[field])
            .on("input", ({ value }) => M.Typed({ field, value })),
        )
    return PanelStack(
      h,
      ...model.channels.map((one) =>
        Panel(
          h,
          {
            key: one.id,
            title: `${names[one.kind]}: ${one.name}`,
            actions: [
              Button(h, { label: "Remove", ariaLabel: `Remove ${one.name}` }).on(
                "click",
                M.ClickedRemove({ id: one.id }),
              ),
            ],
          },
          one.problem !== null && State(h, "error", one.problem),
          one.url !== null &&
            h.p
              .class("text-13 text-ink wrap-anywhere")
              .children(
                "In the Slack app, under Event Subscriptions, set this as the request URL and add the bot event message.im: ",
                h.code.class("font-mono text-12 text-strong select-all").children(one.url),
              ),
          one.callers.length === 0
            ? Hint(h, "Nobody has written yet.")
            : h.ul.class("flex flex-col gap-2").children(
                one.callers.map((who) =>
                  h.li
                    .key(who.id)
                    .class("flex flex-wrap items-center gap-2 text-13")
                    .children(
                      h.span.class("min-w-0 flex-1 text-strong wrap-anywhere").children(who.name),
                      h.span
                        .class("text-12 text-muted")
                        .children(
                          { asked: "waits for you", in: "let in", out: "not let in" }[who.state],
                        ),
                      who.state !== "in" &&
                        Button(h, { label: "Let in", ariaLabel: `Let ${who.name} in` }).on(
                          "click",
                          M.ClickedLet({ id: one.id, caller: who.id, in: true }),
                        ),
                      who.state !== "out" &&
                        Button(h, {
                          label: who.state === "in" ? "Shut out" : "No",
                          ariaLabel: `Shut ${who.name} out`,
                        }).on("click", M.ClickedLet({ id: one.id, caller: who.id, in: false })),
                    ),
                ),
              ),
        ),
      ),
      Panel(
        h,
        {
          title: "Connect a channel",
          description: `Whoever writes to ${bot} there gets no answer until you let them in. Then they have a conversation of their own with it, which sees nothing of yours and goes by what is in its folder for-others.`,
        },
        h.div
          .class("flex flex-wrap gap-2")
          .attr("role", "group")
          .attr("aria-label", "Kind")
          .children(
            Kind.literals.map((kind) =>
              Button(h, { label: names[kind] })
                .attr("aria-pressed", kind === model.kind ? "true" : "false")
                .class(kind === model.kind && "border-accent text-strong")
                .on("click", M.PickedKind({ kind })),
            ),
          ),
        secret("token", model.kind === "telegram" ? "Bot token" : "Bot user OAuth token"),
        model.kind === "slack" && secret("signing", "Signing secret"),
        Hint(
          h,
          model.kind === "telegram"
            ? "Make a bot with @BotFather in Telegram and paste the token it gives you."
            : "Of a Slack app of yours with the scopes chat:write and im:history, installed to your workspace.",
        ),
        model.error !== null &&
          h.p.class("text-13 text-bad").attr("role", "alert").children(model.error),
        h.div.children(
          Button(h, {
            kind: "primary",
            label: model.busy ? "Connecting…" : "Connect",
            pending: model.busy,
          })
            .disabled(
              model.busy ||
                model.token.trim() === "" ||
                (model.kind === "slack" && model.signing.trim() === ""),
            )
            .on("click", M.ClickedConnect()),
        ),
      ),
    )
  },
})
