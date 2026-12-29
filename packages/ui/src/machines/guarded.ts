// The way to a machine, with what comes back over it held to that machine: nothing it says can name
// a thing of another's (domain/unmarked.ts). Every machine of the page is behind this, the one in
// front too (`Machines.put`).
import { unmarked, unmarkedJson } from "../domain/unmarked.ts"
import { readEvents } from "../embed/shims.ts"
import type { Way } from "./machines.ts"

/** What is a picture, a sound or a file is taken as bytes, and names nothing. */
const guardAnswer = (answer: Response): Response => {
  const text = answer.text.bind(answer)
  Object.defineProperties(answer, {
    text: { configurable: true, value: async () => unmarkedJson(await text()) },
    json: { configurable: true, value: async () => unmarked(JSON.parse(await text())) as unknown },
  })
  return answer
}

const guard = (way: Way): Way => ({
  request: async (request) => guardAnswer(await way.request(request)),
  open: (path, hear) => {
    // A socket's message is whole; a stream's text is cut anywhere, so it is put together first.
    if (path.startsWith("/ws/"))
      return way.open(path, (event) =>
        hear(event.type === "text" ? { ...event, data: unmarkedJson(event.data ?? "") } : event),
      )
    let kept = ""
    return way.open(path, (event) => {
      if (event.type !== "text") return hear(event)
      const { events, rest } = readEvents(kept + (event.data ?? ""))
      kept = rest
      for (const { type, id, data } of events) {
        const lines = unmarkedJson(data).split("\n")
        hear({
          type: "text",
          data: `event: ${type}\n${id === "" ? "" : `id: ${id}\n`}${lines.map((one) => `data: ${one}\n`).join("")}\n`,
        })
      }
    })
  },
})

const known = new WeakMap<Way, Way>()
export const guarded = (way: Way): Way => {
  let one = known.get(way)
  if (!one) {
    one = guard(way)
    known.set(way, one)
    // Put in again, it is not gone over twice.
    known.set(one, one)
  }
  return one
}
