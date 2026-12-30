// "@" in a chat's composer and the new-agent form: the models, agents, bots,
// machines and (in the form) repositories a message can name. The draft holds what the person reads ("@gpt-6.2-astra"), and what is
// sent holds a token the session acts on:
//
// - A model, to Claude Code: its own agent mention, `@agent-throne:<type>`, of
//   the subagent type the throne mod registers for it.
// - A model, to omp: its own model mention, `^<provider>/<model>`.
// - An omp role ("@slow"): a link too. Which model that is depends on the session
//   (its machine, preset and provider), so the omp extension says it there.
// - The rest: a Markdown link, `[name](throne://machine/minime)`, which the mod
//   and the omp extension explain to the session (mod/hooks/mentions.ts).
//
// Both harnesses keep the words as typed, so a transcript's tokens draw as chips.
import { Schema } from "effect"
import { runningAgents, titleOf } from "./fleet.ts"
import type { World } from "./world.ts"

export const mentionKinds = ["repo", "model", "agent", "bot", "machine"] as const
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

/** An omp role, `@slow`, and what its machine's config sets it to, "" for one it does not name. */
export const ompRole = (role: string, model: string): Mention =>
  linked("model", role.slice(1), `omp/${role}`, model === "" ? "omp's own pick" : model)

/** The role an omp role's token names, as omp's --model takes it, or undefined for any other mention. */
const roleOf = (token: string): string | undefined =>
  /\(throne:\/\/model\/omp\/(@[^)]+)\)$/.exec(token)?.[1]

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

/**
 * The repositories the new-agent form can name: one for each path, by its
 * folder's name, or by as much of its path as tells it from others of that name.
 */
export const repoMentions = (
  projects: ReadonlyArray<{ readonly name: string; readonly path: string }>,
): ReadonlyArray<Mention> => {
  const home =
    projects.find((one) => one.name === "~")?.path ??
    projects
      .map((one) => /^(?:\/home\/[^/]+|\/Users\/[^/]+|\/root)(?=\/)/.exec(one.path)?.[0])
      .find((one) => one !== undefined)
  const paths = [...new Set(projects.filter((one) => one.name !== "~").map((one) => one.path))]
  const parts = new Map(
    paths.map((path) => [
      path,
      home !== undefined && path.startsWith(`${home}/`)
        ? ["~", ...path.slice(home.length + 1).split("/")]
        : path.split("/").filter((part) => part !== ""),
    ]),
  )
  const named = new Map<string, number>()
  const tail = (path: string, depth: number) => parts.get(path)!.slice(-depth).join("/")
  for (const path of paths)
    for (let depth = 1; depth <= parts.get(path)!.length; depth++)
      named.set(tail(path, depth), (named.get(tail(path, depth)) ?? 0) + 1)
  return paths.map((path) => {
    const deepest = parts.get(path)!.length
    let depth = 1
    while (depth < deepest && named.get(tail(path, depth))! > 1) depth++
    return {
      kind: "repo",
      label: tail(path, depth).replace(/[[\]()\s@]+/g, "-"),
      detail: parts
        .get(path)!
        .join("/")
        .replace(/^(?!~)/, "/"),
      token: repoToken(tail(path, depth).replace(/[[\]()\s@]+/g, "-"), path),
    }
  })
}

const repoToken = (label: string, path: string) =>
  `[${label}](throne://repo${encodeURI(path).replaceAll("(", "%28").replaceAll(")", "%29")})`

/** The path a repository's token stands for, or undefined for any other mention. */
export const repoPath = (token: string): string | undefined => {
  const path = /\]\(throne:\/\/repo(\/[^)\s]+)\)$/.exec(token)?.[1]
  return path === undefined ? undefined : decodeURI(path)
}

