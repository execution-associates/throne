// Throne's debug log: lines on the process's own output (`journalctl -u
// throne`), written only while the log level is `debug` (THRONE_LOG_LEVEL,
// Settings › Server › Logging), which is read at each line.
import type { ModalInput, ModalReport } from "@throne/protocol"
import { ModalReport as Report } from "@throne/protocol"
import { action, type ThroneAction } from "./actions.ts"

export const debugging = (): boolean => process.env.THRONE_LOG_LEVEL === "debug"

export const debugLog = (line: () => string): void => {
  if (debugging()) console.log(`debug: ${line()}`)
}

const inputWords = (input: ModalInput): string =>
  [
    input.type,
    input.key === undefined ? "" : JSON.stringify(input.key),
    input.on === undefined ? "" : `on ${input.on}`,
    `(focus ${input.focus}${input.trusted ? "" : ", by a script"})`,
  ]
    .filter((one) => one !== "")
    .join(" ")

/**
 * One line: what a person reads first, then everything as JSON. The page's
 * words are its own, so a control character in them never starts a line.
 */
export const modalLine = (report: ModalReport): string => {
  const { event, modal, trigger, input } = report
  const by = event === "closed" ? "" : ` by ${trigger}${input ? `: ${inputWords(input)}` : ""}`
  const line = `modal ${event}: ${modal}${by} ${JSON.stringify(report)}`
  return line.replace(/[\p{Cc}\u2028\u2029]/gu, " ")
}

export const debugActions = (): ReadonlyArray<ThroneAction> => [
  action({
    name: "report_modal",
    description:
      "Throne's page saying that one of its modals opened or closed, and what set it off. Written to throne's own log while its log level is debug (THRONE_LOG_LEVEL), else dropped.",
    method: "POST",
    path: "debug/modals",
    input: Report,
    run: (report) => {
      debugLog(() => modalLine(report))
      return { logged: debugging() }
    },
  }),
]
