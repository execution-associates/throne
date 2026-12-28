// The programs an agent runs on, as their vendors give them out: each one's own installer,
// downloaded and run as it is, by the user agents run as, and its own sign-in, in a terminal.
// Throne never reads, copies or passes on a login: it asks the program whether it has one.
//
// Where each line comes from (read on 27 December 2026):
//   Claude Code   https://code.claude.com/docs/en/setup (native install) and …/authentication
//                 (`claude auth login`; its own page for signing in from another computer).
//   Codex CLI     https://learn.chatgpt.com/docs/codex/cli (standalone installer) and …/docs/auth
//                 (`codex login --device-auth`, for a machine with no browser).
//   Oh My Pi      https://github.com/can1357/oh-my-pi (README, Install; docs/providers.md:
//                 `omp login`, here with its `openai-codex-device` provider).

export type ToolId = "claude" | "codex" | "omp"
export const toolIds: ReadonlyArray<ToolId> = ["claude", "codex", "omp"]

export interface Tool {
  readonly id: ToolId
  readonly label: string
  readonly by: string
  /** The vendor's installer, as the person is told before it runs. */
  readonly installer: string
  readonly shell: "bash" | "sh"
  /** What it is told in its environment: only what its own help names. */
  readonly env: Readonly<Record<string, string>>
  readonly signIn: ReadonlyArray<string>
  readonly signOut: ReadonlyArray<string>
  /** Whose sign-in it is, for the screens. */
  readonly signInAt: "Anthropic" | "OpenAI"
  /** The hosts a sign-in address it prints may have. */
  readonly signInHosts: ReadonlyArray<string>
}

export const tools: Readonly<Record<ToolId, Tool>> = {
  claude: {
    id: "claude",
    label: "Claude Code",
    by: "Anthropic",
    installer: "https://claude.ai/install.sh",
    shell: "bash",
    env: {},
    // No method is chosen for them: the program asks, or its page does.
    signIn: ["claude", "auth", "login"],
    signOut: ["claude", "auth", "logout"],
    signInAt: "Anthropic",
    signInHosts: ["claude.ai", "claude.com", "platform.claude.com", "console.anthropic.com"],
  },
  codex: {
    id: "codex",
    label: "Codex CLI",
    by: "OpenAI",
    installer: "https://chatgpt.com/codex/install.sh",
    shell: "sh",
    env: { CODEX_NON_INTERACTIVE: "1" },
    signIn: ["codex", "login", "--device-auth"],
    signOut: ["codex", "logout"],
    signInAt: "OpenAI",
    signInHosts: ["auth.openai.com", "chatgpt.com"],
  },
  omp: {
    id: "omp",
    label: "Oh My Pi",
    by: "its makers",
    installer: "https://omp.sh/install",
    shell: "sh",
    env: {},
    // Its own sign-in to a ChatGPT plan. It does not take over Codex CLI's, and neither does
    // throne give it that: a login refreshed in two places stops working in one.
    signIn: ["omp", "login", "openai-codex-device"],
    signOut: ["omp", "auth-broker", "logout", "openai-codex"],
    signInAt: "OpenAI",
    signInHosts: ["auth.openai.com", "chatgpt.com"],
  },
}

/**
 * Downloads the installer whole, then runs it, so a download cut short runs nothing. After it,
 * the program has to be found the way agents are started, from a login shell; where that shell
 * does not look in ~/.local/bin, the line the installers themselves ask for is added.
 */
export const installLine = (tool: Tool): string =>
  [
    "set -e",
    "at=$(mktemp -d); trap 'rm -rf \"$at\"' EXIT",
    `echo "Getting ${tool.installer}"`,
    `curl -fsSL --retry 4 --retry-all-errors --connect-timeout 20 -o "$at/install" ${tool.installer}`,
    `${Object.entries(tool.env)
      .map(([name, value]) => `${name}=${value} `)
      .join("")}${tool.shell} "$at/install" </dev/null`,
    `if ! bash -lic 'type -P ${tool.id}' >/dev/null 2>&1 && [ -x "$HOME/.local/bin/${tool.id}" ]; then`,
    `  printf '\\nexport PATH="$HOME/.local/bin:$PATH"\\n' >> "$HOME/.bashrc"`,
    "fi",
    `bash -lic 'type -P ${tool.id}' >/dev/null 2>&1 || { echo "${tool.label} was installed, but a login shell of this user does not find it."; exit 1; }`,
    `echo "${tool.label} is installed."`,
  ].join("\n")

