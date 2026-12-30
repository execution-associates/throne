// A model's answer as it comes: server-sent events whose data is JSON.
import { TooMuch } from "./given.ts"

/** The lines of a stream. One that isn't over is kept in the pieces that it came in, and not looked through again. */
export class Lines {
  private readonly text = new TextDecoder()
  private pieces: string[] = []
  private size = 0
  constructor(private readonly most = Number.POSITIVE_INFINITY) {}

  /** The lines that these bytes complete. */
  feed(bytes: Uint8Array): string[] {
    const lines = this.text.decode(bytes, { stream: true }).split("\n")
    const rest = lines.pop()!
    if (lines.length > 0) {
      lines[0] = [...this.pieces, lines[0]].join("")
      this.pieces = []
      this.size = 0
    }
    if (rest !== "") this.pieces.push(rest)
    this.size += rest.length
    if (this.size > this.most || lines.some((one) => one.length > this.most)) throw new TooMuch()
    return lines
  }
  /** What came after the last of them. */
  rest(): string {
    return this.pieces.join("")
  }
}

export class SseReader {
  private readonly lines = new Lines()

  /** The events these bytes complete. */
  feed(bytes: Uint8Array): unknown[] {
    return this.lines.feed(bytes).flatMap((line) => {
      if (!line.startsWith("data:")) return []
      try {
        return [JSON.parse(line.slice(5)) as unknown]
      } catch {
        // Not JSON: nothing of the model's.
        return []
      }
    })
  }
}
