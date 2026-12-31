// A local stand-in for published releases, for tests of the two-account
// updater in a disposable machine. It exists only in a binary someone compiled
// with `--define THRONE_TEST_STAND_IN=…`, which no release build does: nothing
// an installed throne reads can switch it on.
declare const THRONE_TEST_STAND_IN: string
export const standIn = (): string =>
  typeof THRONE_TEST_STAND_IN === "string" ? THRONE_TEST_STAND_IN : ""

// A line a test build adds to each socket unit, so that an update changes them.
declare const THRONE_TEST_SOCKET: string
export const socketNote = (): string =>
  typeof THRONE_TEST_SOCKET === "string" ? `${THRONE_TEST_SOCKET}\n` : ""
