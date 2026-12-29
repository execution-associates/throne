import { loadHarnesses, loadOmpModels, loadSubagents } from "../client.ts"
import { claudeModel, type Mention, ompModel, subagentModel } from "./mentions.ts"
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
  if (!read.ok) return []
  const used = harnesses.ok ? (harnesses.value.find((one) => one.id === "omp")?.models ?? []) : []
  return usedFirst(read.value.models, used).map((one) => ompModel(one.selector, one.name))
}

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
