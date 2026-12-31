// Makes the extension for a person's own Chrome (extension/): a folder that Chrome loads, or that is
// packed for its store.
//   bun packages/cloud/scripts/extension.ts <folder> <the site's origin> [another]
//     --never sign-in=<host> --never frames=<host> --never shares=<host> [--never <host>] [--store]
// or --never none, where the site has no such host.
// Only pages of these origins may speak to it. --never names the hosts that no agent gets to beside
// those, whatever the person allows (`needed`), and any other. --store leaves out the key, which Chrome's
// store doesn't take. made-for.json in the folder says what it was made for. Its id is what the site
// gives the Worker as EXTENSION.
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

/** The hosts that go with a site and hold what is the person's: without one agents could get there. */
const needed = {
  "sign-in": "where one signs in to it",
  frames: "where the pages that agents make are shown",
  shares: "where pages are shared",
} as const
/**
 * The hosts that --never names; fails where one that is needed is not. `none` by itself: the site has
 * none of them, said on purpose.
 */
export function hostsNamed(given: ReadonlyArray<string>): ReadonlyArray<string> {
  if (given.includes("none")) {
    if (given.length === 1) return []
    throw new Error("--never none stands alone: beside others, say none for each it is true of")
  }
  const named = new Map<string, string>()
  const hosts = given.flatMap((one) => {
    const [, what, said] = /^([a-z-]+)=(.*)$/.exec(one) ?? [undefined, "", one]
    if (what && !(what in needed)) throw new Error(`--never ${one}: there is no ${what}`)
    if (what) named.set(what, said!)
    if (what && said === "none") return []
    const url = URL.parse(/^https?:/.test(said!) ? said! : `https://${said}`)
    // It is compared as it stands: a pattern, or a dot at its end, would match no address.
    if (!url || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(url.hostname))
      throw new Error(`--never ${one}: that is no plain host, such as id.example.com`)
    return url.hostname
  })
  const missing = Object.entries(needed).filter(([what]) => !named.has(what))
  if (missing.length > 0)
    throw new Error(
      [
        "Agents could get to hosts of the site's own. Name each, or say none where it has no such:",
        ...missing.map(([what, where]) => `  --never ${what}=<host>   ${where}`),
      ].join("\n"),
    )
  return hosts
}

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
    entrypoints: ["background.ts", "allow.ts", "popup.ts", "panel.ts"].map((name) =>
      join(from, name),
    ),
    outdir: out,
    target: "browser",
    format: "esm",
    define: { PLAYED: JSON.stringify(played), NEVER: JSON.stringify(never) },
  })
  if (!built.success) throw new AggregateError(built.logs, "the extension does not build")
  for (const name of ["allow.html", "popup.html", "look.css", "panel.html", "panel.css"])
    cpSync(join(from, name), join(out, name))
  for (const name of ["HostGrotesk.woff2", "HostGrotesk-LICENSE.txt"])
    cpSync(join(from, "../../ui/public/fonts", name), join(out, name))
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
  cpSync(join(from, "../../../desktop/src-tauri/icons/128x128.png"), join(out, "icon-128.png"))
  const icons = { 16: "icon-16.png", 32: "icon-32.png", 128: "icon-128.png", 192: "icon-192.png" }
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
  // Whoever has only the folder can tell what it is for.
  const made = { site: origins.map((one) => new URL(one).origin), never, store }
  writeFileSync(join(out, "made-for.json"), `${JSON.stringify(made, null, 2)}\n`)
}

if (import.meta.main)
  await made().catch((error: Error) => {
    console.error(error.message)
    process.exit(1)
  })
async function made(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { never: { type: "string", multiple: true }, store: { type: "boolean" } },
  })
  const [out, ...origins] = positionals
  if (!out || origins.length === 0)
    throw new Error(
      "usage: extension.ts <folder> <origin> [origin] --never <what>=<host> … [--store]",
    )
  const never = hostsNamed(values.never ?? [])
  await extension(out, origins, { never, store: values.store === true })
  console.log(
    `${out}: ${extensionId}\nfor ${origins.join(", ")}, never ${never.join(", ") || "any other"}`,
  )
}
