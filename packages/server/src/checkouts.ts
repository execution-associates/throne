// A checkout is an agent's own working copy of a repository. One interface,
// several ways to make one; which is used is the person's choice per start.
import { existsSync } from "node:fs"
import { mkdir } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, join } from "node:path"

export type CheckoutKind = "none" | "worktree"

export interface Checkout {
  readonly kind: CheckoutKind
  /** Where the agent runs. */
  readonly path: string
  /** The repository it was made from. */
  readonly repo: string
  /** The branch made for it, when the kind makes one. */
  readonly branch: string | null
}

export class CheckoutError extends Error {}

interface Ran {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

export type Run = (argv: ReadonlyArray<string>, cwd: string) => Promise<Ran>

const spawn: Run = async (argv, cwd) => {
  const child = Bun.spawn([...argv], {
    cwd,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    // Hooks and prompts of the repository must not run or block here.
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  return { code, stdout, stderr }
}

/** How long a fetch may take before work goes on with what was fetched last. */
const FETCH_WAIT_MS = 10_000
const within = (fetch: Promise<unknown>) => Promise.race([fetch, Bun.sleep(FETCH_WAIT_MS)])

/** A branch-safe name from a prompt: its first words, then a short random tail. */
export function checkoutName(prompt: string, random = Math.random): string {
  const words = prompt
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter((word) => word !== "")
    .slice(0, 5)
    .join("-")
    .slice(0, 32)
    .replace(/-+$/, "")
  const tail = Array.from({ length: 4 }, () =>
    "abcdefghjkmnpqrstuvwxyz23456789".charAt(Math.floor(random() * 31)),
  ).join("")
  return `${words === "" ? "agent" : words}-${tail}`
}

/**
 * A branch or commit throne passes to git: letters, digits and `._/-`, never
 * an option and never `..`. Narrower than git's rules on purpose.
 */
export const branchName = (name: string): boolean =>
  /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/.test(name) && !name.includes("..") && !name.endsWith(".lock")

export const checkoutsRoot = (): string =>
  process.env.THRONE_CHECKOUTS_DIR ?? join(homedir(), ".throne", "checkouts")

/**
 * Makes a checkout of `repo` for an agent. `none` runs the agent in the
 * repository itself. `worktree` adds a git worktree on a new branch from the
 * repository's current commit, under the checkouts root.
 */
export async function createCheckout(
  kind: CheckoutKind,
  repo: string,
  name: string,
  run: Run = spawn,
  root = checkoutsRoot(),
  base?: string,
): Promise<Checkout> {
  if (kind === "none") return { kind, path: repo, repo, branch: null }
  if (!branchName(name)) throw new CheckoutError(`${name} is not a branch name throne makes`)
  if (base !== undefined && !branchName(base))
    throw new CheckoutError(`${base} is not a commit to start from`)

  const top = await run(["git", "rev-parse", "--show-toplevel"], repo)
  if (top.code !== 0) throw new CheckoutError(`${repo} is not a git repository`)
  const toplevel = top.stdout.trim()
  const parent = join(root, basename(toplevel))
  await mkdir(parent, { recursive: true })
  const path = join(parent, name.replaceAll("/", "-"))
  // With no base given, a branch only behind its upstream is left as it is and the
  // worktree starts from the upstream. One with commits of its own keeps them.
  let untracked = false
  if (base === undefined) {
    const status = await branchStatus(toplevel, undefined, run)
    if (status?.upstream && status.behind > 0 && status.ahead === 0) {
      base = status.upstream
      untracked = true
    }
  }
  // A base on a remote (origin/main) is fetched first, so the worktree starts
  // from what the remote has now. Offline, it starts from what was fetched last.
  const slash = base?.indexOf("/") ?? -1
  if (!untracked && base !== undefined && slash > 0) {
    const remotes = await run(["git", "remote"], toplevel)
    const remote = base.slice(0, slash)
    if (remotes.code === 0 && remotes.stdout.split("\n").includes(remote)) {
      await within(run(["git", "fetch", "--quiet", remote, base.slice(slash + 1)], toplevel))
    }
  }
  const added = await run(
    [
      "git",
      "-c",
      "core.hooksPath=/dev/null",
      "worktree",
      "add",
      // The agent's branch is its own: it must not track the branch it came from.
      ...(untracked ? ["--no-track"] : []),
      "-b",
      name,
      path,
      ...(base === undefined ? [] : [base]),
    ],
    toplevel,
  )
  if (added.code !== 0) {
    throw new CheckoutError(added.stderr.trim().split("\n").at(-1) ?? "git worktree add failed")
  }
  return { kind, path, repo: toplevel, branch: name }
}

export interface CheckoutState {
  /** Uncommitted changes, counted in files. */
  readonly dirty: number
  /** Commits on its branch that the repository's main line does not have. */
  readonly ahead: number
}

/** What a checkout still holds, so nothing is discarded by accident. */
export async function checkoutState(path: string, run: Run = spawn): Promise<CheckoutState> {
  const status = await run(["git", "status", "--porcelain"], path)
  if (status.code !== 0) throw new CheckoutError(`${path} is not a checkout`)
  const dirty = status.stdout.split("\n").filter((line) => line.trim() !== "").length
  let ahead = 0
  for (const base of ["origin/HEAD", "main", "master"]) {
    // What the main line's own upstream has is on the main line too: a worktree
    // started from it, ahead of a local main left behind, holds nothing of its own.
    let count = await run(
      ["git", "rev-list", "--count", "HEAD", `^${base}`, `^${base}@{upstream}`],
      path,
    )
    if (count.code !== 0) count = await run(["git", "rev-list", "--count", `${base}..HEAD`], path)
    if (count.code === 0) {
      ahead = Number(count.stdout.trim()) || 0
      break
    }
  }
  return { dirty, ahead }
}

/**
 * Removes a worktree throne made, and its branch when the main line has all of it.
 * `force`: the folder goes even with uncommitted changes or commits the main line
 * lacks (lost, the changes; the commits stay on its branch, which then is kept).
 */
export async function removeCheckout(
  checkout: Pick<Checkout, "path" | "repo" | "branch">,
  run: Run = spawn,
  force = false,
): Promise<{ removed: boolean; reason: string | null }> {
  const state = force ? { dirty: 0, ahead: 0 } : await checkoutState(checkout.path, run)
  if (state.dirty > 0) {
    return { removed: false, reason: `${state.dirty} uncommitted file(s)` }
  }
  if (state.ahead > 0) {
    return { removed: false, reason: `${state.ahead} commit(s) not on the main line` }
  }
  const removed = await run(
    ["git", "worktree", "remove", ...(force ? ["--force"] : []), checkout.path],
    checkout.repo,
  )
  if (removed.code !== 0) {
    return { removed: false, reason: removed.stderr.trim().split("\n").at(-1) ?? "failed" }
  }
  if (checkout.branch) {
    const kept = await run(["git", "branch", "-d", checkout.branch], checkout.repo)
    // -d judges against the repository's branch, which may be behind where this one started.
    // Forced, what the main line lacks stays on the branch: a remote's copy may be stale.
    if (kept.code !== 0 && !force) {
      const onRemote = await run(
        ["git", "branch", "-r", "--contains", checkout.branch],
        checkout.repo,
      )
      if (onRemote.code === 0 && onRemote.stdout.trim() !== "")
        await run(["git", "branch", "-D", checkout.branch], checkout.repo)
    }
  }
  return { removed: true, reason: null }
}

/** Takes back a worktree just made and used by nobody, whatever its base holds, and its branch. */
export async function discardCheckout(
  checkout: Pick<Checkout, "path" | "repo" | "branch">,
  run: Run = spawn,
): Promise<void> {
  await run(["git", "worktree", "remove", "--force", checkout.path], checkout.repo)
  if (checkout.branch) await run(["git", "branch", "-D", checkout.branch], checkout.repo)
}

/** The branch a worktree is on and its commit, read before it is removed, to restore it by. */
export async function checkoutPosition(
  path: string,
  run: Run = spawn,
): Promise<{ readonly branch: string | null; readonly head: string } | undefined> {
  // A folder deleted by hand has no position; git cannot even start there.
  if (!existsSync(path)) return undefined
  const head = await run(["git", "rev-parse", "HEAD"], path)
  if (head.code !== 0) return undefined
  const branch = (await run(["git", "branch", "--show-current"], path)).stdout.trim()
  return { branch: branchName(branch) ? branch : null, head: head.stdout.trim() }
}

/**
 * Makes a removed worktree again, where it was, for an agent that comes back to
 * it: on its branch when that is still there, else on a new one of that name.
 * That one starts from the main line when it has `head`, the commit the old one
 * was at, and else from `head`: git also drops a branch that was only pushed.
 * One still there is left.
 */
export async function restoreCheckout(
  checkout: Pick<Checkout, "path" | "repo" | "branch"> & { readonly head?: string | undefined },
  run: Run = spawn,
): Promise<void> {
  const { path, repo, branch, head } = checkout
  if (existsSync(path)) return
  if (!branch || !branchName(branch)) throw new CheckoutError(`${path} is gone`)
  const has = async (ref: string) =>
    (await run(["git", "rev-parse", "--verify", "--quiet", ref], repo)).code === 0
  // A folder deleted by hand is still registered, and git would refuse its path.
  await run(["git", "worktree", "remove", "--force", path], repo)
  let start = [path, branch]
  if (!(await has(`refs/heads/${branch}`))) {
    let base: string | undefined
    for (const one of ["origin/HEAD", "main", "master"])
      if (base === undefined && (await has(one))) base = one
    if (base === undefined) throw new CheckoutError(`${repo} has no main line to start from`)
    if (head !== undefined && /^[0-9a-f]{40,64}$/.test(head)) {
      if (!(await has(`${head}^{commit}`)))
        throw new CheckoutError(`the commit its worktree was at, ${head.slice(0, 9)}, is gone`)
      const merged = await run(["git", "merge-base", "--is-ancestor", head, base], repo)
      if (merged.code !== 0) base = head
    }
    start = ["--no-track", "-b", branch, path, base]
  }
  const added = await run(
    ["git", "-c", "core.hooksPath=/dev/null", "worktree", "add", ...start],
    repo,
  )
  if (added.code !== 0) {
    throw new CheckoutError(added.stderr.trim().split("\n").at(-1) ?? "git worktree add failed")
  }
}

export interface BranchStatus {
  /** The local branch a new agent would start from. */
  readonly branch: string
  /** What it tracks (origin/main), null when it tracks nothing. */
  readonly upstream: string | null
  /** Commits the upstream has that the branch lacks, and the other way round. */
  readonly behind: number
  readonly ahead: number
}

const lastLine = (text: string, fallback: string) => text.trim().split("\n").at(-1) || fallback

/**
 * Where the local branch an agent starts from stands against its upstream:
 * `base` when it names a local branch, else the branch the repository is on.
 * The upstream is fetched first (offline, or past ten seconds, the counts are
 * against what was fetched last). Null when the start is no local branch: a
 * remote ref, a commit, or a detached HEAD.
 */
export async function branchStatus(
  repo: string,
  base?: string,
  run: Run = spawn,
  fetch = true,
): Promise<BranchStatus | null> {
  if (base !== undefined && !branchName(base)) return null
  let branch = base
  if (branch === undefined) {
    const head = await run(["git", "symbolic-ref", "--quiet", "--short", "HEAD"], repo)
    if (head.code !== 0) return null
    branch = head.stdout.trim()
  }
  const local = await run(["git", "show-ref", "--verify", "--quiet", `refs/heads/${branch}`], repo)
  if (local.code !== 0) return null
  const tracked = await run(
    ["git", "rev-parse", "--abbrev-ref", "--symbolic-full-name", `${branch}@{upstream}`],
    repo,
  )
  if (tracked.code !== 0) return { branch, upstream: null, behind: 0, ahead: 0 }
  const upstream = tracked.stdout.trim()
  if (fetch) {
    const remote = (await run(["git", "config", `branch.${branch}.remote`], repo)).stdout.trim()
    const merge = (await run(["git", "config", `branch.${branch}.merge`], repo)).stdout.trim()
    // "." tracks a local branch: nothing to fetch.
    if (remote !== "" && remote !== "." && merge !== "") {
      await within(run(["git", "fetch", "--quiet", "--no-write-fetch-head", remote, merge], repo))
    }
  }
  const counts = await run(
    ["git", "rev-list", "--left-right", "--count", `${branch}...${upstream}`],
    repo,
  )
  const [ahead = 0, behind = 0] = counts.stdout.trim().split(/\s+/).map(Number)
  return { branch, upstream, behind: behind || 0, ahead: ahead || 0 }
}

/** Moves a branch no worktree has to its upstream, only if it is still an ancestor of it. */
async function moveRef(repo: string, branch: string, upstream: string, run: Run) {
  const sha = async (ref: string) =>
    (await run(["git", "rev-parse", "--verify", ref], repo)).stdout.trim()
  const [from, to] = [await sha(`refs/heads/${branch}`), await sha(upstream)]
  const ancestor = await run(["git", "merge-base", "--is-ancestor", from, to], repo)
  if (ancestor.code !== 0) return { code: 1, stdout: "", stderr: "it no longer fast-forwards" }
  // The old value makes the move fail if the branch changed in between.
  return run(
    [
      "git",
      "update-ref",
      "-m",
      `throne: fast-forward to ${upstream}`,
      `refs/heads/${branch}`,
      to,
      from,
    ],
    repo,
  )
}

/**
 * Fast-forwards a local branch to its upstream, so an agent starts from what
 * the remote has. Checked out somewhere, it is merged there (fast-forward
 * only, so local changes in its way stop it); else its ref moves, but only
 * from the commit it was on. Refuses a branch that has commits of its own.
 * Returns the status it was brought to.
 */
export async function updateBranch(
  repo: string,
  base?: string,
  run: Run = spawn,
): Promise<BranchStatus> {
  const status = await branchStatus(repo, base, run)
  if (status === null) throw new CheckoutError(`${base ?? "HEAD"} is not a local branch`)
  const { branch, upstream } = status
  if (upstream === null) throw new CheckoutError(`${branch} tracks no upstream`)
  if (status.behind === 0) return status
  if (status.ahead > 0) {
    throw new CheckoutError(
      `${branch} has ${status.ahead} commit(s) ${upstream} lacks: it cannot fast-forward`,
    )
  }
  const worktrees = await run(["git", "worktree", "list", "--porcelain"], repo)
  let at: string | null = null
  let path = ""
  for (const line of worktrees.stdout.split("\n")) {
    if (line.startsWith("worktree ")) path = line.slice("worktree ".length)
    else if (line === `branch refs/heads/${branch}`) at = path
  }
  const moved =
    at !== null
      ? await run(
          ["git", "-c", "core.hooksPath=/dev/null", "merge", "--ff-only", "--quiet", upstream],
          at,
        )
      : await moveRef(repo, branch, upstream, run)
  if (moved.code !== 0) {
    throw new CheckoutError(`could not update ${branch}: ${lastLine(moved.stderr, "git failed")}`)
  }
  return { ...status, behind: 0 }
}