/** The repositories a draft names, by path, in the order they come. */
export const reposIn = (draft: string, mentions: DraftMentions): ReadonlyArray<string> => [
  ...new Set(
    draftSegments(draft, mentions).flatMap((one) => {
      const path = typeof one === "string" ? undefined : repoPath(one.token)
      return path === undefined ? [] : [path]
    }),
  ),
]

/** A draft with each mention rewritten, or taken out (undefined) with the space after it. */
export const mapMentions = (
  draft: string,
  mentions: DraftMentions,
  to: (one: Exclude<Segment, string>) => string | undefined,
): string => {
  let out = ""
  let dropped = false
  for (const one of draftSegments(draft, mentions)) {
    if (typeof one === "string") {
      out += dropped && (out === "" || /\s$/.test(out)) ? one.replace(/^ /, "") : one
      dropped = false
      continue
    }
    const next = to(one)
    dropped = next === undefined
    out += next ?? ""
  }
  return out
}

/**
 * A repository's name written with its @ but not picked from the list, and the
 * repositories of that name: the first such word in the draft.
 */
export const unpickedRepo = (
  draft: string,
  mentions: DraftMentions,
  repos: ReadonlyArray<Mention>,
  ignored: ReadonlyArray<string>,
):
  | { readonly word: string; readonly start: number; readonly repos: ReadonlyArray<Mention> }
  | undefined => {
  let offset = 0
  for (const one of draftSegments(draft, mentions)) {
    if (typeof one !== "string") {
      offset = one.at + one.label.length + 1
      continue
    }
    for (const match of one.matchAll(/(?<=^|[\s([{"'])@([^\s@]*[^\s@.,:;!?)\]}"'])/g)) {
      const word = match[1]!
      if (ignored.includes(word)) continue
      const name = word.toLowerCase()
      const found = repos.filter(
        (repo) =>
          repo.label.toLowerCase() === name || repo.detail.toLowerCase().endsWith(`/${name}`),
      )
      if (found.length > 0) return { word, start: offset + match.index, repos: found }
    }
    offset += one.length
  }
  return undefined
}

/**
 * What stands beside a name in the list: only what the name does not say. A
 * model's provider, the folder a repository is in, and any other detail whole.
 */
export const besideName = (mention: Mention): string => {
  const { kind, label, detail } = mention
  if (kind !== "model" && kind !== "repo") return detail
  if (detail === label) return ""
  if (!detail.endsWith(`/${label}`)) return detail
  const rest = detail.slice(0, -label.length - 1)
  // omp's detail starts with the model's own name, which the label already gives.
  return kind === "model" ? rest.slice(rest.lastIndexOf(" · ") + 1).replace(/^· /, "") : rest
}

/**
 * A long name in two parts, the second never cut: models and repositories of one
 * family differ at the end ("…-abliterated-fast"), so a cut goes in the middle.
 */
export const nameParts = ({ kind, label }: Mention): readonly [string, string] => {
  if ((kind !== "model" && kind !== "repo") || label.length <= 20) return [label, ""]
  const words = /[^-_./]+[-_./][^-_./]+$/.exec(label)?.[0] ?? ""
  const kept = words !== "" && words.length <= 18 ? words.length : 10
  return [label.slice(0, -kept), label.slice(-kept)]
}

/** The @ word the caret is in or right after, or undefined. */
export const mentionAt = (
  draft: string,
  caret: number,
): { readonly start: number; readonly query: string } | undefined => {
  const match = /(?:^|[\s([{"'])@([^\s@]*)$/.exec(draft.slice(0, caret))
  return match ? { start: caret - match[1]!.length - 1, query: match[1]! } : undefined
}

const bare = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "")

/** What runs a model: Claude Code, from throne's providers, or omp, from its own. */
export type ModelHarness = "claude" | "omp"
export const harnessOf = (token: string): ModelHarness =>
  token.startsWith("^") || roleOf(token) !== undefined ? "omp" : "claude"

/** The Model field's value for a mentioned model; undefined until its list has said which it is. */
export const modelValue = ({ token, detail }: Mention): string | undefined =>
  token.startsWith("^")
    ? token.slice(1)
    : (roleOf(token) ??
      /\(throne:\/\/model\/claude\/([^)]+)\)$/.exec(token)?.[1] ??
      (detail === "" ? undefined : detail))

/** The models a draft names, in order. */
export const modelsIn = (draft: string, mentions: DraftMentions): ReadonlyArray<Mention> =>
  draftSegments(draft, mentions).flatMap((one) =>
    typeof one !== "string" && one.kind === "model" ? [mentions[one.label]!] : [],
  )

/** Words that leave a model named after them part of the sentence: "hand it to @sonnet". */
const leansOn =
  /(?:^|[^\p{L}\p{N}_/-])(?:to|by|with|from|for|on|in|at|as|via|using|use|through|than|like|and|or|of|ask|have|let|tell|the|a|an|without|about|against|into|onto|under|over|between|not|no|is|are|be|was|call|called|spawn|run|start|try|pick|choose|prefer|get|make|give|mention|add|remove|support|test|compare|vs|versus|if|when|but|except|instead)$|[:=]$/iu

/**
 * The model that runs a prompt, and where it is named: the one the prompt opens
 * with, or the only one it names when that closes it, apart from its sentence
 * ("fix the login @sonnet"). Only repositories may stand outside it. Any other is a
 * helper the agent hands work to.
 */
export const mainModel = (
  draft: string,
  mentions: DraftMentions,
): { readonly model: Mention; readonly at: number; readonly closes: boolean } | undefined => {
  const all = draftSegments(draft, mentions)
  const said = all.filter((one) =>
    typeof one === "string" ? /[^\s.!]/.test(one) : one.kind !== "repo",
  )
  const found = (one: Segment | undefined, closes: boolean) => {
    const model = one === undefined || typeof one === "string" ? undefined : mentions[one.label]
    return model?.kind === "model" && typeof one === "object"
      ? { model, at: one.at, closes }
      : undefined
  }
  const opening = found(said[0], false)
  if (opening) return opening
  const closing = found(said.at(-1), true)
  if (!closing || modelsIn(draft, mentions).length > 1) return undefined
  return leansOn.test(draft.slice(0, closing.at).trimEnd()) ? undefined : closing
}

/** The list's groups: each kind's, each harness's models apart, and omp's roles apart from its models. */
export const mentionGroups = [
  "repo",
  "model:claude",
  "model:omp-role",
  "model:omp",
  "agent",
  "bot",
  "machine",
] as const
export type MentionGroup = (typeof mentionGroups)[number]
export const groupOf = ({ kind, token }: Pick<Mention, "kind" | "token">): MentionGroup =>
  kind !== "model"
    ? kind
    : roleOf(token) === undefined
      ? `model:${harnessOf(token)}`
      : "model:omp-role"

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
  // A role goes by its name: its model's would put it ahead of that model.
  if (roleOf(mention.token) !== undefined) return undefined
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
  return mentionGroups
    .map((group) =>
      all
        .filter((one) => groupOf(one) === group)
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
    draft: `${head}${/^[\s.,:;!?)\]}"']/.test(after) ? "" : " "}${after}`,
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
  /(?<=^|\s)@agent-throne:([a-z0-9][a-z0-9-]*)|\[([^\]\n]+)\]\(throne:\/\/(repo|model|agent|bot|machine)\/([^)\s]+)\)/g
const ompTokens =
  /(?<=^|\s)\^([\w.-]+\/[\w./:@-]*[\w@])|\[([^\]\n]+)\]\(throne:\/\/(repo|model|agent|bot|machine)\/([^)\s]+)\)/g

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
  text.replace(/\[([^\]\n]+)\]\(throne:\/\/(?:repo|model|agent|bot|machine)\/[^)\s]+\)/g, "$1")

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
