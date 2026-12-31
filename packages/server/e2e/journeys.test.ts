import { beforeAll, describe, test as bunTest } from "bun:test"
import { resolve } from "node:path"
import { buildThrone, journey } from "./system.ts"
import { run as restart } from "./restart.ts"
import { updateService } from "./update-service.ts"
import { run as claudeView } from "./claude-view.ts"
import { run as docs } from "./docs.ts"
import { run as agent } from "./agent.ts"
import { run as bot } from "./bot.ts"
import { run as library } from "./library.ts"
import { run as pins } from "./pins.ts"
import { run as jobs } from "./jobs.ts"
import { run as people } from "./people.ts"
import { run as link } from "./link.ts"
import { run as cloudMachine } from "./cloud.ts"
import { run as bothWays } from "./both-ways.ts"
import { run as linkBrowser, sharedMachine } from "./link-browser.ts"
import { run as machinesTogether } from "./machines.ts"
import { run as log } from "./log.ts"
import { run as mcpEvents } from "./mcp-events.ts"
import { run as jobLibrary, saves } from "./job-library.ts"
import { calls, controls as pipelineControls, run as pipelines } from "./pipelines.ts"
import { run as setup } from "./setup.ts"
import { run as setupBrowser } from "./setup-browser.ts"
import { run as push } from "./push.ts"
import { run as formerName } from "./former-name.ts"
import { run as gatewaySignIn } from "./gateway-signin.ts"
import { run as tabs } from "./tabs.ts"
import { run as phoneTerminal } from "./phone-terminal.ts"

// THRONE_TEST_SHARD="1/2" runs every second journey, from the first: CI splits them
// over runners (infra/verify/jobs.ts). Dealt in turn, as the longest come first.
const [shard = 0, shards = 0] = (process.env.THRONE_TEST_SHARD || "1/1").split("/").map(Number)
if (![shard, shards].every(Number.isInteger) || shard < 1 || shard > shards)
  throw new Error(`THRONE_TEST_SHARD is not like 1/2: ${process.env.THRONE_TEST_SHARD}`)
let dealt = 0
const test = (name: string, run: () => Promise<void>, timeout: number) =>
  (dealt++ % shards === shard - 1 ? bunTest : bunTest.skip)(name, run, timeout)

// Each has a home, database, herdr-core, ports and Chrome of its own (system.ts).
describe.concurrent("Throne through Chrome and its public listeners", () => {
  beforeAll(async () => {
    // Journeys run side by side while one is being worked on share a build made before.
    if (process.env.THRONE_E2E_BUILT === "1") return
    // Build once, outside the individual journey deadlines. Never serve a
    // developer's existing dist or depend on a running dev server.
    await buildThrone()
    await Bun.$`bunx vite build --bypass-lock --outDir ../../.dev/e2e/ui --emptyOutDir --logLevel error`.cwd(
      resolve(import.meta.dir, "../../ui"),
    )
    await Bun.$`bun run build:open`.cwd(resolve(import.meta.dir, "../../.."))
  }, 180_000)

  test(
    "sharing a machine with a second browser and passkey",
    () => journey("sharing", sharedMachine),
    180_000,
  )
  test(
    "a scheduled release switches, recovers a hung server and permits manual retry",
    () => journey("update-service", updateService),
    90000,
  )
  // The longest first: they run side by side, and one begun late would be waited for alone.
  test(
    "a webhook reaches a bot across a crash, a Claude project and a Duet channel, and an MCP event an agent, each once",
    () => journey("push", push),
    480_000,
  )
  test(
    "a pipeline held, crashed, stuck or stopped loses nothing and sends nothing twice",
    () => journey("pipeline-controls", pipelineControls),
    300_000,
  )
  test(
    "a bot takes its chat as typed lines, remembers the conversation after restart, keeps it when moved to omp, and its jobs fire from Jobs",
    () => journey("bot", bot),
    360_000,
  )
  test(
    "MCP Events resume after a crash and wake an agent and a bot",
    () => journey("events", mcpEvents),
    200_000,
  )
  test(
    "a pipeline moves what its services and scripts find along its own wiring, each once, and its map is that wiring",
    () => journey("pipelines", pipelines),
    300_000,
  )
  test(
    "an agent receives its Inbox answer and resumes the same conversation",
    () => journey("agent", agent, { motion: true, microphone: true }),
    420_000,
  )
  test(
    "settings and a live terminal survive a server restart",
    () => journey("restart", restart),
    180_000,
  )
  test(
    "a job's run shows its log coloured, and a restart neither fails a run nor loses its retry",
    () => journey("jobs", jobs),
    240_000,
  )
  test(
    "a script and a service call scripts and pipelines, across a restart and a crash, and change only with what they fit",
    () => journey("calls", calls),
    180_000,
  )
  test(
    "a save that does not come up is put back whole, and items in flight are let through first",
    () => journey("saves", saves),
    180_000,
  )
  test(
    "throne's page inside Claude answers an ask, chats, types in a terminal and edits a Doc over the connector",
    () => journey("claude-view", claudeView),
    120_000,
  )
  test(
    "a browser opens the machine with its person's passkey, lets a phone in, and apps only refuses both",
    () => journey("link-browser", linkBrowser),
    180_000,
  )
  test(
    "a machine is open at its own address and at a site at once, and nothing done at the one ends the other",
    () => journey("both-ways", bothWays),
    180_000,
  )
  test(
    "two machines share one browser: each ask is answered on its own, and one going away stops nothing",
    () => journey("machines", machinesTogether),
    240_000,
  )
  test(
    "a cloud machine opens by itself beside a person's own, is answered there, and locks",
    () => journey("cloud", cloudMachine),
    200_000,
  )
  test(
    "a second person has an agent, its push and their name on the answer, until they are taken off",
    () => journey("people", people),
    120_000,
  )
  test(
    "an app let in at the shell works over a relay that reads nothing, until the shell takes it away",
    () => journey("link", link),
    120_000,
  )
  test(
    "a new machine is set up from an ordinary browser, over the link",
    () => journey("setup-browser", setupBrowser),
    180_000,
  )
  test(
    "a fresh machine is set up in the app, and its first agent runs on what was connected",
    () => journey("setup", setup),
    180_000,
  )
  test(
    "pinned bots keep their order, and agents move under bots and agents",
    () => journey("pins", pins, { motion: true }),
    150_000,
  )
  test(
    "an install from before throne had its name keeps its state, agents, asks, jobs and pages",
    () => journey("former-name", formerName),
    90_000,
  )
  test(
    "Library search, layout, rename, archive, history and deletion",
    () => journey("library", library, { motion: true }),
    240_000,
  )
  test(
    "what a script no longer waits for is stopped, and what it was told it is told again",
    () => journey("job-library", jobLibrary),
    180_000,
  )
  test(
    "calls through the gateway are kept in the log, found, and kept out by its settings",
    () => journey("log", log),
    90_000,
  )
  test(
    "three tabs of one browser each show their agent and hear it, over plain HTTP and a restart",
    () => journey("tabs", tabs),
    120_000,
  )
  test(
    "a phone works a terminal by its keys and its text field, and a terminal takes the size of the screen in use",
    () => journey("phone-terminal", phoneTerminal, { microphone: true }),
    180_000,
  )
  test("two editors share a document and reload it", () => journey("docs", docs), 90_000)
  test(
    "a server added by its URL has its auth detected, signs in on save and shows connected",
    () => journey("gateway-signin", gatewaySignIn),
    120_000,
  )
})
