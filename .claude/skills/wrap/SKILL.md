---
name: wrap
description: 'Ship a Throne feature or apply a priority production hotfix. Use for "wrap", "/wrap", "wrap it up", "ship it", "/wrap hotfix", or an explicit request for an emergency deploy without the full release.'
---

# wrap: land a finished feature, release it, deploy it, close out

Run this from inside a throne agent whose checkout's branch holds a finished feature. `$ARGUMENTS` may name the bump (`major`, `minor`, `patch`; default `patch`).

**Merging into main publishes it.** A `post-commit`/`post-merge` hook on the host may push `main` to origin the moment it moves. Everything is therefore verified on the feature branch with main already merged into it, where a break costs nothing.

## Priority hotfix

Only on `/wrap hotfix` or explicit authorization to skip the full release during an incident, use this section **instead of** the normal release below.

1. Identify the failing operation, affected records and last good state. Tell competing deployers to yield. Restore service first. If the fault is live configuration or job code, repair it through the supported API, not a binary deployment. Preserve unrelated fields, check each new revision and verify real runs. A job retry reuses the broken revision: replay missed events with their original input on the fixed revision only when safe. Do not replay a backlog of periodic side effects.
2. For repository changes, use step 0 and merge current `origin/main` into the branch. Keep the diff incident-only, run targeted checks in the sandbox and commit. For a binary change bump the patch above main and the installed version; for instructions or deploy tooling alone skip the bump and deploy. Land under step 4's wrap lock, rechecking main and repeating affected checks if it moved. Push main, **do not tag**, and release the wrap lock immediately after the push.
3. If the host needs new binaries, run `bun run deploy:script --hotfix` from that clean checkout. This skips the full suite without creating a verification stamp. It takes priority over queued normal installs. An active Alchemy install must finish its writes first. Never unlink a live flock, kill an installer mid-write, bypass the lock or force a downgrade. If superseded, verify the installed release contains the fix.
4. Check service health as in step 5 and the affected production operation, not just the build. Report what changed, recovery evidence, any missed work, and which gates were skipped. No release workflow or self-deletion. The next normal wrap includes the fix and runs all gates.

## Normal release

An explicit request to wrap authorizes the full release of this feature, including merge, push, tag, deploy and closing this agent. Do not ask for confirmation again. Ask only when a decision only the user can make blocks safe completion, such as a conflict where either resolution would discard someone’s work.

## 0. Preconditions

1. `feature=$(git branch --show-current)`. Stop if it is `main` or empty.
2. Commit only changes that belong to the feature. Leave unrelated work intact and out of the release.
3. `MAIN=$(git worktree list --porcelain | awk '/^worktree /{w=$2} /^branch refs\/heads\/main$/{print w}')`. Stop if it is empty.

Steps 1 to 3 run without the wrap lock, so other wraps land while this one is reviewed and verified. The lock covers only step 4, landing on main, which takes seconds when main has not moved since step 1.

## 1. Merge main in and bump

```bash
git fetch origin
git merge origin/main
```

Resolve conflicts here. Read `.claude/skills/wrap/SKILL.md` again now that main is merged in, and follow that copy from here: main's wrap steps may have changed since this checkout began. The version is the bump `$ARGUMENTS` names applied to `origin/main`'s `package.json` version. Write it into `package.json`, and add `docs/releases/v<version>.md` when the release needs notes of its own (a major always does). Commit `chore: release v<version>` on the feature branch.

## 2. Review with fresh eyes

CLAUDE.md asks for this review as soon as the work is finished, before any wrap. Note the commit it reads as it starts (`git rev-parse HEAD`), and once its findings are settled record that one, never a later one, so that its fixes count as changes since:

```bash
echo "<the commit it read>" >"$(git rev-parse --absolute-git-dir)/throne-reviewed"
```

With that file, review only what this branch changed since that commit, and go straight on to verify when it is nothing but what main brought in cleanly, the version and the notes. Without it, review the whole diff. A conflict resolved by hand is always reviewed, and so is a fix in the risky paths below. When a review is still running, wait for it rather than start another.

Have a fresh subagent that did not work on the change review `git diff origin/main...HEAD`: the Agent tool with `model: "opus"` and `effort: "medium"`.

The reviewer gets only the diff, this repo's CLAUDE.md and what the change is for, never this conversation's reasoning. Tell it not to edit, build or commit. How much review depends on what the diff touches:

