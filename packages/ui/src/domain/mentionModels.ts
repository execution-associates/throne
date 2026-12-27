import { loadOmpModels, loadSubagents } from "../client.ts"
import { claudeModel, type Mention, ompModel, subagentModel } from "./mentions.ts"
import { modelAliases } from "./session.ts"

/** The models "@" offers: throne's pool for Claude Code, the machine's own omp list for omp (`modelSource`). */
export const loadMentionModels = async (source: string): Promise<ReadonlyArray<Mention>> => {
  if (!source.startsWith("omp:")) {
    const read = await loadSubagents()
    return [...(read.ok ? read.value.map(subagentModel) : []), ...modelAliases.map(claudeModel)]
  }
  const read = await loadOmpModels(source.slice("omp:".length), false)
  return read.ok ? read.value.models.map((one) => ompModel(one.selector, one.name)) : []
}
