// The library is the package `throne`, copied into each revision's folder. A
// folder built before it was written with Effect has the SDK it was built with
// (.lasso-sdk), and runs with that until its job is saved again.

/** The package and folder the library is installed from. */
export const sdkPackage = "throne"
export const sdkFolder = ".throne-sdk"
/** What starts a revision, and what says it was built. */
export const starterFile = ".lasso-start.ts"
export const builtMark = ".lasso-built"
/** What scripts were written with before: refused as a job is saved. */
export const formerModules = ["throne/jobs", "lasso/jobs"]
export function formerlyWritten(files: Readonly<Record<string, string>>): string | undefined {
  const old = Object.entries(files).find(([, text]) =>
    formerModules.some((name) => text.includes(`"${name}"`) || text.includes(`'${name}'`)),
  )
  return old && `${old[0]}: jobs are written with Effect: import { Script, Step } from "throne"`
}
