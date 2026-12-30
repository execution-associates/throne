import { Effect } from "effect"
import { expect, test } from "vitest"
import { SaveAppearance } from "./commands.ts"
import { setSteady } from "./machines/machines.ts"
import { defaultAppearance } from "./model.ts"

test("what waits to be saved goes to the machine it was chosen on, also when another is in front by then", async () => {
  const sent: string[] = []
  let letGo = () => {}
  const first = new Promise<void>((done) => (letGo = done))
  const front = (machine: string) => {
    const to = (async (_: unknown, init?: RequestInit) => {
      const { appearance } = JSON.parse(String(init?.body)) as { appearance: { mode: string } }
      sent.push(`${machine} ${appearance.mode}`)
      if (sent.length === 1) await first
      return Response.json({ appearance })
    }) as typeof fetch
    globalThis.fetch = to
    setSteady({ machine, fetch: to })
  }
  const save = (mode: "light" | "dark" | "system", from: "light" | "dark" | "system") =>
    Effect.runPromise(
      SaveAppearance.make({
        appearance: { ...defaultAppearance, mode },
        from: { ...defaultAppearance, mode: from },
        themes: [],
      }).effect as Effect.Effect<unknown>,
    )
  front("m_a")
  const [one, two] = [save("light", "system"), save("dark", "light")]
  front("m_b")
  const three = save("light", "system")
  letGo()
  await Promise.all([one, two, three])
  expect(sent.toSorted()).toEqual(["m_a dark", "m_a light", "m_b light"])
})
