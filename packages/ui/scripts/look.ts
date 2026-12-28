// `bun run look`: throne's default look for pages that are not the app. It writes
// src/spindrift/look.css (checked by look.test.ts), and .dev/look for the site to take
// (`bun run look:sync <this checkout>` there): that sheet, the field's painter as it is here, four
// small stills of the field for before a script runs, the faces and the icons. Runs in the sandbox,
// whose headless Chrome draws the stills with the shader itself.
import { mkdir, rm } from "node:fs/promises"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import puppeteer from "puppeteer-core"
import { defaultThemes, lookSheet } from "../src/domain/dress.ts"
import { fieldColours } from "../src/domain/themes.ts"

const ui = resolve(import.meta.dirname, "..")
const out = resolve(ui, "../../.dev/look")
await rm(out, { recursive: true, force: true })
await mkdir(out, { recursive: true })
await Bun.write(join(ui, "src/spindrift/look.css"), lookSheet())

for (const [from, to] of [
  ["src/spindrift/look.css", "look.css"],
  ...["glsl.ts", "stage.ts", "theme.ts", "paint.ts"].map((one) => [`src/spindrift/${one}`, one]),
  ...[
    "HostGrotesk.woff2",
    "HostGrotesk-LICENSE.txt",
    "MartianMono.woff2",
    "MartianMono-LICENSE.txt",
  ].map((one) => [`public/fonts/${one}`, `fonts/${one}`]),
  ...["favicon-32.png", "favicon-192.png", "apple-touch-icon.png"].map((one) => [
    `public/${one}`,
    `icons/${one}`,
  ]),
] as Array<[string, string]>)
  await Bun.write(join(out, to), Bun.file(join(ui, from)))

// The buttons' own rules, for a page that names itself with data-look instead of wearing .app.
const sheet = await Bun.file(join(ui, "src/spindrift/spindrift.css")).text()
const between = (from: string, to: string) => {
  const [start, end] = [sheet.indexOf(from), sheet.indexOf(to, sheet.indexOf(from))]
  if (start < 0 || end < 0) throw new Error(`spindrift.css has no ${from} … ${to}`)
  return sheet.slice(start, end).trim()
}
await Bun.write(
  join(out, "controls.css"),
  `/* Throne's buttons, from its spindrift.css by \`bun run look\`; never edited. */
${between("@property --reach", "\n.app {")}
:root[data-look="throne"] {
${between("@layer components {\n  .control-fill", "/* Flat inside Claude")}
@media (prefers-reduced-motion: no-preference) {
${between("  .control-fill {\n    transition:", "  .seg[data-pill")}
}
}
`,
)

// For what is written into a page before its stylesheet: its ground, and the browser's own bar.
await Bun.write(
  join(out, "ground.ts"),
  `// Throne's page colour in each scheme, by \`bun run look\`; never edited.\nexport const ground = ${JSON.stringify(
    { light: defaultThemes.light.ui.panelBg, dark: defaultThemes.dark.ui.panelBg },
  )} as const\n`,
)

const built = await Bun.build({
  entrypoints: [join(import.meta.dirname, "look-still.ts")],
  format: "iife",
  target: "browser",
})
const script = await built.outputs[0]!.text()
const [executablePath] = [
  ...new Bun.Glob("chrome-headless-shell/*/*/chrome-headless-shell").scanSync({
    cwd: join(homedir(), "browsers"),
    absolute: true,
  }),
]
const browser = await puppeteer.launch({
  executablePath: executablePath!,
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
})
try {
  const page = await browser.newPage()
  await page.setContent("<!doctype html><title>stills</title>")
  await page.addScriptTag({ content: script })
  for (const [scheme, theme] of Object.entries(defaultThemes))
    for (const [shape, width, height] of [
      ["wide", 640, 400],
      ["tall", 300, 640],
    ] as const) {
      const url = await page.evaluate(
        (colours, w, h) =>
          (globalThis as unknown as { still: (...a: unknown[]) => string }).still(colours, w, h),
        fieldColours(theme),
        width,
        height,
      )
      await Bun.write(
        join(out, `field-${scheme}-${shape}.webp`),
        Buffer.from(url.slice(url.indexOf(",") + 1), "base64"),
      )
    }
} finally {
  await browser.close()
}
console.log(`throne's look is in ${out}`)
