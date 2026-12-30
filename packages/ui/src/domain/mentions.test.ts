import { describe, expect, it } from "vitest"
import { ompRoles, usedFirst } from "./mentionModels.ts"
import {
  besideName,
  claudeModel,
  draftSegments,
  groupOf,
  harnessOf,
  insertMention,
  mainModel,
  matchMentions,
  type Mention,
  mentionAt,
  mentionBefore,
  modelValue,
  nameParts,
  ompModel,
  repoMentions,
  repoPath,
  reposIn,
  sentSegments,
  subagentModel,
  toDraft,
  toSent,
  unpickedRepo,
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

describe("repositories", () => {
  const home = { name: "~", path: "/h/me" }
  const repos = repoMentions([
    home,
    { name: "exa/throne", path: "/h/me/projects/exa/throne" },
    { name: "infra", path: "/h/me/infra" },
    { name: "projects/infra", path: "/h/me/projects/infra" },
    { name: "infra", path: "/h/me/projects/infra" },
    { name: "odd", path: "/srv/a (b)/odd one" },
  ])

  it("lists each path once, by as little of it as tells it from its namesakes", () => {
    expect(repos.map((one) => [one.label, one.detail])).toEqual([
      ["throne", "~/projects/exa/throne"],
      ["~/infra", "~/infra"],
      ["projects/infra", "~/projects/infra"],
      ["odd-one", "/srv/a (b)/odd one"],
    ])
    expect(repoPath(repos[3]!.token)).toBe("/srv/a (b)/odd one")
  })

  it("reads a draft's repositories in order, and through what is kept of it", () => {
    const [throne, infra] = [repos[0]!, repos[1]!]
    const mentions = { [throne.label]: throne, [infra.label]: infra }
    const draft = "From @~/infra into @throne, then @~/infra"
    expect(reposIn(draft, mentions)).toEqual(["/h/me/infra", "/h/me/projects/exa/throne"])
    const again = toDraft(toSent(draft, mentions), false, [])
    expect(again.draft).toBe(draft)
    expect(reposIn(again.draft, again.mentions)).toEqual(reposIn(draft, mentions))
  })

  it("finds a name that was typed and not picked, and every repository it could be", () => {
    const found = unpickedRepo("Fix it in @infra.", {}, repos, [])
    expect([found?.word, found?.start, found?.repos.length]).toEqual(["infra", 10, 2])
    expect(unpickedRepo("Fix it in @infra.", {}, repos, ["infra"])).toBeUndefined()
    expect(unpickedRepo("Ask @someone", {}, repos, [])).toBeUndefined()
  })
})

describe("a row of the list", () => {
  const model = (name: string) =>
    subagentModel({ name: "x", model: `refuseless/${name}`, provider: "refuseless" })

  it("says beside a name only what the name does not", () => {
    expect(besideName(model("glm-5.4-abliterated"))).toBe("refuseless")
    expect(besideName(minimax)).toBe("refuseless")
    expect(besideName(subagentModel({ name: "astra", model: "codex/gpt-6.3-astra" }))).toBe(
      "codex/gpt-6.3-astra",
    )
    const [throne, infra] = repoMentions([
      { name: "~", path: "/h/me" },
      { name: "throne", path: "/h/me/projects/exa/throne" },
      { name: "infra", path: "/h/me/infra" },
      { name: "infra", path: "/h/me/projects/infra" },
    ])
    expect([besideName(throne!), besideName(infra!)]).toEqual(["~/projects/exa", ""])
    expect(besideName(minime)).toBe("Machine")
  })

  it("keeps the end of a long name, where its family differs", () => {
    expect(nameParts(model("deepseek-v4.1-flash-abliterated-fast"))).toEqual([
      "deepseek-v4.1-flash-",
      "abliterated-fast",
    ])
    expect(nameParts(model("deepseek-v4.1-flash-abliterated"))[1]).toBe("flash-abliterated")
    expect(nameParts(model("glm-5.4"))).toEqual(["glm-5.4", ""])
  })
})

describe("models and their harness", () => {
  const sonnet = claudeModel("sonnet")
  const mentions = { [astra.label]: astra, [minimax.label]: minimax, sonnet }

  it("a model opens a prompt with nothing but repositories before it", () => {
    const [throne] = repoMentions([{ name: "throne", path: "/w/throne" }])
    const all = { ...mentions, throne: throne! }
    expect(mainModel("@throne @sonnet fix it", all)).toEqual({
      model: sonnet,
      at: 8,
      closes: false,
    })
    expect(mainModel("Have @sonnet fix it", all)).toBeUndefined()
    expect(mainModel("fix it", all)).toBeUndefined()
  })

  it("a prompt's only model runs it from its end too, unless the sentence leans on it", () => {
    const [throne] = repoMentions([{ name: "throne", path: "/w/throne" }])
    const all = { ...mentions, throne: throne! }
    const runs = (draft: string) => mainModel(draft, all)?.model
    expect(runs("@throne implement and /wrap @sonnet")).toBe(sonnet)
    expect(runs("fix it. @sonnet.")).toBe(sonnet)
    expect(runs("fix it @sonnet @throne")).toBe(sonnet)
    expect(runs("Plan it, then hand it to @sonnet")).toBeUndefined()
    for (const helper of [
      "Review it with",
      "Do it without",
      "write docs about",
      "then call",
      "reviewer:",
    ])
      expect(runs(`${helper} @sonnet`)).toBeUndefined()
    expect(runs(`Have @${astra.label} review it @sonnet`)).toBeUndefined()
    expect(runs(`@${astra.label} fix it @sonnet`)).toBe(astra)
  })

  it("gives the Model field's value for each kind of token", () => {
    expect([astra, minimax, sonnet].map(modelValue)).toEqual([
      "codex/gpt-6.2-astra",
      "refuseless/minimax-m3.1-flash",
      "sonnet",
    ])
    expect(modelValue({ ...astra, detail: "" })).toBeUndefined()
  })

  it("lists each harness's models apart", () => {
    const both = [ompModel("codex/gpt-6.2-astra", ""), astra]
    expect(matchMentions(both, "astra").map(groupOf)).toEqual(["model:claude", "model:omp"])
  })

  it("offers omp's roles, by name, which lead as --model takes them", () => {
    const roles = ompRoles({ "@slow": "codex/gpt-6.3-astra", "@advisor": "a/b" })
    expect(roles.map((one) => one.label)).toEqual(["default", "slow", "smol", "advisor"])
    expect(roles.map(modelValue)).toEqual(["@default", "@slow", "@smol", "@advisor"])
    const slow = roles[1]
    expect(matchMentions([astra, ...roles], "slow")).toEqual([slow])
    expect(matchMentions([astra, ...roles], "codex")).toEqual([astra])
    expect(groupOf(slow!)).toBe("model:omp-role")
    expect(harnessOf(slow!.token)).toBe("omp")
    expect(slow!.token).toBe("[slow](throne://model/omp/@slow)")
    const again = toDraft(toSent("Have @slow plan", { slow: slow! }), true, [])
    expect(again.draft).toBe("Have @slow plan")
    expect(modelValue(again.mentions["slow"]!)).toBe("@slow")
  })

  it("puts the models omp's config names before the rest of its catalog", () => {
    const catalog = ["big/a", "mine/b", "mine/c", "mine/d"].map((selector) => ({ selector }))
    expect(usedFirst(catalog, ["@slow", "mine/d", "mine/c"]).map((one) => one.selector)).toEqual([
      "mine/d",
      "mine/c",
      "mine/b",
      "big/a",
    ])
  })
})
