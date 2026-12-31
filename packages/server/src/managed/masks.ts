// What an open answer holds that may be a credential. A header, a variable, an argument or part of
// an address is kept as it was typed, and somebody may have typed a token into it: over the link
// its name is shown and its value is not. Whoever is at the machine sees it as before.
export const mask = "••••"

/** Whether a value somebody sends is one the link gave them: never what they mean to set. */
export const isMasked = (value: unknown): boolean =>
  value !== undefined && JSON.stringify(value).includes(mask)
export const maskRefusal = `${mask} stands for a value that is only shown at the machine. Type the value, or leave it out.`

/**
 * The actions whose answers hold such values. The journey fills each place with a marked one and
 * reads every open address for it (e2e/link.ts), so an answer that is not here and should be fails.
 */
export const maskedActions: ReadonlySet<string> = new Set([
  "list_providers",
  "list_profiles",
  "get_naming",
  "get_decision_models",
  "get_calendar",
  "list_bots",
  "get_bot",
  "start_bot",
  "stop_bot",
  "restart_bot",
  "hold_bot",
  "release_bot",
  "list_jobs",
  "get_job",
  "list_job_revisions",
  "get_pipeline",
  "hold_pipeline",
  "release_pipeline",
  "watch_pipeline",
  "list_bot_jobs",
  "get_agent_defaults",
  "set_agent_defaults",
])

/** The runs' own answers, whose `input` is a run's. */
const runActions: ReadonlySet<string> = new Set([
  "get_run",
  "list_runs",
  "run_job",
  "cancel_run",
  "retry_run",
])

/** Parts of an address that say which API it is, and nobody's token. */
const plainParts = new Set(
  "api v1 v1beta v2 v3 v4 openai anthropic coding paas compatible-mode inference gateway chat completions dav cal default".split(
    " ",
  ),
)

const maskAddress = (value: string): string => {
  if (value === "") return value
  const url = URL.parse(value)
  // A name of throne's own, such as its gateway's.
  if (!url) return /^[a-z]{1,20}$/.test(value) ? value : mask
  const path = url.pathname
    .split("/")
    .map((part) => (part === "" || plainParts.has(part) ? part : mask))
    .join("/")
  return `${url.protocol}//${url.host}${path === "/" ? "" : path}${url.search ? `?${mask}` : ""}`
}

/**
 * `--name` or one letter is shown. Anything on it is its value, however it is attached
 * (`--name=value`, `--name:value`, `-Hvalue`), and what stands alone may be the one before's.
 */
const maskArgument = (value: unknown) => {
  const [whole, name, equals] =
    (typeof value === "string" && /^(--[A-Za-z][\w-]*|-[A-Za-z])(=?)/.exec(value)) || []
  if (name === undefined) return mask
  return whole === value && equals === "" ? value : `${name}${equals}${mask}`
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** What was handed in as it is: its shape and names stay. */
const maskLeaves = (value: unknown): unknown =>
  value === null || value === undefined
    ? value
    : Array.isArray(value)
      ? value.map(maskLeaves)
      : isRecord(value)
        ? Object.fromEntries(Object.entries(value).map(([name, one]) => [name, maskLeaves(one)]))
        : mask

/** A session's label with the flags it was launched with (parked.ts). */
const argsLabel = "throne.args"

export const withoutLaunchFlags = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(withoutLaunchFlags)
  if (!isRecord(value)) return value
  return Object.fromEntries(
    Object.entries(value)
      .filter(([name]) => name !== argsLabel)
      .map(([name, one]) => [name, withoutLaunchFlags(one)]),
  )
}

export const maskValues = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(maskValues)
  if (!isRecord(value)) return value
  return Object.fromEntries(
    Object.entries(value).flatMap(([name, one]) => {
      // One line of flags, which the app's form would send back as it got it: not given at all.
      if (name === "extraArgs") return []
      if ((name === "env" || name === "headers") && isRecord(one)) return [[name, maskLeaves(one)]]
      if (name === "settings" && isRecord(one) && "input" in one)
        return [[name, { ...(maskValues(one) as object), input: maskLeaves(one.input) }]]
      if (name === "args" && Array.isArray(one)) return [[name, one.map(maskArgument)]]
      if (name === "command" && typeof one === "string") return [[name, one === "" ? "" : mask]]
      if ((name === "baseUrl" || name === "url") && typeof one === "string")
        return [[name, maskAddress(one)]]
      return [[name, maskValues(one)]]
    }),
  )
}

export const maskFor = (action: string | undefined, value: unknown): unknown => {
  const plain = withoutLaunchFlags(value)
  if (action === undefined) return plain
  if (maskedActions.has(action)) return maskValues(plain)
  if (runActions.has(action) && isRecord(plain) && "input" in plain)
    return { ...plain, input: maskLeaves(plain.input) }
  return plain
}

/** The answer as the link gives it. One that should be masked and cannot be read is not given. */
export const masked = async (action: string | undefined, answer: Response): Promise<Response> => {
  const always = action !== undefined && (maskedActions.has(action) || runActions.has(action))
  if (action === undefined || !answer.ok) return answer
  if (!always && !answer.headers.get("content-type")?.startsWith("application/json")) return answer
  const text = await answer.text()
  const headers = new Headers(answer.headers)
  if (!always && !text.includes(argsLabel))
    return new Response(text, { status: answer.status, headers })
  headers.delete("content-length")
  // Its tag is of what it was before.
  headers.delete("etag")
  return Response.json(maskFor(action, JSON.parse(text)), { status: answer.status, headers })
}

/** A live stream's text as the link gives it: whole events, each without what no answer has. */
export const maskedEvents = () => {
  let rest = ""
  return (text: string): string => {
    const whole = (rest + text).lastIndexOf("\n\n")
    const all = rest + text
    if (whole === -1) {
      rest = all
      return ""
    }
    rest = all.slice(whole + 2)
    return all
      .slice(0, whole + 2)
      .split("\n")
      .map((line) =>
        line.startsWith("data: ") && line.includes(argsLabel)
          ? `data: ${JSON.stringify(withoutLaunchFlags(JSON.parse(line.slice("data: ".length))))}`
          : line,
      )
      .join("\n")
  }
}
