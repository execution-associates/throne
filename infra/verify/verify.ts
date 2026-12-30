// The checks and the tests, in this checkout's sandbox, all at once
// (infra/verify/jobs.ts is the list). Runs on the host.
//
//   bun infra/verify/verify.ts [check|test|all] [--again]     (bun run check, test, verify)
//
// When all of them pass, what they passed on is stamped, committed or not
// (infra/src/checkout.ts, `content`): a second `bun run verify` of the same runs
// only what reads a release's own files (its version and notes), and
// infra/deploy.ts builds it without running them again. So it is run as work is
// finished, beside a dev server, and a wrap finds it done. --again runs it all.
//
// --from-ci runs nothing: it stamps a committed tree whose `ci` run on GitHub passed, for
// when this machine is too busy to finish the suite (the wrap skill).
import { rmSync, writeFileSync } from "node:fs"
import {
  attempt,
  content,
  fail,
  isb,
  main,
  mustIsb,
  root,
  stamped,
  stampPath,
  tree,
} from "../src/checkout.ts"

/** Stamps HEAD on the word of GitHub's `ci` run of it, which runs the same list of jobs. */
const fromCi = () => {
  if (tree() === undefined) fail("verify: --from-ci needs everything committed")
  const run = (command: Array<string>) => attempt(command, { cwd: root })
  // A pull request's run judges the branch merged with main: that is HEAD's tree only
  // while HEAD holds all of main.
  if (
    run(["git", "fetch", "-q", "origin", "main"]) === undefined ||
    run(["git", "merge-base", "--is-ancestor", "origin/main", "HEAD"]) === undefined
  )
    fail("verify: merge origin/main first, then let ci run again")
  const head = run(["git", "rev-parse", "HEAD"])!
  const found = run(
    ["gh", "run", "list", "--workflow", "ci.yml", "--commit", head, "--json", "conclusion"].concat([
      "--jq",
      '[.[] | select(.conclusion == "success")] | length',
    ]),
  )
  if (!Number(found)) fail(`verify: no passed ci run of ${head}`)
  writeFileSync(stampPath(), `${content()}\n`)
  console.log(`verified: ${content()} (ci passed on ${head})`)
  return 0
}

main(async () => {
  const args = process.argv.slice(2)
  if (args.includes("--from-ci")) return fromCi()
  const again = args.includes("--again")
  const what = args.find((arg) => arg !== "--again") ?? "all"
  if (!["check", "test", "all"].includes(what))
    fail("usage: bun infra/verify/verify.ts [check|test|all] [--again]", 2)
  const before = content()
  const done = what === "all" && !again && stamped() === before
  await mustIsb(["up", "-d"], { quiet: true })
  const code = await isb([
    "exec",
    "dev",
    "--",
    "bash",
    "-lc",
    'bun infra/verify/jobs.ts "$1"',
    "verify",
    done ? "release" : what,
  ])
  // A full run's failure takes back an earlier pass on the same files; a release's own files,
  // which are all the short run reads, say nothing of the rest.
  if (code !== 0 && what === "all" && !done && stamped() === before)
    rmSync(stampPath(), { force: true })
  if (code !== 0 || what !== "all") return code
  if (content() !== before) {
    console.log("passed, but files changed meanwhile: not verified, run it again")
    return 0
  }
  if (!done) writeFileSync(stampPath(), `${before}\n`)
  const loose = tree() === undefined ? ", with files not committed yet: commit them to land it" : ""
  const already = done ? " (every check and test had passed on it already)" : ""
  console.log(`verified: ${before}${already}${loose}`)
  return 0
})
