// A question that nobody waits for (src/agents/once.ts): which model is asked after which.
import { expect, test } from "bun:test"
import { Line } from "../src/agents/line.ts"
import type { ModelView } from "../src/agents/model.ts"
import { askOnce, type Ways } from "../src/agents/once.ts"
import { Accounts } from "../src/agents/own.ts"
import { withoutSecrets } from "../src/agents/turns.ts"

const large: ModelView = { id: "large", context: 1000 }
const small: ModelView = { id: "small", context: 1000 }
const mine: ModelView = { id: "mine/big", context: 1000, account: "mine" }
const says = (text: string) =>
  new Response(
    [{ type: "content_block_delta", delta: { type: "text_delta", text } }, { type: "message_stop" }]
      .map((one) => `data: ${JSON.stringify(one)}\n\n`)
      .join(""),
  )
const no = (status: number) => Response.json({ error: `no: ${status}` }, { status })

const ways = (answers: Record<string, () => Response>, passes = true) => {
  const asked: string[] = []
  /** What was made to rest for its failure. */
  const rested: string[] = []
  const line = new Line()
  const all: Ways = {
    line: () => line,
    ask: async (_, { id }) => {
      asked.push(id)
      return answers[id]!()
    },
    left: async () => undefined,
    standIn: async (_, plan, failed, _why, again) => {
      if (!again) rested.push(failed.id)
      return passes ? plan[plan.indexOf(failed) + 1] : undefined
    },
  }
  return { asked, rested, all }
}
const call = { agent: "decisions", effort: "" }

test("an account of theirs that is empty keeps nobody from what comes with Throne", async () => {
  const { asked, all } = ways({ "mine/big": () => no(402), large: () => says("Yes.") })
  const got = await askOnce(all, "aside", [{ asked: "mine/big", plan: [mine, large] }], call, "{}")
  expect(got).toEqual({ text: "Yes.", model: "large" })
  expect(asked).toEqual(["mine/big", "large"])
})

test("what is used up of Throne's is asked of none of Throne's, and that is what is said in the end", async () => {
  const { asked, all } = ways({ large: () => no(402), "mine/big": () => no(500) })
  const plan = [large, mine, small]
  const went = askOnce(all, "aside", [{ asked: "large", plan }], call, "{}")
  await expect(went).rejects.toThrow("no: 402")
  expect(asked).toEqual(["large", "mine/big"])
})

test("where the whole machine may ask nothing, nothing else is asked", async () => {
  const { asked, rested, all } = ways({ large: () => no(423), "mine/big": () => says("Yes.") })
  const went = askOnce(
    all,
    "aside",
    [
      { asked: "large", plan: [large, mine] },
      { asked: "mine/big", plan: [mine] },
    ],
    call,
    "{}",
  )
  await expect(went).rejects.toThrow("no: 423")
  expect([asked, rested]).toEqual([["large"], []])
})

test("what refused once rests once, however often the account that stands in for it is busy", async () => {
  let n = 0
  const { asked, rested, all } = ways({
    large: () => no(402),
    "mine/big": () => (n++ < 1 ? no(429) : says("Yes.")),
  })
  const plan = [large, mine]
  const got = await askOnce(all, "aside", [{ asked: "large", plan }], call, "{}")
  expect(got.model).toBe("mine/big")
  expect(asked).toEqual(["large", "mine/big", "mine/big"])
  expect(rested.filter((one) => one === "large")).toHaveLength(1)
}, 20_000)

test("nothing stands in where the person's fallbacks don't have it so; the deployment's next one is asked", async () => {
  const { asked, all } = ways({ large: () => no(500), small: () => says("Yes.") }, false)
  const plan = [large, mine]
  const choices = [
    { asked: "large", plan },
    { asked: "small", plan: [small] },
  ]
  expect((await askOnce(all, "aside", choices, call, "{}")).model).toBe("small")
  expect(asked).toEqual(["large", "small"])
})

test("the one key that a release before kept is hidden still, and is of no use any more", async () => {
  const secrets = new Map([["cloud:model-key", "sealed:sk-of-the-release-before"]])
  const db = {
    get: async (sql: string, name: string) =>
      sql.includes("FROM secrets") && secrets.has(name) ? { value: secrets.get(name) } : undefined,
    run: async (sql: string, name: string, value: string) =>
      void (sql.startsWith("DELETE") ? secrets.delete(name) : secrets.set(name, value)),
    tx: (work: () => Promise<unknown>) => work(),
  }
  const accounts = () =>
    new Accounts({
      db: db as never,
      sealer: {
        seal: (plain: string) => `sealed:${plain}`,
        open: (sealed: string) => sealed.replace("sealed:", ""),
      } as never,
      ours: [],
      included: [],
      fetch: () => Promise.reject(new Error("nobody is asked")),
      hold: () => undefined,
      changed: () => undefined,
    })
  for (let starts = 0; starts < 2; starts++) {
    const all = accounts()
    await all.begin()
    expect(all.keys).toEqual(["sk-of-the-release-before"])
    expect(all.models).toEqual([])
    expect(secrets.has("cloud:model-key")).toBe(false)
  }
})

test("a tool is given what the model wrote, but for the keys of model accounts; and it takes no time", () => {
  const masks = [
    { name: "DB_USER", value: "postgres" },
    ...Array.from({ length: 60 }, (_, n) => ({ name: `S${n}`, value: `a-secret-of-theirs-${n}` })),
  ]
  const keys = [{ name: "MODEL_KEY", value: "sk-of-their-account-1" }]
  const use = (input: unknown) => ({ type: "tool_use", id: "a", name: "run_code", input })
  const code = "connect('postgres://localhost', 'sk-of-their-account-1')"
  expect(withoutSecrets(use({ code }), masks, keys)).toEqual(
    use({ code: "connect('postgres://localhost', '⟨secret MODEL_KEY⟩')" }),
  )
  expect(withoutSecrets({ type: "text", text: "It is postgres." }, masks, keys)).toEqual({
    type: "text",
    text: "It is ⟨secret DB_USER⟩.",
  })
  const began = performance.now()
  withoutSecrets(use({ all: Array.from({ length: 295_000 }, () => "") }), masks, keys)
  expect(performance.now() - began).toBeLessThan(1000)
  // One that is broken by it is not used at all.
  expect(withoutSecrets(use({ n: 123456789012 }), [], [{ name: "K", value: "123456789012" }])).toBe(
    undefined,
  )
})
