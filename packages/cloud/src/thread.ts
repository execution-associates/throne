// docs-worker.ts without a thread: the same work, in the object itself.
import { parseMarkdown, toMarkdown } from "@throne/docs"
import * as Y from "yjs"
import { computeRevision, createReplica, type DocTask } from "../../server/src/docs-merge.ts"

const run = (task: DocTask) => {
  if (task.op === "revision") return computeRevision(task)
  if (task.op === "create") return createReplica(task.markdown)
  if (task.op === "parse") return parseMarkdown(task.markdown).toJSON()
  const doc = new Y.Doc()
  Y.applyUpdate(doc, task.state)
  return toMarkdown(doc.getXmlFragment("rich"))
}
class Thread extends EventTarget {
  private over = false
  postMessage(task: DocTask) {
    setTimeout(() => {
      if (this.over) return
      let data: unknown
      try {
        data = { result: run(task) }
      } catch (error) {
        data = { error: error instanceof Error ? error.message : "Invalid Doc" }
      }
      this.dispatchEvent(new MessageEvent("message", { data }))
    }, 1)
  }
  terminate() {
    this.over = true
  }
}
;(globalThis as any).Worker = Thread
