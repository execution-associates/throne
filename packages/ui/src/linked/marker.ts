import { inClaude } from "../embed/marker.ts"

/** Whether this page is the app's own, showing a machine behind a site (linked/main.ts). */
export const linked = (): boolean =>
  (globalThis as { __throneLinked?: boolean }).__throneLinked === true

/**
 * Whether throne's addresses are only reached by asking for them, over Claude's connector or the
 * link: a picture, a frame or an upload cannot name one, as it can on throne's own page.
 */
export const carried = (): boolean => inClaude() || linked()
