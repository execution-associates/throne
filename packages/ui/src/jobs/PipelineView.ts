// A pipeline as it runs: its map, what is held, and the part picked on it. The
// map is the graph items follow, as throne answers it, so it is never edited
// here: only held, released or watched. A run of a pipeline
// draws the same map with the way that one item took.
import { Command, Component, Mount, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { hasTerminals } from "../machines/machines.ts"
import { clockOfNews } from "../domain/news.ts"
import { Effect, Schema, Stream } from "effect"
import { ago, elapsed, when } from "../domain/time.ts"
import { href, jobRoute, runRoute } from "../routes.ts"
import { Tag } from "../ui/Badge.ts"
import { Button, type ButtonKind } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { Skeleton } from "../ui/Loading.ts"
import { Panel } from "../ui/Panel.ts"
import { Segmented } from "../ui/Segmented.ts"
import { Tip } from "../ui/Tip.ts"
import {
  getPipeline,
  holdPipeline,
  listRevisions,
  PathStep,
  type PipelineLine,
  type PipelinePart,
  PipelineShown,
  watchPipeline,
} from "./client.ts"
import { Problem } from "./parts.ts"
import { drawn, isEnd, kindOfPart, standing, startWords, titleOf } from "./pipeline-map.ts"

const picked = "pipeline-pick"
/** The element the map is drawn in; `on("pipeline-pick")` hears each press on a box. */
const MapHost = Html.customElement({
  tag: "pipeline-map",
  events: { [picked]: Schema.Struct({ id: Schema.String }) },
})

const Tone = Schema.Literals(["good", "warn", "bad", "quiet"])
const Change = Schema.NullOr(Schema.Literals(["added", "removed"]))
const PipelineMap = Mount.make(
  "PipelineMap",
  {
    args: {
      boxes: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          kind: Schema.String,
          title: Schema.String,
          word: Schema.String,
          detail: Schema.String,
          tone: Tone,
          dim: Schema.Boolean,
          rows: Schema.Array(
            Schema.Struct({
              id: Schema.String,
              title: Schema.String,
              starts: Schema.NullOr(
                Schema.Struct({
                  by: Schema.Literals(["clock", "trigger"]),
                  words: Schema.String,
                }),
              ),
              detail: Schema.String,
              tone: Tone,
              dim: Schema.Boolean,
              change: Change,
            }),
          ),
          change: Change,
          column: Schema.Number,
        }),
      ),
      wires: Schema.Array(
        Schema.Struct({
          from: Schema.String,
          to: Schema.String,
          label: Schema.String,
          dim: Schema.Boolean,
          held: Schema.Boolean,
          busy: Schema.Boolean,
          tells: Schema.Boolean,
          change: Change,
        }),
      ),
      chosen: Schema.NullOr(Schema.String),
    },
  },
  (node: HTMLElement, _args, changes) =>
    Effect.gen(function* () {
      const flow = yield* Effect.tryPromise(() => import("./pipeline-flow.ts")).pipe(
        Effect.catch(() => Effect.succeed(null)),
      )
      if (!flow) {
        node.textContent = "Could not load the map. Reload to try again."
        node.dataset.ready = ""
        return Component.noop
      }
      const map = flow.openMap(node, (id) =>
        node.dispatchEvent(new CustomEvent(picked, { detail: { id } })),
      )
      yield* Effect.addFinalizer(() => Effect.sync(() => map.unmount()))
      yield* Stream.runForEach(changes, (args) => Effect.sync(() => map.render(args)))
      return Component.noop
    }).pipe(Effect.scoped),
)

export const PipelineMessage = UiSchema.TaggedEnum({
  Ticked: {},
  Loaded: { shown: PipelineShown },
  LoadedOther: { shown: PipelineShown },
  LoadedRevisions: { revisions: Schema.Array(Schema.Number) },
  Failed: { reason: Schema.String },
  Pressed: { id: Schema.String },
  PickedEnd: { end: Schema.NullOr(Schema.String) },
  PickedRevision: { revision: Schema.String },
  ClickedHold: { on: Schema.Boolean, line: Schema.NullOr(Schema.String) },
  ClickedWatch: { on: Schema.Boolean },
  OpenedTip: { id: Schema.String },
  ClosedTip: { id: Schema.String },
})
type PipelineMessage = typeof PipelineMessage.Type
const M = PipelineMessage

