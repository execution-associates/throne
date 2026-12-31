import { Effect, Schema, Stream } from "effect"
import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { request } from "../api.ts"
import { Lost } from "../linked/wire.ts"
import { inCloud, linked, linkControls } from "../linked/marker.ts"
import { href, rowRoute } from "../routes.ts"
import { Button, ButtonLink } from "../ui/Button.ts"
import { Form, FormRow } from "../ui/FormRow.ts"
import { Switch } from "../ui/Switch.ts"
import { Confirm, Empty, ErrorLine } from "./parts.ts"
import { OpenRow, Setting, SettingControl, unread } from "./Setting.ts"
import { UpdateClock } from "./UpdateClock.ts"

const View = Schema.Struct({
  current: Schema.String,
  latest: Schema.NullOr(Schema.String),
  notes: Schema.String,
  url: Schema.String,
  mode: Schema.Literals([
    "cloud",
    "source",
    "service",
    "legacy",
    "program",
    "readonly",
    "unsupported",
  ]),
  checks: Schema.Boolean,
  enabled: Schema.Boolean,
  days: Schema.Array(Schema.Number),
  time: Schema.String,
  zone: Schema.String,
  // not sent by an older machine
  waitDays: Schema.optionalKey(Schema.Number),
  dismissed: Schema.NullOr(Schema.String),
  checkingError: Schema.NullOr(Schema.String),
  unverified: Schema.NullOr(Schema.String),
  verificationError: Schema.NullOr(Schema.String),
  checkedAt: Schema.NullOr(Schema.Number),
  busy: Schema.Boolean,
  failed: Schema.Boolean,
  result: Schema.NullOr(Schema.String),
  owner: Schema.Boolean,
})
const decode = Schema.decodeUnknownSync(View)
const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
const installer =
  "curl -fsSL https://raw.githubusercontent.com/execution-associates/throne/main/install.sh | sh"

export const ThroneUpdatesMessage = UiSchema.TaggedEnum({
  Loaded: { view: View },
  Failed: { reason: Schema.String, offline: Schema.Boolean },
  Ticked: {},
  Check: {},
  Dismiss: {},
  Ask: {},
  Cancel: {},
  Update: { version: Schema.String, unverified: Schema.Boolean },
  ToggleChecks: {},
  Toggle: {},
  EditedTime: { value: Schema.String },
  EditedZone: { value: Schema.String },
  ToggleDay: { day: Schema.Number },
  Save: {},
})
const M = ThroneUpdatesMessage

export const ThroneUpdatesRequest = Command.make(
  "settings/ThroneUpdatesRequest",
  { args: { body: Schema.NullOr(Schema.String) } },
  ({ body }) =>
    Effect.promise(async () => {
      if (body !== null && linked()) {
        const write = linkControls()?.throneUpdates
        if (!write)
          return M.Failed({ reason: "Open this machine in your paired browser.", offline: false })
        try {
          return M.Loaded({ view: decode(await write(JSON.parse(body))) })
        } catch (error) {
          return M.Failed({
            reason:
              error instanceof Error && error.message
                ? error.message
                : "Check your passkey and try again.",
            offline: error instanceof Lost,
          })
        }
      }
      const answer = await request(
        body === null ? "GET" : "POST",
        "/api/throne-updates",
        body === null ? undefined : JSON.parse(body),
      )
      if (!answer.ok)
        return M.Failed({ reason: answer.reason, offline: !answer.status || answer.status >= 500 })
      try {
        return M.Loaded({ view: decode(answer.body) })
      } catch {
        return M.Failed({ reason: "Could not read the update status.", offline: false })
      }
    }),
)
const read = () => ThroneUpdatesRequest.make({ body: null })
const post = (body: Record<string, unknown>) =>
  ThroneUpdatesRequest.make({ body: JSON.stringify(body) })

