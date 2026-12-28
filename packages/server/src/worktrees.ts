// An agent for several repositories (create_agent's `repos`), with a worktree of
// its own in each. It works in one of them (`project`), or in a new scratch
// folder that holds a link to each.
import { lstat, readlink, rm, symlink } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import { CheckoutError } from "./checkouts.ts"

/** The worktrees made for it, as JSON, so they go and come back with the agent. */
export const worktreesLabel = "throne.worktrees"

export interface Worktree {
  readonly repo: string
  readonly path: string
  readonly branch: string | null
  /** Where its scratch folder links to it; null when it works in a repository. */
  readonly link: string | null
  /** The commit it was at when it was removed. */
  readonly head?: string
}

/** A name for each repository's link: its folder's, with its parent's before it when two share one. */
export const linkNames = (repos: ReadonlyArray<string>): ReadonlyArray<string> => {
  const names = repos.map((repo) => basename(repo))
  const longer = repos.map((repo, at) =>
    names.filter((one) => one === names[at]).length > 1
      ? `${basename(dirname(repo))}-${names[at]}`
      : names[at]!,
  )
  return longer.map((name, at) => (longer.indexOf(name) === at ? name : `${name}-${at + 1}`))
}

/** What its prompt ends with: where each worktree is. */
export const worktreesText = (made: ReadonlyArray<Worktree>): string =>
  [
    made.every((one) => one.link === null)
      ? "This work covers other repositories too. Beside your working folder you have a git worktree of your own for each:"
      : "This work covers several repositories. Your working folder links to a git worktree of your own for each:",
    ...made.map(
      ({ link, path, repo, branch }) =>
        `- ${link === null ? "" : `./${basename(link)}: `}${path}, a worktree of ${repo} on branch ${branch}`,
    ),
    "Make changes to a repository in its worktree, never in the repository itself. Before working in one, read its CLAUDE.md or AGENTS.md if it has one.",
  ].join("\n")

/** The worktrees a terminal's labels name. */
export const worktreesOf = (labels: Readonly<Record<string, string>>): ReadonlyArray<Worktree> => {
  try {
    const read: unknown = JSON.parse(labels[worktreesLabel] ?? "[]")
    return Array.isArray(read)
      ? read.filter(
          (one): one is Worktree =>
            typeof one?.path === "string" &&
            typeof one.repo === "string" &&
            (one.link === null || typeof one.link === "string") &&
            (one.branch === null || typeof one.branch === "string"),
        )
      : []
  } catch {
    return []
  }
}

/** Links a worktree into the scratch folder; a link already there to it stays, and anything else there is an error. */
export const linkWorktree = async ({ link, path }: Worktree): Promise<void> => {
  if (link === null) return
  if ((await readlink(link).catch(() => undefined)) === path) return
  if (await lstat(link).catch(() => undefined))
    throw new CheckoutError(
      `${link} is something else now: move it away, and its worktree is linked there`,
    )
  await symlink(path, link)
}

/** Takes away the link to a worktree that is gone, and nothing else that may stand there. */
export const unlinkWorktree = async ({ link, path }: Worktree): Promise<void> => {
  if (link === null) return
  const stands = await lstat(link).catch(() => undefined)
  if (stands?.isSymbolicLink() && (await readlink(link)) === path) await rm(link)
}

/** A worktree's link in the folder made for the agent. */
export const linkIn = (folder: string, name: string): string => join(folder, name)