const answer = (got: Awaited<ReturnType<typeof getPipeline>>) =>
  got.ok ? M.Loaded({ shown: got.value }) : M.Failed({ reason: got.reason })

const Load = Command.make(
  "pipeline/Load",
  { args: { name: Schema.String, revision: Schema.NullOr(Schema.Number) } },
  ({ name, revision }) =>
    Effect.promise(async () => answer(await getPipeline(name, revision ?? undefined))),
)
const LoadOther = Command.make(
  "pipeline/LoadOther",
  { args: { name: Schema.String, revision: Schema.Number } },
  ({ name, revision }) =>
    Effect.promise(async () => {
      const got = await getPipeline(name, revision)
      return got.ok ? M.LoadedOther({ shown: got.value }) : M.Failed({ reason: got.reason })
    }),
)
const LoadRevisions = Command.make(
  "pipeline/LoadRevisions",
  { args: { name: Schema.String } },
  ({ name }) =>
    Effect.promise(async () => {
      const got = await listRevisions(name)
      return M.LoadedRevisions({
        revisions: got.ok
          ? got.value.revisions.filter((one) => !one.live).map((one) => one.revision)
          : [],
      })
    }),
)
const Hold = Command.make(
  "pipeline/Hold",
  { args: { name: Schema.String, on: Schema.Boolean, line: Schema.NullOr(Schema.String) } },
  ({ name, on, line }) =>
    Effect.promise(async () => answer(await holdPipeline(name, on, line ?? undefined))),
)
const Watch = Command.make(
  "pipeline/Watch",
  { args: { name: Schema.String, on: Schema.Boolean } },
  ({ name, on }) => Effect.promise(async () => answer(await watchPipeline(name, on))),
)
const reachWords: Record<string, string> = { host: "", database: "database ", program: "runs " }
/** What pressing each of the pipeline's buttons does, by its label. */
const does = {
  Hold: "New items are still collected, and wait where they are until you press Release. Nothing is lost.",
  Release: "Every waiting item goes on, once each, oldest first.",
  "Watch only":
    "Every step still runs, and scripts and pipelines inside it can still send, but this pipeline itself sends nothing to Duet, a bot, a project or a webhook. What is already waiting to be sent, digest items included, is dropped and never sent.",
  "Send for real": "Sends from now on. What passed during watch only is not sent.",
}
/** A database by its file's name: its folder says little and takes the room. */
const reached = (kind: string, name: string) =>
  `${reachWords[kind] ?? ""}${kind === "database" ? name.split("/").at(-1) : name}`

