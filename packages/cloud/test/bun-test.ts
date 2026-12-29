// `bun:test` as far as throne's store tests use it, for running them inside a Durable Object.
import { expect as jest } from "expect"
const kind = (name: string, is: (value: unknown, given: any) => boolean) => ({
  [name]: (value: unknown, given: unknown) => ({
    pass: is(value, given),
    message: () =>
      `${name}(${given === undefined ? "" : JSON.stringify(given)}): ${String(value).slice(0, 400)}`,
  }),
})
jest.extend({
  ...kind("toStartWith", (value, given) => String(value).startsWith(given)),
  ...kind("toEndWith", (value, given) => String(value).endsWith(given)),
  ...kind("toBeNumber", (value) => typeof value === "number"),
  ...kind("toBeString", (value) => typeof value === "string"),
  ...kind("toBeTrue", (value) => value === true),
  ...kind("toBeFalse", (value) => value === false),
})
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
  /** Once, before the first of its tests and after the last. */
  readonly first: Work[]
  readonly last: Work[]
}
const root: Suite = { name: "", before: [], after: [], first: [], last: [] }
let suites: Suite[] = [root]
export const tests: Array<{ name: string; work: Work; suites: Suite[] }> = []
/** A test file's hooks are its own. */
export const file = () => {
  suites = [{ name: "", before: [], after: [], first: [], last: [] }]
}
export const describe = (name: string, work: () => void) => {
  const outer = suites
  suites = [...suites, { name, before: [], after: [], first: [], last: [] }]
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
export const beforeAll = (work: Work) => suites.at(-1)!.first.push(work)
export const afterAll = (work: Work) => suites.at(-1)!.last.push(work)

/** Puts `mockImplementation`'s in the place of a method until `mockRestore`. */
export const spyOn = (on: any, name: string) => {
  const was = on[name]
  const calls: unknown[][] = []
  const put = (work: (...given: any[]) => unknown) => {
    on[name] = function (this: unknown, ...given: unknown[]) {
      calls.push(given)
      return work.apply(this, given)
    }
  }
  put(was)
  const spy = {
    mock: { calls },
    mockImplementation: (work: (...given: any[]) => unknown) => (put(work), spy),
    mockReturnValue: (value: unknown) => (put(() => value), spy),
    mockRestore: () => void (on[name] = was),
  }
  return spy
}
