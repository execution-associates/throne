// Conversations of before the guard had words of its own (model.ts): they say what the deployment's
// provider calls its models, and what it said of its mistakes. Both are put into Throne's words, once, for
// whoever reads them and for the file that a person takes along (export.ts).
import type { Db } from "@throne/chat-server/pg"
import { busyWords } from "./line.ts"

const done = "cloud:in-our-words"
/** At so many rows at once other work has its turn. */
const atOnce = 2000
const instead = "The model could not answer."
/** How the sentences begin that Throne says itself as a turn ends or a line is noted. */
const ours = [
  busyWords.slice(0, 20),
  "The model ",
  "The answer was as long",
  "The answer broke off",
  "This is too long for the model",
  "This conversation ",
  "Throne ",
  "What came in last",
  "It took ",
  "It has gone on",
  "It was cut off",
  "Something went wrong in Throne",
  "Models can't be used here",
  "the model did not answer",
  "the model could not be reached",
  "the model provider did not let Throne in",
  "the models are busy",
  "the answer broke off",
  "there is no model ",
]
const inOurs = (text: string) => ours.some((one) => text.startsWith(one))
const [opens, closes] = ["<local-command-stdout>", "</local-command-stdout>"]

export async function inOurWords(db: Db): Promise<void> {
  if (await db.get("SELECT 1 FROM kv WHERE key=?", done)) return
  const { last } = (await db.get<{ last: number | null }>(
    "SELECT max(rowid) AS last FROM cloud_lines",
  ))!
  for (let from = 0; from < (last ?? 0); from += atOnce) {
    const range = [from, from + atOnce]
    // Those of a model of the person's own say which was asked, and are theirs to read.
    await db.run(
      `UPDATE cloud_lines SET record=json_set(record,'$.message.model',
         (SELECT model FROM cloud_sessions WHERE id=cloud_lines.session))
       WHERE rowid>? AND rowid<=? AND record->>'type'='assistant' AND record->>'asked' IS NULL
         AND record->'message'->>'model' <> (SELECT model FROM cloud_sessions WHERE id=cloud_lines.session)`,
      ...range,
    )
    const notes = await db.all<{ at: number; content: string }>(
      `SELECT rowid AS at, record->>'content' AS content FROM cloud_lines
       WHERE rowid>? AND rowid<=? AND record->>'type'='system' AND record->>'subtype'='local_command'`,
      ...range,
    )
    for (const { at, content } of notes)
      if (content.startsWith(opens) && !inOurs(content.slice(opens.length)))
        await db.run(
          "UPDATE cloud_lines SET record=json_set(record,'$.content',?) WHERE rowid=?",
          `${opens}${instead}${closes}`,
          at,
        )
  }
  // And how an agent stands that stopped at one.
  const stand = await db.all<{ at: number; msg: string | null }>(
    "SELECT rowid AS at, status->>'msg' AS msg FROM cloud_agents WHERE status->>'state'='error'",
  )
  for (const { at, msg } of stand)
    if (msg && !inOurs(msg))
      await db.run(
        "UPDATE cloud_agents SET status=json_set(status,'$.msg',?) WHERE rowid=?",
        instead,
        at,
      )
  await db.run("INSERT INTO kv(key,value) VALUES(?,'1') ON CONFLICT(key) DO NOTHING", done)
}
