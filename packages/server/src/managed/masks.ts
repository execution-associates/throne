// What an open answer holds that may be a credential. A header, a variable, an argument or part of
// an address is kept as it was typed, and somebody may have typed a token into it: over the link
// its name is shown and its value is not. Whoever is at the machine sees it as before.
export const mask = "••••"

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
])

/** Parts of an address that say which API it is, and nobody's token. */
const plainParts = new Set([
  ...["api", "v1", "v1beta", "v2", "v3", "v4", "openai", "anthropic", "coding", "paas"],
  ...["compatible-mode", "inference", "gateway", "chat", "completions", "dav", "cal", "default"],
])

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

/** `--name=value` and what stands alone, which may be the value of the one before. */
const maskArgument = (value: unknown) =>
  typeof value === "string" && value.startsWith("-") ? value.replace(/=.*$/s, `=${mask}`) : mask

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

export const maskValues = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(maskValues)
  if (!isRecord(value)) return value
  return Object.fromEntries(
    Object.entries(value).map(([name, one]) => {
      if ((name === "env" || name === "headers") && isRecord(one))
        return [name, Object.fromEntries(Object.keys(one).map((key) => [key, mask]))]
      if (name === "args" && Array.isArray(one)) return [name, one.map(maskArgument)]
      if ((name === "baseUrl" || name === "url") && typeof one === "string")
        return [name, maskAddress(one)]
      return [name, maskValues(one)]
    }),
  )
}

/** The answer as the link gives it. One that cannot be read is not given at all. */
export const masked = async (action: string | undefined, answer: Response): Promise<Response> => {
  if (action === undefined || !maskedActions.has(action) || !answer.ok) return answer
  const headers = new Headers(answer.headers)
  headers.delete("content-length")
  // Its tag is of what it was before.
  headers.delete("etag")
  return Response.json(maskValues(await answer.json()), { status: answer.status, headers })
}
