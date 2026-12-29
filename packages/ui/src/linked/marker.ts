import type { Times } from "@throne/link/talk"
import { inClaude } from "../embed/marker.ts"

/** Whether this page is one of machines behind a site, and none's own (linked/page.ts). */
export const linked = (): boolean =>
  (globalThis as { __throneLinked?: boolean }).__throneLinked === true

/**
 * Whether throne's addresses are only reached by asking for them, over Claude's connector or the
 * link: a picture, a frame or an upload cannot name one, as it can on throne's own page.
 */
export const carried = (): boolean => inClaude() || linked()

/** Whether the machine in front is a cloud machine, which the site runs. */
export const inCloud = (): boolean => linkControls()?.cloud === true

/** What the linked page itself can do, for the rows in Settings that offer it. */
export interface LinkControls {
  readonly name: "app" | "browser"
  /** The one in front is a cloud machine, which the site opens and not a key of this browser's. */
  readonly cloud?: true
  /** Lets another browser or phone in, from here. */
  readonly invite?: () => void
  readonly lock: () => void
  /** How long the machine stays open, by its own word. */
  readonly times: () => Times
  readonly setTimes: (times: Times) => Promise<void>
  /** Back to the list of machines. */
  readonly leave: () => void
  /** Out of the site on this browser or app, with every machine locked. */
  readonly signOut: () => void
}
const held = globalThis as { __throneLink?: LinkControls }
export const linkControls = (): LinkControls | undefined => held.__throneLink
export const setLinkControls = (controls: LinkControls) => (held.__throneLink = controls)
