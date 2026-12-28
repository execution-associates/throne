// The page the desktop app carries for machines behind a site (src/linked): built into the
// app's own files, from which it is the only place it is ever served.
import tailwindcss from "@tailwindcss/vite"
import { renameSync } from "node:fs"
import { resolve } from "node:path"
import { defineConfig } from "vite"
import { xtermGlyphRuns } from "./vite.config.ts"

const outDir = resolve(import.meta.dirname, "../../desktop/connect/linked")

export default defineConfig({
  root: import.meta.dirname,
  base: "/linked/",
  plugins: [
    tailwindcss(),
    xtermGlyphRuns(),
    {
      name: "throne:linked-page",
      closeBundle: (error?: Error) => {
        if (!error) renameSync(resolve(outDir, "linked.html"), resolve(outDir, "index.html"))
      },
    },
  ],
  build: {
    target: "es2023",
    outDir,
    emptyOutDir: true,
    // The policy above allows no inline script, which this would add.
    modulePreload: { polyfill: false },
    rolldownOptions: { input: "linked.html" },
  },
})