export const PipelineView = Html.component({
  name: "PipelineView",
  props: Schema.Struct({
    name: Schema.String,
    now: Schema.Number,
    /** One item's way through, on the revision it took it: nothing to press but to look. */
    path: Schema.NullOr(Schema.Array(PathStep)),
    revision: Schema.NullOr(Schema.Number),
  }),
  model: Schema.Struct({
    shown: Schema.NullOr(PipelineShown),
    other: Schema.NullOr(PipelineShown),
    revisions: Schema.Array(Schema.Number),
    error: Schema.NullOr(Schema.String),
    part: Schema.NullOr(Schema.String),
    end: Schema.NullOr(Schema.String),
    busy: Schema.Boolean,
    /** Which button's tooltip shows. */
    tip: Schema.NullOr(Schema.String),
  }),
  message: PipelineMessage,
  restore: false,
}).make({
  init: ($) => {
    const start = $.set({
      shown: null,
      other: null,
      revisions: [],
      error: null,
      part: null,
      end: null,
      busy: false,
      tip: null,
    }).run(Load.make({ name: $.props.name, revision: $.props.revision }))
    return $.props.path === null ? start.run(LoadRevisions.make({ name: $.props.name })) : start
  },
  update: {
    // Another revision's graph never changes.
    Ticked: ($) =>
      $.props.revision !== null && $.model.shown?.pipeline.live === false
        ? $
        : $.run(Load.make({ name: $.props.name, revision: $.props.revision })),
    Loaded: ($, { shown }) => $.evolve({ shown, error: null, busy: false }),
    LoadedOther: ($, { shown }) => $.evolve({ other: shown }),
    LoadedRevisions: ($, { revisions }) => $.evolve({ revisions }),
    Failed: ($, { reason }) => $.evolve({ error: reason, busy: false }),
    Pressed: ($, { id }) => $.evolve({ part: $.model.part === id ? null : id }),
    PickedEnd: ($, { end }) => $.evolve({ end }),
    PickedRevision: ($, { revision }) =>
      revision === ""
        ? $.evolve({ other: null })
        : $.run(LoadOther.make({ name: $.props.name, revision: Number(revision) })),
    ClickedHold: ($, { on, line }) =>
      $.evolve({ busy: true }).run(Hold.make({ name: $.props.name, on, line })),
    ClickedWatch: ($, { on }) =>
      $.evolve({ busy: true }).run(Watch.make({ name: $.props.name, on })),
    OpenedTip: ($, { id }) => $.evolve({ tip: id }),
    ClosedTip: ($, { id }) => ($.model.tip === id ? $.evolve({ tip: null }) : $),
  },
  subscriptions: () => [
    Subscription.make("pipeline-view", "2 seconds", (every) =>
      clockOfNews(every).pipe(Stream.map(() => M.Ticked())),
    ),
  ],
  view: (h, model) => {
    const { now, path } = h.props
    const { shown, other } = model
    if (shown === null)
      return h.div.children(
        Problem(h, model.error),
        Skeleton(h, { label: "Loading the pipeline…", rows: 3 }),
      )
    const { pipeline, parts, lines } = shown
    const { boxes, wires } = drawn(shown, {
      now,
      only: model.end,
      path,
      against: other,
    })
    const named = (id: string) => {
      const part = parts.find((one) => one.id === id)
      return part ? titleOf(part) : id
    }
    const map = MapHost(h)
      .class("job-shape pipeline-map block min-w-0 text-13 text-muted")
      .attr("aria-label", `${pipeline.name}, from what comes in to where it goes`)
      .attr("style", "min-height: 240px")
      .on(picked, ({ id }) => M.Pressed({ id }))
      .onMount(PipelineMap({ boxes, wires, chosen: model.part }))

    const fact = (label: string, value: string) =>
      h.div
        .key(label)
        .class("flex min-w-0 items-baseline gap-2 text-12")
        .children(
          h.span.class("w-meta flex-none text-muted").children(label),
          h.span.class("min-w-0 flex-1 wrap-anywhere text-ink").children(value),
        )

    const lineRow = (line: PipelineLine) => {
      const count = [
        (line.waiting ?? 0) > 0
          ? `${line.waiting} waiting${line.oldest ? `, the oldest ${ago(now, line.oldest)}` : ""}`
          : null,
        (line.running ?? 0) > 0 ? `${line.running} at work` : null,
        (line.digest_waiting ?? 0) > 0 ? `${line.digest_waiting} for the digest` : null,
        (line.failed ?? 0) > 0 ? `${line.failed} failed` : null,
        `${line.day ?? 0} today`,
      ]
        .filter((one) => one !== null)
        .join(" · ")
      const more = [
        line.on ? `only ${line.on}` : null,
        line.gather
          ? `gathered by ${line.gather.by}, ${line.gather.quiet_seconds}s quiet, ${elapsed(line.gather.most_seconds * 1000)} at most`
          : null,
        line.digest ? `digest at ${line.digest.times.join(", ")} (${line.digest.zone})` : null,
        line.expect?.within_seconds
          ? `alerts when one takes over ${elapsed(line.expect.within_seconds * 1000)}`
          : null,
        line.expect?.every_seconds
          ? `alerts when nothing comes for ${elapsed(line.expect.every_seconds * 1000)}`
          : null,
      ]
        .filter((one) => one !== null)
        .join(" · ")
      return h.div
        .key(line.id)
        .class(
          "flex min-w-0 items-center gap-3 border-t border-line pt-2 first:border-t-0 first:pt-0",
        )
        .children(
          h.div
            .class("flex min-w-0 flex-1 flex-col")
            .children(
              h.span
                .class("truncate-1 text-13 text-ink")
                .children(`${named(line.from)} → ${named(line.to)}`),
              h.span
                .class("text-12", (line.failed ?? 0) > 0 ? "text-bad" : "text-muted")
                .children(count),
              more !== "" && h.span.class("text-12 text-muted").children(more),
            ),
          path === null &&
            pipeline.held_at === null &&
            pipeline.on === true &&
            Button(h, {
              label: line.held ? "Release" : "Hold here",
              hook: "pipeline-hold-line",
              pending: model.busy,
            }).on("click", M.ClickedHold({ on: !(line.held ?? false), line: line.id })),
        )
    }

    const about = (part: PipelinePart) => {
      const into = lines.filter((one) => one.to === part.id && !clock(one.from))
      const by = lines
        .filter((one) => one.to === part.id && clock(one.from))
        .flatMap((line) => parts.filter((one) => one.id === line.from))
      const starts = startWords(by)
      const next = Math.min(...by.flatMap((one) => one.next_fire ?? []))
      const { detail } = standing(part, lines, now)
      return Panel(
        h,
        {
          title: titleOf(part),
          description:
            part.title !== undefined && part.job !== undefined
              ? `${kindOfPart(part.kind)} ${part.job}`
              : kindOfPart(part.kind),
          hook: "pipeline-part",
          key: part.id,
          actions: [
            part.job !== undefined &&
              h.a
                .class("text-12 text-accent")
                .attr("href", href(jobRoute(part.job)))
                .children("Open"),
          ],
        },
        h.div
          .class("flex flex-col gap-1")
          .children(
            fact("Now", detail),
            starts !== null &&
              fact("Starts", Number.isFinite(next) ? `${starts}, next ${when(now, next)}` : starts),
            part.reaches && part.reaches.length > 0
              ? fact("Reaches", part.reaches.map((one) => reached(one.kind, one.name)).join(", "))
              : false,
            part.rules
              ? fact(
                  "Decides",
                  `${part.rules.length} ${part.rules.length === 1 ? "rule" : "rules"}, else ${part.otherwise}`,
                )
              : false,
            part.questions && part.questions.length > 0
              ? fact(
                  "Asks",
                  hasTerminals()
                    ? `${part.model ?? "the default model"}: ${part.questions.join(", ")}`
                    : `a model of Throne's: ${part.questions.join(", ")}. How sure it says it is, is its own estimate and no measurement.`,
                )
              : false,
            part.context ? fact("Told by", part.context) : false,
          ),
        part.rules &&
          h.ol
            .class("flex flex-col gap-1 text-12 text-muted")
            .children(
              part.rules.map((rule, at) =>
                h.li
                  .key(String(at))
                  .class("flex min-w-0 items-baseline gap-2")
                  .children(
                    h.span.class("min-w-0 flex-1 truncate-1 text-ink").children(rule.name),
                    h.span.class("flex-none").children(rule.outcome),
                  ),
              ),
            ),
        into.length > 0 && h.div.class("flex flex-col gap-2").children(into.map(lineRow)),
      )
    }
    const clock = (id: string) => /^(schedule|event|started):/.test(id)
    const part = parts.find((one) => one.id === model.part)

    if (path !== null)
      return h.div.class("flex min-w-0 flex-col gap-3").children(
        Problem(h, model.error),
        map,
        h.ol.class("pipeline-path flex flex-col").children(
          path.map((step, at) => {
            const line = lines.find((one) => one.id === step.line)
            return h.li
              .key(String(at))
              .class("flex min-h-row min-w-0 items-center gap-3 border-t border-line text-12")
              .children(
                h.span
                  .class("w-meta flex-none font-mono tabular text-muted")
                  .children(`+${elapsed(Math.max(0, step.at - path[0]!.at))}`),
                h.span
                  .class("min-w-0 flex-1 truncate-1 text-13 text-ink")
                  .children(line ? `${named(line.from)} → ${named(line.to)}` : "in by a webhook"),
                step.outcome !== undefined &&
                  h.span
                    .class("truncate-1 text-muted")
                    .children(step.rule ? `${step.outcome}: ${step.rule}` : step.outcome),
                step.run !== null &&
                  h.a
                    .class("flex-none text-accent")
                    .attr("href", href(runRoute(step.run)))
                    .children("Run"),
                h.span
                  .class("flex-none", step.state === "failed" ? "text-bad" : "text-muted")
                  .attr("title", step.error ?? undefined)
                  .children(step.state === "shadow" ? "not sent, watching" : step.state),
              )
          }),
        ),
      )

    const explained = (
      hook: string,
      label: keyof typeof does,
      message: PipelineMessage,
      kind: ButtonKind = "secondary",
    ) =>
      Tip(h, {
        id: hook,
        shown: model.tip,
        onOpen: M.OpenedTip({ id: hook }),
        onClose: M.ClosedTip({ id: hook }),
        align: "end",
        describes: true,
        trigger: (tooltip) =>
          tooltip
            .trigger(Button(h, { kind, label, hook, pending: model.busy }))
            .on("click", message),
        content: h.span.class("max-w-menu whitespace-normal").children(does[label]),
      })

    const ends = parts.filter((one) => isEnd(one))
    const held = pipeline.held_at !== null
    const waiting = lines.reduce((n, one) => n + (one.held ? (one.waiting ?? 0) : 0), 0)
    const some = lines.filter((one) => one.held).length
    return h.div.class("flex min-w-0 flex-col gap-4").children(
      Problem(h, model.error),
      Panel(
        h,
        {
          title: "Pipeline",
          hook: "pipeline-panel",
          description: h.span
            .class("inline-flex items-center gap-2")
            .children(
              pipeline.on === false
                ? Tag(h, `Stopped, ${waiting} waiting`)
                : held
                  ? Tag(h, `Held, ${waiting} waiting`)
                  : some > 0
                    ? Tag(h, `${some} ${some === 1 ? "line" : "lines"} held, ${waiting} waiting`)
                    : false,
              pipeline.watch === true && Tag(h, "Watch only: nothing is sent"),
            ),
          actions: [
            pipeline.on === true &&
              explained(
                "pipeline-watch",
                pipeline.watch ? "Send for real" : "Watch only",
                M.ClickedWatch({ on: !(pipeline.watch ?? false) }),
              ),
            pipeline.on === true &&
              explained(
                "pipeline-hold",
                held || some > 0 ? "Release" : "Hold",
                M.ClickedHold({ on: !(held || some > 0), line: null }),
                held ? "primary" : "secondary",
              ),
          ],
        },
        h.div.class("flex min-w-0 flex-wrap items-center gap-3").children(
          ends.length > 1 &&
            Segmented(h, {
              label: "Leads to",
              hook: "pipeline-ends",
              items: [
                { label: "All", on: model.end === null, message: M.PickedEnd({ end: null }) },
                ...ends.map((one) => ({
                  label: one.name,
                  key: one.id,
                  on: model.end === one.id,
                  message: M.PickedEnd({ end: one.id }),
                })),
              ],
            }),
          model.revisions.length > 0 &&
            h.select
              .class(fieldClass("pipeline-compare ml-auto max-w-trunc flex-none"))
              .attr("aria-label", "Compare with")
              .value(other === null ? "" : String(other.pipeline.revision))
              .on("change", ({ value }) => M.PickedRevision({ revision: value }))
              .children(
                h.option.key("none").attr("value", "").children("Compare with…"),
                ...model.revisions
                  .slice(0, 20)
                  .map((one) =>
                    h.option
                      .key(String(one))
                      .attr("value", String(one))
                      .children(`Revision ${one}`),
                  ),
              ),
        ),
        other !== null &&
          h.p
            .class("text-12 text-muted")
            .children(
              `Green is new since revision ${other.pipeline.revision}. Dashed red was in it and is gone.`,
            ),
        map,
      ),
      part ? about(part) : false,
    )
  },
})
