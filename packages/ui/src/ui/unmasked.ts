// What a session nothing masks goes without, in words: in a toast on its page, and in the machine's setup.
import { unmaskedLabel, type UnmaskedWhy } from "@throne/protocol"

const shown = "Your saved secrets are not hidden from the model here"

export const tapDown = `Throne's tap is not running. Claude Code's replies show only once they are whole, and your saved secrets are not hidden from the model. On the machine, run sudo systemctl restart throne-tap.`

/** Said for Codex before its sign-in as well: Throne has no way between omp and that login. */
export const ompUnmasked = `${shown}: Oh My Pi reaches this model with a login of its own, past Throne.`

const words: Readonly<Record<UnmaskedWhy, string>> = {
  tap: `${tapDown} Then restart it here.`,
  omp: ompUnmasked,
  endpoint: `${shown}: its profile sends it to an address that is not Throne's.`,
  machine: `${shown}: it runs on another machine, past Throne's tap.`,
  sdk: `${shown}: an agent on API credits asks Anthropic directly.`,
  environment: `${shown}: its own environment sends it past Throne's tap.`,
}

export const unmaskedWords = (labels: Readonly<Record<string, string>>): string | undefined => {
  const why = labels[unmaskedLabel]
  return why === undefined ? undefined : (words[why as UnmaskedWhy] ?? `${shown}.`)
}
