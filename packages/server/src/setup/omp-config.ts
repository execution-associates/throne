// Throne's entries in Oh My Pi's own models.yml (`providers`, docs/models.md in its repository):
// one per provider connected here, named `throne-…` so they are never taken for the person's.
// Everything else in the file, comments included, stays as it was. The key is not in it: omp runs
// the command given for `apiKey` when it needs one, and that command asks throne.
import { parseDocument } from "yaml"

export class OmpConfigError extends Error {}

export interface OmpProvider {
  readonly name: string
  readonly baseUrl: string
  readonly model: string
  readonly contextWindow?: number | undefined
  /** The shell line that prints its key. */
  readonly keyCommand: string
}

const prefix = "throne-"
export const ompProviderId = (name: string): string => `${prefix}${name}`
/** What `omp --model` takes for a provider connected here. */
export const ompModelOf = (one: { readonly name: string; readonly model: string }): string =>
  `${ompProviderId(one.name)}/${one.model}`

/** models.yml with exactly these providers of throne's in it; undefined when that changes nothing. */
export const withProviders = (
  text: string,
  providers: ReadonlyArray<OmpProvider>,
): string | undefined => {
  const doc = parseDocument(text)
  const root = doc.toJS() as { providers?: unknown } | null
  const held = root?.providers ?? {}
  if (
    doc.errors.length > 0 ||
    (root !== null && (typeof root !== "object" || Array.isArray(root))) ||
    typeof held !== "object" ||
    Array.isArray(held)
  )
    throw new OmpConfigError(
      "Oh My Pi's models.yml on this machine cannot be read, so nothing was added to it. Fix or move ~/.omp/agent/models.yml and try again.",
    )
  const want = new Map<string, unknown>(
    providers.map((one) => [
      ompProviderId(one.name),
      {
        baseUrl: one.baseUrl,
        api: "openai-completions",
        apiKey: `!${one.keyCommand}`,
        models: [
          {
            id: one.model,
            name: one.model,
            ...(one.contextWindow === undefined ? {} : { contextWindow: one.contextWindow }),
          },
        ],
      },
    ]),
  )
  let changed = false
  for (const [id, value] of Object.entries(held)) {
    if (!id.startsWith(prefix)) continue
    if (want.has(id) && Bun.deepEquals(want.get(id), value)) want.delete(id)
    else if (!want.has(id)) {
      doc.deleteIn(["providers", id])
      changed = true
    }
  }
  if (want.size > 0 && (root === null || root.providers === null || root.providers === undefined))
    doc.set("providers", doc.createNode({}))
  for (const [id, value] of want) {
    doc.setIn(["providers", id], doc.createNode(value))
    changed = true
  }
  if (!changed) return undefined
  // `providers: {}` would be written on one line, and what is set in it after.
  const node = doc.get("providers") as { flow?: boolean } | undefined
  if (node) node.flow = false
  return doc.toString({ lineWidth: 0 })
}
