/** deploy.env's text with one setting's line changed. bash reads the file, so the value is quoted for it. */
const set = (text: string, name: string, value: string): string => {
  const line = new RegExp(`^${name}=.*$`, "m")
  if (!line.test(text)) throw new Error(`deploy.env has no ${name}`)
  // A function, so a `$` in the value stays one.
  return text.replace(line, () => `${name}='${value.replaceAll("'", `'\\''`)}'`)
}

/** deploy.env with a Postgres of theirs. */
export const withDatabaseUrl = (text: string, url: string): string =>
  set(text, "THRONE_ENV_THRONE_DATABASE_URL", url)

/**
 * The deploy.env a new install starts with: deploy.env.example, with a Postgres
 * of theirs when they gave one, and herdr-core to install when the machine has none.
 */
export const firstDeployEnv = (
  example: string,
  options: { readonly url: string | undefined; readonly herdrCore: boolean },
): string => {
  const text = options.url === undefined ? example : withDatabaseUrl(example, options.url)
  return options.herdrCore ? set(text, "THRONE_HERDR_CORE", "install") : text
}
