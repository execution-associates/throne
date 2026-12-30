// Makes the extension for a person's own Chrome (extension/): a folder that Chrome loads, or that is
// packed for its store.
//   bun packages/cloud/scripts/extension.ts <folder> <the site's origin> [another] [--never <host>] [--store]
// Only pages of these origins may speak to it. --never names a host that no agent gets to beside those:
// where one signs in, where pages' frames are, where pages are shared. --store leaves out the key, which
// Chrome's store doesn't take. Its id is what the site gives the Worker as EXTENSION.
import { createHash } from "node:crypto"
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { hands } from "../src/browser/hands.ts"

const from = join(import.meta.dir, "../extension")
const manifest = JSON.parse(readFileSync(join(from, "manifest.json"), "utf8")) as { key: string }
/** Chrome's own rule: the first half of the key's SHA-256, its digits as a to p. */
export const extensionId = createHash("sha256")
  .update(Buffer.from(manifest.key, "base64"))
  .digest("hex")
  .slice(0, 32)
  .replaceAll(/./g, (digit) => String.fromCharCode(97 + Number.parseInt(digit, 16)))

/**
 * `played`: an address that a test has its sites at, which counts as one of the net's. `allowed`: they
 * are let in from the start, where nobody is there to answer Chrome.
 */
export async function extension(
  out: string,
  origins: ReadonlyArray<string>,
  {
    never = [],
    store = false,
    played = "",
    allowed = played !== "",
  }: {
    readonly never?: ReadonlyArray<string>
    readonly store?: boolean
    readonly played?: string
    readonly allowed?: boolean
  } = {},
): Promise<void> {
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  const built = await Bun.build({
    entrypoints: ["background.ts", "allow.ts", "popup.ts"].map((name) => join(from, name)),
    outdir: out,
    target: "browser",
    format: "esm",
    define: { PLAYED: JSON.stringify(played), NEVER: JSON.stringify(never) },
  })
  if (!built.success) throw new AggregateError(built.logs, "the extension does not build")
  for (const name of ["allow.html", "popup.html", "look.css"])
    cpSync(join(from, name), join(out, name))
  for (const size of [16, 32, 192])
    cpSync(join(from, `../../ui/public/favicon-${size}.png`), join(out, `icon-${size}.png`))
  // What stands in a page's fields as it is first seen is the site's, unless somebody has been at it.
  // A page that is open as this is updated has the hands of the version before.
  const body = hands.toString()
  const version = createHash("sha256").update(body).digest("hex").slice(0, 12)
  writeFileSync(
    join(out, "hands.js"),
    `{ if (globalThis.__throneOf !== "${version}") delete globalThis.__throneHands; const first = !globalThis.__throneHands; const hands = (${body})(); globalThis.__throneOf = "${version}"; if (first && !navigator.userActivation.hasBeenActive) hands.know() }\n`,
  )
  const { key: _, ...keyless } = manifest
  const icons = { 16: "icon-16.png", 32: "icon-32.png", 192: "icon-192.png" }
  writeFileSync(
    join(out, "manifest.json"),
    JSON.stringify(
      {
        ...(store ? keyless : manifest),
        ...(!allowed
          ? {}
          : { host_permissions: ["http://*.example.org/*", "https://*.example.org/*"] }),
        icons,
        externally_connectable: { matches: origins.map((one) => `${new URL(one).origin}/*`) },
      },
      null,
      2,
    ),
  )
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { never: { type: "string", multiple: true }, store: { type: "boolean" } },
  })
  const [out, ...origins] = positionals
  if (!out || origins.length === 0)
    throw new Error("usage: extension.ts <folder> <origin> [origin] [--never <host>] [--store]")
  const never = (values.never ?? []).map((one) => {
    const url = URL.parse(/^https?:/.test(one) ? one : `https://${one}`)
    if (!url) throw new Error(`${one} is no host`)
    return url.hostname
  })
  await extension(out, origins, { never, store: values.store === true })
  if (never.length === 0)
    console.warn("No --never: a host where one signs in, if that is another, is open to agents.")
  console.log(`${out}: ${extensionId}`)
}
