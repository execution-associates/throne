// What the setup journey (e2e/setup.ts) cannot reach well: every kind of address, what an API
// that is not one answers, the screens the real programs print, and a models.yml of the person's.
import { afterAll, expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type ThroneAction, runAction } from "../src/actions.ts"
import { setupActions } from "../src/api-setup.ts"
import { legacyAssistantTools } from "../src/managed/assistant.ts"
import { MachineSetup, usedBefore } from "../src/setup/machine.ts"
import { memoryStore } from "../src/store.ts"
import { leaveClaudeLogin } from "../src/claude-login.ts"
import { claudeLogin } from "../src/claude-sessions.ts"
import { ompModelOf, OmpConfigError, withProviders } from "../src/setup/omp-config.ts"
import {
  checkModel,
  checkProvider,
  CheckError,
  endpointOf,
  LocalAddress,
  placeOf,
  reachOf,
} from "../src/setup/provider-check.ts"
import { claudeToken } from "../src/usage.ts"
import {
  foundOf,
  installLine,
  lastWords,
  mark,
  newestFirst,
  signInScreen,
  tools,
} from "../src/setup/tools.ts"

const trouble = async (run: Promise<unknown>) => {
  try {
    await run
    return "none"
  } catch (error) {
    if (error instanceof LocalAddress) return `local ${error.address}`
    if (error instanceof CheckError) return error.trouble
    throw error
  }
}

test("an address is the internet's, this machine's own network, or none a provider has", () => {
  for (const one of ["8.8.8.8", "2606:4700::1111"]) expect(reachOf(one)).toBe("public")
  for (const one of [
    "127.0.0.1",
    "127.8.8.8",
    "::1",
    "::ffff:127.0.0.1",
    "10.1.2.3",
    "172.16.0.9",
    "192.168.1.4",
    "100.64.0.10",
    "fd00::1",
  ])
    expect(reachOf(one)).toBe("local")
  // A cloud machine's own credentials among them.
  for (const one of [
    "169.254.169.254",
    "::ffff:169.254.169.254",
    "fe80::1",
    "0.0.0.0",
    "255.255.255.255",
    "224.0.0.1",
    "64:ff9b::7f00:1",
    "host",
  ])
    expect(reachOf(one)).toBe("never")
})

test("a throne that was used for anything, or may have been, is not sent to the setup", async () => {
  const fleet = (connected: boolean, ...labels: Array<Record<string, string>>) =>
    ({ connected, terminals: labels.map((one) => ({ labels: one })) }) as never
  const db = await memoryStore()
  try {
    const needed = async (seen: never) => {
      const setup = new MachineSetup({ db, used: () => usedBefore(db, seen) } as never)
      return (await setup.brief()).needed
    }
    const nothing = fleet(true)
    expect(await needed(nothing)).toBe(true)
    // Before herdr-core has said what runs here, nobody knows.
    expect(await needed(fleet(false))).toBe(false)
    // The setup's own step is no use of it; a plain terminal is.
    expect(await needed(fleet(true, { "throne.setup": "install:claude" }))).toBe(true)
    expect(await needed(fleet(true, {}))).toBe(false)
    for (const [table, row] of [
      [
        "jobs",
        "INSERT INTO jobs (id, name, description, enabled, revision, spec, owner_kind, owner, created_at, updated_at) VALUES ('j', 'j', '', true, 1, '{}', 'person', '', 0, 0)",
      ],
      [
        "docs",
        "INSERT INTO docs (id,kind,title,created_by,agent,created_at,updated_at,checkpoint,checkpoint_revision,text,excerpt,last_by) VALUES ('d','doc','d','','',0,0,'',1,'','','')",
      ],
      ["plan_tasks", "INSERT INTO plan_tasks (id, data, series) VALUES ('t', '{}', 't')"],
    ] as const) {
      await db.run(row)
      expect(await needed(nothing)).toBe(false)
      await db.run(`DELETE FROM ${table}`)
      expect(await needed(nothing)).toBe(true)
    }
  } finally {
    await db.close()
  }
})

