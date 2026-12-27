// The repositories an agent is told of beside the one it works in (create_agent's
// `also`): some only to read, some with a worktree of its own.

/** The worktrees made for it there, as JSON, so they go and come back with its own. */
export const alsoLabel = "throne.also"

export interface AlsoPlace {
  readonly repo: string
  /** Its own worktree there and that worktree's branch; absent, it only reads the repository. */
  readonly path?: string
  readonly branch?: string
}

export interface AlsoCheckout {
  readonly repo: string
  readonly path: string
  readonly branch: string | null
  /** The commit it was at when it was removed. */
  readonly head?: string
}

/** What its prompt ends with: where each is, and what it may do there. */
export const alsoText = (places: ReadonlyArray<AlsoPlace>): string =>
  places.length === 0
    ? ""
    : [
        "Other repositories for this work, beside your working folder:",
        ...places.map((one) =>
          one.path === undefined
            ? `- ${one.repo}: for reference. Read it, and do not change anything in it.`
            : `- ${one.path}: your own worktree of ${one.repo}, on branch ${one.branch}. Make changes to that repository here, not in ${one.repo} itself.`,
        ),
      ].join("\n")

/** The further worktrees a terminal's labels name. */
export const alsoOf = (labels: Readonly<Record<string, string>>): ReadonlyArray<AlsoCheckout> => {
  try {
    const read: unknown = JSON.parse(labels[alsoLabel] ?? "[]")
    return Array.isArray(read)
      ? read.filter(
          (one): one is AlsoCheckout =>
            typeof one?.path === "string" &&
            typeof one.repo === "string" &&
            (one.branch === null || typeof one.branch === "string"),
        )
      : []
  } catch {
    return []
  }
}
