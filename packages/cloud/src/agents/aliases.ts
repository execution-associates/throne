// Included names live in scripts as well as settings. Resolve them at launch too, without rewriting
// a person's code. An account's own names, the usage ledger and the record of each answer stay theirs.
import type { Db } from "@throne/chat-server/pg"
import { AgentDefaultsStore } from "../../../server/src/agent-defaults.ts"
import {
  FallbackState,
  type FallbackSettings,
  writeFallbacks,
} from "../../../server/src/llm/fallbacks.ts"
import { setModelAvailable, unavailableModels } from "../../../server/src/llm/providers.ts"
import { effortFor, type ModelView } from "./model.ts"

export const included = "included"

export class ModelAliases {
  private readonly names = new Map<string, string>()

  constructor(private readonly models: ReadonlyArray<ModelView>) {
    for (const { id, aliases } of models)
      for (const alias of aliases ?? []) {
        if (!alias || alias.includes("/") || models.some((one) => one.id === alias)) continue
        this.names.set(alias, id)
      }
  }

  resolve(id: string): string {
    const plain = id.startsWith(`${included}/`) ? id.slice(included.length + 1) : id
    return this.names.get(plain) ?? (this.models.some((one) => one.id === plain) ? plain : id)
  }

  qualified(id: string): string {
    const old = id.slice(included.length + 1)
    return id.startsWith(`${included}/`) && this.names.has(old)
      ? `${included}/${this.names.get(old)}`
      : id
  }

  // When several former names have one successor, its explicit chain wins. Otherwise keep the first
  // chain, so a fallback to a personal account is never added to a different chain.
  chains(chains: FallbackSettings["chains"]): FallbackSettings["chains"] {
    const next: Record<string, string[]> = {}
    for (const [name, list] of Object.entries(chains)) {
      const from = this.qualified(name)
      if (from !== name && (chains[from] || next[from]?.length)) continue
      const to = list.map((id) => this.qualified(id))
      next[from] =
        to.some((id, i) => id !== list[i]) || from !== name
          ? [...new Set(to)].filter((id) => id !== from)
          : to
    }
    return next
  }

  async migrate(db: Db): Promise<void> {
    if (!this.names.size) return
    const key = "cloud:model-aliases"
    const value = JSON.stringify([...this.names])
    if (await db.get("SELECT 1 FROM kv WHERE key=? AND value=?", key, value)) return
    await db.tx(async () => {
      const off = await unavailableModels(db)
      // The remaining model may itself have been off when there was a choice.
      if (this.models.length === 1) {
        const only = `${included}/${this.models[0]!.id}`
        if (off.has(only)) await setModelAvailable(db, only, true)
      }
      for (const [former, id] of this.names) {
        for (const old of [former, `${included}/${former}`]) {
          await db.run("UPDATE cloud_sessions SET model=? WHERE model=?", id, old)
          await db.run("UPDATE bots SET model=? WHERE model=?", id, old)
          for (const table of ["cloud_agents", "parked"])
            await db.run(
              `UPDATE ${table} SET labels=json_set(labels,'$."throne.model"',?)
               WHERE json_extract(labels,'$."throne.model"')=?`,
              id,
              old,
            )
        }
        // Several retired models may share a successor. Disabling one never disables the others.
        if (off.has(`${included}/${former}`)) {
          await setModelAvailable(db, `${included}/${former}`, true)
        }
      }
      const defaults = new AgentDefaultsStore(db)
      const { claudeModel, claudeEffort } = await defaults.read()
      const id = claudeModel && this.resolve(claudeModel)
      const selected = id ? this.models.find((model) => model.id === id) : this.models[0]
      if (selected) {
        const effort = effortFor(selected, claudeEffort ?? "")
        if (id !== claudeModel || (effort || undefined) !== claudeEffort)
          await defaults.set({ claudeModel: id ?? null, claudeEffort: effort || null })
      }
      const settings = await new FallbackState(db).settings()
      const chains = this.chains(settings.chains)
      if (JSON.stringify(chains) !== JSON.stringify(settings.chains))
        await writeFallbacks(db, { ...settings, chains }, settings)
      await db.run(
        "INSERT INTO kv(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        key,
        value,
      )
    })
  }
}
