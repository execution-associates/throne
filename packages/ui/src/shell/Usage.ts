import { inCloud, linkControls } from "../linked/marker.ts"
import { Button } from "../ui/Button.ts"
import { Tide } from "../spindrift/Tide.ts"
import type { Html } from "effect/ui/html"
import type { HostStats, HostTopList, UsageLimit, UsageProvider } from "../domain/world.ts"
import { AppMessage } from "../messages.ts"
import type { AppModel } from "../model.ts"
import { Gauge, GaugeBar } from "../ui/Gauge.ts"
import { Loading } from "../ui/Loading.ts"
import { Tip } from "../ui/Tip.ts"

// The usage line along the foot of the main view, ported from the current
// app's components/UsageFooter.tsx: per provider, each quota window as
// `LABEL (pace ring) nn%`. The ring's fill is usage and its tick how far
// through the window the clock is; fill past the tick is burning faster
// than the clock. The ring shows at every width, since the percentage alone
// says nothing of where the limit is; where the footer is tight only the
// provider's name shortens. Its tip has the same as a bar, with the figures.

/** "5-Hour Block" is 5H, "Opus Weekly" is OPUS, "Weekly Limit" is WK: as UsageFooter.tsx shortens them. */
export const shortLabel = (label: string): string => {
  const l = label.toLowerCase()
  if (l.includes("5-hour") || l === "session" || l.startsWith("5h")) return "5H"
  if (l.includes("7-day")) return "7D"
  if (l.endsWith(" limit")) {
    const base = label.slice(0, -" Limit".length)
    return /weekly/i.test(base) ? "WK" : base.toUpperCase()
  }
  if (l.endsWith(" weekly")) return label.slice(0, -" Weekly".length).toUpperCase()
  if (l === "weekly" || l === "week") return "WK"
  return label.toUpperCase()
}

const shortNames: Record<string, string> = { "Claude Code": "CLAUDE", Codex: "CODEX" }

/** A limit that counts one model's use ("Fable Weekly"), not the whole plan's. */
const ofOneModel = (label: string): boolean => /\S weekly$/i.test(label)

/**
 * A limit's label beside its provider's others: where one of them counts a
 * single model, the plan's own week reads ALL, so the two are told apart
 * ("ALL 70% · FABLE 35%", not "7D 70% · FABLE 35%").
 */
export const labelAmong = (limit: UsageLimit, limits: ReadonlyArray<UsageLimit>): string => {
  const short = shortLabel(limit.label)
  const whole = short === "7D" || short === "WK"
  return whole && limits.some((one) => ofOneModel(one.label)) ? "ALL" : short
}

/** Figures older than this are marked: the server reads them every five minutes. */
const staleMs = 15 * 60_000

/** How old a provider's figures are ("4h old"), or "" while they are current. */
export const ageText = (provider: UsageProvider, now: number): string => {
  const age = provider.asOf === undefined ? 0 : now - Date.parse(provider.asOf)
  if (!(age > staleMs)) return ""
  const minutes = Math.floor(age / 60_000)
  if (minutes < 60) return `${minutes}m old`
  const hours = Math.floor(minutes / 60)
  return hours < 48 ? `${hours}h old` : `${Math.floor(hours / 24)}d old`
}

/** Beside a provider's meters when its figures are old, since they look current otherwise. */
const Age = (h: Html.H<AppMessage>, provider: UsageProvider, now: number) => {
  const age = ageText(provider, now)
  return (
    age !== "" &&
    h.span
      .class("usage-age text-warn")
      .attr("title", `Usage could not be read since; these are ${provider.name}'s last figures`)
      .children(age)
  )
}

/** How far through its window a limit is, read against the ticking clock. */
const elapsedOf = (limit: UsageLimit, now: number): number => {
  if (!limit.resetsAt || limit.windowMs === undefined) return limit.elapsedPct
  const left = Date.parse(limit.resetsAt) - now
  return Math.max(0, Math.min(100, Math.round(100 - (left / limit.windowMs) * 100)))
}

