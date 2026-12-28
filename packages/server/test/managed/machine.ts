// A machine for the link's tests: its file, its shell's `throne join` and the server's end.
import { mkdtempSync, rmSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { action } from "../../src/actions.ts"
import type { Peer } from "../../src/app-bridge.ts"
import { IdentityFile, keysOf, newIdentity } from "../../src/managed/identity.ts"
import { ManagedLink } from "../../src/managed/link.ts"
import { admit, type Meeting, pair } from "../../src/managed/pairing.ts"
import { pairWith, type PinnedMachine } from "./app.ts"
import { TestRelay } from "./relay.ts"

export const cleanups: Array<() => void> = []
export const clean = () => {
  for (const one of cleanups.splice(0).reverse()) one()
}

export const until = async <T>(check: () => T | undefined | false, ms = 5000): Promise<T> => {
  const end = Date.now() + ms
  for (;;) {
    const found = check()
    if (found) return found
    if (Date.now() > end) throw new Error("timed out")
    await Bun.sleep(10)
  }
}

export const relayFor = () => {
  const relay = new TestRelay()
  cleanups.push(() => relay.stop())
  return relay
}

/** A machine: its file, its shell's `throne join`, and the server's end of the link. */
export function machineAt(relay: TestRelay, name = "home") {
  const dir = mkdtempSync(join(homedir(), "throne-link-test-"))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const file = new IdentityFile(dir)
  let clock = 0
  const served: string[] = []
  const aborted: string[] = []
  const stopped: string[] = []
  const peers: Array<{ peer: Peer; said: string[]; closed: boolean }> = []
  const link = new ManagedLink(dir, {
    version: "0.0.0-test",
    registered: () => [],
    acts: [{ refusal: "trust", no: "deny", holds: async (ask) => ask.startsWith("shares-") }],
    now: () => Date.now() + clock,
    actions: () => [
      action({
        name: "list_tasks",
        description: "tasks",
        method: "GET",
        path: "plan/tasks",
        run: () => 0,
      }),
      action({
        name: "read_secret",
        description: "one",
        method: "GET",
        path: "secrets/read",
        run: () => 0,
      }),
    ],
    serve: async (request, url) => {
      served.push(`${request.method} ${url.pathname}${url.search}`)
      if (url.searchParams.has("never")) {
        // An answer that would take for ever, and a stream that goes on for ever.
        const ended = new Promise<void>((resolve) =>
          request.signal.addEventListener("abort", () => (aborted.push(url.search), resolve())),
        )
        if (request.headers.get("accept") !== "text/event-stream") {
          await ended
          return Response.json({})
        }
        let timer: ReturnType<typeof setInterval>
        const body = new ReadableStream<Uint8Array>({
          start(out) {
            timer = setInterval(() => out.enqueue(Buffer.from("data: tick\n\n")), 20)
          },
          cancel() {
            clearInterval(timer)
            stopped.push(url.search)
          },
        })
        return new Response(body, { headers: { "content-type": "text/event-stream" } })
      }
      return Response.json({ tasks: ["the-plan-nobody-else-reads"] })
    },
    connect: (_url, peer) => {
      const one = { peer, said: [] as string[], closed: false }
      peers.push(one)
      return {
        message: (data) => void one.said.push(String(data)),
        closed: () => void (one.closed = true),
      }
    },
  })
  cleanups.push(() => link.stop())
  /** `throne join` with somebody at the shell. */
  const join_ = (answer: (meeting: Meeting) => boolean | Promise<boolean> = () => true) => {
    const started = file.read()
    const identity = started ?? newIdentity(relay.site, name)
    const shown = Promise.withResolvers<string>()
    const wrong: number[] = []
    const ended = pair(
      identity,
      keysOf(identity),
      {
        code: shown.resolve,
        wrong: () => void wrong.push(1),
        ask: async (meeting) => answer(meeting),
      },
      (paired) => admit(file, started, identity, paired),
    )
    ended.catch(() => undefined)
    return { code: shown.promise, ended, wrong, identity }
  }
  /** Joined, with one app let in. */
  const joined = async (): Promise<PinnedMachine> => {
    const { code, ended } = join_()
    const pinned = await pairWith(relay.site, await code)
    await ended
    await until(() => link.status().connected)
    return pinned
  }
  return {
    dir,
    file,
    link,
    served,
    aborted,
    stopped,
    peers,
    join: join_,
    joined,
    pass: (ms: number) => (clock += ms),
  }
}

export type Machine = ReturnType<typeof machineAt>
