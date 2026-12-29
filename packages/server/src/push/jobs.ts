// What jobs push to: the webhooks their settings name (settings.hooks), found or made as a job is
// saved, and what a run then puts into one.
import { JobError } from "../jobs/store.ts"
import type { JobSettings } from "../jobs/spec.ts"
import type { PushItem } from "./model.ts"
import { PushError, type PushStore } from "./store.ts"

export interface JobHooksDeps {
  readonly store: PushStore
  /** Makes a webhook as create_push does. */
  readonly create: (input: Readonly<Record<string, unknown>>) => Promise<unknown>
}

export function jobHooks({ store, create }: JobHooksDeps) {
  const pushTo = async (ref: string, item: PushItem) => {
    const source = await store.source(ref)
    if (!source?.enabled)
      throw new PushError("the webhook this pushes to is not there any more", 404)
    if (source.kind !== "webhook") throw new PushError(`${source.name} is an MCP event`, 409)
    return store.accept(source, item)
  }
  /** The webhooks a job's settings name, each by its id; one it says how to make is made. */
  const bindHooks = async (
    given: NonNullable<JobSettings["hooks"]>,
    had: ReadonlyArray<string>,
    job?: { readonly id: string; readonly name: string },
  ): Promise<Record<string, string>> => {
    const bound: Record<string, string> = {}
    const itself = (as: string) =>
      new JobError(`${as}: that webhook starts ${job?.name}, which would start itself`, 409)
    for (const [as, ref] of Object.entries(given)) {
      if (typeof ref === "string" && had.includes(ref)) {
        bound[as] = ref
        continue
      }
      const name = typeof ref === "string" ? ref : ref.name
      let source = await store.source(name)
      if (!source && typeof ref !== "string") {
        const to = (ref as { to?: { job?: string } | null }).to?.job
        if (job !== undefined && (to === job.id || to === job.name)) throw itself(as)
        await create({ ...ref, from: { job: true } })
        source = await store.source(name)
      }
      if (!source)
        throw new JobError(`${as}: there is no webhook named ${name} (list_webhooks)`, 422)
      if (source.kind !== "webhook") throw new JobError(`${as}: ${name} is an MCP event`, 422)
      const starts = (await store.routes(source.id)).map((one) => one.target)
      if (job && starts.some((one) => one?.kind === "job" && one.id === job.id)) throw itself(as)
      bound[as] = source.id
    }
    return bound
  }
  /** The jobs bound to each webhook, as they are now. */
  const boundJobs = async () => {
    const bound = new Map<string, Array<{ id: string; name: string }>>()
    for (const { id, name, hooks } of await store.db.all<{
      id: string
      name: string
      hooks: Record<string, unknown>
    }>(
      "SELECT id,name,spec->'settings'->'hooks' AS hooks FROM jobs WHERE spec->'settings'->'hooks' IS NOT NULL ORDER BY name",
    ))
      for (const hook of new Set(Object.values(hooks)))
        if (typeof hook === "string") bound.set(hook, [...(bound.get(hook) ?? []), { id, name }])
    return bound
  }
  return { pushTo, bindHooks, boundJobs }
}
