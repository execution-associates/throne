// A new job: its name and what it starts from, then its Code tab.
import { Command, Router, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { AppRoute, href, JobStarter, jobNewRoute, jobRoute, jobsRoute } from "../routes.ts"
import { loadAgentDefaults, loadHarnesses } from "../client.ts"
import { availableDefault, effortsFor } from "../domain/effort.ts"
import { inCloud } from "../linked/marker.ts"
import { EffortSelect } from "../ui/EffortSelect.ts"
import { Bar } from "../ui.ts"
import { Button } from "../ui/Button.ts"
import { areaClass, fieldClass } from "../ui/Field.ts"
import { Panel } from "../ui/Panel.ts"
import { cx } from "../ui/cx.ts"
import { createJob, listJobs } from "./client.ts"
import { bodyClass, pageClass, Problem } from "./parts.ts"
import { agentScript, freshName, starters } from "./spec.ts"

export const JobNewMessage = UiSchema.TaggedEnum({
  LoadedNames: { names: Schema.Array(Schema.String) },
  Typed: { field: Schema.Literals(["name", "description"]), value: Schema.String },
  LoadedEfforts: { levels: Schema.Array(Schema.String), effort: Schema.String },
  PickedEffort: { effort: Schema.String },
  Submitted: {},
  Made: { name: Schema.String },
  Failed: { reason: Schema.String },
})
type JobNewMessage = typeof JobNewMessage.Type

const LoadNames = Command.make("jobNew/LoadNames", {}, () =>
  Effect.promise(async () => {
    const got = await listJobs()
    return JobNewMessage.LoadedNames({ names: got.ok ? got.value.jobs.map((one) => one.name) : [] })
  }),
)

const LoadEfforts = Command.make("jobNew/LoadEfforts", {}, () =>
  Effect.promise(async () => {
    const [read, defaults] = await Promise.all([loadHarnesses(""), loadAgentDefaults()])
    const own = read.ok ? read.value.find((one) => one.id === "claude-sdk") : undefined
    const levels = own
      ? effortsFor(
          own,
          availableDefault(own, defaults.ok ? (defaults.value.claudeModel ?? "") : ""),
        )
      : []
    const effort = defaults.ok ? (defaults.value.claudeEffort ?? "") : ""
    return JobNewMessage.LoadedEfforts({ levels, effort: levels.includes(effort) ? effort : "" })
  }),
)

const codeOf = (starter: JobStarter, effort: string) =>
  starter === "agent" && inCloud() ? agentScript(effort) : starters[starter].spec.code

const Create = Command.make(
  "jobNew/Create",
  {
    args: {
      name: Schema.String,
      description: Schema.String,
      starter: JobStarter,
      effort: Schema.String,
    },
  },
  ({ name, description, starter, effort }) =>
    Effect.promise(async () => {
      const spec = starters[starter].spec
      const got = await createJob({
        name,
        ...(description.trim() === "" ? {} : { description }),
        code: codeOf(starter, effort),
        ...(spec.dependencies === undefined ? {} : { dependencies: spec.dependencies }),
        ...(spec.settings === undefined ? {} : { settings: spec.settings }),
      })
      return got.ok
        ? JobNewMessage.Made({ name: got.value.job.name })
        : JobNewMessage.Failed({ reason: got.reason })
    }),
)

const go = (route: AppRoute) => Router.replace(AppRoute, route).pipe(Command.asNoop)

export const JobNew = Html.component({
  name: "JobNew",
  props: Schema.Struct({ starter: JobStarter }),
  model: Schema.Struct({
    name: Schema.String,
    /** Whether the name is still the one made up from the starter. */
    named: Schema.Boolean,
    levels: Schema.Array(Schema.String),
    effort: Schema.String,
    description: Schema.String,
    error: Schema.NullOr(Schema.String),
    saving: Schema.Boolean,
  }),
  message: JobNewMessage,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      name: starters[$.props.starter].name,
      named: false,
      levels: [],
      effort: "",
      description: "",
      error: null,
      saving: false,
    })
      .run(LoadNames.make())
      .run(...($.props.starter === "agent" && inCloud() ? [LoadEfforts.make()] : [])),
  update: {
    LoadedEfforts: ($, { levels, effort }) => $.evolve({ levels, effort }),
    PickedEffort: ($, { effort }) => $.evolve({ effort }),
    LoadedNames: ($, { names }) =>
      $.model.named ? $ : $.evolve({ name: freshName(starters[$.props.starter].name, names) }),
    Typed: ($, { field, value }) =>
      field === "name" ? $.evolve({ name: value, named: true }) : $.evolve({ description: value }),
    Submitted: ($) =>
      $.model.name.trim() === ""
        ? $.evolve({ error: "A job needs a name." })
        : $.evolve({ saving: true, error: null }).run(
            Create.make({
              name: $.model.name.trim(),
              description: $.model.description,
              starter: $.props.starter,
              effort: $.model.effort,
            }),
          ),
    Made: ($, { name }) => $.evolve({ saving: false }).run(go(jobRoute(name, "code"))),
    Failed: ($, { reason }) => $.evolve({ error: reason, saving: false }),
  },
  view: (h, model) => {
    const starter = h.props.starter
    return h.div.class(pageClass, "job-new").children(
      Bar(h, { title: "New job", back: { href: href(jobsRoute()), label: "Jobs" } }),
      h.div.class(bodyClass).children(
        Problem(h, model.error),
        Panel(
          h,
          { title: "Start from", hook: "job-new-starters" },
          h.div.class("grid grid-cols-2 gap-2 max-md:grid-cols-1").children(
            ...(Object.keys(starters) as Array<JobStarter>).map((one) =>
              h.a
                .key(one)
                .class(
                  cx(
                    "flex min-w-0 flex-col gap-1 rounded-surface border px-3 py-2 no-underline",
                    one === starter
                      ? "border-accent bg-accent-tint"
                      : "border-line hover:border-faint hover:bg-hover",
                  ),
                )
                .attr("href", href(jobNewRoute(one)))
                .attr("aria-current", one === starter ? "true" : undefined)
                .children(
                  h.span.class("text-13 font-medium text-strong").children(starters[one].label),
                  h.span.class("text-12 text-muted").children(starters[one].blurb),
                ),
            ),
          ),
          starter === "agent" &&
            model.levels.length > 0 &&
            h.label.class("flex flex-col gap-1 text-12 text-muted").children(
              "Thinking effort",
              EffortSelect(h, model.levels, model.effort, (effort) =>
                JobNewMessage.PickedEffort({ effort }),
              ),
            ),
          h.pre
            .class(
              "max-h-log overflow-auto whitespace-pre rounded-surface bg-surface-deep p-3 font-mono text-12 text-ink",
            )
            .children(codeOf(starter, model.effort)),
        ),
        h.form
          .class("flex max-w-prose flex-col gap-3")
          .attr("novalidate", "")
          .on("submit", JobNewMessage.Submitted(), { preventDefault: true })
          .children(
            h.label.class("flex flex-col gap-1 text-12 text-muted").children(
              "Name",
              h.input
                .class(fieldClass("font-mono"))
                .attr("aria-label", "Name")
                .attr("autofocus", "")
                .value(model.name)
                .on("input", ({ value }) => JobNewMessage.Typed({ field: "name", value })),
            ),
            h.label.class("flex flex-col gap-1 text-12 text-muted").children(
              "Description",
              h.textarea
                .class(areaClass())
                .attr("rows", "3")
                .attr("aria-label", "Description")
                .attr("placeholder", "Backs up the database to R2")
                .value(model.description)
                .on("input", ({ value }) => JobNewMessage.Typed({ field: "description", value })),
            ),
            h.div.class("flex gap-2").children(
              Button(h, {
                kind: "primary",
                type: "submit",
                label: model.saving ? "Making it…" : "Make the job",
                pending: model.saving,
                hook: "job-new-create",
              }),
            ),
            h.p
              .class("text-12 text-muted")
              .children(
                "Making it installs its packages; its Code tab opens next, to change the script and run it.",
              ),
          ),
      ),
    )
  },
})
