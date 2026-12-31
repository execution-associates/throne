// A fresh machine set up in the app: the programs installed by their vendors' installers, each
// one's own sign-in finished in its terminal, a provider connected by address and key, and the
// first agent, really running. The vendors are stand-ins (setup-program.ts and the installers
// this serves through `curl`), and so is the provider, a small OpenAI-compatible server here.
import assert from "node:assert/strict"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { MachineSetupView } from "../src/setup/machine.ts"
import { installThrone, ownPort, type System } from "./system.ts"

const key = "sk-journey-4f9a1c7e2b"
const secondKey = "sk-journey-second-77d0"

/** An OpenAI-compatible API that takes one key, lists two models and runs one more. */
export function provider() {
  const asked: Array<{ path: string; key: string | null; model?: string; prompt?: string }> = []
  let good = key
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url)
      if (!pathname.startsWith("/v1/"))
        return new Response("<h1>Welcome</h1>", { headers: { "content-type": "text/html" } })
      const given = request.headers.get("authorization")?.slice(7) ?? null
      const body =
        request.method === "POST"
          ? ((await request.json()) as { model: string; messages: Array<{ content: string }> })
          : undefined
      asked.push({
        path: pathname,
        key: given,
        ...(body ? { model: body.model, prompt: String(body.messages.at(-1)?.content ?? "") } : {}),
      })
      // Its list is public, as some providers' are: it says nothing of the key.
      if (pathname === "/v1/models")
        return Response.json({
          object: "list",
          data: [{ id: "example-large" }, { id: "example-small" }],
        })
      if (given !== good)
        return Response.json({ error: { message: `Incorrect API key: ${given}` } }, { status: 401 })
      if (!["example-large", "example-small", "example-preview"].includes(body!.model))
        return Response.json({ error: { message: `No model ${body!.model}` } }, { status: 404 })
      return Response.json({
        choices: [{ message: { role: "assistant", content: `Read: ${asked.at(-1)!.prompt}` } }],
      })
    },
  })
  return {
    url: `http://127.0.0.1:${server.port}/v1`,
    asked,
    rekey: (next: string) => (good = next),
    stop: () => server.stop(true),
  }
}

/** The vendors' addresses, answered by a `curl` first on the journey's PATH. */
export async function vendors(s: System) {
  const program = join(import.meta.dir, "setup-program.ts")
  const dir = join(s.home, "vendors")
  await mkdir(dir, { recursive: true })
  for (const [tool, url] of [
    ["claude", "https://claude.ai/install.sh"],
    ["codex", "https://chatgpt.com/codex/install.sh"],
    ["omp", "https://omp.sh/install"],
  ] as const) {
    await writeFile(
      join(dir, encodeURIComponent(url)),
      `mkdir -p "$HOME/.local/bin"
echo "Setting up ${tool}..."
printf '#!/bin/sh\\nexec "${process.execPath}" "${program}" ${tool} "$@"\\n' > "$HOME/.local/bin/${tool}"
chmod +x "$HOME/.local/bin/${tool}"
`,
    )
  }
  await writeFile(
    join(s.home, "bin/curl"),
    `#!/usr/bin/env bash
to=; for word in "$@"; do [ "$last" = -o ] && to=$word; last=$word; done
[ -e "${dir}/down" ] && { echo "curl: (6) Could not resolve host: \${last#https://}" >&2; exit 6; }
at=\${last//:/%3A}; cp "${dir}/\${at//\\//%2F}" "$to"
`,
    { mode: 0o755 },
  )
  // As a new user's ~/.profile has it.
  const profile = join(s.home, ".bash_profile")
  await writeFile(
    profile,
    `${await readFile(profile, "utf8")}export PATH="$HOME/.local/bin:$PATH"\n`,
  )
  return dir
}

