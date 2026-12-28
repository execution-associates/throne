/**
 * One moment's HTML as what it changes of the first's: a number keeps so many tags of it, a negative
 * one skips them, and text is put in. A moment is most of the one before it, so this is a tenth of it.
 */
export type Edits = ReadonlyArray<number | string>

export const tags = (html: string): string[] => html.match(/<[^<]*/g) ?? []

export const edits = (from: string, to: string): Edits => {
  const [a, b] = [tags(from), tags(to)]
  const width = b.length + 1
  // How much of the rest is common, from each place on.
  const common = new Uint16Array((a.length + 1) * width)
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      common[i * width + j] =
        a[i] === b[j]
          ? common[(i + 1) * width + j + 1]! + 1
          : Math.max(common[(i + 1) * width + j]!, common[i * width + j + 1]!)
  const said: Array<number | string> = []
  const add = (one: number | string) => {
    const last = said.at(-1)
    if (typeof one === "string" && typeof last === "string") said[said.length - 1] = last + one
    else if (typeof one === "number" && typeof last === "number" && one > 0 === last > 0)
      said[said.length - 1] = last + one
    else said.push(one)
  }
  let [i, j] = [0, 0]
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      add(1)
      i++
      j++
    } else if (
      j < b.length &&
      (i === a.length || common[i * width + j + 1]! >= common[(i + 1) * width + j]!)
    )
      add(b[j++]!)
    else {
      add(-1)
      i++
    }
  }
  return said
}
