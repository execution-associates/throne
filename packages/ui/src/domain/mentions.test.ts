import { describe, expect, it } from "vitest"
import {
  claudeModel,
  draftSegments,
  insertMention,
  matchMentions,
  type Mention,
  mentionAt,
  mentionBefore,
  ompModel,
  sentSegments,
  subagentModel,
  toDraft,
  toSent,
} from "./mentions.ts"

const astra = subagentModel({
  name: "codex-gpt-6-2-astra",
  model: "codex/gpt-6.2-astra",
  provider: "codex",
})
const minime: Mention = {
  kind: "machine",
  label: "minime",
  detail: "Machine",
  token: "[minime](throne://machine/minime)",
}
const minimax = ompModel("refuseless/minimax-m3.1-flash", "MiniMax M3.1 Flash")

describe("a mention in a draft", () => {
  it("opens on an @ at a word's start, and not inside one", () => {
    expect(mentionAt("Have @gpt", 9)).toEqual({ start: 5, query: "gpt" })
    expect(mentionAt("Have @gpt review", 7)).toEqual({ start: 5, query: "g" })
    expect(mentionAt("(@", 2)).toEqual({ start: 1, query: "" })
    expect(mentionAt("me@home", 7)).toBeUndefined()
    expect(mentionAt("@gpt ", 5)).toBeUndefined()
  })

  it("matches whatever stands between the letters, the best kind first", () => {
    expect(matchMentions([astra, minime], "gpt62")).toEqual([astra])
    expect(matchMentions([astra, minime], "Astra")).toEqual([astra])
    expect(matchMentions([minimax, minime], "minim").map((one) => one.kind)).toEqual([
      "model",
      "machine",
    ])
    expect(matchMentions([astra, minime], "machine")).toEqual([minime])
    expect(matchMentions([astra], "zz")).toEqual([])
    expect(matchMentions([astra], "--")).toEqual([])
  })

  it("is sent as its token, and reads back as the same draft", () => {
    let made = insertMention("Have @ast", { start: 5, query: "ast" }, astra, {})
    expect(made.draft).toBe("Have @gpt-6.2-astra ")
    expect(made.caret).toBe(made.draft.length)
    const more = `${made.draft}review it on @mi`
    made = insertMention(more, { start: more.length - 3, query: "mi" }, minime, made.mentions)
    const draft = `${made.draft.trim()}.`
    const sent = toSent(draft, made.mentions)
    expect(sent).toBe(
      "Have @agent-throne:codex-gpt-6-2-astra review it on [minime](throne://machine/minime).",
    )
    const again = toDraft(sent, false, [astra])
    expect(again.draft).toBe(draft)
    expect(toSent(again.draft, again.mentions)).toBe(sent)
  })

  it("stands apart from a bracket, where a harness would not see it", () => {
    const held = { [astra.label]: astra }
    expect(toSent("(@gpt-6.2-astra)", held)).toBe("( @agent-throne:codex-gpt-6-2-astra)")
  })

  it("once edited is plain words", () => {
    const held = { [astra.label]: astra, minime }
    expect(toSent("@gpt-6.2-astral @minime-2 me@minime", held)).toBe(
      "@gpt-6.2-astral @minime-2 me@minime",
    )
    expect(mentionBefore("ask @minime now", held, 11)).toEqual({ start: 4, end: 11 })
    expect(mentionBefore("ask @minime now", held, 10)).toBeUndefined()
  })

  it("keeps two of one name apart", () => {
    const one = ompModel("a/flash", "Flash")
    const two = ompModel("b/flash", "Flash")
    const first = insertMention("@", { start: 0, query: "" }, one, {})
    const both = insertMention(
      `${first.draft}@`,
      { start: first.draft.length, query: "" },
      two,
      first.mentions,
    )
    expect(toSent(both.draft.trim(), both.mentions)).toBe("^a/flash ^b/flash")
  })
})

describe("a sent message", () => {
  const drawn = (text: string, omp: boolean) =>
    sentSegments(text, omp).map((one) => (typeof one === "string" ? one : [one.kind, one.label]))

  it("draws its tokens, and only its own harness's", () => {
    expect(drawn("Have ^codex/gpt-6.2-astra, then stop.", true)).toEqual([
      "Have ",
      ["model", "gpt-6.2-astra"],
      ", then stop.",
    ])
    expect(drawn("x ^a/b", false)).toEqual(["x ^a/b"])
    expect(drawn(`ask ${claudeModel("opus").token}`, false)).toEqual(["ask ", ["model", "opus"]])
    expect(drawn("see [docs](https://a.test)", false)).toEqual(["see [docs](https://a.test)"])
  })

  it("has no chips without mentions", () => {
    expect(draftSegments("mail me@home", {})).toEqual(["mail me@home"])
  })
})