export async function run(s: System) {
  await installThrone(s.home)
  const dir = await vendors(s)
  const api = provider()
  const { page, base } = s
  // With throne's tap, as an installed throne has it, on a port of the journey's own; not up yet.
  delete s.env.THRONE_TAP
  s.env.THRONE_TAP_PORT = String(ownPort())
  await s.restart()
  let tap: Bun.Subprocess | undefined
  const has = (selector: string) => page.waitForSelector(selector, { visible: true })
  const way = (name: string, rest = "") => `[data-way="${name}"] ${rest}`
  // Found and pressed in one go: the page follows the machine, so what is above it, and the button
  // itself, come and go as that answers.
  const press = (within: string, label: string) =>
    page.waitForFunction(
      (at, text) => {
        const found = [...document.querySelectorAll<HTMLElement>(at)].find(
          (one) =>
            one.checkVisibility() &&
            !(one as HTMLButtonElement).disabled &&
            one.innerText.includes(text),
        )
        found?.click()
        return found !== undefined
      },
      { polling: 50 },
      within,
      label,
    )
  const click = (selector: string) => press(selector, "")
  const button = (within: string, label: string) => press(`${within} button`, label)
  const fill = async (selector: string, text: string) => {
    await has(selector)
    await page.click(selector, { count: 3 })
    await page.keyboard.press("Backspace")
    await page.type(selector, text)
  }
  const shown = (text: string, within = "body") =>
    page.waitForFunction(
      // A way is its column and, while it is open, what is below the columns.
      (needle, at) =>
        [...document.querySelectorAll<HTMLElement>(at)].some((one) =>
          one.innerText.includes(needle),
        ),
      { timeout: 20_000 },
      text,
      within,
    )
  const setup = () => s.api<MachineSetupView>("setup?fresh=1")
  const lastOf = () => page.$eval(".setup-page", (node) => (node as HTMLElement).innerText)

  try {
    // A machine nobody has used: the app opens on its setup, and says what it would install.
    await s.api("setup/at", { at: "models" })
    await page.goto(`${base}/now`)
    await page.waitForFunction(() => location.pathname === "/setup")
    await click(way("claude", ".setup-details"))
    await shown("https://claude.ai/install.sh", way("claude"))
    assert.equal(
      await page.$eval(".setup-continue", (node) => (node as HTMLButtonElement).disabled),
      true,
    )

    // What throne reads of Claude Code's is said before there is a login, and so is a tap that is down.
    await shown("Secrets are not hidden: the tap is down", way("claude"))
    await shown("sudo systemctl restart throne-tap", way("claude"))
    tap = Bun.spawn([Bun.which("throne", { PATH: s.env.PATH! })!, "tap"], {
      env: s.env,
      stdout: "ignore",
      stderr: "inherit",
    })
    await s.until(async () => (await setup()).tap === "up", "the tap told what to mask")
    await page.goto(`${base}/setup`)
    await shown("Secrets are hidden from the model", way("claude"))
    await click(way("claude", ".setup-details"))
    await shown("reads Claude Code's traffic with Anthropic", way("claude"))
    await shown("Secrets are not hidden from the model", way("codex"))
    // Three alike: with the room their buttons are on one line and as wide, and what one of them
    // opens moves none of them. Without it they are one under another, as wide.
    const buttons = () =>
      page.$$eval(".setup-act", (all) =>
        all.map((one) => {
          const { x, y, width } = one.getBoundingClientRect()
          return { x: Math.round(x), y: Math.round(y), width: Math.round(width) }
        }),
      )
    const open = await buttons()
    assert.equal(open.length, 3)
    assert.equal(new Set(open.map((one) => one.y)).size, 1)
    assert.equal(new Set(open.map((one) => one.width)).size, 1)
    await click(way("claude", ".setup-details"))
    await page.waitForFunction(() => document.querySelector(".setup-below") === null)
    assert.deepEqual(await buttons(), open)
    await page.setViewport({ width: 390, height: 844 })
    await page.waitForFunction(
      () =>
        new Set(
          [...document.querySelectorAll(".setup-act")].map((one) => one.getBoundingClientRect().x),
        ).size === 1,
    )
    assert.equal(new Set((await buttons()).map((one) => one.width)).size, 1)
    await page.setViewport({ width: 1360, height: 900 })

    // The installer cannot be fetched: said, with what curl said, and tried again.
    await writeFile(join(dir, "down"), "")
    await click(way("claude", ".setup-install"))
    await shown("Claude Code was not installed.", way("claude"))
    await shown("Could not resolve host", way("claude"))
    await Bun.$`rm ${join(dir, "down")}`
    await button(way("claude"), "Try again")
    await click(way("claude", ".setup-sign"))

    // Its own sign-in: its address opens in the person's browser, and a code goes to it alone.
    const link = await has(way("claude", "a.setup-sign-in"))
    const address = await link!.evaluate((node) => (node as HTMLAnchorElement).href)
    assert.match(
      address,
      /^https:\/\/claude\.ai\/oauth\/authorize\?(z-6FolOXvIuOUvRCvIVThvvcJPTY){8}$/,
    )
    // Closed halfway, the app comes back to the same sign-in.
    await page.goto(`${base}/now`)
    await page.waitForFunction(() => location.pathname === "/setup")
    const again = await has(way("claude", "a.setup-sign-in"))
    assert.equal(await again!.evaluate((node) => (node as HTMLAnchorElement).href), address)
    const paste = async (code: string) => {
      await (await has(way("claude", ".xterm-host")))!.click()
      await shown("Paste code here", way("claude", ".xterm-rows"))
      await page.keyboard.type(code)
      await page.keyboard.press("Enter")
    }
    await paste("wrong-code#state")
    await shown("The sign-in to Claude Code did not finish.", way("claude"))
    await shown("Invalid code", way("claude"))
    assert.ok(!(await lastOf()).includes("wrong-code"), "the pasted code is not shown again")
    await button(way("claude"), "Try again")
    await has(way("claude", "a.setup-sign-in"))
    await paste("right-code#state")
    await shown("Signed in as sam@example.test", way("claude"))
    // New agents use it, and its first start asks nothing of anybody.
    await shown("Claude Code: its own choice of model", ".setup-default")
    assert.equal(
      JSON.parse(await readFile(join(s.home, ".claude.json"), "utf8")).hasCompletedOnboarding,
      true,
    )
    // Installed from here, it listens.
    assert.deepEqual(
      JSON.parse(await readFile(join(s.home, ".claude/settings.json"), "utf8")).voice,
      { enabled: true, mode: "hold" },
    )

    // Codex: two programs, installed at once, and a code to type for each one's own sign-in.
    await click(way("codex", ".setup-install"))
    await click(way("codex", ".setup-sign"))
    await shown("QDC2-Z8HHS", way("codex", ".setup-code"))
    await writeFile(join(s.home, ".stand-in/codex-answer"), "no")
    await shown("The sign-in to Codex CLI did not finish.", way("codex"))
    await shown("timed out", way("codex"))
    await button(way("codex"), "Try again")
    await shown("QDC2-Z8HHS", way("codex", ".setup-code"))
    await writeFile(join(s.home, ".stand-in/codex-answer"), "yes")
    await shown("Signed in, 1 of 2", way("codex"))
    await click(way("codex", ".setup-sign"))
    await shown("QDCE-0SXXK", way("codex", ".setup-code"))
    await writeFile(join(s.home, ".stand-in/omp-answer"), "yes")
    await shown("Sign out", way("codex"))
    const both = await setup()
    assert.deepEqual(
      both.tools.map((one) => one.signedIn),
      [true, true, true],
    )
    // The Claude login is Claude Code's alone: nothing else on this machine was told of it.
    assert.equal(await Bun.file(join(s.home, ".omp/agent/models.yml")).exists(), false)
    assert.ok(
      both.options.every((one) => one.harness !== "omp" || one.model.startsWith("openai-codex/")),
    )
    assert.equal(both.default, "claude:", "what new agents use stays as it was")

    // An agent on the Claude plan goes out through the tap. With the tap down, its page says so.
    type Started = { address: string }
    const claudeAgent = () =>
      s.api<Started>("agents", { scratch: true, prompt: "Survey the harbor" })
    const labels = async ({ address }: Started) => {
      const { terminals } = await s.api<{
        terminals: Array<{ address: string; labels: Record<string, string> }>
      }>("fleet")
      return terminals.find((one) => one.address === address)?.labels
    }
    const tapped = await claudeAgent()
    await s.until(async () => (await labels(tapped))?.["throne.tap"] === "1", "a tapped agent")
    tap.kill()
    await tap.exited
    tap = undefined
    const untapped = await claudeAgent()
    await s.until(async () => labels(untapped), "the agent")
    await page.goto(`${base}/agent/${untapped.address}`)
    await shown("your saved secrets are not hidden from the model", ".toast-unmasked")
    await page.click(".toast-unmasked .toast-close")
    await page.waitForFunction(() => document.querySelector(".toast-unmasked") === null)
    await page.goto(`${base}/agent/${tapped.address}`)
    await shown("Survey the harbor")
    assert.equal(await page.$(".toast-unmasked"), null)
    // Throne's own tools are in its list from its first start, and again when it is resumed.
    const reads = (address: string) => Bun.$`hc read ${address}`.env(s.env).text()
    const servers = (docs: boolean, asks: boolean) =>
      `Given servers: throne knows me: true, lists me: true, asks: ${asks}, docs: ${docs}, opens: true, twice: 0.`
    // A terminal breaks a long line where it ends.
    const says = (address: string, words: string) =>
      s.until(
        async () => (await reads(address)).replace(/\s+/g, "").includes(words.replace(/\s+/g, "")),
        `${address} saying: ${words}`,
      )
    const asked = { scratch: true, prompt: "Which servers?" }
    const first = await s.api<Started>("agents", asked)
    await says(first.address, servers(true, false))
    // It has said so before its turn is over, and is archived only after.
    const { parked } = await s.until(
      () =>
        s
          .api<{ parked: { id: string } }>("terminals/park", { agent: first.address })
          .catch((error: unknown) => {
            if (!String(error).includes("it is working")) throw error
            return undefined
          }),
      "the agent archived",
    )
    const resumed = await s.api<Started>(`parked/${parked.id}/resume`, {})
    await s.until(async () => {
      const { terminals } = await s.api<{
        terminals: Array<{ address: string; status?: { state: string } | null }>
      }>("fleet")
      return terminals.find((one) => one.address === resumed.address)?.status?.state === "idle"
    }, "the resumed agent, idle")
    await Bun.$`hc send ${resumed.address} "Which servers?"`.env(s.env).quiet()
    await says(resumed.address, servers(true, false))
    // Whoever has it already, under a name of their own, is given no second one.
    const settings = join(s.home, ".claude.json")
    const before = await readFile(settings, "utf8")
    await writeFile(
      settings,
      JSON.stringify({ ...JSON.parse(before), mcpServers: { mine: { url: `${base}/mcp` } } }),
    )
    const theirs = await s.api<Started>("agents", asked)
    await says(theirs.address, "Given servers: none.")
    await writeFile(settings, before)
    for (const { address } of [tapped, untapped, resumed, theirs])
      await s.api("terminals/close", { terminal: address })
    await page.goto(`${base}/setup`)

    // Another provider: each way it goes wrong says what to do.
    const form = '.setup-provider[aria-label="Another provider"]'
    const connect = async (url: string, typed: string) => {
      await fill(`${form} input[type="text"], ${form} input:not([type])`, url)
      await fill(`${form} input[type="password"]`, typed)
      await button(form, "onnect")
    }
    await click(".setup-add-provider")
    await connect(`http://127.0.0.1:${new URL(base).port}/v1`, key)
    await shown("is Throne itself", form)
    await connect("http://169.254.169.254/latest", key)
    await shown("is not an address a provider can have", form)
    await connect("http://8.8.8.8/v1", key)
    await shown("must start with https://", form)
    // This machine's own network is asked only once the person says they mean it.
    await connect(api.url, "sk-not-the-key-000")
    await shown("on the machine's own network (127.0.0.1)", form)
    assert.equal(api.asked.length, 0, "nothing was asked before that")
    await button(form, "Yes, connect to it")
    await shown("refused us", form)
    await connect(api.url.slice(0, -3), key)
    await button(form, "Yes, connect to it")
    await shown("The address often ends in /v1", form)
    await connect(`http://127.0.0.1:${ownPort()}/v1`, key)
    await button(form, "Yes, connect to it")
    await shown("could not be reached", form)
    await connect(api.url, key)
    await button(form, "Yes, connect to it")

    // The key works. Closed here, the app comes back to the model, and the key is not typed again.
    const pick = ".setup-model"
    await shown("accepted the key", pick)
    await page.goto(`${base}/setup`)
    await shown("Pick one of its 2", pick)
    assert.equal(await page.$eval(`${pick} input`, (node) => (node as HTMLInputElement).value), "")
    await fill(`${pick} input`, "example-imaginary")
    await button(pick, "Use this model")
    await shown("No model example-imaginary", pick)
    // One it does not list, typed.
    await fill(`${pick} input`, "example-preview")
    await button(pick, "Use this model")
    await shown("using example-preview", way("provider"))
    const omp = await readFile(join(s.home, ".omp/agent/models.yml"), "utf8")
    assert.match(omp, /throne-local:\n\s+baseUrl: http:\/\/127\.0\.0\.1:\d+\/llm\/openai\/local\n/)
    assert.ok(!/apiKey|PROVIDER_LOCAL_KEY/.test(omp), "omp holds no key and no way to one")

    // New agents use it now, and the first one runs on it.
    const connected = await setup()
    // A provider's address may hold a token in its path: only its host is ever answered.
    assert.ok(!JSON.stringify(connected).includes("/v1"))
    const option = connected.options.find((one) => one.id === "omp:throne-local/example-preview")
    assert.ok(option)
    await page.select(".setup-default select", option.id)
    await s.until(async () => (await setup()).default === option.id, "the default saved")
    await click(".setup-continue")
    await has(".setup-agent")
    await s.restart()
    await page.goto(`${base}/now`)
    await page.waitForFunction(() => location.pathname === "/setup")
    await shown("It runs in Oh My Pi, on 127.0.0.1", ".setup-agent")
    const offered = () =>
      page.$$eval(".setup-agent [role=radiogroup] label", (all) =>
        all.map((one) => one.textContent),
      )
    await fill(".setup-agent input:not([type])", "")
    assert.deepEqual(await offered(), ["Hello, World", "Something else…"])
    await fill(".setup-agent input:not([type])", "~/no-such-folder")
    assert.equal((await offered()).length, 4, "a folder brings the questions about a project")
    await click(".setup-start")
    await shown("There is no folder ~/no-such-folder", ".setup-agent")
    await fill(".setup-agent input:not([type])", "~/projects/app")
    await click(".setup-start")
    await page.waitForFunction(() => location.pathname.startsWith("/agent/"))
    const agent = await s.until(async () => {
      const { terminals } = await s.api<{
        terminals: Array<{ address: string; cwd: string; labels: Record<string, string> }>
      }>("fleet")
      return terminals.find((one) => one.labels["throne.kind"] === "agent")
    }, "the first agent")
    const screen = () => Bun.$`hc read ${agent.address}`.env(s.env).text()
    await s.until(async () => (await screen()).includes("Read: Hello, World"), "the model's answer")
    await says(agent.address, servers(false, true))
    assert.match(await screen(), /skipped its setup: 1/)
    assert.equal(agent.labels["throne.model"], "throne-local/example-preview")
    // No browser is its own, so its colours follow the one that is looked at, light or dark.
    const scheme = async () => {
      const { terminals } = await s.api<{
        terminals: Array<{ address: string; labels: Record<string, string> }>
      }>("fleet")
      return terminals.find((one) => one.address === agent.address)?.labels["throne.scheme"]
    }
    for (const value of ["light", "dark", "light"]) {
      await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value }])
      await s.until(async () => (await scheme()) === value, `the agent in ${value}`)
    }
    await page.emulateMediaFeatures([])
    assert.equal(api.asked.at(-1)!.key, key)

    // Set up, the app opens on Now; Settings leads back, where each thing is changed or removed.
    await page.goto(`${base}/now`)
    await has("#app button")
    await Bun.sleep(1000)
    assert.equal(new URL(page.url()).pathname, "/now")
    await page.goto(`${base}/settings/agents/setup`)
    await click('a[href="/setup"]')
    await has(".setup-done")
    await has(".setup-manage")
    assert.equal(
      await page.$eval(".setup-manage", (one) => getComputedStyle(one).cursor),
      "pointer",
      "what can be pressed shows the hand",
    )
    await click(".setup-manage")
    await button('[data-provider="local"]', "Change")
    api.rekey(secondKey)
    await fill(`${form} input[type="password"]`, secondKey)
    await button(form, "onnect")
    await button(form, "Yes, connect to it")
    await fill(`${pick} input`, "example-small")
    await button(pick, "Use this model")
    await shown("using example-small", way("provider"))
    assert.equal((await setup()).default, "omp:throne-local/example-small")
    await button('[data-provider="local"]', "Remove")
    await button('[data-provider="local"]', "Remove")
    await page.waitForFunction(() => document.querySelector('[data-provider="local"]') === null)
    const after = await setup()
    assert.equal(after.providers.length, 0)
    assert.equal(after.default, "claude:", "back on what still works")
    assert.ok(
      !(await readFile(join(s.home, ".omp/agent/models.yml"), "utf8")).includes("throne-local"),
    )
    const secrets = await s.api<{ secrets: Array<{ name: string }> }>("secrets")
    assert.deepEqual(secrets.secrets, [])
    await click(way("claude", ".setup-sign-out"))
    await button(way("claude", ".setup-confirm"), "Sign out")
    await has(way("claude", ".setup-sign"))
    assert.match((await setup()).default!, /^omp:openai-codex\//)

    // No key was ever written down, in a log or a file of any of these programs. (.bun: this file, compiled.)
    const written =
      await Bun.$`grep -rlaF -e ${key} -e ${secondKey} -e secret-of-the-login ${s.home} --exclude-dir=chrome --exclude-dir=.stand-in --exclude-dir=.bun`
        .nothrow()
        .text()
    assert.equal(written, "")
  } finally {
    tap?.kill()
    api.stop()
  }
}
