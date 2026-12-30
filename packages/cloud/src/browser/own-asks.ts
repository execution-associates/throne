// Whether the person's answer to a question lets the agent act in their own Chrome (own.ts). The question
// is the agent's, and may look harmless, be asked by one that somebody misled, or be answered with a no.
// So it is judged here by what throne itself wrote down of question and answer, and in doubt it lets
// nothing: only an option that was pressed, and that doesn't decline, does. Where anybody else has said
// something meanwhile, the page also has to have told the person so and they left it in (`ticked`).
import type { Db } from "@throne/chat-server/pg"

const prefix = "cloud:own-ask:"
/** Long after a question is closed nobody asks for this any more. */
const keptMs = 30 * 86_400_000

interface Note {
  readonly at: number
  /** The options that the agent said decline. */
  readonly no?: ReadonlyArray<string>
  /** The answer that the person gave on the page with the tick on: the option's id, or "" for words. */
  readonly ticked?: string
}
/** Words that an option, or an answer, begins with where it turns something down, in the main languages. */
const declining =
  /^\W*(no|nope|nah|none|not|nothing|never|don'?t|do not|cancel|stop|abort|skip|later|decline|deny|reject|refuse|dismiss|ignore|leave|keep|wait|hold|undo|back|close|nein|nicht|kein\w*|nie|abbrechen|ablehnen|später|lass\w*|non|ne|jamais|annuler|refuser|plus tard|rien|cancelar|nunca|nada|rechazar|ahora no|después|não|nao|recusar|depois|annulla|mai|niente|rifiuta|nee|niet|nooit|annuleren|weiger\w*|nej|inte|aldrig|avbryt|nie|anuluj|нет|не|отмена|никогда|いいえ|キャンセル|やめる|否|不|取消|拒绝|아니\S*|취소)(?![\p{L}\p{N}])/iu
/** And those that do it anywhere in one that doesn't begin with a yes: "I'd rather not", "Please don't". */
const within =
  /(?<![\p{L}\p{N}])(no|not|none|nothing|never|\w+n't|cancel|stop|decline|reject|refuse|without|instead|nein|nicht|kein\w*|non|pas|rien|nunca|nada|não|nao|niente|nee|niet|geen|nej|inte|ikke|нет|не)(?![\p{L}\p{N}])/iu
const agreeing =
  /^\W*(yes|yep|yeah|ok|okay|sure|ja|jawohl|oui|s[ií]|sim|claro|vale|да|はい|是|好|네|예)(?![\p{L}\p{N}])/iu
export const declines = (words: string): boolean => {
  const plain = words.normalize("NFKC").replaceAll("\u2019", "'")
  return declining.test(plain) || (!agreeing.test(plain) && within.test(plain))
}

export class OwnAsks {
  constructor(private readonly db: Db) {}

  private async note(id: string): Promise<Note | undefined> {
    const row = await this.db.get<{ value: string }>(
      "SELECT value FROM kv WHERE key=?",
      prefix + id,
    )
    return row && (JSON.parse(row.value) as Note)
  }
  private put(id: string, change: (was: Note | undefined) => Omit<Note, "at">): Promise<void> {
    return this.db.tx(async () => {
      const now = Date.now()
      await this.db.run(
        "INSERT INTO kv(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        prefix + id,
        JSON.stringify({ ...change(await this.note(id)), at: now }),
      )
      // One whose question is still open stays, however old it is.
      await this.db.run(
        `DELETE FROM kv WHERE key LIKE '${prefix}%' AND CAST(value->>'at' AS INTEGER)<?
           AND NOT EXISTS (SELECT 1 FROM agent_asks WHERE id=substr(key,${prefix.length + 1}) AND state='open')
           AND NOT EXISTS (SELECT 1 FROM chat_asks WHERE id=substr(key,${prefix.length + 1}) AND state='open')`,
        now - keptMs,
      )
    })
  }
  /** A question was asked, and these of its options decline. Asked again, those it had stay so. */
  asked(id: string, no: ReadonlyArray<string>): Promise<void> {
    return this.put(id, (was) => ({
      ...was,
      no: [...new Set([...(was?.no ?? []), ...no])],
    }))
  }
  /** The person answers on throne's page: with the tick on, or without it. */
  answers(id: string, choice: string | undefined, tick: boolean): Promise<void> {
    return this.put(id, (was) => ({
      ...(was?.no ? { no: was.no } : {}),
      ...(tick ? { ticked: choice ?? "" } : {}),
    }))
  }

  /** Whether the answer to it lets the agent act there; `clean`: nobody else has said anything meanwhile. */
  async lets(id: string | undefined, clean: boolean): Promise<boolean> {
    if (id === undefined) return false
    const row =
      (await this.db.get<{ state: string; options: string; answer: string | null }>(
        "SELECT state, options, answer FROM agent_asks WHERE id=?",
        id,
      )) ??
      (await this.db.get<{ state: string; options: string; answer: string | null }>(
        "SELECT state, options, answer FROM chat_asks WHERE id=?",
        id,
      ))
    if (row?.state !== "answered" || !row.answer) return false
    const options = JSON.parse(row.options) as ReadonlyArray<{ id: string; label: string }>
    const answer = JSON.parse(row.answer) as {
      choice?: string | null
      text?: string
      other?: string
    }
    const choice = answer.choice ?? undefined
    const note = await this.note(id)
    if (options.length > 0) {
      const picked = options.find((one) => one.id === choice)
      if (!picked || note?.no?.some((one) => one === picked.id || one === picked.label))
        return false
      if (declines(picked.label) || declines(picked.id)) return false
    } else {
      // It asked for words, and has them.
      const words = (answer.text ?? answer.other ?? "").trim()
      if (words === "" || declines(words)) return false
    }
    return clean || note?.ticked === (choice ?? "")
  }
}

type Fields = Record<string, unknown>
/** A tool that asks the person, with a way to say which options decline. */
export const withDeclines = (schema: object): object => {
  const whole = structuredClone(schema) as { properties?: { options?: { items?: Fields } } }
  const items = whole.properties?.options?.items
  if (items)
    items.properties = {
      ...(items.properties as Fields),
      declines: {
        type: "boolean",
        description:
          "true on each option that turns down what you ask, such as No or Not now. Any other lets you go on with it.",
      },
    }
  return whole
}
/** What a tool that asks was given, without those marks, and the options that have them. */
export const declined = (
  input: Fields,
): { readonly input: Fields; readonly no: ReadonlyArray<string> } => {
  if (!Array.isArray(input.options)) return { input, no: [] }
  const no: string[] = []
  const options = (input.options as Fields[]).map((one) => {
    if (typeof one !== "object" || one === null) return one
    const { declines: turns, ...rest } = one
    // It may name none, and be given one then.
    if (turns === true)
      no.push(...[one.id, one.label].flatMap((name) => (name ? [String(name)] : [])))
    return rest
  })
  return { input: { ...input, options }, no }
}
/** The id of the question that a tool has asked, by its answer. */
export const askIn = (result: string): string | undefined =>
  /"ask_id":\s*"([\w-]{4,80})"/.exec(result)?.[1]
