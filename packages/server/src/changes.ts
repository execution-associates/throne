// What a terminal's folder has changed: its branch, the files that differ
// from the last commit, and the diff. Read through herdr-core's exec, so it
// works the same for a terminal on this machine, another one, or a sandbox.
import type { ChangedFile, Changes } from "@throne/protocol"

export interface Exec {
  (params: {
    argv: ReadonlyArray<string>
    cwd: string
    on?: string
    timeout?: number
  }): Promise<{ code: number | null; stdout: string; truncated?: boolean }>
}

const diffCap = 400_000

/** Parses `git status --porcelain=v1 -b -z`. */
export function parseStatus(output: string): { branch: string | null; files: Array<ChangedFile> } {
  const parts = output.split("\0").filter((part) => part !== "")
  let branch: string | null = null
  const files: Array<ChangedFile> = []
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index] ?? ""
    if (part.startsWith("## ")) {
      const head = part.slice(3)
      branch = head.startsWith("No commits yet on ")
        ? head.slice("No commits yet on ".length)
        : (head.split("...")[0] ?? null)
      continue
    }
    const code = part.slice(0, 2)
    const path = part.slice(3)
    // A rename or copy is followed by the path it came from.
    if (code.includes("R") || code.includes("C")) index++
    files.push({
      path,
      status:
        code === "??"
          ? "untracked"
          : code.includes("D")
            ? "deleted"
            : code.includes("A")
              ? "added"
              : code.includes("R")
                ? "renamed"
                : "modified",
    })
  }
  return { branch, files }
}

/** The machine a terminal's address names, or undefined for this one. */
export const machineOf = (address: string): string | undefined =>
  address.includes("/") ? address.slice(0, address.indexOf("/")) : undefined

/** How long after a fetch of a repository the next may be, and after one that failed. */
const fetchEvery = 25_000
const fetchRetry = 5 * 60_000
const nextFetch = new Map<string, number>()

/**
 * Where HEAD stands against its upstream, else the remote's default branch. Also
 * fetches that remote when it is due, without waiting: a later read counts it.
 */
async function readUpstream(
  exec: Exec,
  git: ReadonlyArray<string>,
  where: { cwd: string; on?: string },
): Promise<Changes["upstream"]> {
  const out = async (...argv: Array<string>) => {
    const ran = await exec({ argv: [...git, ...argv], ...where })
    return ran.code === 0 ? ran.stdout.trim() : ""
  }
  const name =
    (await out("rev-parse", "--abbrev-ref", "@{upstream}")) ||
    (await out("rev-parse", "--abbrev-ref", "origin/HEAD"))
  if (name === "" || name === "origin/HEAD") return undefined
  const remote = (await out("remote")).split("\n").find((one) => name.startsWith(`${one}/`))
  let against = name
  if (remote !== undefined) {
    const branch = name.slice(remote.length + 1)
    // Fetched to a ref of throne's own. Moving origin's would let the agent's next
    // `push --force-with-lease` overwrite a commit it never saw.
    const own = `refs/throne/upstream/${name}`
    // Worktrees of one repository share a fetch.
    const repository = await out("rev-parse", "--path-format=absolute", "--git-common-dir")
    const key = `${where.on ?? ""}\0${repository || where.cwd}\0${name}`
    if (Date.now() >= (nextFetch.get(key) ?? 0)) {
      nextFetch.set(key, Date.now() + fetchEvery)
      const failed = () => void nextFetch.set(key, Date.now() + fetchRetry)
      // Nothing may ask for a password, and FETCH_HEAD stays the person's own `git pull`'s.
      void exec({
        argv: [
          "env",
          "GIT_TERMINAL_PROMPT=0",
          "SSH_ASKPASS_REQUIRE=never",
          ...git,
          "fetch",
          "--quiet",
          "--no-tags",
          "--no-recurse-submodules",
          "--no-write-fetch-head",
          "--refmap=",
          remote,
          `+refs/heads/${branch}:${own}`,
        ],
        ...where,
      }).then((ran) => (ran.code === 0 ? undefined : failed()), failed)
    }
    // Throne's, a rewritten upstream included, unless the person's own fetch or push is past it.
    const past = await exec({ argv: [...git, "merge-base", "--is-ancestor", own, name], ...where })
    if (past.code === 1) against = own
  }
  const [ahead, behind] = (await out("rev-list", "--left-right", "--count", `HEAD...${against}`))
    .split(/\s+/)
    .map(Number)
  return behind === undefined ? undefined : { name, behind, ahead: ahead ?? 0 }
}

export async function readChanges(exec: Exec, address: string, cwd: string): Promise<Changes> {
  const on = machineOf(address)
  const where = on ? { cwd, on } : { cwd }
  const git = ["git", "--no-optional-locks", "-c", "core.quotepath=off"]
  const status = await exec({ argv: [...git, "status", "--porcelain=v1", "-b", "-z"], ...where })
  if (status.code !== 0)
    return { repository: false, branch: null, files: [], diff: "", truncated: false }
  const { branch, files } = parseStatus(status.stdout)
  const diff = await exec({
    argv: [...git, "diff", "HEAD", "--no-color", "--no-ext-diff"],
    ...where,
  })
  const text = diff.code === 0 ? diff.stdout : ""
  const upstream = await readUpstream(exec, git, where)
  return {
    ...(upstream === undefined ? {} : { upstream }),
    repository: true,
    branch,
    files,
    diff: text.slice(0, diffCap),
    truncated: text.length > diffCap || diff.truncated === true,
  }
}
