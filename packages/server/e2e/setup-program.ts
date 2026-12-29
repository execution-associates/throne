// Stand-ins for what a vendor's installer leaves behind, by the name they are run as: `claude`,
// `codex` and `omp`, with the parts of each that setting a machine up uses. What they print is
// what the real ones print (Claude Code 2.1.358, Codex CLI 0.180.0, omp 19.8.15), and the login
// each keeps is a file under ~/.stand-in. An agent on Claude Code is the agent journeys' program;
// one on omp asks its provider for real, with the key its own config names a command for.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { givenServers } from "./given-servers.ts"

const [name, ...args] = process.argv.slice(2) as [string, ...string[]]
const home = process.env.HOME!
const kept = join(home, ".stand-in")
mkdirSync(kept, { recursive: true })
const login = join(kept, `${name}-login`)
const line = args.join(" ")
const say = (...lines: string[]) => process.stdout.write(`${lines.join("\n")}\n`)
const has = existsSync(login)

const deviceCode = async (screen: (code: string) => void, code: string) => {
  screen(code)
  // The person at OpenAI's page: the journey says when they are through, and how it went.
  const answer = join(kept, `${name}-answer`)
  while (!existsSync(answer)) await Bun.sleep(50)
  const good = readFileSync(answer, "utf8") === "yes"
  rmSync(answer)
  if (good) writeFileSync(login, "secret-of-the-login")
  return good
}

if (line === "--version")
  say({ claude: "2.1.358 (Claude Code)", codex: "codex-cli 0.180.0", omp: "omp/19.8.15" }[name]!)
else if (name === "claude" && line === "auth status --json") {
  say(
    JSON.stringify(
      {
        loggedIn: has,
        authMethod: has ? "claude.ai" : "none",
        ...(has ? { email: "sam@example.test" } : {}),
      },
      null,
      2,
    ),
  )
  process.exit(has ? 0 : 1)
} else if (name === "claude" && line === "auth login") {
  const url = `https://claude.ai/oauth/authorize?${"z-6FolOXvIuOUvRCvIVThvvcJPTY".repeat(8)}`
  say("Opening browser to sign in…", "If the browser didn't open, visit:")
  say(`\x1b]8;;${url}\x07\x1b[94m${url}\x1b[39m\x1b]8;;\x07`)
  process.stdout.write("Paste code here if prompted > ")
  for await (const typed of console) {
    if (typed.trim() !== "right-code#state") {
      console.error(
        "Login failed: OAuth error: Invalid code. Please make sure the full code was copied",
      )
      process.exit(1)
    }
    writeFileSync(login, "secret-of-the-login")
    say("Login successful.")
    process.exit(0)
  }
} else if (name === "claude" && line === "auth logout") rmSync(login, { force: true })
else if (name === "codex" && line === "login status") {
  console.error(has ? "Logged in using ChatGPT" : "Not logged in")
  process.exit(has ? 0 : 1)
} else if (name === "codex" && line === "login --device-auth") {
  const good = await deviceCode(
    (code) =>
      say(
        "",
        "Welcome to Codex [v\x1b[90m0.180.0\x1b[0m]",
        "",
        "1. Open this link in your browser and sign in to your account",
        "   \x1b[94mhttps://auth.openai.com/codex/device\x1b[0m",
        "",
        "2. Enter this one-time code \x1b[90m(expires in 15 minutes)\x1b[0m",
        `   \x1b[94m${code}\x1b[0m`,
      ),
    "QDC2-Z8HHS",
  )
  if (!good) {
    console.error("Error logging in with device code: device auth timed out after 15 minutes")
    process.exit(1)
  }
  say("Successfully logged in")
} else if (name === "codex" && line === "logout") rmSync(login, { force: true })
else if (name === "omp" && line === "models --json") {
  const models = has
    ? ["gpt-5.6-terra", "gpt-5.6-sol"].map((id) => ({
        provider: "openai-codex",
        kind: "chat",
        id,
        selector: `openai-codex/${id}`,
      }))
    : []
  say(JSON.stringify({ models }))
} else if (name === "omp" && line === "login openai-codex-device") {
  const good = await deviceCode(
    (code) =>
      say(
        "",
        "Open this URL in your browser:",
        "https://auth.openai.com/codex/device",
        `Enter code: ${code}`,
        "",
        `Waiting for browser authorization (code: ${code})…`,
      ),
    "QDCE-0SXXK",
  )
  if (!good) process.exit(1)
  say("Logged in to ChatGPT Plus/Pro (Codex Subscription)")
} else if (name === "omp" && line === "auth-broker logout openai-codex")
  rmSync(login, { force: true })
else if (name === "omp") {
  // An agent: --model <provider>/<model> … -- <prompt>.
  const selector = args[args.indexOf("--model") + 1]!
  const prompt = args[args.indexOf("--") + 1]!
  const at = selector.indexOf("/")
  const config = Bun.YAML.parse(readFileSync(join(home, ".omp/agent/models.yml"), "utf8")) as {
    providers: Record<string, { baseUrl: string; headers: Record<string, string> }>
  }
  const provider = config.providers[selector.slice(0, at)]!
  const told = Object.entries(provider.headers).map(([name, line]) => [
    name,
    Bun.spawnSync(["sh", "-c", line.slice(1)]).stdout.toString(),
  ])
  const answer = await fetch(`${provider.baseUrl}/chat/completions`, {
    method: "POST",
    headers: { ...Object.fromEntries(told), "content-type": "application/json" },
    body: JSON.stringify({
      model: selector.slice(at + 1),
      messages: [{ role: "user", content: prompt }],
    }),
  })
  const said = (await answer.json()) as { choices?: Array<{ message: { content: string } }> }
  writeFileSync("/proc/self/comm", "omp")
  say(`omp answered: ${said.choices?.[0]?.message.content ?? answer.status}`)
  say(`skipped its setup: ${process.env.OMP_SKIP_SETUP}`)
  say(await givenServers(args))
  process.stdout.write("\x1b]7501;state=idle:app=omp\x1b\\")
  process.stdin.resume()
} else if (name === "claude") {
  process.argv.splice(1, 2, "claude")
  await import("./agent-program.ts")
}
