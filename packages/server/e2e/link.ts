// The link, with all of throne behind it: `throne join` in the machine's own shell, an app let in
// through a relay that keeps every byte, and the day's work over it, until the shell takes the
// app away. The app's own half, its window and its keystore are the desktop journey's
// (docs/development.md, The link).
import assert from "node:assert/strict"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { mcpHeaders, modernParams, type Terminal } from "@throne/protocol"
import type { AgentAskView } from "../src/agent-asks.ts"
import { linkAccess } from "../src/managed/routes.ts"
import { pairWith, TestApp } from "../test/managed/app.ts"
import { TestRelay } from "../test/managed/relay.ts"
import { claudeStandIn } from "./push.ts"
import { installCli, installThrone, type System, throne } from "./system.ts"
import { restartWithReleases } from "./throne-updates.ts"

/** `throne join` with a person at it: what it said, and a way to answer. */
export function shell(s: System, ...argv: string[]) {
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
  let claude: Awaited<ReturnType<typeof claudeStandIn>> | undefined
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
    assert.ok(![...names].some((name) => name.includes("throne_update")))
    const updates = "/api/throne-updates"
    assert.equal((await s.api<{ owner: boolean }>("throne-updates")).owner, true)
    const post = {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "unknown" }),
    }
    assert.equal((await fetch(s.base + updates, post)).status, 400)
    assert.equal((await fetch(s.bots + updates, post)).status, 404)
    for (const header of ["authorization", "x-throne-terminal"]) {
      const headers = { ...post.headers, [header]: "untrusted" }
      assert.equal((await fetch(s.base + updates, { ...post, headers })).status, 403)
    }
    assert.deepEqual(
      Object.keys(linkAccess).filter((name) => !names.has(name)),
      [],
      "decisions about actions this throne does not have",
    )

    // And every method of every route, as it is registered here, has the decision that is checked in.
    const policy = join(import.meta.dir, "../test/managed/policy.txt")
    const now = await s.until(
      () => readFile(join(s.home, "state/managed/routes.txt"), "utf8").catch(() => undefined),
      "the server's list of routes",
    )
    if (process.env.THRONE_WRITE_POLICY === "1") await writeFile(policy, now)
    assert.deepEqual(
      now.split("\n"),
      (await readFile(policy, "utf8")).split("\n"),
      "a route changed: decide on it in managed/routes.ts, then in test/managed/policy.txt",
    )

    // A person who does not say yes changes nothing.
    const no = shell(s, "join", relay.site)
    await s.until(async () => no.said().includes("Type yes to go on"), "the warning")
    assert.match(no.said(), /any agent here[^.]*can read this machine's link key/s)
    no.type("no")
    assert.equal(await no.ended, 1)

    const joining = shell(s, "join", relay.site)
    joining.type("yes")
    const code = await s.until(
      async () => /^ {4}((?:[0-9A-Z]{4}-){6}[0-9A-Z]{2})$/m.exec(joining.said())?.[1],
      "the code",
    )
    const pinned = await pairWith(relay.site, code.replaceAll("-", ""), {
      name: "laptop",
      compare: async (words) => {
        await s.until(async () => joining.said().includes("[y/N]"), "the question")
        assert.ok(joining.said().includes(words.join("  ")), "both screens show the same six words")
        joining.type("y")
        return true
      },
    })
    assert.equal(await joining.ended, 0)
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

    // Values somebody may have typed a token into: at the machine as they are, over the link
    // their names alone. Every open address that takes no name is read for them.
    const marked = "brackish-mark"
    const greet = `import { Effect } from "effect"
import { Script } from "throne"
export default Script.make("tidal", { run: () => Effect.never, fetch: () => new Response("up") })`
    await s.api(
      "providers",
      {
        providers: [
          {
            name: "harbor",
            baseUrl: `https://models.example/v1/${marked}`,
            api: "openai-chat",
            key: "env:HARBOR_KEY",
            headers: { "x-harbor": marked },
            models: [{ id: "gull" }],
          },
        ],
      },
      "PUT",
    )
    await s.api(
      "profiles/harbor",
      { baseUrl: `https://models.example/${marked}`, env: { HARBOR_LEVEL: marked } },
      "PUT",
    )
    const naming = await s.api<object>("naming")
    await s.api(
      "naming",
      {
        ...naming,
        llm: { baseUrl: `https://models.example/v1?k=${marked}`, model: "gull", key: "" },
      },
      "PUT",
    )
    await s.api(
      "decision-models",
      {
        models: [
          {
            name: "harbor",
            provider: "systemone",
            model: "gull",
            key: "secret:HARBOR_KEY",
            url: `https://models.example/${marked}`,
          },
        ],
        default: null,
      },
      "PUT",
    )
    await s.api("calendar", { url: `https://dav.example/dav/cal/${marked}/` }, "PUT")
    await mkdir(join(s.home, "bots/harbor"), { recursive: true })
    await s.api("bots", {
      name: "harbor",
      folder: join(s.home, "bots/harbor"),
      autostart: false,
      args: [
        "--harbor-level",
        marked,
        `--harbor-set=${marked}`,
        `-H${marked}`,
        `--harbor:${marked}`,
      ],
    })
    await s.tool("create_job", {
      name: "tidal",
      code: greet,
      service: { env: { HARBOR_LEVEL: marked } },
      enabled: false,
    })
    await s.tool("connect_bot", { name: "harbor" })
    await s.tool("create_bot_job", {
      bot: "harbor",
      name: "tides",
      message: "Read the tides",
      cron: "0 5 * * *",
      time_zone: "UTC",
      command: `curl -H 'x-harbor: ${marked}' https://tides.example`,
    })
    await s.tool("create_job", {
      name: "ebb",
      code: `import { Effect } from "effect"
import { Script } from "throne"
export default Script.make("ebb", { run: () => Effect.succeed(null) })`,
      settings: { input: { harbor: { key: marked } } },
    })
    await s.api("agents/defaults", { extraArgs: `--harbor-key=${marked}` })
    const flagged = await s.api<{ address: string }>("agents", {
      scratch: true,
      prompt: "Watch the ebb",
      extraArgs: `--harbor-key=${marked}`,
    })
    // Left out over the link, the input is the job's own; what the link showed is no input.
    const ran = await app.request("POST", "/api/jobs/ebb/runs", {})
    assert.equal(ran.status, 200, ran.text)
    const ebb = ran.json<{ run: { id: string } }>().run.id
    const shown = await app.request("POST", "/api/jobs/ebb/runs", { input: { key: "••••" } })
    assert.equal(shown.status, 400, shown.text)

    const held = [
      "/api/providers",
      "/api/profiles",
      "/api/naming",
      "/api/decision-models",
      "/api/calendar",
      "/api/bots",
      "/api/bots/harbor",
      "/api/jobs/tidal",
      "/api/jobs/tidal/revisions?revision=1",
      "/api/bot-jobs/harbor",
      "/api/jobs/harbor.tides",
      "/api/jobs/harbor.tides/revisions?revision=1",
      "/api/jobs/ebb",
      "/api/jobs/ebb/revisions?revision=1",
      `/api/runs/${ebb}`,
      "/api/agents/defaults",
      "/api/fleet",
    ]
    for (const path of held) {
      const here = JSON.stringify(await s.api(path.slice("/api/".length)))
      assert.ok(here.includes(marked), `${path} holds the value at the machine`)
    }
    const reads = now
      .split("\n")
      .flatMap((line) => /^(\/api\/[^:*]+) GET open$/.exec(line)?.[1] ?? [])
      .filter((path) => !path.endsWith("/stream"))
    assert.ok(reads.length > 40, "the open addresses")
    for (const path of new Set([...held, ...reads])) {
      const there = await app.request("GET", path)
      if (held.includes(path)) assert.equal(there.status, 200, `${path}: ${there.text}`)
      assert.ok(!there.text.includes(marked), `${path} gave a value over the link`)
    }
    const watched = app.open("/api/fleet")
    await s.until(async () => watched.heard().includes(flagged.address), "the live fleet")
    assert.ok(!watched.heard().includes(marked), "the fleet's stream gave a value over the link")
    // A default changed over the link leaves the flags it was not shown as they are.
    const kept = await app.request("POST", "/api/agents/defaults", { claudeEffort: "high" })
    assert.equal(kept.status, 200, kept.text)
    assert.ok(!kept.text.includes(marked))
    assert.equal(
      (await app.request("POST", "/api/agents/defaults", { extraArgs: null })).status,
      403,
    )
    assert.equal(
      (await s.api<{ extraArgs?: string }>("agents/defaults")).extraArgs,
      `--harbor-key=${marked}`,
    )
    const provider = (await app.request("GET", "/api/providers")).text
    assert.match(provider, /"x-harbor":"••••"/)
    assert.match((await app.request("GET", "/api/profiles")).text, /"HARBOR_LEVEL":"••••"/)

    // The person is the owner over the link too, and the log is theirs. What an agent gets of the
    // gateway is a grant all the same, and those are made at the machine.
    const log = await app.request("GET", "/api/log?limit=5")
    assert.equal(log.status, 200, log.text)
    const { entries } = log.json<{ entries: Array<{ id: number }> }>()
    assert.equal((await app.request("GET", `/api/log/entries/${entries[0]!.id}`)).status, 200)
    await s.tool("set_gateway_server", {
      id: "harbor",
      name: "Harbor",
      description: "a fixture",
      enabled: true,
      auth: "none",
      mode: "shared",
      transport: "stdio",
      command: process.execPath,
      args: [join(import.meta.dir, "../test/stdio-server.ts")],
    })
    for (const grant of [{ gatewayServers: ["harbor"] }, { gatewaySkills: ["harbor"] }]) {
      const body = { scratch: true, prompt: "Count the gulls", ...grant }
      const given = await app.request("POST", "/api/agents", body)
      assert.equal(given.status, 403, given.text)
      assert.match(given.text, /chosen at the machine itself/)
    }
    await app.request("POST", "/api/agents?gatewayServers=harbor", { cwd: "/nowhere", prompt: "x" })
    assert.ok(
      !JSON.stringify(await s.api("gateway/grants")).includes("agent:"),
      "no grant was made",
    )
    // Which is no way to what the link refuses.
    for (const [method, path] of [
      ["GET", "/api/gateway/servers"],
      ["GET", "/api/log/settings"],
      ["DELETE", "/api/log/entries"],
      ["PUT", "/api/providers"],
    ] as const)
      assert.ok((await app.request(method, path, method === "GET" ? undefined : {})).status >= 403)

    assert.equal((await app.request("GET", updates)).status, 200)
    assert.equal((await app.request("POST", updates, { action: "check" })).status, 403)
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
    let again = await s.until(
      () => TestApp.open(relay.site, pinned).catch(() => undefined),
      "the link to come back",
    )
    let back = again.open(`/ws/term?t=${shellAt}&cols=100&rows=30`)
    await s.until(async () => back.heard().includes("tide-42"), "the shell as it was left")

    // Taken away at the shell. From when the list changes there is one second, for the channel, a
    // terminal, a stream and a request that is waiting for its answer. The agents go on.
    // What it lists is written once a second at most.
    let listing = ""
    await s.until(async () => {
      listing = (await throne(s, ["throne", "devices"])).out
      return /laptop.*open now/.test(listing)
    }, "the app listed as open")
    const id = /^(d_\S+) {2}laptop/m.exec(listing)![1]!

    // A killed server leaves what it last said behind, which is no longer so.
    await s.kill()
    const dead = (await throne(s, ["throne", "devices"])).out
    assert.match(dead, /: not running$/m)
    assert.match(dead, /laptop/)
    assert.doesNotMatch(dead, /open now|connected/)
    claude = await claudeStandIn(s)
    await restartWithReleases(s)
    await s.until(
      async () => /: connected$/m.test((await throne(s, ["throne", "devices"])).out),
      "the started server to be listed as connected",
    )
    again = await s.until(
      () => TestApp.open(relay.site, pinned).catch(() => undefined),
      "the app back after the restart",
    )
    // Claude Code was signed in at the machine's own shell: being on the link takes none of the
    // owner's Duet channels and projects away, at the machine or in the app.
    const chatNames = (answer: { chats: Array<{ name: string }> }) =>
      answer.chats.map((one) => one.name)
    const theirs = ["ticket-500", "Ticket 500"]
    assert.deepEqual(chatNames(await s.api("claude-chats")), theirs)
    const chats = await again.request("GET", "/api/claude-chats")
    assert.equal(chats.status, 200, chats.text)
    assert.deepEqual(chatNames(chats.json()), theirs)
    // A terminal of the new session, for the removal below to close.
    back = again.open(`/ws/term?t=${shellAt}&cols=100&rows=30`)
    await s.until(async () => back.heard().includes("tide-42"), "the shell after the restart")
    const fleetStream = again.open("/api/fleet")
    await s.until(async () => fleetStream.heard().includes(shellAt), "a stream that is open")
    // The agent is at work for some seconds, and a request waits for it to stop.
    const sent = await again.request("POST", `/api/terminals/${address}/send`, {
      text: "PONDER: 6",
    })
    assert.equal(sent.status, 200, sent.text)
    await s.until(
      async () =>
        (await s.api<{ terminals: Terminal[] }>("fleet")).terminals.some(
          (one) => one.address === address && one.status?.state === "working",
        ),
      "the agent to be at work",
    )
    const waiting = again.request("POST", "/api/agents/wait", { agent: address, seconds: 45 }).then(
      (answer) => `answered ${answer.status} ${answer.text}`,
      () => "ended",
    )
    assert.equal(await Promise.race([waiting, Bun.sleep(700).then(() => "waiting")]), "waiting")
    const identity = join(s.home, "state/managed/identity.json")
    const removal = throne(s, ["throne", "devices", "remove", id])
    await s.until(
      async () => !(await readFile(identity, "utf8")).includes(id),
      "the list to change",
    )
    const removed = Date.now()
    const ended = await Promise.race([
      Promise.all([again.closed, back.over, fleetStream.over, waiting]),
      Bun.sleep(1000).then(() => undefined),
    ])
    assert.ok(ended, "something was still open a second after the app was taken away")
    assert.equal(ended[3], "ended")
    console.log(`the app's channel and all in it ended ${Date.now() - removed} ms after`)
    assert.equal((await removal).code, 0)
    await assert.rejects(TestApp.open(relay.site, pinned), /revoked/)
    const fleet = await s.api<{ terminals: Terminal[] }>("fleet")
    for (const one of [shellAt, address])
      assert.ok(
        fleet.terminals.some((terminal) => terminal.address === one && terminal.live),
        `${one} goes on`,
      )
    // The one that was at work was not disturbed: it finishes what it was doing.
    await s.until(
      async () =>
        (await s.api<{ text: string }>(`terminals/${address}/read`, {})).text.includes(
          "Pondered it",
        ),
      "the agent to finish",
    )

    // A second app is being let in when another shell leaves the site: it is not let in after all.
    const second = shell(s, "join")
    second.type("yes")
    const code2 = await s.until(
      async () => /^ {4}((?:[0-9A-Z]{4}-){6}[0-9A-Z]{2})$/m.exec(second.said())?.[1],
      "the second code",
    )
    const late = pairWith(relay.site, code2.replaceAll("-", ""), { name: "tablet" })
    let refused: unknown
    void late.catch((error: unknown) => (refused = error))
    await s.until(
      async () => refused !== undefined || second.said().includes("[y/N]"),
      "the second question",
    )
    assert.ok(
      second.said().includes("[y/N]"),
      `the second app was turned away before the shell asked: ${String(refused)}\nthe shell said:\n${second.said()}`,
    )
    const left = await throne(s, ["throne", "leave"])
    second.type("y")
    assert.equal(await second.ended, 1)
    assert.match(second.said(), /left its site.*Nothing was changed/s)
    await assert.rejects(late)
    assert.match(
      (await throne(s, ["throne", "devices"])).out,
      /Nothing can open this machine from outside/,
    )
    assert.match(left.out, /Nothing can open this machine from outside/)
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
    void claude?.stop()
    relay.stop()
  }
}
