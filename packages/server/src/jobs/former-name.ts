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
export const formerModules: ReadonlyArray<string> = ["throne/jobs", "lasso/jobs"]
