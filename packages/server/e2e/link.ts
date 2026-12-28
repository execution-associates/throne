// The link, with all of throne behind it: `throne join` in the machine's own shell, an app let in
// through a relay that keeps every byte, and the day's work over it, until the shell takes the
// app away. The app's own half, its window and its keystore are the desktop journey's
// (docs/development.md, The link).
import assert from "node:assert/strict"
import { mcpHeaders, modernParams, type Terminal } from "@throne/protocol"
import type { AgentAskView } from "../src/agent-asks.ts"
import { linkAccess } from "../src/managed/routes.ts"
import { pairWith, TestApp } from "../test/managed/app.ts"
import { TestRelay } from "../test/managed/relay.ts"
import { installCli, installThrone, type System, throne } from "./system.ts"

/** `throne join` with a person at it: what it said, and a way to answer. */
function shell(s: System, ...argv: string[]) {
  const child = Bun.spawn([Bun.which("throne", { PATH: s.env.PATH! })!, ...argv], {
    env: s.env,
    cwd: s.home,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "inherit",
  })
  let said = ""
  void (async () => {
    const decoder = new TextDecoder()
    for await (const part of child.stdout) said += decoder.decode(part)
  })()
  return {
    said: () => said,
    type: (line: string) => {
      void child.stdin.write(`${line}\n`)
      void child.stdin.flush()
    },
    ended: child.exited,
  }
}

