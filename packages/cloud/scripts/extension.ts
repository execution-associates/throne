// Makes the extension for a person's own Chrome (extension/): a folder that Chrome loads, or that is
// packed for its store.
//   bun packages/cloud/scripts/extension.ts <folder> <the site's origin> [another]
// Only pages of these origins may speak to it. Its id is what the site gives the Worker as EXTENSION.
import { createHash } from "node:crypto"
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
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
 * `played`: an address that a test has its sites at, which counts as one of the net's. They are let in
 * from the start then, as nobody is there to answer Chrome.
 */
export async function extension(
  out: string,
  origins: ReadonlyArray<string>,
  played = "",
): Promise<void> {
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  const built = await Bun.build({
    entrypoints: ["background.ts", "allow.ts", "popup.ts"].map((name) => join(from, name)),
    outdir: out,
    target: "browser",
    format: "esm",
    define: { PLAYED: JSON.stringify(played) },
  })
  if (!built.success) throw new AggregateError(built.logs, "the extension does not build")
  for (const name of ["allow.html", "popup.html", "look.css"])
    cpSync(join(from, name), join(out, name))
  for (const size of [16, 32, 192])
    cpSync(join(from, `../../ui/public/favicon-${size}.png`), join(out, `icon-${size}.png`))
  // What stands in a page's fields as it is first seen is the site's, unless somebody has been at it.
  writeFileSync(
    join(out, "hands.js"),
    `{ const first = !globalThis.__throneHands; const hands = (${hands.toString()})(); if (first && !navigator.userActivation.hasBeenActive) hands.know() }\n`,
  )
  const icons = { 16: "icon-16.png", 32: "icon-32.png", 192: "icon-192.png" }
  writeFileSync(
    join(out, "manifest.json"),
    JSON.stringify(
      {
        ...manifest,
        ...(played === ""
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
  const [out, ...origins] = process.argv.slice(2)
  if (!out || origins.length === 0)
    throw new Error("usage: extension.ts <folder> <origin> [origin]")
  await extension(out, origins)
  console.log(`${out}: ${extensionId}`)
}
