import { editorDraft } from "../client.ts"
import { written } from "./talk.ts"
import { terminalAt } from "./touchKeys.ts"

/** What is at Claude Code's prompt, once what was last said is written there whole. */
export const promptOnceWritten = async (terminal: string) => {
  // Said to it until now: it is not still listening as its words are taken.
  terminalAt(terminal)?.talk(false, "hold", () => false)
  const spoken = await written()
  let read = await editorDraft(terminal)
  for (let tries = 0; spoken && tries < 5 && read.ok; tries++) {
    await new Promise((done) => setTimeout(done, 400))
    const again = await editorDraft(terminal)
    const same = again.ok && again.value.text === read.value.text
    read = again
    // Nothing yet, it may still be on its way.
    if (same && read.ok && read.value.text.trim() !== "") break
  }
  return read
}