export async function run(s: System) {
  await installCli(s.home, "agent")
  await installThrone(s.home)
  const relay = new TestRelay()
  try {
    // Every action this throne has is decided on, so that a new one is never reachable by accident.
    const params = modernParams({}, { name: "throne-e2e", version: "1" })
    const listed = await fetch(`${s.base}/mcp`, {
      method: "POST",
      headers: mcpHeaders("tools/list", params),
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params }),
    })
    const { result } = (await listed.json()) as { result: { tools: Array<{ name: string }> } }
    // Chat's tools, the asks' and the shell commands' are no actions: they have no /api of their own.
    const elsewhere =
      /^(?:chat_|agent_ask_|ask_user$|get_ask$|list_my_asks$|withdraw_ask$|inbox|.*_commands?$)/
    assert.deepEqual(
      result.tools
        .map((one) => one.name)
        .filter((name) => !elsewhere.test(name) && !linkAccess[name]),
      [],
    )

    const names = new Set(result.tools.map((one) => one.name))
    assert.deepEqual(
      Object.keys(linkAccess).filter((name) => !names.has(name)),
      [],
      "decisions about actions this throne does not have",
    )

    // A person who does not say yes changes nothing.
    const no = shell(s, "join", relay.site)
    await s.until(async () => no.said().includes("Type yes to go on"), "the warning")
    assert.match(no.said(), /any agent here[^.]*can read this machine's link key/s)
    no.type("no")
    assert.equal(await no.ended, 1)

    const join = shell(s, "join", relay.site)
    join.type("yes")
    const code = await s.until(
      async () => /^ {4}((?:[0-9A-Z]{4}-){6}[0-9A-Z]{2})$/m.exec(join.said())?.[1],
      "the code",
    )
    const pinned = await pairWith(relay.site, code.replaceAll("-", ""), {
      name: "laptop",
      compare: async (words) => {
        await s.until(async () => join.said().includes("[y/N]"), "the question")
        assert.ok(join.said().includes(words.join("  ")), "both screens show the same six words")
        join.type("y")
        return true
      },
    })
    assert.equal(await join.ended, 0)
    const app = await s.until(
      () => TestApp.open(relay.site, pinned).catch(() => undefined),
      "the server to take up its new identity",
    )

    // An agent is started, seen and written to, as the page does it.
    const live = app.open("/api/fleet")
    const created = await app.request("POST", "/api/agents", {
      scratch: true,
      prompt: "Survey the harbor",
    })
    assert.equal(created.status, 200, created.text)
    const { address } = created.json<{ address: string }>()
    await s.until(async () => live.heard().includes(address), "the agent in the fleet's stream")
    const screen = app.open(`/ws/term?t=${address}&cols=100&rows=30`)
    await s.until(async () => screen.heard().includes("Echo Survey the harbor"), "its screen")

    // What a fresh machine is set up with is asked for here too, and a key only ever goes in.
    const setup = await app.request("GET", "/api/setup")
    assert.equal(setup.status, 200, setup.text)
    assert.equal(setup.json<{ tools: unknown[] }>().tools.length, 3)
    const checked = await app.request("POST", "/api/setup/provider/check", {
      baseUrl: "http://127.0.0.1:9/v1",
      key: "sk-over-the-link",
    })
    assert.equal(checked.json<{ local: string }>().local, "127.0.0.1")
    assert.ok(!checked.text.includes("sk-over-the-link"))

    // A shell, typed in.
    const started = await app.request("POST", "/api/terminals", { cwd: s.home })
    assert.equal(started.status, 200, started.text)
    const shellAt = started.json<Terminal>().address
    const typing = app.open(`/ws/term?t=${shellAt}&cols=100&rows=30`)
    await s.until(async () => typing.heard().includes("$"), "a prompt")
    typing.send(new TextEncoder().encode("echo tide-$((20+22))\r"))
    await s.until(async () => typing.heard().includes("tide-42"), "what the shell answered")

    // An ask, answered: the agent waiting for it hears.
    const asked = await throne(
      s,
      ["throne-ask", "Which pier?", "--option", "North", "--option", "South"],
      {
        HC_TERMINAL_ID: address,
      },
    )
    assert.equal(asked.code, 0, asked.err)
    const open = (await app.request("GET", "/api/agent-asks")).json<{ asks: AgentAskView[] }>()
    const ask = open.asks.find((one) => one.question === "Which pier?")
    assert.ok(ask)
    const answered = await app.request("POST", `/api/agent-asks/${ask.id}/answer`, {
      choice: ask.options[1]!.id,
    })
    assert.equal(answered.status, 200, answered.text)
    const heard = await throne(s, ["throne", "ask", "get", ask.id], { HC_TERMINAL_ID: address })
    assert.match(heard.out, /South/)

    // What never crosses.
    for (const path of ["/api/secrets", "/api/server-settings", "/api/shares", "/api/machines/x"])
      assert.equal((await app.request("DELETE", path)).status >= 403, true, path)
    assert.equal((await app.request("GET", "/api/secrets")).status, 403)
    assert.equal(
      (await app.request("POST", "/api/machines", { name: "x", via: "true" })).status,
      403,
    )

    // The network goes, and comes back: the same app, a new session, the same shell.
    relay.cut()
    await app.closed
    const again = await s.until(
      () => TestApp.open(relay.site, pinned).catch(() => undefined),
      "the link to come back",
    )
    const back = again.open(`/ws/term?t=${shellAt}&cols=100&rows=30`)
    await s.until(async () => back.heard().includes("tide-42"), "the shell as it was left")

    // Taken away at the shell: everything it had open closes at once, and it stays out.
    const listing = await throne(s, ["throne", "devices"])
    assert.match(listing.out, /laptop.*open now/)
    const id = /^(d_\S+) {2}laptop/m.exec(listing.out)![1]!
    const at = Date.now()
    assert.equal((await throne(s, ["throne", "devices", "remove", id])).code, 0)
    await again.closed
    assert.ok(Date.now() - at < 2500, `closed after ${Date.now() - at} ms, the command included`)
    await assert.rejects(TestApp.open(relay.site, pinned), /revoked/)
    const fleet = await s.api<{ terminals: Terminal[] }>("fleet")
    assert.ok(
      fleet.terminals.some((one) => one.address === shellAt && one.live),
      "agents go on",
    )

    const left = await throne(s, ["throne", "leave"])
    assert.match(left.out, /No app can open this machine/)
    assert.equal(relay.left.length, 1)

    // All the relay ever carried, against what was said.
    const carried = Buffer.concat(relay.passed.map((one) => one.payload)).toString("latin1")
    for (const known of [
      "Survey the harbor",
      "tide-",
      "Which pier?",
      "South",
      "/api/",
      "laptop",
      s.home,
    ])
      assert.ok(!carried.includes(known), `the relay carried ${known}`)
  } finally {
    relay.stop()
  }
}
