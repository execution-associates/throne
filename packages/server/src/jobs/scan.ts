// What a script imports, read without running it.

/** A script that cannot be read as TypeScript. */
export class Unreadable extends Error {}

const scanner = new Bun.Transpiler({ loader: "ts" })

/** Every module a script's own text names, by import or import(), and by require with `all`; throws Unreadable. */
export function modulesIn(code: string, all = false): ReadonlyArray<string> {
  try {
    return scanner
      .scanImports(code)
      .filter(({ kind }) => all || kind === "import-statement" || kind === "dynamic-import")
      .map(({ path }) => path)
  } catch (error) {
    if (error instanceof BuildMessage || error instanceof AggregateError)
      throw new Unreadable(error.message)
    throw error
  }
}
