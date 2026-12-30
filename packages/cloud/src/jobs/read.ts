// A job's TypeScript, read and turned to JavaScript where there is no Bun to do it.
import { parse } from "@babel/parser"
import { transform } from "sucrase"

/** What it says is where a script cannot be read. */
export class Unreadable extends Error {}

const why = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** The same script without its types. What only names a type is imported no more. */
export function javascript(code: string): string {
  try {
    // First by a parser that says what is wrong and where; the other takes much that is no TypeScript.
    parse(code, { sourceType: "module", plugins: ["typescript"], attachComment: false })
    return transform(code, { transforms: ["typescript"], disableESTransforms: true }).code
  } catch (error) {
    throw new Unreadable(why(error))
  }
}

/** Where a script names a module: the name, and where it stands in the text, its quotes with it. */
export interface Named {
  readonly module: string
  readonly from: number
  readonly to: number
}
interface Node {
  readonly type: string
  readonly start: number
  readonly end: number
  readonly [part: string]: unknown
}
const isNode = (value: unknown): value is Node =>
  typeof value === "object" && value !== null && typeof (value as Node).type === "string"

/** Every module that plain JavaScript imports, in the order they stand. */
export function importsIn(js: string): ReadonlyArray<Named> {
  const found: Named[] = []
  const look = (node: Node) => {
    const source =
      node.type === "CallExpression" && (node.callee as Node).type === "Import"
        ? (node.arguments as Node[])[0]
        : /^(Import(Declaration|Expression)|Export(Named|All)Declaration)$/.test(node.type)
          ? node.source
          : undefined
    if (isNode(source) && source.type === "StringLiteral")
      found.push({ module: String(source.value), from: source.start, to: source.end })
    for (const part of Object.values(node).flat()) if (isNode(part)) look(part)
  }
  try {
    look(parse(js, { sourceType: "module", attachComment: false }).program as unknown as Node)
  } catch (error) {
    throw new Unreadable(why(error))
  }
  return found.sort((a, b) => a.from - b.from)
}

/** In the place of the server's jobs/scan.ts. */
export const modulesIn = (code: string, _all?: boolean): ReadonlyArray<string> =>
  importsIn(javascript(code)).map((one) => one.module)
