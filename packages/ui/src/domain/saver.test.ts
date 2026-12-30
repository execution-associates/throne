import { expect, test } from "vitest"
import { type Answer, Saver } from "./saver.ts"

type Look = Readonly<Record<string, number>>
const same = (a: Look, b: Look) => JSON.stringify(a) === JSON.stringify(b)

/** A throne that answers when it is let, and changes only what differs from `was`. */
function throne(start: Look) {
  let now = start
  const sent: Array<{ value: Look; was: Look }> = []
  const waits: Array<(ok: boolean) => void> = []
  const saver = new Saver<Look>(
    (value, was) =>
      new Promise<Answer<Look>>((answer) => {
        sent.push({ value, was })
        waits.push((ok) => {
          if (!ok) return answer({ ok: false, reason: "away" })
          const next = { ...now }
          for (const key of new Set([...Object.keys(value), ...Object.keys(was)]))
            if (value[key] !== was[key]) next[key] = value[key]!
          answer({ ok: true, now: (now = next) })
        })
      }),
    same,
  )
  saver.read(start)
  const answers = async (ok = true) => {
    waits.shift()!(ok)
    await new Promise((done) => setTimeout(done, 0))
  }
  return {
    saver,
    sent,
    answers,
    now: () => now,
    elsewhere: (more: Look) => (now = { ...now, ...more }),
  }
}

test("of a slider's steps only the newest that waits goes, as a change of the last one taken", async () => {
  const { saver, sent, answers, now } = throne({ dim: 0 })
  const all = [1, 2, 3, 4, 5].map((dim) => saver.save({ dim }, { dim: dim - 1 }, undefined))
  await answers()
  await answers()
  expect(sent).toEqual([
    { value: { dim: 1 }, was: { dim: 0 } },
    { value: { dim: 5 }, was: { dim: 1 } },
  ])
  expect((await Promise.all(all)).map((one) => one !== undefined)).toEqual([
    true,
    false,
    false,
    false,
    true,
  ])
  // Moved there and back while one is on its way, it is back.
  void saver.save({ dim: 7 }, { dim: 5 }, undefined)
  void saver.save({ dim: 5 }, { dim: 7 }, undefined)
  await answers()
  await answers()
  expect(now()).toEqual({ dim: 5 })
})

test("what could not be saved is saved with the next, also when the same is chosen again", async () => {
  const { saver, answers, now } = throne({ theme: 1, dim: 0 })
  void saver.save({ theme: 2, dim: 0 }, { theme: 1, dim: 0 }, undefined)
  await answers(false)
  expect(now()).toEqual({ theme: 1, dim: 0 })
  // The page shows 2 already, and it is pressed once more.
  void saver.save({ theme: 2, dim: 0 }, { theme: 2, dim: 0 }, undefined)
  await answers()
  expect(now()).toEqual({ theme: 2, dim: 0 })
  void saver.save({ theme: 3, dim: 0 }, { theme: 2, dim: 0 }, undefined)
  await answers(false)
  void saver.save({ theme: 3, dim: 1 }, { theme: 3, dim: 0 }, undefined)
  await answers()
  expect(now()).toEqual({ theme: 3, dim: 1 })
})

test("another screen's choice stays, whether the page took it over or was already further", async () => {
  const { saver, answers, now, elsewhere } = throne({ dim: 0, mode: 1 })
  // It took it over: its next change is one of that.
  elsewhere({ mode: 2 })
  void saver.save({ dim: 1, mode: 1 }, { dim: 0, mode: 1 }, undefined)
  await answers()
  void saver.save({ dim: 1, mode: 1 }, { dim: 1, mode: 2 }, undefined)
  await answers()
  expect(now()).toEqual({ dim: 1, mode: 1 })
  // It was further, and knows nothing of it: nothing is undone.
  elsewhere({ mode: 3 })
  void saver.save({ dim: 2, mode: 1 }, { dim: 1, mode: 1 }, undefined)
  void saver.save({ dim: 3, mode: 1 }, { dim: 2, mode: 1 }, undefined)
  await answers()
  await answers()
  expect(now()).toEqual({ dim: 3, mode: 3 })
})

test("a theme is deleted after all that was saved of it, and what is saved then comes after", async () => {
  const { saver, sent, answers } = throne({ dim: 0 })
  const order: string[] = []
  void saver.save({ dim: 1 }, { dim: 0 }, undefined)
  void saver.save({ dim: 2 }, { dim: 1 }, undefined)
  const gone = saver.after(async () => void order.push(`deleted after ${sent.length}`))
  void saver.save({ dim: 3 }, { dim: 2 }, undefined)
  expect(order).toEqual([])
  await answers()
  await answers()
  await gone
  expect(order).toEqual(["deleted after 2"])
  await answers()
  expect(sent.at(-1)).toEqual({ value: { dim: 3 }, was: { dim: 2 } })
})