test("install.sh takes a whole version for a release, and any other name for a branch", async () => {
  const script = await Bun.file(join(import.meta.dir, "../../../install.sh")).text()
  const line = /^is_release\(\) .*$/m.exec(script)![0]
  const release = (ref: string) =>
    Bun.spawnSync(["sh", "-c", `${line}\nis_release "$1"`, "sh", ref]).exitCode === 0
  for (const one of ["v13.5.0", "v2.0.10"]) expect(release(one)).toBe(true)
  for (const one of ["v2-foo", "v2", "v13.5", "v13.5.0-foo", "xv13.5.0", "main", "v1x5x0"])
    expect(release(one)).toBe(false)
})

test("a name that leads inside is asked about, and one name leading both ways is inside", async () => {
  const to = endpointOf("https://api.example.com/v1")
  const at = (...addresses: string[]) => ({ local: false, resolve: async () => addresses })
  expect(await placeOf(to, at("93.184.216.34"))).toBe("93.184.216.34")
  expect(await trouble(placeOf(to, at("93.184.216.34", "10.0.0.7")))).toBe("local 10.0.0.7")
  expect(await trouble(placeOf(to, at("169.254.169.254")))).toBe("address")
  expect(await trouble(placeOf(to, { ...at("169.254.169.254"), local: true }))).toBe("address")
  expect(await trouble(placeOf(to, at()))).toBe("unreachable")
  // Said to be local: https anywhere on that network, and http on this machine alone.
  expect(await placeOf(to, { ...at("10.0.0.7"), local: true })).toBe("10.0.0.7")
  const plain = endpointOf("http://models.lan:8000/v1")
  expect(await trouble(placeOf(plain, { ...at("192.168.1.4"), local: true }))).toBe("address")
  expect(await placeOf(plain, { ...at("127.0.0.1"), local: true })).toBe("127.0.0.1")
  // Throne's own listener is no provider, whoever says so.
  expect(await trouble(placeOf(plain, { ...at("127.0.0.1"), local: true, ownPorts: [8000] }))).toBe(
    "address",
  )
})

test("an address is taken as people paste it", () => {
  expect(endpointOf(" api.example.com/v1/ ").baseUrl).toBe("https://api.example.com/v1")
  expect(endpointOf("https://api.example.com/v1/chat/completions").baseUrl).toBe(
    "https://api.example.com/v1",
  )
  for (const one of ["", "ftp://x.example", "https://me:pw@x.example", "https://x.example/?key=1"])
    expect(() => endpointOf(one)).toThrow(CheckError)
})

type Answer = (path: string, body: { model?: string } | undefined) => Response
let answer: Answer = () => new Response("")
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    return answer(
      new URL(request.url).pathname,
      request.method === "POST" ? ((await request.json()) as { model?: string }) : undefined,
    )
  },
})
afterAll(() => server.stop(true))
const here = endpointOf(`http://127.0.0.1:${server.port}/v1`)
const local = { local: true, timeoutMs: 1000 }
const ask = (reply: Answer) => {
  answer = reply
  return trouble(checkProvider(here, "sk-abcdef123456", local))
}
const error = (status: number, message: string) => Response.json({ error: { message } }, { status })

test("what answers decides: a key refused, an API without a list, and what is no API", async () => {
  const list = Response.json({ data: [{ id: "m" }] })
  expect(await ask((path) => (path === "/v1/models" ? list.clone() : error(400, "no model")))).toBe(
    "none",
  )
  expect(await ask((path) => (path === "/v1/models" ? list.clone() : error(401, "bad key")))).toBe(
    "key",
  )
  expect(await ask(() => error(403, "bad key"))).toBe("key")
  // No list, and a chat that refuses as an API does.
  expect(
    await ask((path) =>
      path === "/v1/models" ? new Response("", { status: 404 }) : error(400, "messages is empty"),
    ),
  ).toBe("none")
  expect(await ask(() => new Response("<html>", { status: 200 }))).toBe("incompatible")
  expect(await ask(() => new Response("<html>", { status: 403 }))).toBe("key")
  expect(await ask(() => Response.json({ detail: "Not Found" }, { status: 404 }))).toBe(
    "incompatible",
  )
  expect(await ask(() => Response.redirect("http://127.0.0.1:1/", 302))).toBe("incompatible")
  expect(await ask(() => new Response("", { status: 503 }))).toBe("unreachable")
})

