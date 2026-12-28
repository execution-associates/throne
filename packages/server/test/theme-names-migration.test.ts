import { expect, test } from "bun:test"
import { memoryDb, migrate } from "@throne/chat-server/pg"
import { migrateChat } from "@throne/chat-server/db"
import { migrateThrone, steps } from "../src/schema.ts"

const migrated = async (appearance?: unknown): Promise<unknown> => {
  const at = steps.findIndex((one) => one.includes("'execution-associates' THEN 'outro'"))
  const db = await memoryDb(async (fresh) => {
    await migrateChat(fresh)
    await migrate(fresh, "schema_migrations", steps.slice(0, at))
  })
  try {
    if (appearance !== undefined)
      await db.run(
        "INSERT INTO kv (key, value) VALUES ('appearance', ?)",
        JSON.stringify({ appearance }),
      )
    await migrateThrone(db)
    const row = await db.get<{ value: string }>("SELECT value FROM kv WHERE key = 'appearance'")
    return row && JSON.parse(row.value).appearance
  } finally {
    await db.close()
  }
}

test("a kept appearance names Intro and Outro, its settings with it and everything else as it was", async () => {
  const look = (dim: number) => ({ texture: "subtle", backdrop: "field", dim })
  expect(
    await migrated({
      mode: "system",
      light: "ocai",
      dark: "execution-associates",
      prefs: { ocai: look(0.4), "execution-associates": look(0.5), harbor: look(0.6) },
      motion: false,
      text: { chat: { size: 15 } },
    }),
  ).toEqual({
    mode: "system",
    light: "intro",
    dark: "outro",
    prefs: { intro: look(0.4), outro: look(0.5), harbor: look(0.6) },
    motion: false,
    text: { chat: { size: 15 } },
  })
  // Settings already kept under the new name win, and a theme of the person's own stays.
  expect(
    await migrated({
      mode: "dark",
      light: "intro",
      dark: "harbor",
      prefs: { ocai: look(0.4), intro: look(0.7) },
    }),
  ).toEqual({ mode: "dark", light: "intro", dark: "harbor", prefs: { intro: look(0.7) } })
  expect(await migrated({ mode: "light", light: "ocai", dark: "ocai" })).toEqual({
    mode: "light",
    light: "intro",
    dark: "intro",
    prefs: {},
  })
  expect(await migrated()).toBeUndefined()
})
