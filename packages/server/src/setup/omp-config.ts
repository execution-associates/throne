// Throne's entries in Oh My Pi's own models.yml (`providers`, docs/models.md in its repository):
// one per provider connected here, named `throne-…` so they are never taken for the person's.
// Everything else in the file, comments included, stays as it was. omp reaches such a provider
// through throne's model gateway (llm/gateway.ts `serveOpenAi`), which hides the secrets in what
// it sends and holds the key, so omp has none. It says which terminal it runs in, for what the
// person's agent unmasked there.
import { terminalHeader } from "../mask-book.ts"
import { parseDocument } from "yaml"

export class OmpConfigError extends Error {}

export interface OmpProvider {
  readonly name: string
  /** Its address on throne's gateway. */
  readonly baseUrl: string
  readonly model: string
  readonly contextWindow?: number | undefined
}

const prefix = "throne-"
export const ompProviderId = (name: string): string => `${prefix}${name}`
/** What `omp --model` takes for a provider connected here. */
export const ompModelOf = (one: { readonly name: string; readonly model: string }): string =>
  `${ompProviderId(one.name)}/${one.model}`

/** Whether a model is one of a provider connected here, and so masked by throne's gateway. */
export const isThroneOmpModel = (selector: string): boolean => selector.startsWith(prefix)

/**
 * What an agent on such a model runs the rest of omp's work on: titles, summaries, plans, helpers
 * and its advisor would else go to any other login omp has, which throne does not mask and the
 * person did not pick for it.
 */
export const ompRolesOn = (selector: string): Readonly<Record<string, string>> =>
  Object.fromEntries(
    ["default", "smol", "slow", "plan", "advisor", "vision", "tiny", "memory"].map((role) => [
      role,
      selector,
    ]),
  )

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
        auth: "none",
        headers: { [terminalHeader]: '!printf %s "$HC_TERMINAL_ID"' },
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