- **Docs, copy, release notes, comments only:** no review; go on to verify.
- **Ordinary changes:** one review, asked for concrete bugs with a failure scenario each. Fix what it confirms, commit, and note what you dismissed and why.
- **Risky changes:** auth, the Access or bots listeners, secrets, the file or terminal routes, database migrations (`schema.ts`, chat's `db.ts`), `infra/` or `install.sh`. Ask for a thorough review of races, failure paths and security, fix confirmed issues and proceed to verification. Once verification passes and blockers are resolved, merge without another approval. Report material findings and any remaining caveats in the release summary.

For behavior changes, include in the review whether the changed workflow is covered through the real application. A simulated command result alone is not end-to-end evidence. Retain focused coverage for edge cases, not a duplicate happy path.

## 3. Verify

```bash
bun run verify
```

This is the release gate (or, on a busy titan, ci: below). It includes the browser journeys in the server tests and prints the output of failed jobs. Do not run a separate end-to-end suite or substitute a subset. If anything fails, fix it here, commit, and run verification again. Never on main. It ends with `verified: <hash>`. When the same files were verified while the work was being finished (CLAUDE.md asks for that), it takes seconds: a commit, the version and the release notes do not undo it, while a review's fix or anything new from main does. The stamp is also what lets step 5 build without running them a second time, so nothing but those is committed after it.

### When titan is too busy to pass it

A starved titan fails the suite with timeouts, in tests the change never touched and different ones from run to run. Don't run it a third time: once a second run fails that way, let GitHub be the gate. Its `ci` workflow runs the same jobs, in four parts side by side on machines of their own.

```bash
git push -u origin "$feature"
gh pr create --base main --head "$feature" --title "<one line>" --body "<what changed>"   # or the one already open
gh pr checks "$feature" --watch --fail-fast   # in the background, about 15 minutes; "no checks reported" right after a push: wait a minute
bun run verify --from-ci                      # stamps this tree, so step 5 builds without the suite
```

A failure in ci is a real one until shown otherwise: read it (`gh run view <id> --log-failed`), fix it, commit and push. `--from-ci` refuses a branch that lacks main's latest, so after a merge of main, push and wait again. An assertion that fails the same way on titan is not starvation: fix it before opening the pull request. Step 4's merge closes the pull request.

## 4. Land, under the lock

One landing at a time. The lock is a directory every checkout sees:

```bash
LOCK="$(git rev-parse --git-common-dir)/lasso-wrap.lock"
mkdir "$LOCK" 2>/dev/null && printf 'terminal=%s\nbranch=%s\nstarted=%s\n' "$HC_TERMINAL_ID" "$feature" "$(date +%s)" >"$LOCK/owner" || cat "$LOCK/owner"
```

If another agent holds it, wait for the directory to go away in a background `until [ ! -d "$LOCK" ]; do sleep 10; done`, then retry. A holder keeps it for seconds to a few minutes; one that has held it past 20 minutes (`started`) is stuck: message it (`ListAgents`, `SendMessage`). Remove a lock only when its holder's terminal no longer exists (`list_agents`).

With the lock:

```bash
git status --porcelain   # prints nothing: what was verified is what is committed
git fetch origin
git merge-base --is-ancestor origin/main HEAD && echo current
```

Anything `git status` lists was part of what was verified and would not land: release the lock, commit it or move it away, and verify again. When it prints `current`, main has not moved since step 1 and what was verified is final: merge it. Otherwise main moved, and the tree must be merged and verified again. Release the lock first (`rm -rf "$LOCK"`), so the wraps behind this one land while it verifies. Then `git merge origin/main`, make the version the bump of `origin/main`'s version again, as step 1 says, whether or not `package.json` conflicted (another wrap may have landed the very version this one picked, and then the merge is clean but the tag already exists), commit, `bun run verify` (or push for ci, as above), and take the lock again from the top of this step. Review again only a conflict resolved by hand. After two such misses, the third pass keeps the lock while it merges and verifies, so a busy main cannot starve this wrap. Then:

```bash
git -C "$MAIN" merge --no-ff "$feature" -m "Merge $feature: <one line>"   # the hook pushes main
git -C "$MAIN" push origin main                                            # a no-op where the hook already pushed
git -C "$MAIN" tag "v<version>"
git -C "$MAIN" push origin "v<version>"
```

Stay in this checkout: `$MAIN` moves with the next wrap, and steps 5 and 6 build this checkout's verified tree. Once `git ls-remote --tags origin "v<version>"` shows the tag, release the lock (`rm -rf "$LOCK"`) at once. Release it too whenever you stop before that, after saying what state main and the tag are in. Everything after this runs without it: the deploy has a lock of its own, and a deploy never installs over a newer release.

## 5. Deploy and check the release

None of this holds the wrap lock. Deploy, from this checkout, now equal to main: `bun run deploy:script`. It says `this tree is verified` and builds without running step 3's checks again, and waits its turn when another deploy is installing. When a newer release is already installed it prints `NOT INSTALLED` and installs nothing: that release already holds this one, so report it as such, not as a deploy. Otherwise confirm `systemctl show throne -p ActiveEnterTimestamp` moved and `curl -s http://127.0.0.1:$THRONE_PORT/healthz` (`THRONE_PORT` from `/etc/throne.env`) answers `ok`.

Then check the release workflow:

```bash
gh run list --repo execution-associates/throne --workflow release.yml -L 5
gh run watch <id of this tag's run> --repo execution-associates/throne --exit-status
```

A failed run means fixing forward: a fix on main, a new patch version and tag. Never move a published tag.

## 6. Close

A wrap ships the server only. It builds no desktop or iPhone app; those are released on demand (docs/development.md), and only when the person asks. The wrap is finished when the release run succeeded and the deploy is done. Report the version, the release URL and the deploy time. Then delete yourself (`delete_self`), always: a wrap ends the agent. Stay open only when the person said to, in this conversation or a standing instruction.