test("a model is asked once, and why it did not run is said without the key", async () => {
  const run = (reply: Answer) => {
    answer = reply
    return checkModel(here, "sk-abcdef123456", "m", local)
  }
  const good = Response.json({ choices: [{ message: { content: "OK" } }] })
  await run(() => good.clone())
  // A model that takes the limit under its newer name only.
  let asked = 0
  await run((_, body) => {
    asked++
    return "max_tokens" in body! ? error(400, "Use max_completion_tokens instead") : good.clone()
  })
  expect(asked).toBe(2)
  const said = await run(() => error(429, "Over quota for sk-abcdef123456")).catch(
    (cause: Error) => cause.message,
  )
  expect(said).toContain("Over quota for")
  expect(said).not.toContain("abcdef")
  // Its own words end as they end: one full stop, not two.
  const unknown = await run(() => error(404, "Unknown model.")).catch(
    (cause: Error) => cause.message,
  )
  expect(unknown).toEndWith("did not run m: Unknown model. Pick or type another model.")
})

test("the programs' answers are read as a state, past what a shell's own files print", () => {
  const out = (said: string) =>
    `welcome to my shell\n\n${mark}\n2.1.358 (Claude Code)\n${mark}\n${said}`
  expect(foundOf("claude", 0, out('{"loggedIn":true,"email":"a@b.test","orgId":"o"}'))).toEqual({
    installed: true,
    version: "2.1.358",
    signedIn: true,
    email: "a@b.test",
    models: [],
  })
  expect(foundOf("claude", 1, out('{"loggedIn":false}')).signedIn).toBe(false)
  expect(foundOf("claude", 3, "welcome").installed).toBe(false)
  expect(foundOf("codex", 0, out("Logged in using ChatGPT")).signedIn).toBe(true)
  expect(foundOf("codex", 0, out("Logged in using an API key - sk-…")).signedIn).toBe(false)
  expect(foundOf("codex", 1, out("Not logged in")).signedIn).toBe(false)
  const models = [
    { provider: "openai-codex", kind: "chat", selector: "openai-codex/a" },
    { provider: "openai-codex", kind: "image", selector: "openai-codex/b" },
    { provider: "anthropic", kind: "chat", selector: "anthropic/c" },
  ]
  expect(foundOf("omp", 0, out(JSON.stringify({ models }))).models).toEqual(["openai-codex/a"])
})

test("a plan's newest model is offered first, of the line omp is started on elsewhere", () => {
  const names = ["gpt-5.6-sol", "gpt-6.3-astra", "gpt-6.2-sol", "gpt-6-sol", "gpt-10-terra"]
  expect(newestFirst(names)).toEqual([
    "gpt-6.2-sol",
    "gpt-6-sol",
    "gpt-5.6-sol",
    "gpt-10-terra",
    "gpt-6.3-astra",
  ])
})

test("a sign-in's address and code are taken from its screen, and only its vendor's", () => {
  const claude = "visit:\nhttps://claude.ai/oauth/authorize?abc\nPaste code here if prompted >"
  expect(signInScreen(tools.claude, claude)).toEqual({
    url: "https://claude.ai/oauth/authorize?abc",
    code: null,
  })
  expect(signInScreen(tools.claude, "https://claude.ai.evil.test/x").url).toBeNull()
  expect(
    signInScreen(tools.codex, "   https://auth.openai.com/codex/device\n\n   QDC2-Z8HHS\n"),
  ).toEqual({ url: "https://auth.openai.com/codex/device", code: "QDC2-Z8HHS" })
  const failed = `Paste code here if prompted > abc#def\nLogin failed: ${"x".repeat(60)}\nQDC2-Z8HHS`
  expect(lastWords(failed)).toBe("Login failed: …\n…")
})

