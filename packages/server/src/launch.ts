// How throne starts a program in a terminal. herdr-core gives a terminal its
// own environment, a service's: no ~/.bashrc, a short PATH. Claude Code
// started that way cannot find what the person's shell can, such as the
// status line command. So throne starts programs the way a person would, from
// their interactive login shell, which then becomes the program.

const quote = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`

/** Where throne's stand-in recorder is (mic-shim.ts), for Claude Code's /voice. */
const micPath = '"$HOME/.throne/mic/bin:$PATH"'

/** What throne gives a session that belongs to its terminal, not to one conversation in it. */
const claudeKept = new Set(["--plugin-dir", "--settings", "--mcp-config", "--append-system-prompt"])

/**
 * The shell that stays after a Claude Code agent, with a `claude` function: a
 * session started there by hand (`claude -c`, or an alias of it) gets throne's
 * mod, gateway servers and theme again. Its model, session,
 * permission mode, channels (they open a warning to answer) and prompt are the
 * person's to choose. A subcommand (`claude update`) runs as typed. Empty for
 * another program. With `mic` it finds throne's recorder too, whatever the
 * login profile made of PATH.
 *
 * What throne's launch set of Anthropic's own (a profile's endpoint, keys and
 * models) is that function's alone. Left in
 * the shell they would reach every program typed there, and omp reads
 * ANTHROPIC_BASE_URL too: its Claude models would go to throne's gateway,
 * which has none.
 */
function claudeAgain(
  argv: ReadonlyArray<string>,
  env: Readonly<Record<string, string>>,
  mic: boolean,
): string {
  if (argv[0] !== "claude") return ""
  const given: string[] = []
  for (let i = 1; i < argv.length; i++) {
    const word = argv[i]!
    const equals = word.startsWith("--") ? word.indexOf("=") : -1
    const flag = equals < 0 ? word : word.slice(0, equals)
    if (!claudeKept.has(flag)) continue
    const value = equals < 0 ? argv[++i] : word.slice(equals + 1)
    if (value === undefined) break
    // `=`: --mcp-config is variadic, and spaced it would swallow a prompt after it.
    const add = `set -- ${quote(`${flag}=${value}`)} "$@"`
    // Throne deletes an old MCP config, and Claude Code will not start without a file it is given.
    const tests = flag === "--mcp-config" || flag === "--plugin-dir" ? [`-e ${quote(value)}`] : []
    // Asked for only the servers it names, a session gets no others.
    if (flag === "--mcp-config") tests.push('-z "$strict"')
    given.unshift(
      tests.length ? `if ${tests.map((one) => `[ ${one} ]`).join(" && ")}; then ${add}; fi` : add,
    )
  }
  const own = Object.keys(env).filter((name) =>
    /^(ANTHROPIC|CLAUDE_CODE)_[A-Za-z0-9_]+$/.test(name),
  )
  if (given.length === 0 && own.length === 0 && !mic) return ""
  // The session itself does not inherit the function: a `claude` its own
  // commands run is not this terminal's agent.
  const body = [
    "() {",
    ...(mic ? [`local -x PATH=${micPath}`] : []),
    // First, so that a subcommand has them too. One the person set since is theirs.
    ...(own.length
      ? [
          `local name kept; for name in ${own.join(" ")}; do kept=${keptPrefix}$name; if [ -n "\${!kept+x}" ] && [ -z "\${!name+x}" ]; then local -x "$name=\${!kept}"; fi; done`,
        ]
      : []),
    'case "${1--}" in -* | /* | *[[:space:]]*) ;; *) command claude "$@"; return ;; esac',
    'local strict= word; for word in "$@"; do [ "$word" != --strict-mcp-config ] || strict=1; done',
    ...given,
    `env -u ${names.map(quote).join(" -u ")} claude "$@"`,
    "}",
  ].join("\n")
  // In the shell itself, not as arguments of `env`, where `ps` would show the token.
  const keep = own.length
    ? `for name in ${own.join(" ")}; do if [ -n "\${!name+x}" ]; then export "${keptPrefix}$name=\${!name}"; unset "$name"; fi; done; `
    : ""
  return `${keep}exec env ${names.map((name) => quote(`${name}=${body}`)).join(" ")} bash -li`
}

/** What the shell that stays holds a profile's variables under, for its `claude` function. */
const keptPrefix = "THRONE_CLAUDE_"

/**
 * The names bash takes an exported function from its environment under: its
 * own, and the one macOS's does. The shell that stays can be either there.
 */
const names = ["BASH_FUNC_claude%%", "__BASH_FUNC<claude>()"]

/** Gives a shell a `claude` that finds throne's recorder, and nothing else of its own. */
const withMic = `env ${names
  .map((name) =>
    quote(
      `${name}=() {\nlocal -x PATH=${micPath}\nenv -u ${names.map(quote).join(" -u ")} claude "$@"\n}`,
    ),
  )
  .join(" ")} `

/**
 * The argv that runs `argv` from an interactive login shell. With `stay`, the
 * terminal outlives the program: when it exits, the shell takes its place in
 * the same folder, so an agent closed with ctrl+c leaves a prompt where
 * `claude -c` brings it back, with what throne gave it (`claudeAgain`).
 */
export function fromLoginShell(
  argv: ReadonlyArray<string>,
  options: {
    readonly stay?: boolean
    /** What the launch adds to the terminal's environment. */
    readonly env?: Readonly<Record<string, string>> | undefined
  } = {},
): ReadonlyArray<string> {
  if (process.env.THRONE_LAUNCH_SHELL === "0" || argv.length === 0) return argv
  // Only what throne runs, and a `claude` typed after it, get the recorder: the
  // shell itself starts as it always does, its PATH the person's own.
  const mic = Boolean(options.env?.THRONE_MIC_URL)
  const shell = mic ? withMic : ""
  const program = mic && argv[0] !== "bash" ? `PATH=${micPath}; ` : ""
  // `"$@"` hands over the arguments untouched, so nothing is re-quoted.
  // A shell that stays for an omp agent reads throne's rcfile, which runs the
  // person's own bashrc and then puts throne's omp shim first on PATH (the
  // login profile resets PATH), so an `omp` restarted there (or behind the
  // person's own omp function, which runs `command omp`) keeps the palette
  // pinned for the terminal's screen.
  return options.stay
    ? [
        "bash",
        "-lic",
        `${program}"$@"; ${
          claudeAgain(argv, options.env ?? {}, mic) ||
          `if [ -n "$THRONE_OMP_CONFIG" ] && [ -f "$HOME/.throne/omp/bashrc" ]; then exec ${shell}bash --rcfile "$HOME/.throne/omp/bashrc" -i; fi; exec ${shell}bash -li`
        }`,
        "throne",
        ...argv,
      ]
    : ["bash", "-lic", `${program}exec ${argv[0] === "bash" ? shell : ""}"$@"`, "throne", ...argv]
}

/**
 * The environment every program throne starts gets, under the caller's own
 * (which wins). herdr-core tells a program it runs in Ghostty
 * (`TERM_PROGRAM=ghostty`), so omp draws its pictures with kitty's Unicode
 * placeholders, which throne's terminal (xterm.js and its image addon) cannot
 * show: each cell is a box with marks on it. Without them omp places its
 * pictures directly, as it does under herdr, and the addon draws those.
 */
export function programEnv(
  env: Readonly<Record<string, string>> | undefined,
): Record<string, string> {
  return { PI_NO_KITTY_PLACEHOLDERS: "1", ...env }
}
