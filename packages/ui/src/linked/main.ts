// The page the desktop app carries for machines behind a site.
import { isDesktop } from "../desktop.ts"
import { app } from "./app.ts"
import { start } from "./page.ts"

if (isDesktop()) void start(app)