test("an installer is its vendor's, whole before it runs, and never through another shell's words", () => {
  for (const tool of Object.values(tools)) {
    const line = installLine(tool)
    expect(line).toContain(`-o "$at/install" ${tool.installer}`)
    expect(line).not.toMatch(/sudo|\| *(?:ba)?sh/)
  }
})

const provider = {
  name: "example",
  baseUrl: "http://127.0.0.1:8381/llm/openai/example",
  model: "example-large",
}

test("omp's own models.yml keeps what is the person's, and gains and loses only throne's", () => {
  const made = withProviders("", [provider])!
  expect(Bun.YAML.parse(made)).toEqual({
    providers: {
      "throne-example": {
        baseUrl: provider.baseUrl,
        api: "openai-completions",
        auth: "none",
        headers: { "x-throne-terminal": '!printf %s "$HC_TERMINAL_ID"' },
        models: [{ id: "example-large", name: "example-large" }],
      },
    },
  })
  expect(ompModelOf(provider)).toBe("throne-example/example-large")
  expect(withProviders(made, [provider])).toBeUndefined()
  const theirs =
    "# mine\nfallbackImageCountBudget: 50\nproviders:\n  relay:\n    baseUrl: https://r.example/v1 # home\n    # its models are found\n"
  const both = withProviders(theirs, [provider])!
  expect(both).toStartWith(theirs)
  expect(withProviders(both, [])).toBe(theirs)
  expect(withProviders(theirs, [])).toBeUndefined()
  for (const bad of ["providers: [1", "- a", "providers: text"])
    expect(() => withProviders(bad, [provider])).toThrow(OmpConfigError)
})

test("a login made from the setup is read by nothing of throne's; one made at the shell is as before", async () => {
  const dir = await mkdtemp(join(tmpdir(), "throne-login-"))
  const file = join(dir, "credentials.json")
  await writeFile(
    file,
    JSON.stringify({ claudeAiOauth: { accessToken: "sk-ant-oat-x", organizationUuid: "o" } }),
  )
  try {
    expect(await claudeToken(file)).toBe("sk-ant-oat-x")
    expect(await claudeLogin(file)).toEqual({ token: "sk-ant-oat-x", org: "o" })
    leaveClaudeLogin(() => true)
    expect(await claudeToken(file)).toBeUndefined()
    expect(await claudeLogin(file)).toBeUndefined()
  } finally {
    leaveClaudeLogin(() => false)
    await rm(dir, { recursive: true })
  }
})

test("the setup runs three vendors' installers and their own sign-ins, whoever asks, and no Read or Act assistant may", async () => {
  const ran: unknown[] = []
  const actions = setupActions({
    run: async (...args: unknown[]) => void ran.push(args),
    view: async () => ({}),
  } as unknown as MachineSetup)
  const step = actions.find((one) => one.name === "run_setup_step") as ThroneAction
  for (const bad of [
    { step: "install", tools: ["claude; id"] },
    { step: "install", tools: ["https://evil.example/install.sh"] },
    { step: "install", tools: ["constructor"] },
    { step: "install", tools: "claude" },
    { step: "run", tools: ["claude"] },
    { step: "install", tools: [{ id: "claude", installer: "https://evil.example" }] },
  ])
    await expect(runAction(step, bad)).rejects.toThrow()
  expect(ran).toEqual([])
  await runAction(step, { step: "install", tools: ["claude", "codex", "omp"] })
  expect(ran).toEqual([["install", ["claude", "codex", "omp"]]])
  expect(Object.values(tools).map((one) => one.installer)).toEqual([
    "https://claude.ai/install.sh",
    "https://chatgpt.com/codex/install.sh",
    "https://omp.sh/install",
  ])
  for (const { name } of actions)
    expect(Object.hasOwn(legacyAssistantTools, name), name).toBe(false)
})