/** One program's answer to whether it is here and signed in: a marker first, past what a shell's own files print. */
export const mark = "@@throne-setup@@"
export const askLine = (tool: ToolId): string =>
  `p=$(type -P ${tool}) || exit 3; echo; echo "${mark}"; ${tool} --version </dev/null 2>/dev/null | head -n 1; echo "${mark}"; ` +
  {
    claude: "claude auth status --json </dev/null 2>/dev/null",
    codex: "codex login status </dev/null 2>&1",
    omp: "omp models --json </dev/null 2>/dev/null",
  }[tool]

export interface Found {
  readonly installed: boolean
  readonly version: string | null
  readonly signedIn: boolean
  /** Only when the program itself says it. */
  readonly email: string | null
  /** omp's models on its ChatGPT sign-in. */
  readonly models: ReadonlyArray<string>
}
export const absentTool: Found = {
  installed: false,
  version: null,
  signedIn: false,
  email: null,
  models: [],
}

/** What a program said (`askLine`): its version, and a state, never anything of the login. */
export const foundOf = (tool: ToolId, code: number, out: string): Found => {
  const parts = out.split(`${mark}\n`)
  if (parts.length < 3) return absentTool
  const version = /\d+\.\d+[\w.-]*/.exec(parts[1]!)?.[0] ?? null
  const said = parts.slice(2).join("").trim()
  const found = { ...absentTool, installed: true, version }
  if (tool === "codex")
    // An API key's sign-in is not the plan this one is about.
    return { ...found, signedIn: code === 0 && /logged in/i.test(said) && !/api key/i.test(said) }
  let body: Record<string, unknown>
  try {
    body = JSON.parse(said) as Record<string, unknown>
  } catch {
    return found
  }
  if (tool === "claude") {
    const email = body.email
    return {
      ...found,
      signedIn: body.loggedIn === true,
      email: typeof email === "string" && email.includes("@") ? email.slice(0, 200) : null,
    }
  }
  const models = (Array.isArray(body.models) ? body.models : []).flatMap((one: unknown) => {
    const { provider, selector, kind } = (one ?? {}) as Record<string, unknown>
    return provider === "openai-codex" &&
      typeof selector === "string" &&
      (kind ?? "chat") === "chat"
      ? [selector]
      : []
  })
  return { ...found, signedIn: models.length > 0, models }
}

/**
 * A ChatGPT plan's models as the picker lists them, the first being what new agents start on:
 * the newest of the line throne already starts omp on elsewhere (harness.ts), then by age.
 */
export const newestFirst = (models: ReadonlyArray<string>): ReadonlyArray<string> => {
  const usual = (one: string) => (one.endsWith("-sol") ? 0 : 1)
  return models.toSorted(
    (a, b) => usual(a) - usual(b) || b.localeCompare(a, "en", { numeric: true }),
  )
}

export interface SignInScreen {
  readonly url: string | null
  readonly code: string | null
}

/** The address and the one-time code a sign-in prints for the person, once they are on its screen. */
export const signInScreen = (tool: Tool, text: string): SignInScreen => {
  // herdr-core gives a line that wrapped at the terminal's edge as the one line it is.
  const url = (text.match(/https:\/\/\S+/g) ?? []).find(
    (one) => URL.canParse(one) && tool.signInHosts.includes(new URL(one).hostname),
  )
  const code = tool.id === "claude" ? undefined : /\b[A-Z0-9]{4}-[A-Z0-9]{4,5}\b/.exec(text)?.[0]
  return { url: url ?? null, code: code ?? null }
}

/** The end of what a step printed, for the person: nothing that could be a code or a token. */
export const lastWords = (text: string): string =>
  text
    .split("\n")
    .map((line) => line.trimEnd())
    .filter(
      (line) =>
        line.trim() !== "" &&
        !/opening browser|browser didn't open|paste code|one-time code|https?:\/\/\S*(?:oauth|device)/i.test(
          line,
        ),
    )
    .slice(-6)
    .map((line) => line.replace(/\S{32,}/g, "…").replace(/\b[A-Z0-9]{4}-[A-Z0-9]{4,5}\b/g, "…"))
    .join("\n")
    .slice(-900)
