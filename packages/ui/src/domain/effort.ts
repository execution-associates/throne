import type { Harness } from "../client.ts"

export const effortName = (level: string) =>
  level === ""
    ? "Model default"
    : level === "none" || level === "off"
      ? "No thinking"
      : level.charAt(0).toUpperCase() + level.slice(1)

/** An unavailable saved model stays saved, but a new launch uses the first available one. */
export const availableDefault = (own: Harness, saved: string) =>
  own.models.includes(saved) ? saved : ""

export const modelName = (own: Harness, model: string) => {
  const id = model || own.models[0] || ""
  return own.modelNames?.[id] ?? id.split("/").at(-1) ?? id
}

/** An empty model picks the first one. Never borrow levels from a different model. */
export const effortsFor = (own: Harness, model: string) =>
  own.modelEfforts ? (own.modelEfforts[model || own.models[0] || ""] ?? []) : own.effortLevels
