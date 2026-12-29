import { loadHarnesses, loadOmpModels, loadSubagents } from "../client.ts"
import { claudeModel, type Mention, ompModel, ompRole, subagentModel } from "./mentions.ts"
import { modelAliases } from "./session.ts"

/** The models "@" offers: throne's pool for Claude Code, the machine's own omp list for omp (`modelSource`). */
export const loadMentionModels = async (source: string): Promise<ReadonlyArray<Mention>> => {
  if (!source.startsWith("omp:")) {
    const read = await loadSubagents()
    return [...(read.ok ? read.value.map(subagentModel) : []), ...modelAliases.map(claudeModel)]
  }
  const machine = source.slice("omp:".length)
  const [read, harnesses] = await Promise.all([
    loadOmpModels(machine, false),
    loadHarnesses(machine),
  ])
  const omp = harnesses.ok ? harnesses.value.find((one) => one.id === "omp") : undefined
  // None: there is no omp there to have roles either.
  if (!read.ok || read.value.models.length === 0) return []
  const models = usedFirst(read.value.models, omp?.models ?? [])
  return [...ompRoles(omp?.aliases ?? {}), ...models.map((one) => ompModel(one.selector, one.name))]
}

/** omp's roles: the three it finds a model for by itself, then the others its config sets. */
export const ompRoles = (aliases: Readonly<Record<string, string>>): ReadonlyArray<Mention> =>
  [...new Set(["@default", "@slow", "@smol", ...Object.keys(aliases)])].map((role) =>
    // A role set to another role, or to several models, names no one model to hand work to.
    ompRole(role, /^[^@\s,()]+\/[^\s,()]+$/.test(aliases[role] ?? "") ? aliases[role]! : ""),
  )

/**
 * omp's catalog is all its providers offer, hundreds of models: the ones its config
 * names come first, in the order it names them (its roles' before its fallbacks'),
 * then the rest of those providers', so a short list shows them.
 */
export const usedFirst = <A extends { readonly selector: string }>(
  models: ReadonlyArray<A>,
  used: ReadonlyArray<string>,
): ReadonlyArray<A> => {
  const provider = (selector: string) => selector.slice(0, selector.indexOf("/"))
  const providers = new Set(used.filter((one) => !one.startsWith("@")).map(provider))
  const rank = ({ selector }: A) => {
    const at = used.indexOf(selector)
    if (at !== -1) return at
    return providers.has(provider(selector)) ? used.length : used.length + 1
  }
  return models.toSorted((a, b) => rank(a) - rank(b))
}