const pad = (n: number) => String(n).padStart(2, "0")

const resetText = (limit: UsageLimit, now: number): string => {
  if (!limit.resetsAt) return ""
  const reset = Date.parse(limit.resetsAt)
  if (limit.countdown) {
    const minutes = Math.max(0, Math.round((reset - now) / 60000))
    return minutes < 60
      ? `Resets in ${minutes}m`
      : `Resets in ${Math.floor(minutes / 60)}h ${minutes % 60}m`
  }
  const date = new Date(reset)
  const day = date.toLocaleDateString("en-US", { weekday: "short" })
  return `Resets ${day} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** Pace in words, as the current tooltip says it: lib/usage.ts's `pace`. */
const paceText = (limit: UsageLimit, elapsed: number): string => {
  if (elapsed <= 0) return ""
  if (limit.percent > elapsed) {
    const projected =
      elapsed >= 10 ? Math.min(999, Math.round((limit.percent / elapsed) * 100)) : null
    return projected !== null
      ? `Ahead of pace: ${elapsed}% through, on track for ${projected}% at reset`
      : `Ahead of pace: ${limit.percent}% used at ${elapsed}% through`
  }
  return `On pace: ${elapsed}% through the window`
}

/** The same in the tip, whose bar has the figures: only the verdict. */
const paceNote = (limit: UsageLimit, elapsed: number): string => {
  if (elapsed <= 0) return ""
  if (limit.percent <= elapsed) return "On pace"
  return elapsed >= 10
    ? `On track for ${Math.min(999, Math.round((limit.percent / elapsed) * 100))}% at reset`
    : "Ahead of pace"
}

const level = (percent: number) => (percent >= 90 ? "bad" : percent >= 70 ? "warn" : "ok")

const levelTone = { bad: "text-bad", warn: "text-warn", ok: "text-ink" } as const

// Below 1200px the footer is under about 1000px wide: the bars and the full
// name go, the metrics join with slashes.
const wideOnly = "max-lg:hidden"
const narrowOnly = "hidden max-lg:inline"

const Metric = (
  h: Html.H<AppMessage>,
  /** Its provider's name: Claude Code and Codex both have a 5-Hour Block. */
  provider: string,
  limit: UsageLimit,
  now: number,
  tip: string | null,
  /** Its short label, as it reads beside its provider's others. */
  label: string,
  where = "usage",
  /** The phone's strip: a size up, and a tap opens the details. */
  compact = false,
) => {
  const elapsed = elapsedOf(limit, now)
  const p = Math.max(0, Math.min(100, limit.percent))
  const onPace = Math.min(p, elapsed)
  const reset = resetText(limit, now)
  const pace = paceText(limit, elapsed)
  const tone = level(limit.percent)
  const id = `${where}:${provider}:${limit.label}`
  return Tip(h, {
    id,
    shown: tip,
    onOpen: AppMessage.OpenedTip({ id }),
    onClose: AppMessage.ClosedTip({ id }),
    align: "start",
    popupClass: "w-tip flex-col items-stretch gap-1 py-2",
    // A tablet shows the footer and has no hover.
    tap: true,
    trigger: (tooltip) =>
      tooltip
        .trigger(
          h.button.class(
            "metric inline-flex items-center gap-2 font-mono uppercase tracking-label text-muted max-lg:gap-1",
            // The phone's strip reads a size up: it is the only place a phone shows usage.
            compact ? "text-12" : "text-11",
          ),
        )
        .attr("type", "button")
        .attr(
          "aria-label",
          [`${provider}, ${limit.label}`, `${limit.percent}%`, reset, pace]
            .filter((one) => one !== "")
            .join(". "),
        )
        .children(
          h.span.class("metric-label").children(label),
          h.span
            .class("pace relative inline-block size-4 flex-none")
            .attr("aria-hidden", "true")
            .children(
              h.span
                .class("gauge gauge-pace block size-4 rounded-full")
                .style({ "--on": `${onPace}%`, "--gauge": `${p}%` }),
              // The clock: a tick across the ring, turned to how far through the window it is.
              h.span
                .class("pace-notch absolute inset-0")
                .style({ rotate: `${elapsed * 3.6}deg` })
                .children(
                  h.span.class(
                    "absolute -top-0.5 left-1/2 h-2 w-px -translate-x-1/2 bg-strong ring-1 ring-surface-deep",
                  ),
                ),
            ),
          h.span
            .class("metric-pct", levelTone[tone])
            .attr("data-level", tone)
            .children(`${limit.percent}%`),
        ),
    content: [
      h.span
        .class("tip-title font-medium text-strong")
        .children(
          `${provider} · ${limit.label}${label === "ALL" ? ", all models" : ofOneModel(limit.label) ? " only" : ""}`,
        ),
      // Used, as the fill; how far through the window the clock is, as the notch.
      h.span
        .class("pace-bar relative my-1 block h-2")
        .attr("aria-hidden", "true")
        .children(
          h.span
            .class("gauge-bar-pace block h-2 rounded-full")
            .style({ "--on": `${onPace}%`, "--gauge": `${p}%` }),
          elapsed >= 0 &&
            h.span
              .class("pace-bar-notch absolute inset-y-0 w-px bg-strong ring-1 ring-surface-deep")
              .style({ left: `${elapsed}%` }),
        ),
      h.span
        .class("flex justify-between gap-4")
        .children(
          h.span
            .class("pace-bar-used", levelTone[tone])
            .attr("data-level", tone)
            .children(`${limit.percent}% used`),
          elapsed >= 0 &&
            h.span.class("pace-bar-through text-muted").children(`${elapsed}% through`),
        ),
      reset !== "" || pace !== ""
        ? h.span
            .class("flex justify-between gap-4 text-muted")
            .children(h.span.children(reset), h.span.children(paceNote(limit, elapsed)))
        : false,
    ],
  })
}

const Provider = (
  h: Html.H<AppMessage>,
  provider: UsageProvider,
  now: number,
  tip: string | null,
  where = "usage",
) =>
  h.span
    .key(provider.name)
    .class("usage-provider inline-flex items-center gap-3 max-lg:gap-2")
    .children(
      h.span
        .class("usage-name font-medium text-strong")
        .attr("title", provider.plan ? `${provider.name} · ${provider.plan}` : provider.name)
        .children(
          h.span.class("usage-name-full", wideOnly).children(provider.name),
          h.span
            .class("usage-name-short", narrowOnly)
            .children(shortNames[provider.name] ?? provider.name.toUpperCase()),
        ),
      provider.limits.map((limit) =>
        Metric(h, provider.name, limit, now, tip, labelAmong(limit, provider.limits), where),
      ),
      Age(h, provider, now),
    )

/** One provider's reading, or a dash until the server has one. */
const reading = (model: AppModel, name: string): UsageProvider =>
  model.world.usage.find((one) => one.name === name) ?? {
    name,
    limits: [],
    err: "not available yet",
  }

/** What the footer and the phone's strip show: Claude Code's quotas, and Codex's when it is on. */
const providers = (model: AppModel): ReadonlyArray<UsageProvider> =>
  [
    reading(model, "Claude Code"),
    ...(model.appearance.codexUsage === true ? [reading(model, "Codex")] : []),
    // With no figure to show (nobody signed in to it here, or none read yet) it is left out.
  ].filter((one) => one.limits.length > 0)

/**
 * A phone's thin usage bar above its tab bar, on every page: the footer's meters (the
 * footer is hidden there), compact, each tappable for its details. Each
 * provider is a group led by its name, a rule between groups, centred; where they do
 * not all fit, the bar scrolls sideways.
 */
export const UsageStrip = (h: Html.H<AppMessage>, model: AppModel) =>
  providers(model).length > 0 &&
  h.div
    .class(
      "usage-strip flex h-8 flex-none items-center justify-center-safe gap-2 overflow-x-auto scrollbar-none border-t border-line bg-plate-deep px-page",
      // No letter spacing here: two providers' meters fit a 390px phone without it.
      "font-mono text-12 uppercase whitespace-nowrap text-muted md:hidden",
    )
    .attr("aria-label", "Usage")
    .children(
      providers(model).map((provider, at) =>
        h.span
          .key(provider.name)
          .class(
            "usage-group inline-flex flex-none items-center gap-2",
            at > 0 && "border-l border-line pl-2",
          )
          .attr("role", "group")
          .attr("aria-label", provider.name)
          .children(
            h.span
              .class("usage-name font-medium text-strong")
              .children(shortNames[provider.name] ?? provider.name.toUpperCase()),
            provider.limits.map((limit) =>
              Metric(
                h,
                provider.name,
                limit,
                model.now,
                model.tip,
                labelAmong(limit, provider.limits),
                "strip",
                true,
              ),
            ),
            Age(h, provider, model.now),
          ),
      ),
    )

const hostReadings: ReadonlyArray<readonly ["cpu" | "ram" | "disk", string]> = [
  ["cpu", "CPU"],
  ["ram", "RAM"],
  ["disk", "Disk"],
]

/** "1.8 TB", "12 GB", "840 MB": a size short enough for a row. */
export const sizeText = (bytes: number): string => {
  const gb = bytes / 1024 ** 3
  if (gb >= 1024) return `${(gb / 1024).toFixed(1)} TB`
  if (gb >= 10) return `${Math.round(gb)} GB`
  return gb >= 1 ? `${gb.toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`
}

/** "34% of 251 GB in use", or without the size where the server does not say it. */
const inUseText = (host: HostStats, key: "cpu" | "ram" | "disk"): string => {
  if (host.total === undefined) return `${host[key]}% in use`
  const { cores } = host.total
  const total =
    key === "cpu" ? `${cores} ${cores === 1 ? "core" : "cores"}` : sizeText(host.total[key])
  return `${host[key]}% of ${total} in use`
}

const hostWaits = {
  cpu: "Measuring what runs…",
  ram: "Measuring what runs…",
  disk: "Measuring the folders, a few minutes…",
} as const

/** When a list was read. */
const readText = (asOf: string, now: number): string => {
  const minutes = Math.max(0, Math.floor((now - Date.parse(asOf)) / 60_000))
  if (minutes < 1) return "Read just now"
  return minutes < 60 ? `Read ${minutes}m ago` : `Read ${Math.floor(minutes / 60)}h ago`
}

/** A reading's tip: what uses most of it, each bar beside the largest one's. */
const HostTop = (
  h: Html.H<AppMessage>,
  key: "cpu" | "ram" | "disk",
  list: HostTopList | undefined,
  now: number,
) => {
  if (list === undefined) return [Loading<AppMessage>(h, hostWaits[key], { hook: "host-wait" })]
  if (list.err !== undefined)
    return [h.span.class("text-bad").children("What uses it could not be read")]
  if (list.rows.length === 0)
    return [h.span.class("text-muted").children("Nothing uses much of it")]
  const largest = list.rows[0]!.percent
  return [
    h.ul.class("host-top flex flex-col gap-2 py-1").children(
      list.rows.map((row, at) =>
        h.li
          .key(`${at}:${row.name}`)
          .class("host-top-row flex flex-col gap-1")
          .children(
            h.span
              .class("flex items-baseline gap-2")
              .children(
                h.span.class("truncate-1 min-w-0 text-strong").children(row.name),
                row.detail !== undefined &&
                  h.span.class("flex-none text-11 text-muted").children(row.detail),
                h.span
                  .class("ml-auto flex-none font-label text-11")
                  .children(row.bytes === undefined ? `${row.percent}%` : sizeText(row.bytes)),
              ),
            GaugeBar(h, largest > 0 ? (row.percent / largest) * 100 : 0, "ok"),
          ),
      ),
    ),
    h.span
      .class("text-11 text-muted")
      .children(`${key === "cpu" ? "Of all cores. " : ""}${readText(list.asOf, now)}`),
  ]
}

/** The server machine's CPU, RAM and disk in use, toned as the quotas are; each tip says what uses it. */
const Host = (h: Html.H<AppMessage>, host: HostStats, now: number, tip: string | null) =>
  h.div
    .class("usage-host inline-flex items-center gap-4 max-lg:gap-2")
    .attr("role", "group")
    .attr("aria-label", "This server")
    .children(
      hostReadings.map(([key, label]) => {
        const tone = level(host[key])
        const id = `host:${key}`
        return Tip(h, {
          id,
          shown: tip,
          onOpen: AppMessage.OpenedTip({ id }),
          onClose: AppMessage.ClosedTip({ id }),
          align: "end",
          popupClass: "w-tip flex-col items-stretch gap-1 py-2",
          describes: true,
          tap: true,
          trigger: (tooltip) =>
            tooltip
              .trigger(
                h.button.class(
                  "host-reading inline-flex items-center gap-2 uppercase tracking-label max-lg:gap-1",
                ),
              )
              .attr("type", "button")
              .attr("aria-label", `${label}, ${host[key]}% in use`)
              .children(
                h.span.class("metric-label").children(label),
                Gauge(h, host[key], tone),
                h.span.class("metric-pct", levelTone[tone]).children(`${host[key]}%`),
              ),
          content: [
            h.span
              .class("tip-title font-medium text-strong")
              .children(`${label} · ${inUseText(host, key)}`),
            ...HostTop(h, key, host.top?.[key], now),
          ],
        })
      }),
    )

/** Desktop footer: AI usage on the left, EXA's wordmark in the middle where there is room, the server's CPU, RAM and disk on the right. */
export const UsageFooter = (h: Html.H<AppMessage>, model: AppModel) =>
  h.footer
    .class(
      "usage relative isolate flex h-footer flex-none items-center justify-between gap-6 border-t border-line bg-plate-deep px-page",
      "font-label text-11 uppercase tracking-label whitespace-nowrap text-muted max-md:hidden",
    )
    .attr("aria-label", "Usage")
    .children(
      Tide(h),
      h.div
        // Where the two sides do not both fit, the quotas scroll and the server's figures stay.
        .class(
          "usage-metrics flex min-w-0 flex-1 items-center gap-6 self-stretch overflow-x-auto px-1 scrollbar-none max-lg:gap-4",
        )
        .children(
          // Claude Code's quotas, and Codex's when on; one with no figures is left out.
          ...providers(model).map((one) => Provider(h, one, model.now, model.tip)),
        ),
      model.appearance.exaMark !== false &&
        h.a
          .class("exa-mark flex-none max-lg:hidden")
          .attr("href", "https://execution.associates")
          .attr("target", "_blank")
          .attr("rel", "noopener")
          .attr("aria-label", "Execution Associates")
          .attr("title", "Execution Associates"),
      h.div.class("usage-end flex flex-none items-center justify-end gap-4 lg:flex-1").children(
        model.world.fleetLoaded &&
          !model.world.connected &&
          h.span
            .class("usage-down text-bad")
            .attr("role", "status")
            // A cloud machine has no such part to name.
            .children(inCloud() ? "Not connected" : "herdr-core is not connected"),
        // The figures are of the machine in front: said where there are several.
        model.world.host !== null &&
          (model.world.others ?? []).length > 0 &&
          h.span
            .class("usage-machine max-w-pins truncate-1 normal-case tracking-normal text-strong")
            .children(model.world.front?.name ?? ""),
        model.world.host !== null && Host(h, model.world.host, model.now, model.tip),
        // Feedback goes directly to the site (Feedback.ts).
        linkControls()?.feedback !== undefined &&
          Button(h, {
            kind: "icon",
            icon: "feedback",
            hook: "usage-feedback",
            ariaLabel: "Send feedback",
          })
            .attr("title", "Send feedback")
            .on("click", AppMessage.OpenedFeedback()),
      ),
    )
