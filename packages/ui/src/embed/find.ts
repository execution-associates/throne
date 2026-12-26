// Which thing a person means by a few spoken words: "the intake feed job", "code
// tab". Words arrive as dictation wrote them, so spacing and small slips are forgiven.

export interface Named {
  readonly kind: string
  readonly name: string
  readonly path: string
  /** On the page in front of the person, which is likelier what they mean. */
  readonly here?: boolean
}

const filler = new Set(
  "the a an my our its this that called named open show go to me please of on in for".split(" "),
)
/** Words that say what kind of thing it is rather than its name. */
const kinds: Readonly<Record<string, string>> = {
  agent: "agent",
  session: "agent",
  terminal: "agent",
  bot: "bot",
  job: "job",
  project: "project",
  area: "area",
  task: "task",
  doc: "doc",
  document: "doc",
  archived: "archived",
  page: "page",
  tab: "here",
  view: "here",
  link: "here",
  section: "here",
}

const wordsOf = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((one) => one !== "")

/** Letters to change to make one of the other. */
const distance = (a: string, b: string) => {
  let row = Array.from({ length: b.length + 1 }, (_, at) => at)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++)
      next.push(
        Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)),
      )
    row = next
  }
  return row[b.length]!
}

const alike = (asked: ReadonlyArray<string>, name: ReadonlyArray<string>): number => {
  const a = asked.join("")
  const b = name.join("")
  if (a === "" || b === "") return 0
  if (a === b) return 100
  if (asked.every((one) => name.includes(one)))
    return 70 + (15 * asked.length) / name.length + (name[0] === asked[0] ? 5 : 0)
  if (a.length >= 3 && b.startsWith(a)) return 72
  if (asked.every((one) => name.some((word) => word.startsWith(one)))) return 65
  if (a.length >= 4 && b.includes(a)) return 62
  const near = 1 - distance(a.slice(0, 60), b.slice(0, 60)) / Math.max(a.length, b.length, 1)
  return near >= 0.75 ? 80 * near : 40 * near
}

/** How well a name answers what was asked, 0 to about 125. From 50 it is a match. */
export const score = (asked: string, one: Named): number => {
  const all = wordsOf(asked)
  const said = all.filter((word) => !filler.has(word))
  const kind = said.map((word) => kinds[word] ?? kinds[word.replace(/s$/, "")])
  const bare = said.filter((_, at) => kind[at] === undefined)
  // "The jobs page" is named Jobs: there the kind is the name.
  const sort = said.filter((_, at) => kind[at] !== "page" && kind[at] !== "here")
  const name = wordsOf(one.name)
  const best = Math.max(...[all, said, sort, bare].map((words) => alike(words, name)))
  // "Clem bot" is a bot, and no job of that name, unless the name itself says bot.
  const things = said.filter((_, at) => ![undefined, "page", "here"].includes(kind[at]))
  const other =
    things.length > 0 &&
    one.kind !== "link" &&
    !kind.includes(one.kind) &&
    !things.every((word) => name.some((own) => own.replace(/s$/, "") === word.replace(/s$/, "")))
  if (other) return Math.min(best, 49)
  if (best < 50) return best
  const hints = kind.filter((hint) => hint !== undefined)
  const meant = hints.includes(one.kind) || (hints.includes("here") && one.here === true)
  return best + (meant ? 15 : 0) + (one.here === true ? 8 : 0) - (one.kind === "archived" ? 15 : 0)
}

export type Found =
  | { readonly one: Named }
  | { readonly many: ReadonlyArray<Named> }
  | { readonly nearest: ReadonlyArray<Named> }

/** The one thing meant, or the few it may be, or the nearest when nothing answers. */
export const find = (asked: string, among: ReadonlyArray<Named>): Found => {
  const byPath = new Map<string, { one: Named; points: number }>()
  for (const one of among) {
    const points = score(asked, one)
    const held = byPath.get(one.path)
    if (!held || points > held.points) byPath.set(one.path, { one, points })
  }
  const ranked = [...byPath.values()].sort((a, b) => b.points - a.points)
  const [first] = ranked
  if (!first || first.points < 50) return { nearest: ranked.slice(0, 5).map(({ one }) => one) }
  const close = ranked.filter(({ points }) => points >= 50 && first.points - points < 7)
  return close.length === 1 ? { one: first.one } : { many: close.slice(0, 8).map(({ one }) => one) }
}
