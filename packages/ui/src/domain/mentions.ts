// "@" in a chat's composer: the models, agents, bots and machines a message can
// name. The draft holds what the person reads ("@gpt-6.2-astra"), and what is
// sent holds a token the session acts on:
//
// - A model, to Claude Code: its own agent mention, `@agent-throne:<type>`, of
//   the subagent type the throne mod registers for it.
// - A model, to omp: its own model mention, `^<provider>/<model>`.
// - The rest: a Markdown link, `[name](throne://machine/minime)`, which the mod
//   and the omp extension explain to the session (mod/hooks/mentions.ts).
//
// Both harnesses keep the words as typed, so a transcript's tokens draw as chips.
import { Schema } from "effect"
import { runningAgents, titleOf } from "./fleet.ts"
import type { World } from "./world.ts"

export const mentionKinds = ["model", "agent", "bot", "machine"] as const
export type MentionKind = (typeof mentionKinds)[number]

export const Mention = Schema.Struct({
  kind: Schema.Literals(mentionKinds),
  label: Schema.String,
  detail: Schema.String,
  /** What the session is sent in its place. */
  token: Schema.String,
})
export type Mention = typeof Mention.Type

/** What a draft's mentions stand for: each one's label, and it. */
export const DraftMentions = Schema.Record(Schema.String, Mention)
export type DraftMentions = typeof DraftMentions.Type

/** The mention being typed: where its @ is, and what follows it. */
export const MentionQuery = Schema.Struct({
  key: Schema.String,
  start: Schema.Number,
  query: Schema.String,
  /** The highlighted row. */
  index: Schema.Number,
  /** Put away with Escape: it stays away until another @ is typed. */
  closed: Schema.Boolean,
})
export type MentionQuery = typeof MentionQuery.Type

/** Text as it is drawn: plain words, and the mentions in it. */
export type Segment = string | (Pick<Mention, "kind" | "label" | "token"> & { readonly at: number })

/** A name that reads as one in the draft and inside a link's brackets. */
const plain = (name: string): string =>
  name
    .replace(/[[\]()\s@]+/g, " ")
    .trim()
    .slice(0, 48)
    .trim()

const link = (kind: MentionKind, label: string, address: string) =>
  `[${label}](throne://${kind}/${address})`

const linked = (kind: MentionKind, name: string, address: string, detail: string): Mention => {
  const label = plain(name) || address
  return { kind, label, detail, token: link(kind, label, address) }
}

/** A Claude model by its alias, which a Claude Code subagent takes as its `model`. */
export const claudeModel = (alias: string): Mention =>
  linked("model", alias, `claude/${alias}`, "Claude")

/** A subagent type the throne mod offers: one a person named by that name, a provider's by its model. */
export const subagentModel = (agent: {
  readonly name: string
  readonly model: string
  readonly provider?: string | undefined
}): Mention => ({
  kind: "model",
  label: agent.provider === undefined ? agent.name : modelId(agent.model),
  detail: agent.model,
  token: `@agent-throne:${agent.name}`,
})

export const ompModel = (selector: string, name: string): Mention => ({
  kind: "model",
  label: modelId(selector),
  detail: name === "" ? selector : `${name} · ${selector}`,
  token: `^${selector}`,
})

/** A model's own id: its selector without the provider. */
const modelId = (selector: string): string => selector.slice(selector.indexOf("/") + 1)

/** The agents, bots and machines a message from `self`'s chat can name. */
export const throneMentions = (world: World, self: string): ReadonlyArray<Mention> => [
  ...runningAgents(world)
    .filter((one) => one.address !== self)
    .map((one) => linked("agent", titleOf(one), one.address, one.address)),
  ...world.bots
    .filter((one) => one.terminal !== self)
    .map((one) => linked("bot", one.name, one.name, "Bot")),
  ...(world.core === "" ? [] : [linked("machine", world.core, world.core, "This machine")]),
  ...world.machines
    .filter((one) => one.state === "connected" && one.name !== world.core)
    .map((one) => linked("machine", one.name, one.name, "Machine")),
]

