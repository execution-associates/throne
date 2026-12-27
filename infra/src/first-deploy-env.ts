/**
 * The deploy.env a new install starts with: deploy.env.example, with a Postgres
 * of theirs when they gave one, and herdr-core to install when the machine has none.
 */
export const firstDeployEnv = (
  example: string,
  options: { readonly url: string | undefined; readonly herdrCore: boolean },
): string => {
  const set = (text: string, name: string, value: string): string => {
    const line = new RegExp(`^${name}=.*$`, "m")
    if (!line.test(text)) throw new Error(`deploy.env.example has no ${name}`)
    // bash reads the file. A function, so a `$` in the value stays one.
    return text.replace(line, () => `${name}='${value.replaceAll("'", `'\\''`)}'`)
  }
  let text = example
  if (options.url !== undefined) text = set(text, "THRONE_ENV_THRONE_DATABASE_URL", options.url)
  if (options.herdrCore) text = set(text, "THRONE_HERDR_CORE", "install")
  return text
}
