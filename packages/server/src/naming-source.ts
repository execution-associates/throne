// Whom a name may be asked of, and a name made here (naming.ts). A prompt never goes to a company
// that was not picked for the agent: its own provider is asked, or nobody.
import { isThroneOmpModel, ompProviderId } from "./setup/omp-config.ts"

export type NamingBy =
  | { readonly kind: "claude" }
  | { readonly kind: "gateway"; readonly model: string }
  | { readonly kind: "local" }

/** An agent's own provider, from what its terminal is labelled with. */
export function namingBy(labels: Readonly<Record<string, string>>): NamingBy {
  const model = labels["throne.model"] ?? ""
  if (labels["throne.harness"] === "omp") {
    if (isThroneOmpModel(model))
      return { kind: "gateway", model: model.slice(ompProviderId("").length) }
    // omp's ChatGPT login and Codex CLI's are the same company's: the gateway asks with the latter.
    return model.startsWith("openai-codex/")
      ? { kind: "gateway", model: model.slice("openai-".length) }
      : { kind: "local" }
  }
  if (labels["throne.gateway"] === "1" && model !== "") return { kind: "gateway", model }
  // A profile sends the agent wherever it says.
  return labels["throne.profile"] ? { kind: "local" } : { kind: "claude" }
}

const lead =
  /^(?:please|pls|(?:can|could|would|will) you(?: please)?|i(?:'d| would) like you to|hey|hi|hello|ok|okay|so)[,!]?\s+/i

/** The first sentence of what was asked, without its manners. */
export function firstWords(text: string): string {
  let line =
    text
      .split("\n")
      .map((one) => one.replace(/^[\s`*_#>"'-]+|[\s`*_"']+$/g, ""))
      .find((one) => one !== "") ?? ""
  while (lead.test(line)) line = line.replace(lead, "")
  const sentence = line.split(/(?<=[^\s.][.!?])\s/)[0]!.replace(/[.!?,;:]+$/, "")
  return sentence.charAt(0).toUpperCase() + sentence.slice(1)
}
