// What an open throne hears of its agents' pages and files, by way of the guard, which holds the
// sockets while the machine sleeps (agents/pages.ts). A frame's receipt comes back as a request.
import { PageMessages } from "../../../server/src/page-messages.ts"

/** Sends one event of the stream to every open page; answers how many there are. */
export type Show = (frame: string) => Promise<number>
const receiptMs = 1500

export class CloudMessages extends PageMessages {
  private readonly receipts = new Map<string, (frames: number) => void>()
  constructor(private readonly show: Show) {
    super()
    this.watch((payload) => void this.told(payload).catch(() => undefined))
  }
  private told(payload: string): Promise<number> {
    return this.show(`event: page-message\ndata: ${payload}\n\n`)
  }
  override acknowledge(receipt: string, frames: number): void {
    this.receipts.get(receipt)?.(frames)
  }
  /** Every open page answers for its own frames. */
  override async send(page: string, id: string, data: unknown): Promise<number> {
    const receipt = crypto.randomUUID()
    let frames = 0
    let heard = 0
    const all = Promise.withResolvers<void>()
    let open = Number.POSITIVE_INFINITY
    const look = () => heard >= open && all.resolve()
    this.receipts.set(receipt, (count) => {
      frames += count
      heard++
      look()
    })
    const late = setTimeout(all.resolve, receiptMs)
    try {
      open = await this.told(JSON.stringify({ page, id, data, receipt }))
      look()
      await all.promise
      return frames
    } finally {
      clearTimeout(late)
      this.receipts.delete(receipt)
    }
  }
}
