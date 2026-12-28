// `throne join`, `throne leave` and `throne devices`: who may open this machine from an app, as
// decided at this machine's own shell. The only way in there is.
import { randomBytes } from "node:crypto"
import { readFileSync } from "node:fs"
import { hostname } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { inFours, toBase64url } from "@throne/link"
import { stateDir } from "../store.ts"
import {
  type Device,
  type Identity,
  IdentityError,
  IdentityFile,
  keysOf,
  newIdentity,
  siteOf,
} from "./identity.ts"
import type { LinkStatus } from "./link.ts"
import { pair, PairingError, plainName } from "./pairing.ts"

/** What is not so yet, said every time somebody relies on it (U in the security spec). */
const warning = `Agents on this machine run as the same user as throne. So any agent here, and any
program one of them runs, can read this machine's link key, let another app in, and read what
throne keeps. The link protects this machine from everybody outside it, the site and the relay
included. It does not protect it from its own agents.`

const say = (text = "") => process.stdout.write(`${text}\n`)

/** The person's answers, a line each: whatever they typed ahead waits its turn. */
const answers = () => {
  const lines: string[] = []
  const waiting: Array<(line: string) => void> = []
  let over = false
  const reader = createInterface({ input: process.stdin })
  reader.on("line", (line) => (waiting.shift() ?? ((one: string) => lines.push(one)))(line))
  reader.on("close", () => {
    over = true
    for (const one of waiting.splice(0)) one("")
  })
  return {
    ask: (question: string) => {
      process.stdout.write(question)
      const typed = lines.shift()
      if (typed !== undefined || over) return Promise.resolve(typed ?? "")
      return new Promise<string>((resolve) => waiting.push(resolve))
    },
    close: () => reader.close(),
  }
}

const usage = `throne join [<site>]              let an app open this machine (again for another app)
throne devices                    the apps that may, and which are open now
throne devices remove <id>        take one away: what it has open closes at once
throne devices routes             everything of this throne, and what an app may ask of it
throne leave                      take them all away, and leave the site

Taking an app off the site is not enough: this machine still knows it until it is removed here.`

export async function runLinkCli(args: ReadonlyArray<string>, dir = join(stateDir(), "managed")) {
  const file = new IdentityFile(dir)
  const [command, ...rest] = args
  if (rest.includes("--help")) {
    say(usage)
    return 0
  }
  if (command === "join") return joinSite(file, rest)
  if (command === "leave") return leave(file)
  return devices(file, dir, rest)
}

async function joinSite(file: IdentityFile, [given, ...more]: ReadonlyArray<string>) {
  const kept = file.read()
  const site = given === undefined ? kept?.site : siteOf(given)
  if (!site || more.length > 0) {
    console.error(
      given === undefined
        ? `throne: which site? The app and the site's own page say it.\n\n${usage}`
        : "throne: a site's address begins with https://",
    )
    return 2
  }
  if (kept && kept.site !== site) {
    console.error(`throne: this machine is on ${kept.site}. Run throne leave first.`)
    return 1
  }
  const identity = kept ?? newIdentity(site, plainName(hostname().split(".")[0]))
  const keys = keysOf(identity)
  const person = answers()
  try {
    say(`This lets the throne app on another computer open this machine, through ${site}.`)
    say()
    say(warning)
    say()
    if ((await person.ask("Type yes to go on: ")).trim().toLowerCase() !== "yes") {
      say("Nothing was changed.")
      return 1
    }
    const added = await pair(
      identity,
      keys,
      {
        code: (code) => {
          say()
          say(
            "In the throne app, choose Connect a machine and type this code. Never type it on a web page.",
          )
          say()
          say(`    ${inFours(code)}`)
          say()
          say("It works once, for 10 minutes.")
        },
        wrong: () => say("Somebody tried with a wrong code. Still waiting."),
        ask: async ({ appName, words }) => {
          say()
          say(`An app that calls itself "${appName}" has the code. It must show these six words:`)
          say()
          say(`    ${words.join("  ")}`)
          say()
          const typed = await person.ask("Do all six match? Then it can run anything here. [y/N] ")
          return /^y(?:es)?$/i.test(typed.trim())
        },
      },
      ({ key, name }) =>
        file.admit(kept, identity, {
          id: `d_${toBase64url(randomBytes(6))}`,
          name,
          key,
          addedAt: Date.now(),
        }),
    )
    say()
    say(`Done. ${added.name} can open this machine. throne devices lists the apps that can.`)
    return 0
  } catch (error) {
    if (!(error instanceof PairingError || error instanceof IdentityError)) throw error
    // A machine that has no place here is not to keep one at the site.
    if (!kept) await forgetAt(identity).catch(() => undefined)
    say()
    say(error.message)
    return 1
  } finally {
    person.close()
  }
}

/** Tells the site that the machine is gone from it. */
async function forgetAt({ site, machine, token }: Identity) {
  const answer = await fetch(`${site}/api/link/machine/leave`, {
    method: "POST",
    headers: { authorization: `Bearer ${machine}.${token}` },
    signal: AbortSignal.timeout(10_000),
  })
  if (!answer.ok) throw new Error(`the site answered ${answer.status}`)
}

async function leave(file: IdentityFile) {
  // Here first: from now on nobody gets in, whatever the site says or does.
  let gone: Identity | undefined
  file.change((now) => {
    gone = now
    return undefined
  })
  if (!gone) {
    say("This machine is on no site.")
    return 0
  }
  say("No app can open this machine any more.")
  try {
    await forgetAt(gone)
    say(`${gone.site} has forgotten it.`)
  } catch {
    say(`${gone.site} could not be told. Its page may still list the machine: remove it there.`)
  }
  return 0
}

function devices(file: IdentityFile, dir: string, rest: ReadonlyArray<string>) {
  const kept = file.read()
  if (rest[0] === "remove") {
    const id = rest[1] ?? ""
    let gone: Device | undefined
    file.change((now) => {
      gone = now?.devices.find((one) => one.id === id)
      return now && gone ? { ...now, devices: now.devices.filter((one) => one !== gone) } : now
    })
    if (!gone) {
      console.error(`throne: no device ${JSON.stringify(id)}; throne devices lists them`)
      return 1
    }
    say(`${gone.name} can not open this machine any more. What it had open is closed.`)
    return 0
  }
  if (rest[0] === "routes") {
    try {
      say(readFileSync(join(dir, "routes.txt"), "utf8").trimEnd())
      return 0
    } catch {
      console.error("throne: the server writes this list as it starts, and has not yet")
      return 1
    }
  }
  if (rest.length > 0) {
    console.error(usage)
    return 2
  }
  if (!kept) {
    say("No app can open this machine. throne join lets one in.")
    return 0
  }
  let status: LinkStatus | undefined
  try {
    status = JSON.parse(readFileSync(join(dir, "status.json"), "utf8")) as LinkStatus
  } catch {}
  say(`${kept.name} on ${kept.site}: ${status?.connected ? "connected" : "not connected"}`)
  for (const one of kept.devices) {
    const now = status?.sessions.filter((session) => session.device === one.id).length ?? 0
    say(
      `${one.id}  ${one.name}  since ${new Date(one.addedAt).toISOString().slice(0, 10)}${now > 0 ? "  open now" : ""}`,
    )
  }
  if (kept.devices.length === 0) say("No apps.")
  return 0
}
