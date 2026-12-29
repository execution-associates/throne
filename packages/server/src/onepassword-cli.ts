// 1Password through its CLI, `op`, on the machine throne runs on.
import type { OnePasswordItem } from "./onepassword.ts"
import { readOnePassword, SecretError } from "./secrets.ts"

const read = async (argv: ReadonlyArray<string>): Promise<string | undefined> => {
  const child = Bun.spawn([...argv], { stdin: "ignore", stdout: "pipe", stderr: "ignore" })
  const [text, code] = await Promise.all([new Response(child.stdout).text(), child.exited])
  return code === 0 ? text : undefined
}

/**
 * A whole 1Password item in one read: throne asks for an item's fields
 * together, so a hundred references to one item spend one read of the
 * account's shared quota, not a hundred.
 */
async function readOnePasswordItem(vault: string, item: string): Promise<OnePasswordItem> {
  // `--` and `--vault=`: a name that starts with "-" is a name, never a flag.
  const text = await read(["op", "item", "get", `--vault=${vault}`, "--format=json", "--", item])
  if (text === undefined) throw new SecretError(`1Password could not read op://${vault}/${item}`)
  let parsed: OnePasswordItem
  try {
    parsed = JSON.parse(text) as OnePasswordItem
  } catch {
    throw new SecretError(`1Password answered op://${vault}/${item} with something not JSON`)
  }
  if (!Array.isArray(parsed?.fields) || typeof parsed.id !== "string" || !parsed.vault?.id) {
    throw new SecretError(`1Password answered op://${vault}/${item} without its fields`)
  }
  return parsed
}

/** Has 1Password read by its CLI: each program of throne's that resolves a reference says so as it starts. */
export const useOnePasswordCli = (): void =>
  readOnePassword({
    reference: (reference) => read(["op", "read", "--no-newline", reference]),
    item: readOnePasswordItem,
  })
