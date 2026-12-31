import type { UpdateState } from "@throne/protocol"
import { localBase } from "./local-base.ts"

const usage = "Usage: throne update [--check | --unverified]"
class Unreachable extends Error {}

/** Ask the installed server. It owns the update lock and stays in charge across CLI exits. */
export async function runUpdateCli(args: string[]): Promise<number> {
  if (args.length === 1 && ["-h", "--help"].includes(args[0]!)) {
    console.log(
      `${usage}\nUse --check to see the latest release without installing it. Use --unverified to accept a missing proof. A bad proof always stops the install.`,
    )
    return 0
  }
  if (
    args.length > 1 ||
    (args.length === 1 && args[0] !== "--check" && args[0] !== "--unverified")
  ) {
    console.error(usage)
    return 2
  }
  try {
    if (process.env.THRONE_BOT || process.env.THRONE_JOB)
      throw new Error("Run this command in the machine owner's shell.")
    const base =
      process.env.THRONE_URL ||
      process.env.THRONE_PORT ||
      (await Bun.file("/etc/throne.env").exists())
        ? localBase()
        : "http://127.0.0.1:8290"
    const url = new URL("/api/throne-updates", base)
    if (url.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
      throw new Error("Set THRONE_URL to the local HTTP server on this machine.")
    const ask = async (body?: object): Promise<UpdateState> => {
      const response = await fetch(url, {
        ...(body && {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
        redirect: "error",
        signal: AbortSignal.timeout(body ? 60_000 : 5_000),
      }).catch(() => {
        throw new Unreachable(`Throne did not answer at ${url.origin}.`)
      })
      const answer = (await response.json().catch(() => null)) as
        | (UpdateState & { error?: string })
        | null
      if (!response.ok || typeof answer?.current !== "string")
        throw new Error(answer?.error ?? `The local server answered HTTP ${response.status}.`)
      return answer
    }
    let state = await ask()
    console.log(`Installed version ${state.current}`)
    if (!state.owner)
      throw new Error("Sign in as the machine's owner to manage updates in Settings.")
    if (state.busy) {
      console.log("An update is in progress.")
      if (args[0] === "--check") {
        if (state.result) console.log(state.result)
        return 0
      }
    } else {
      console.error("Checking for Throne updates…")
      state = await ask({ action: "check" })
      if (state.checkingError) throw new Error(state.checkingError)
      if (!state.latest) {
        console.log("Throne is up to date.")
        if (state.result) console.log(state.result)
        return 0
      }
      console.log(`Available version ${state.latest}`)
      if (state.url) console.log(state.url)
      if (args[0] === "--check") return 0
      console.error(`Updating Throne to ${state.latest}…`)
      state = await ask({
        action: "update",
        version: state.latest,
        unverified: args[0] === "--unverified",
      })
    }
    const until = Date.now() + 15 * 60_000
    let last: string | null = null
    while (state.busy) {
      if (Date.now() >= until) throw new Error("Still waiting. Check the update in Settings.")
      if (state.result && state.result !== last) console.error(state.result)
      last = state.result
      await Bun.sleep(2000)
      try {
        state = await ask()
      } catch (error) {
        // The service can briefly disappear while it restarts. Never repeat a POST.
        if (!(error instanceof Unreachable)) throw error
      }
    }
    if (state.failed && state.unverified && state.unverified === state.latest)
      throw new Error(
        `No proof for ${state.latest}. If you trust this release, run throne update --unverified.`,
      )
    if (state.failed) throw new Error(state.result || "The update failed.")
    console.log(state.result || `Installed version ${state.current}`)
    return 0
  } catch (error) {
    console.error(`throne update: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }
}
