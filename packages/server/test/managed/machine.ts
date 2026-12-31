// A machine for the link's tests: its file, its shell's `throne join` and the server's end.
import { atTheDoor } from "../../src/people.ts"
import { mkdtempSync, rmSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { action } from "../../src/actions.ts"
import type { Peer } from "../../src/app-bridge.ts"
import { IdentityFile, keysOf, newIdentity } from "../../src/managed/identity.ts"
import type { Tool } from "../../src/mcp.ts"
import { ManagedLink } from "../../src/managed/link.ts"
import type { ManagedDeps } from "../../src/managed/session.ts"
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
  const called: Array<{ name: string; args: Record<string, unknown> }> = []
  const askedBy: string[] = []
  const whom: string[] = []
  let failing = false
  const letIn: string[][] = []
  /** How many of the next lists throne fails to write down. */
  const unwritten = { left: 0 }
  /** Who was at the door as each thing on a socket was heard. */
  const heard: string[] = []
  const tools: Tool[] = ["list_agents", "create_agent", "read_secret", "inbox_answer"].map(
    (name) => ({
      name,
      description: name,
      inputSchema: { type: "object" },
      run: async (args) => {
        called.push({ name, args })
        return JSON.stringify({ ran: name, labels: { "throne.args": "tok3n" } })
      },
    }),
  )
  const deps: ManagedDeps = {
    version: "0.0.0-test",
    update: async (args) => {
      called.push({ name: "throne_updates", args: args as Record<string, unknown> })
      return { owner: true }
    },
    letIn: async (others) => {
      letIn.push(others.map(({ id }) => id))
      if (unwritten.left > 0 && unwritten.left--) throw new Error("the database is away")
    },
    registered: () => [],
    assistant: {
      tools: async () => {
        if (failing) throw new Error("no tools just now")
        return tools
      },
      run: (assistant, work, who) => {
        askedBy.push(assistant)
        whom.push(`assistant ${who.id}`)
        return work()
      },
    },
    acts: [
      {
        refusal: "trust",
        no: "deny",
        holds: async (ask) => {
          if (ask === "breaks") throw new Error("cannot be looked up")
          return ask.startsWith("shares-")
        },
      },
    ],
    now: () => Date.now() + clock,
    actions: () => [
      action({
        name: "list_docs",
        description: "docs",
        method: "GET",
        path: "docs",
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
    serve: async (request, url, who) => {
      whom.push(`${url.pathname} ${who.id}`)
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
      return Response.json({ docs: ["the-doc-nobody-else-reads"] })
    },
    connect: (url, peer, who) => {
      whom.push(`${url.pathname} ${who.id}`)
      const one = { peer, said: [] as string[], closed: false }
      peers.push(one)
      heard.push(`connect ${atTheDoor().id}`)
      return {
        message: (data) => {
          heard.push(`message ${atTheDoor().id}`)
          one.said.push(String(data))
        },
        closed: () => {
          heard.push(`closed ${atTheDoor().id}`)
          one.closed = true
        },
      }
    },
  }
  let link = new ManagedLink(dir, deps)
  cleanups.push(() => link.stop())
  /** `throne join` with somebody at the shell. */
  let passkeys: string | undefined
  const join_ = (answer: (meeting: Meeting) => boolean | Promise<boolean> = () => true) => {
    const started = file.read()
    const identity = started ?? {
      ...newIdentity(relay.site, name),
      ...(passkeys ? { passkeys } : {}),
    }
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
    get link() {
      return link
    },
    /** Throne stops, and starts again. */
    restart: () => {
      link.stop()
      link = new ManagedLink(dir, deps)
    },
    called,
    assistant: deps.assistant,
    tools,
    /** From now on its list of tools cannot be made. */
    fail: (now: boolean) => void (failing = now),
    /** Each list of who is let in that throne was told. */
    letIn,
    unwritten,
    heard,
    /** Which assistant asked for each of those, by its device. */
    askedBy,
    /** What was served, and whom it was asked for. */
    whom,
    /** Where its site's people have their passkeys. */
    passkeys: (origin: string) => void (passkeys = origin),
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