/** The @ word the caret is in or right after, or undefined. */
export const mentionAt = (
  draft: string,
  caret: number,
): { readonly start: number; readonly query: string } | undefined => {
  const match = /(?:^|[\s([{"'])@([^\s@]*)$/.exec(draft.slice(0, caret))
  return match ? { start: caret - match[1]!.length - 1, query: match[1]! } : undefined
}

const bare = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "")

/** How well a mention fits what was typed: lower is better, undefined not at all. */
const fit = (mention: Mention, query: string): number | undefined => {
  const label = bare(mention.label)
  if (label.startsWith(query)) return 0
  if (
    mention.label
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .some((word) => word.startsWith(query))
  )
    return 1
  if (label.includes(query)) return 2
  return bare(mention.detail).includes(query) ? 3 : undefined
}

const perKind = 8
const perKindIdle = 4

/**
 * The rows for what was typed, each kind's together: with nothing typed yet a
 * few of each, then the best of each, the kind that fits best first.
 */
export const matchMentions = (
  all: ReadonlyArray<Mention>,
  typed: string,
): ReadonlyArray<Mention> => {
  const query = bare(typed)
  if (query === "" && typed !== "") return []
  return mentionKinds
    .map((kind) =>
      all
        .filter((one) => one.kind === kind)
        .flatMap((one) => {
          const rank = fit(one, query)
          return rank === undefined ? [] : [{ one, rank }]
        })
        .toSorted((a, b) => a.rank - b.rank)
        .slice(0, query === "" ? perKindIdle : perKind),
    )
    .filter((group) => group.length > 0)
    .toSorted((a, b) => a[0]!.rank - b[0]!.rank)
    .flatMap((group) => group.map(({ one }) => one))
}

/** The draft with the mention in place of the @ word, where the caret goes, and what its label stands for. */
export const insertMention = (
  draft: string,
  at: { readonly start: number; readonly query: string },
  mention: Mention,
  held: DraftMentions,
): { readonly draft: string; readonly caret: number; readonly mentions: DraftMentions } => {
  const end = at.start + 1 + at.query.length
  // Two things of one name in a draft: the second goes by its longer one.
  const taken = held[mention.label]
  const label =
    taken === undefined || taken.token === mention.token
      ? mention.label
      : `${mention.label} (${mention.detail})`
  const after = draft.slice(end)
  const head = `${draft.slice(0, at.start)}@${label}`
  return {
    draft: `${head}${after.startsWith(" ") ? "" : " "}${after}`,
    caret: head.length + 1,
    mentions: { ...held, [label]: { ...mention, label } },
  }
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** A draft's words and the mentions in it. One the person has edited is plain words again. */
export const draftSegments = (draft: string, mentions: DraftMentions): ReadonlyArray<Segment> => {
  const labels = Object.keys(mentions).toSorted((a, b) => b.length - a.length)
  if (labels.length === 0 || !draft.includes("@")) return draft === "" ? [] : [draft]
  const pattern = new RegExp(
    `(?<=^|[\\s(\\[{"'])@(${labels.map(escaped).join("|")})(?![\\p{L}\\p{N}_-]|[.:/][\\p{L}\\p{N}])`,
    "gu",
  )
  return split(draft, pattern, (match) => mentions[match[1]!])
}

const split = (
  text: string,
  pattern: RegExp,
  read: (match: RegExpMatchArray) => Pick<Mention, "kind" | "label" | "token"> | undefined,
): ReadonlyArray<Segment> => {
  const out: Array<Segment> = []
  let at = 0
  for (const match of text.matchAll(pattern)) {
    const found = read(match)
    if (!found) continue
    if (match.index > at) out.push(text.slice(at, match.index))
    out.push({ kind: found.kind, label: found.label, token: found.token, at: match.index })
    at = match.index + match[0].length
  }
  if (at < text.length) out.push(text.slice(at))
  return out
}

/** What is sent for a draft: each mention as its token. */
export const toSent = (draft: string, mentions: DraftMentions): string => {
  let sent = ""
  for (const one of draftSegments(draft, mentions)) {
    // Claude Code and omp see a mention only after a space: "(@agent-…" is plain text to them.
    const apart = typeof one !== "string" && /^[@^]/.test(one.token) && /\S$/.test(sent)
    sent += typeof one === "string" ? one : `${apart ? " " : ""}${one.token}`
  }
  return sent
}

const claudeTokens =
  /(?<=^|\s)@agent-throne:([a-z0-9][a-z0-9-]*)|\[([^\]\n]+)\]\(throne:\/\/(model|agent|bot|machine)\/([^)\s]+)\)/g
const ompTokens =
  /(?<=^|\s)\^([\w.-]+\/[\w./:@-]*[\w@])|\[([^\]\n]+)\]\(throne:\/\/(model|agent|bot|machine)\/([^)\s]+)\)/g

/** A sent message's words and the mentions in it; `known` names a model as the picker does. */
export const sentSegments = (
  text: string,
  omp: boolean,
  known: ReadonlyArray<Mention> = [],
): ReadonlyArray<Segment> =>
  split(text, omp ? ompTokens : claudeTokens, (match) => {
    const [token, model, label, kind] = match
    if (model === undefined) return { kind: kind as MentionKind, label: label!, token }
    return {
      kind: "model",
      label: known.find((one) => one.token === token)?.label ?? (omp ? modelId(model) : model),
      token,
    }
  })

/** A reply that quotes a throne:// link, with the name alone: the scheme opens nothing. */
export const withoutLinks = (text: string): string =>
  text.replace(/\[([^\]\n]+)\]\(throne:\/\/(?:model|agent|bot|machine)\/[^)\s]+\)/g, "$1")

/** A sent message on one line of plain text: each mention by its name alone. */
export const namesOnly = (text: string): string =>
  sentSegments(text, false)
    .map((one) => (typeof one === "string" ? one : `@${one.label}`))
    .join("")

/** A sent message as a draft again: taken back from the queue, or read from the terminal's prompt. */
export const toDraft = (
  text: string,
  omp: boolean,
  known: ReadonlyArray<Mention>,
  held: DraftMentions = {},
): { readonly draft: string; readonly mentions: DraftMentions } => {
  let mentions = held
  let draft = ""
  for (const one of sentSegments(text, omp, known)) {
    if (typeof one === "string") {
      draft += one
      continue
    }
    const taken = mentions[one.label]
    // A label the draft already gives to something else, or a link in the middle of a word, stays as sent.
    if ((taken && taken.token !== one.token) || /[^\s([{"']$/.test(draft)) {
      draft += one.token
      continue
    }
    const { kind, label, token } = one
    mentions = { ...mentions, [label]: taken ?? { kind, label, token, detail: "" } }
    draft += `@${label}`
  }
  return { draft, mentions }
}

/** The mention that ends at the caret, which one Backspace takes out whole. */
export const mentionBefore = (
  draft: string,
  mentions: DraftMentions,
  caret: number,
): { readonly start: number; readonly end: number } | undefined => {
  for (const one of draftSegments(draft, mentions)) {
    if (typeof one !== "string" && one.at + one.label.length + 1 === caret)
      return { start: one.at, end: caret }
  }
  return undefined
}

/** Where a session's models are listed: every Claude Code session alike, omp by its machine. */
export const modelSource = (omp: boolean, machine: string | null): string =>
  omp ? `omp:${machine ?? ""}` : "claude"
