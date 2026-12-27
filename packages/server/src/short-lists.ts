// The jobs and the archived agents as a tool lists them: what tells one from
// another and how it is doing, few enough words for a model to read in one answer.
// The whole records, scripts and runs and all, are the UI's, and a tool's by `full`.
import type { JobView } from "./jobs/store.ts"

type Listed = Pick<
  JobView,
  "name" | "description" | "enabled" | "owner_kind" | "owner" | "triggers" | "next_fire" | "recent"
> & {
  readonly service?: { readonly state: string } | null
  readonly spec: Pick<JobView["spec"], "pipeline">
}

const when = (ms: number | null | undefined) =>
  ms == null ? undefined : new Date(ms).toISOString().slice(0, 16) + "Z"
const brief = (text: string | null | undefined) => {
  const line = (text ?? "").split("\n")[0]!.trim()
  return line === "" ? undefined : line.length > 140 ? `${line.slice(0, 139)}…` : line
}
/** Whether every word asked for is somewhere in these. */
export const answers = (q: string | undefined, ...texts: ReadonlyArray<string | null>) => {
  const all = texts.join(" ").toLowerCase()
  return (q ?? "")
    .toLowerCase()
    .split(/[\s_-]+/)
    .every((word) => all.includes(word))
}

export const shortJob = (job: Listed) => {
  const last = job.recent[0]
  return {
    name: job.name,
    about: brief(job.description),
    on: job.enabled,
    ...(job.owner_kind === "person" ? {} : { owner: `${job.owner_kind} ${job.owner}` }),
    runs_on: [...new Set(job.triggers.map((one) => one.kind))].join(", ") || undefined,
    next: when(job.next_fire),
    last: last ? `${last.status} ${when(last.started_at) ?? ""}`.trim() : undefined,
    service: job.service?.state,
    ...(job.spec.pipeline ? { pipeline: true } : {}),
  }
}

interface Archived {
  readonly id: number
  readonly title: string
  readonly summary?: string | null
  readonly machine: string | null
  readonly parkedMs: number
  readonly deletedMs?: number
}
export const shortArchived = (one: Archived) => ({
  id: one.id,
  title: one.title,
  about: brief(one.summary),
  machine: one.machine ?? undefined,
  archived: one.deletedMs === undefined ? when(one.parkedMs) : undefined,
  deleted: when(one.deletedMs),
})
