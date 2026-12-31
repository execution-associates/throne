// What a permission asks to run, as it goes to a sidebar, the Inbox and a phone: a secret that Throne
// keeps goes by its name there, as in what a model is sent (mask.ts). The screen it was read off is
// left as it is, and so is all that the dialog is answered by.
import type { Terminal } from "@throne/protocol"
import { type Mask, maskOf, maskText } from "./mask.ts"

/** Of a value this long or longer, a dialog that wrapped it over lines still holds it. */
const wraps = 8

/** `text` with no kept value in it; where Throne doesn't know the values yet, `unknown`. */
export function hidden(
  text: string,
  masks: ReadonlyArray<Mask> | undefined,
  unknown = "(not shown until Throne has read your secrets)",
): string {
  if (!masks) return unknown
  let out = maskText(text, masks)
  for (const { name, value } of masks) {
    const letters = [...value.replace(/\s+/g, "")].map((one) =>
      one.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
    )
    if (letters.length < wraps) continue
    out = out.replace(new RegExp(letters.join("\\s*"), "g"), () => maskOf(name))
  }
  return out
}

/** A status's message: where the values are not known, the tool alone. */
export const hiddenMsg = (msg: string, masks: ReadonlyArray<Mask> | undefined): string =>
  hidden(msg, masks, msg.split(/[(:]/)[0]!)

/** The terminals with what their permissions would run hidden so. */
export const hiddenTerminals = (
  terminals: ReadonlyArray<Terminal>,
  masks: ReadonlyArray<Mask> | undefined,
): ReadonlyArray<Terminal> =>
  terminals.map((terminal) => {
    const { status } = terminal
    if (status?.state !== "blocked" || status.kind !== "permission") return terminal
    const { msg, permission } = status
    return {
      ...terminal,
      status: {
        ...status,
        msg: msg === null ? null : hiddenMsg(msg, masks),
        ...(permission
          ? {
              permission: {
                ...permission,
                title: hidden(permission.title, masks),
                body: hidden(permission.body, masks),
                question: hidden(permission.question, masks),
              },
            }
          : {}),
      },
    }
  })
