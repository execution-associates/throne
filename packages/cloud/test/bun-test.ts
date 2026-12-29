// `bun:test` as far as throne's store tests use it, for running them inside a Durable Object.
import { expect as jest } from "expect"
/** Bun's takes words to say with a failure as well. */
export const expect = Object.assign(
  (value: unknown, _words?: string) => jest(value),
  jest,
) as typeof jest
type Work = () => unknown
interface Suite {
  readonly name: string
  readonly before: Work[]
  readonly after: Work[]
}
const root: Suite = { name: "", before: [], after: [] }
let suites: Suite[] = [root]
export const tests: Array<{ name: string; work: Work; suites: Suite[] }> = []
/** A test file's hooks are its own. */
export const file = () => {
  suites = [{ name: "", before: [], after: [] }]
}
export const describe = (name: string, work: () => void) => {
  const outer = suites
  suites = [...suites, { name, before: [], after: [] }]
  work()
  suites = outer
}
export const test = (name: string, work: Work) => {
  tests.push({
    name: [...suites.map((one) => one.name).filter(Boolean), name].join(" > "),
    work,
    suites,
  })
}
test.each = (rows: unknown[]) => (name: string, work: (...row: any[]) => unknown) =>
  rows.forEach((row, at) =>
    test(`${name} ${at}`, () => work(...(Array.isArray(row) ? row : [row]))),
  )
export const it = test
export const beforeEach = (work: Work) => suites.at(-1)!.before.push(work)
export const afterEach = (work: Work) => suites.at(-1)!.after.push(work)
export const beforeAll = beforeEach
export const afterAll = afterEach
