// A model's answer as it comes: server-sent events whose data is JSON.
export class SseReader {
  private readonly text = new TextDecoder()
  private left = ""

  /** The events these bytes complete. */
  feed(bytes: Uint8Array): unknown[] {
    const lines = (this.left + this.text.decode(bytes, { stream: true })).split("\n")
    this.left = lines.pop()!
    return lines.flatMap((line) => {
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