/** Now and Settings read the same status. Only Settings can install a release. */
export const ThroneUpdatesPanel = Html.component({
  name: "ThroneUpdatesPanel",
  props: Schema.Struct({ open: OpenRow, note: Schema.optional(Schema.Boolean) }),
  model: Schema.Struct({
    view: Schema.NullOr(View),
    pending: Schema.NullOr(Schema.Literals(["read", "check", "update", "dismiss", "save"])),
    confirming: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String),
    reconnecting: Schema.Boolean,
    days: Schema.Array(Schema.Number),
    time: Schema.String,
    zone: Schema.String,
  }),
  message: M,
  restore: false,
}).make({
  init: ($) => {
    const start = $.set({
      view: null,
      pending: "read",
      confirming: null,
      error: null,
      reconnecting: false,
      days: [],
      time: "",
      zone: "",
    })
    return inCloud() ? start : start.run(read())
  },
  update: {
    Loaded: ($, { view }) => {
      const { pending, confirming, view: previous } = $.model
      const missingProof =
        (pending === "update" || previous?.busy) &&
        previous?.latest === view.latest &&
        view.unverified === view.latest
      return $.evolve({
        view,
        pending: null,
        confirming:
          view.checks && !view.busy && (missingProof || confirming === view.latest)
            ? view.latest
            : null,
        error: null,
        reconnecting: false,
        ...(!$.model.view || pending === "save"
          ? { time: view.time, zone: view.zone, days: view.days }
          : {}),
      })
    },
    Failed: ($, { reason, offline }) => {
      // The service can go away before the POST returns. Only retry the read.
      const reconnecting =
        offline &&
        ($.model.pending === "update" || $.model.view?.busy === true || $.model.reconnecting)
      return $.evolve({ pending: null, reconnecting, error: reconnecting ? null : reason })
    },
    Ticked: ($) => ($.model.pending ? $.model : $.evolve({ pending: "read" }).run(read())),
    Check: ($) => $.evolve({ pending: "check", error: null }).run(post({ action: "check" })),
    Dismiss: ($) =>
      $.evolve({ pending: "dismiss" }).run(
        post({ action: "dismiss", version: $.model.view?.latest }),
      ),
    Ask: ($) => $.evolve({ confirming: $.model.view?.latest ?? null }),
    Cancel: ($) => $.evolve({ confirming: null }),
    Update: ($, { version, unverified }) => {
      const { view, pending, confirming } = $.model
      if (
        pending ||
        !view?.checks ||
        version !== confirming ||
        version !== view.latest ||
        unverified !== (version === view.unverified)
      )
        return $.model
      return $.evolve({ pending: "update", error: null, confirming: null }).run(
        post({ action: "update", version, ...(unverified && { unverified }) }),
      )
    },
    ToggleChecks: ($) =>
      $.evolve({ pending: "save", error: null, confirming: null }).run(
        post({ action: "save", checks: !$.model.view?.checks }),
      ),
    Toggle: ($) =>
      $.evolve({ pending: "save", error: null }).run(
        post({ action: "save", enabled: !$.model.view?.enabled }),
      ),
    EditedTime: ($, { value }) => $.evolve({ time: value }),
    EditedZone: ($, { value }) => $.evolve({ zone: value }),
    ToggleDay: ($, { day }) => {
      const selected = $.model.days
      return $.evolve({
        days: selected.includes(day)
          ? selected.filter((d) => d !== day)
          : [...selected, day].sort((a, b) => a - b),
      })
    },
    Save: ($) => {
      const { time, zone, days, pending } = $.model
      if (pending || !days.length || !time || !zone.trim()) return $.model
      return $.evolve({ pending: "save" }).run(
        post({ action: "save", days, time, zone: zone.trim() }),
      )
    },
  },
  subscriptions: ({ model, props }) => [
    !inCloud() &&
      model.view?.mode !== "cloud" &&
      (model.reconnecting || model.view?.busy === true || props.note === true) &&
      Subscription.make(
        "refresh",
        model.reconnecting || model.view?.busy ? "3 seconds" : "15 minutes",
        (every) =>
          Stream.tick(every).pipe(
            Stream.drop(1),
            Stream.map(() => M.Ticked()),
          ),
      ),
  ],
  view: (h, model) => {
    const { view, pending, error, reconnecting } = model
    const setting = {
      section: "server" as const,
      row: "updates",
      title: "Throne updates",
      hook: "throne-updates",
      open: h.props.open,
    }
    const hidden = h.div.class("hidden")
    if (inCloud() || view?.mode === "cloud") {
      const summary = "Kept up to date for you"
      return h.props.note
        ? hidden
        : SettingControl(h, { ...setting, open: setting.open ?? null }, Empty(h, summary, true))
    }
    if (!view)
      return h.props.note
        ? hidden
        : Setting(
            h,
            { ...setting, summary: unread(error) },
            error ? ErrorLine(h, error) : Empty(h, "Reading update status…", true),
            error !== null && Button(h, { label: "Try again" }).on("click", M.Ticked()),
          )
    const { current, latest, mode, enabled, checks } = view
    const owner = view.owner && (!linked() || !!linkControls()?.throneUpdates)
    const newer = checks && latest !== null && latest !== current
    const unverified = newer && view.unverified === latest
    const major = newer && latest.split(".")[0] !== current.split(".")[0]
    const canUpdate = owner && (mode === "service" || mode === "program")
    const canSchedule = canUpdate || (owner && mode === "legacy" && enabled)
    const automaticHint =
      checks && view.verificationError && !enabled
        ? "Try turning on automatic updates again after fixing the problem."
        : major
          ? `Throne ${latest} is a major release. Update it by hand.`
          : view.waitDays
            ? `Installs a release once it is ${view.waitDays} days old. Major releases always wait for you.`
            : "Major releases always wait for you."
    const busy = view.busy || reconnecting || pending === "update"
    const disabled = pending !== null || busy
    if (h.props.note) {
      if (!owner || !newer || view.dismissed === latest || busy) return hidden
      return h.div.class("flex flex-wrap items-center gap-2 text-13 text-muted").children(
        h.span.children(`Throne ${latest} is available.`),
        ButtonLink(h, href(rowRoute("server", "updates")), {
          kind: "link",
          label: "View update",
        }),
        canUpdate &&
          !enabled &&
          !view.dismissed &&
          Switch(h, {
            on: false,
            label: "Automatic updates",
            hint: automaticHint,
            message: M.Toggle(),
            disabled,
          }),
        Button(h, { kind: "icon", icon: "close", ariaLabel: "Dismiss update" })
          .disabled(disabled)
          .on("click", M.Dismiss()),
        error !== null && ErrorLine(h, error),
        !error && canUpdate && view.verificationError && ErrorLine(h, view.verificationError),
      )
    }
    const progress = reconnecting
      ? "Reconnecting to Throne…"
      : view.busy && view.result
        ? view.result
        : "Updating Throne…"
    const summary = busy ? progress : newer ? `${current} · ${latest} available` : current
    const edited =
      model.time !== view.time ||
      model.zone.trim() !== view.zone ||
      model.days.join() !== view.days.join()
    return Setting(
      h,
      { ...setting, summary },
      busy && Empty(h, progress, true),
      !busy &&
        view.result !== null &&
        (view.failed ? ErrorLine(h, view.result) : Empty(h, view.result, true)),
      error !== null && ErrorLine(h, error),
      owner &&
        Switch(h, {
          on: checks,
          label: "Check for new versions",
          hint: checks
            ? "Throne checks GitHub once a day. Turning this off also turns off automatic updates."
            : "Throne won’t contact GitHub for updates. Turn checks on to install updates.",
          message: M.ToggleChecks(),
          disabled,
        }),
      checks && view.checkingError !== null && ErrorLine(h, view.checkingError),
      h.div.class("flex flex-wrap items-center gap-2 text-13 text-ink").children(
        `Running Throne ${current}.`,
        newer
          ? `${latest} is available.`
          : checks && view.checkedAt !== null && !view.checkingError && "Up to date.",
        checks &&
          view.checkedAt !== null &&
          h.span
            .class("text-12 text-muted")
            .children(`Checked ${new Date(view.checkedAt).toLocaleString()}`),
        owner &&
          Button(h, {
            label: pending === "check" ? "Checking…" : "Check now",
            pending: pending === "check",
          })
            .disabled(!checks || disabled || !!model.confirming)
            .on("click", M.Check()),
      ),
      newer &&
        view.notes !== "" &&
        h.p
          .class("line-clamp-3 whitespace-pre-line text-13 text-muted wrap-anywhere")
          .children(view.notes),
      newer &&
        view.url.startsWith("https://") &&
        h.a
          .class("self-start text-13 underline")
          .attr("href", view.url)
          .attr("target", "_blank")
          .attr("rel", "noopener noreferrer")
          .children("Release notes"),
      mode === "source" && Empty(h, "This copy runs from source. Update it from your checkout."),
      mode === "legacy" &&
        checks &&
        owner &&
        h.div
          .class("flex flex-col gap-2 text-13 text-muted")
          .children(
            "Paste this line into a terminal on this machine so the installer can set up the services this release needs.",
            h.code.class("select-all wrap-anywhere").children(installer),
          ),
      mode === "unsupported" &&
        Empty(
          h,
          "The installer can’t manage this service account name or home path. Update Throne by hand.",
        ),
      mode === "readonly" &&
        Empty(h, "Throne can check for updates here. Install them where you got Throne."),
      mode === "program" && Empty(h, "Updates take effect the next time you start Throne."),
      canUpdate &&
        newer &&
        !busy &&
        (model.confirming
          ? Confirm(h, {
              question: unverified
                ? `Throne couldn’t verify who built ${latest}. Installing it could run malicious code on this machine. Only continue if you trust this release.`
                : mode === "program"
                  ? `Verify and install Throne ${latest} for the next start?`
                  : `Verify and install Throne ${latest}? Throne will be away for about a minute. Your agents will keep running. A long reply may stop if the model gateway changes.`,
              yes: unverified ? `Install unverified ${latest}` : "Update now",
              confirm: M.Update({ version: latest, unverified }),
              no: "Cancel",
              cancel: M.Cancel(),
            })
          : Button(h, { kind: "primary", label: "Update now", hook: "self-start" })
              .disabled(disabled)
              .on("click", M.Ask())),
      checks &&
        canSchedule &&
        !error &&
        view.verificationError &&
        ErrorLine(h, view.verificationError),
      canSchedule &&
        Switch(h, {
          on: checks && enabled,
          label: "Automatic updates",
          hint: automaticHint,
          message: M.Toggle(),
          disabled: !checks || disabled || !!model.confirming,
        }),
      canSchedule &&
        checks &&
        enabled &&
        h.form
          .class("flex flex-col gap-3 border-t border-line pt-3")
          .attr("aria-label", "When Throne updates run")
          .on("submit", M.Save(), { preventDefault: true })
          .children(
            Empty(h, "Throne waits up to three hours for agents to be idle."),
            h.fieldset
              .class("flex min-w-0 flex-col gap-3")
              .disabled(disabled || !!model.confirming)
              .children(
                Form(
                  h,
                  FormRow(
                    h,
                    { label: "Days" },
                    ...days.map((label, day) =>
                      Button(h, { label, pressed: model.days.includes(day) })
                        .key(label)
                        .on("click", M.ToggleDay({ day })),
                    ),
                    !model.days.length && ErrorLine(h, "Choose at least one day."),
                  ),
                  ...UpdateClock(h, model, h.id("time"), h.id("zone"), M.EditedTime, M.EditedZone),
                ),
                Button(h, {
                  type: "submit",
                  kind: "primary",
                  label: "Save",
                  hook: "self-start",
                }).disabled(!edited || !model.days.length || !model.time || !model.zone.trim()),
              ),
          ),
    )
  },
})
