// The page for machines behind a site (src/linked), twice: for the desktop app, into the app's own
// files, and (THRONE_LINKED=open) for an ordinary browser, for a site to serve at /open.
import tailwindcss from "@tailwindcss/vite"
import { renameSync } from "node:fs"
import { resolve } from "node:path"
import { defineConfig } from "vite"
import { xtermGlyphRuns } from "./vite.config.ts"

const open = process.env.THRONE_LINKED === "open"
const page = open ? "open.html" : "linked.html"
/** Where it goes unless `--outDir` says otherwise. */
let outDir = resolve(
  import.meta.dirname,
  open ? "../../.dev/open" : "../../desktop/connect/linked",
)

export default defineConfig({
  root: import.meta.dirname,
  base: open ? "/open/" : "/linked/",
  plugins: [
    tailwindcss(),
    xtermGlyphRuns(),
    {
      name: "throne:linked-page",
      configResolved: ({ root, build }) => void (outDir = resolve(root, build.outDir)),
      closeBundle: (error?: Error) => {
        if (!error) renameSync(resolve(outDir, page), resolve(outDir, "index.html"))
      },
    },
  ],
  build: {
    target: "es2023",
    outDir,
    emptyOutDir: true,
    // The policy above allows no inline script, which this would add.
    modulePreload: { polyfill: false },
    rolldownOptions: { input: page },
  },
})
