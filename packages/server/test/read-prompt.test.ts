// What a prompt says, from a decision model's probabilities: the edges no journey
// can hold still, since a real model's answers move.
import { expect, test } from "bun:test"
import { promptQuestions, promptSays, writtenSays } from "../src/decisions/prompt.ts"

const choice = (id: string, p: number) => ({
  type: "choice" as const,
  choice: id,
  probabilities: { [id]: p },
})
const noul = (p: number) => ({ type: "noul" as const, noul: p })

test("a sure answer is taken, and one that is not sure is none", () => {
  const repos = ["isb", "throne"]
  expect(
    promptSays(
      {
        home: choice("repository_2", 0.97),
        effort: choice("high", 0.9),
        plan: noul(0.97),
        archive: noul(0.03),
        inPlace: noul(0.6),
      },
      repos,
    ),
  ).toEqual({ home: "throne", effort: "high", plan: true, archive: false, inPlace: false })
  expect(
    promptSays({ home: choice("repository_2", 0.5), effort: choice("high", 0.65) }, repos),
  ).toEqual({ home: null, effort: null, plan: false, archive: false, inPlace: false })
  expect(
    promptSays({ home: choice("even", 0.9), effort: choice("unsaid", 1) }, repos),
  ).toMatchObject({
    home: null,
    effort: null,
  })
})

test("which repository is asked only when several are named", () => {
  expect(Object.keys(promptQuestions(["throne"]))).not.toContain("home")
  expect(Object.keys(promptQuestions(["isb", "throne"]))).toContain("home")
})

test("the naming model's reply gives only settings there are, whatever it wraps them in", () => {
  const repos = ["isb", "throne"]
  const said = (json: string) => writtenSays(`Here:\n\`\`\`json\n${json}\n\`\`\``, repos)
  expect(said(`{"effort":"high","plan":true,"home":"throne"}`)).toEqual({
    home: "throne",
    effort: "high",
    plan: true,
    archive: false,
    inPlace: false,
  })
  expect(said(`{"effort":"enormous","plan":"yes","home":"elsewhere"}`)).toEqual({
    home: null,
    effort: null,
    plan: false,
    archive: false,
    inPlace: false,
  })
  expect(writtenSays("I cannot help with that.", repos)).toBeNull()
})
