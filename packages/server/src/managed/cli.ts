// `throne join`, `enrol`, `leave` and `devices`: who may open this machine from an app, as
// decided at this machine's own shell. The only way in there is.
import { atOwnTerminal } from "./at-terminal.ts"
import { answer, invite, remove } from "./guests.ts"
import { readFileSync } from "node:fs"
import { hostname } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { defaultTimes, inFours, readTimes, toBase64url } from "@throne/link"
import { openStore, stateDir } from "../store.ts"
import { runEnrol } from "./enrol.ts"
import {
  type Device,
  type Identity,
  IdentityError,
  IdentityFile,
  keysOf,
  newIdentity,
  siteOf,
} from "./identity.ts"
import type { LinkStatusFile } from "./link.ts"
import { admit, pair, PairingError, plainName } from "./pairing.ts"
import { isRunning } from "./running.ts"

/** What is not so yet, said every time somebody relies on it. */
const warning = `Agents on this machine run as the same user as throne. So any agent here, and any
program one of them runs, can read this machine's link key, let another app in, and read what
throne keeps. The link protects this machine from everybody outside it, the site and the relay
included. It does not protect it from its own agents.`

const units = { m: 60_000, h: 60 * 60_000, d: 24 * 60 * 60_000 } as const
const readSpan = (given: string | undefined) => {
  const [, count, unit] = /^(\d{1,5})([mhd])$/.exec(given ?? "") ?? []
  return count ? Number(count) * units[unit as keyof typeof units] : undefined
}
const inWords = (ms: number) => {
  const [size, name] =
    ms % units.d === 0
      ? [units.d, "day"]
      : ms % units.h === 0
        ? [units.h, "hour"]
        : [units.m, "minute"]
  const count = Math.round(ms / size)
  return `${count} ${name}${count === 1 ? "" : "s"}`
}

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

const usage = `throne join [<site>]              let a browser or the app open this machine (again for another)
throne enrol <file>               connect the first browser at setup
throne devices                    what may, and what is open now
throne devices remove <id>        take one away: what it has open closes at once
throne devices apps-only on|off   refuse browsers and assistants, or take them again
throne devices times <idle> <longest>   how long it stays open: 12h 30d, say
throne devices routes             everything of this throne, and what they may ask of it
throne leave                      take them all away, and leave the site
throne people                     who else is let in, invited or waiting
throne people access <setting>    change one Access setting at the terminal, then restart throne
throne people on|off              let others be invited to this machine, or nobody new
throne people invite <email>      a link for them, which you send yourself; good for seven days
throne people yes <id>            let in who waits, once their six words are yours; or no <id>
throne people remove <name>       take somebody off: all of theirs ends

Taking one off the site is not enough: this machine still knows it until it is removed here.`

/** Refused to whoever isn't the owner at a terminal of their own (at-terminal.ts). */
const notTheirs =
  "throne: only the owner changes who has access, in a terminal of their own: not an agent, a bot or a script."

export async function runLinkCli(
  args: ReadonlyArray<string>,
  dir = join(stateDir(), "managed"),
  owner: () => boolean = atOwnTerminal,
) {
  const file = new IdentityFile(dir)
  const [command, ...rest] = args
  if (rest.includes("--help")) {
    say(usage)
    return 0
  }
  // `people` is who has access. Where somebody is let in, or may be, so is what else changes it.
  const [verb] = rest
  const changes =
    command === "people"
      ? verb !== undefined
      : (command === "join" ||
          command === "enrol" ||
          command === "leave" ||
          verb === "remove" ||
          verb === "apps-only" ||
          verb === "times") &&
        shared(file)
  if (changes && !owner()) {
    console.error(notTheirs)
    return 1
  }
  if (command === "enrol") return runEnrol(file, rest)
  if (command === "join") return joinSite(file, rest)
  if (command === "leave") return leave(file)
  if (command === "people") return people(file, rest)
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
  let passkeys: string | undefined
  if (!kept)
    try {
      passkeys = await passkeysOf(site)
    } catch (error) {
      // Going on would keep this machine from ever knowing its people's passkeys.
      console.error(
        `throne: ${site} did not say where its people's passkeys are: ${error instanceof Error ? error.message : error}. Nothing was changed. Check the address, or try again in a moment.`,
      )
      return 1
    }
  const identity =
    kept ?? withPasskeysOf(newIdentity(site, plainName(hostname().split(".")[0])), passkeys)
  const keys = keysOf(identity)
  const person = answers()
  try {
    const only = kept?.appsOnly === true
    say(
      only
        ? `This lets the throne app on another computer open this machine, through ${site}.`
        : `This lets a browser, or the throne app, open this machine from anywhere, through ${site}.`,
    )
    if (!only && identity.passkeys)
      say(`A browser also shows its person's passkey, the one for ${identity.passkeys}.`)
    say()
    say(
      kept?.setUpBy === "us"
        ? "Only let in a device you control. Anyone with access to this account on the machine can change its devices."
        : warning,
    )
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
            only
              ? "In the throne app, choose Connect a machine and type this code."
              : `Open ${site}/open in a browser, or the throne app, choose Connect a machine and type this code. Type it nowhere else.`,
          )
          say()
          say(`    ${inFours(code)}`)
          say()
          say("It works once, for 10 minutes.")
        },
        wrong: () => say("Somebody tried with a wrong code. Still waiting."),
        ask: async ({ appName, kind, words }) => {
          say()
          say(
            `${kind === "browser" ? "A browser" : "A throne app"} that calls itself "${appName}" has the code. It must show these six words:`,
          )
          say()
          say(`    ${words.join("  ")}`)
          say()
          const typed = await person.ask("Do all six match? Then it can run anything here. [y/N] ")
          return /^y(?:es)?$/i.test(typed.trim())
        },
      },
      (paired) => admit(file, kept, identity, paired),
    )
    say()
    say(`Done. ${added.name} can open this machine. throne devices lists what can.`)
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

/**
 * Where the site's people have their passkeys, when that is an address of its own: asked once, as
 * the machine joins, shown to the person and then kept. Undefined for a site that has them itself,
 * which a 404 says too; whatever else it answers says nothing, and is an error.
 */
export async function passkeysOf(site: string): Promise<string | undefined> {
  const answer = await fetch(`${site}/.well-known/throne`, {
    signal: AbortSignal.timeout(10_000),
    redirect: "error",
  })
  if (answer.status === 404) return undefined
  if (!answer.ok) throw new Error(`it answered ${answer.status}`)
  const said = (await answer.json().catch(() => null)) as { passkeys?: unknown } | null
  if (typeof said !== "object" || said === null) throw new Error("its answer can't be read")
  const { passkeys } = said
  if (passkeys === undefined) return undefined
  const origin = typeof passkeys === "string" ? siteOf(passkeys) : undefined
  if (!origin || origin !== passkeys) throw new Error("what it named is no address of a site")
  return origin === site ? undefined : origin
}
const withPasskeysOf = (identity: Identity, passkeys: string | undefined): Identity =>
  passkeys ? { ...identity, passkeys } : identity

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
  say("Nothing can open this machine from outside any more.")
  try {
    await forgetAt(gone)
    say(`${gone.site} has forgotten it.`)
  } catch {
    say(`${gone.site} could not be told. Its page may still list the machine: remove it there.`)
  }
  return 0
}

/** What the status file says, as far as the server that wrote it is still there to say it. */
function linkNow(dir: string) {
  let status: LinkStatusFile | undefined
  try {
    status = JSON.parse(readFileSync(join(dir, "status.json"), "utf8")) as LinkStatusFile
  } catch {}
  if (status && !status.server)
    return {
      state: "unknown, an older throne wrote the last status: restart throne",
      sessions: [],
    }
  if (!status?.server || !isRunning(status.server)) return { state: "not running", sessions: [] }
  return { state: status.connected ? "connected" : "not connected", sessions: status.sessions }
}

/** Whether anybody else than the owner is let in, invited or may be. */
const shared = (file: IdentityFile) => {
  const kept = file.read()
  return kept?.sharing === true || (kept?.people?.length ?? 0) > 0
}

/** `throne people`: the machine's shell is one of the two that say who else is let in. */
async function people(file: IdentityFile, [verb, ...rest]: ReadonlyArray<string>) {
  const given = rest.join(" ").trim()
  const kept = file.read()
  if (!kept) {
    console.error("throne: join a site first: throne join")
    return 1
  }
  /** Changes what is there as it is now, or leaves it and says why. */
  const change = (next: (now: Identity) => Identity) => {
    try {
      file.change((now) => now && next(now))
      return 0
    } catch (error) {
      if (!(error instanceof IdentityError)) throw error
      console.error(`throne: ${error.message}`)
      return 1
    }
  }
  if (verb === "access") {
    const { serverSettings, setSettings } = await import("../server-settings.ts")
    const setting = serverSettings.find((one) => one.localOnly && one.name === given)
    if (!setting) {
      console.error(
        "Choose one Access setting: " +
          serverSettings
            .filter((one) => one.localOnly)
            .map((one) => one.name)
            .join(", "),
      )
      return 1
    }
    const reader = answers()
    try {
      const value = await reader.ask(
        `${setting.label}${setting.kind === "secret" ? " (op:// reference only)" : ""}, blank to clear: `,
      )
      if (setting.kind === "secret" && value !== "" && !value.startsWith("op://")) {
        console.error("Use an op:// reference.")
        return 1
      }
      if ((await reader.ask(`Change ${given}? [y/N] `)).trim().toLowerCase() !== "y") return 1
      let saved = value
      if (setting.kind === "secret" && value !== "") {
        const read = Bun.spawnSync(["op", "read", "--no-newline", value], {
          stderr: "ignore",
          stdout: "pipe",
          timeout: 30000,
        })
        if (!read.success || !read.stdout.length) {
          console.error("That reference could not be read.")
          return 1
        }
        saved = read.stdout.toString()
      }
      const db = await openStore({ owner: false })
      try {
        await setSettings(db, process.env, { [given]: saved })
      } finally {
        await db.close()
      }
      say("Saved. Restart throne to apply it.")
      return 0
    } catch {
      console.error("Check THRONE_DATABASE_URL and the setting value.")
      return 1
    } finally {
      reader.close()
    }
  }
  if (verb === "on" || verb === "off") {
    const code = change((now) =>
      verb === "on"
        ? { ...now, sharing: true }
        : { ...now, sharing: false, invitations: [], waiting: [] },
    )
    if (code === 0)
      say(
        verb === "on"
          ? "Others can be invited: throne people invite <email>. Whoever you let in can do here what you can, also change this list from a terminal."
          : "Nobody new can be invited or let in. Those who are in stay until you remove them.",
      )
    return code
  }
  if (verb === "invite" && given !== "") {
    let secret = ""
    const code = change((now) => {
      const email = given.toLowerCase()
      const made = invite(now, plainName(given.split("@")[0]), Date.now(), email)
      secret = made.secret
      return made.identity
    })
    if (code !== 0) return code
    const carried = { m: kept.machine, k: toBase64url(keysOf(kept).public), s: secret }
    say("Send this link yourself, by something you trust. It is shown once:")
    say(`${kept.site}/open/#join=${Buffer.from(JSON.stringify(carried)).toString("base64url")}`)
    return 0
  }
  if ((verb === "yes" || verb === "no") && given !== "") {
    const found = kept.waiting?.find((one) => one.id === given)
    if (verb === "yes" && found) {
      say(`${found.name}'s browser shows these six words. Ask them by phone or in person.`)
      say(`  ${found.words.join("  ")}`)
      const person = answers()
      try {
        const typed = await person.ask("Do all six match? Then they can do what you can. [y/N] ")
        if (!/^y(?:es)?$/i.test(typed.trim())) {
          say("Nothing was changed.")
          return 1
        }
      } finally {
        person.close()
      }
    }
    return change((now) => answer(now, given, verb === "yes"))
  }
  if (verb === "remove" && given !== "") return change((now) => remove(now, given))
  if (verb !== undefined) {
    console.error(usage)
    return 2
  }
  say(kept.sharing ? "Sharing is on." : "Sharing is off: throne people on turns it on.")
  for (const one of kept.people ?? []) say(`${one.name}  let in`)
  for (const one of kept.waiting ?? [])
    say(`${one.name}  waits for your yes: throne people yes ${one.id}`)
  for (const one of kept.invitations ?? [])
    if (one.until > Date.now())
      say(`${one.name}  invited until ${new Date(one.until).toISOString().slice(0, 10)}`)
  return 0
}

/** Whose a device is, where it is not the owner's. */
const whoseIs = ({ people = [] }: Identity, { person }: Device) =>
  person === undefined ? "" : ` (${people.find((one) => one.id === person)?.name ?? "nobody"}'s)`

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
  if (rest[0] === "apps-only" && (rest[1] === "on" || rest[1] === "off")) {
    const on = rest[1] === "on"
    if (!kept) {
      console.error("throne: this machine is on no site yet: throne join first")
      return 1
    }
    file.change((now) => {
      if (!now) return now
      const { appsOnly: _was, ...rest_ } = now
      return on ? { ...rest_, appsOnly: true } : rest_
    })
    say(
      on
        ? "Browsers and assistants are refused from now on, and what they had open is closed. The throne app goes on."
        : "Browsers and assistants that were let in can open this machine again.",
    )
    return 0
  }
  if (rest[0] === "times") {
    const [idle, longest] = [readSpan(rest[1]), readSpan(rest[2])]
    const times = readTimes({ idle, longest })
    if (!kept || !times || rest.length > 3) {
      console.error(
        kept
          ? "throne: two times, such as 12h 30d: how long untouched, and at most after one unlock. From 5m to 365d."
          : "throne: this machine is on no site yet: throne join first",
      )
      return 2
    }
    file.change((now) => now && { ...now, times })
    say(`It locks after ${inWords(times.idle)} untouched, and ${inWords(times.longest)} at most.`)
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
    say("Nothing can open this machine from outside. throne join lets a browser or the app in.")
    return 0
  }
  const { state, sessions } = linkNow(dir)
  say(`${kept.name} on ${kept.site}: ${state}`)
  if (kept.setUpBy === "us") say("Throne set up this machine.")
  for (const one of kept.devices) {
    const now = sessions.filter((session) => session.device === one.id).length
    say(
      `${one.id}  ${one.name}${whoseIs(kept, one)}  ${one.kind === "assistant" ? `assistant (${one.level})` : (one.kind ?? "app")}  since ${new Date(one.addedAt).toISOString().slice(0, 10)}${now > 0 ? "  open now" : ""}`,
    )
  }
  if (kept.devices.length === 0) say("Nothing is let in.")
  const { idle, longest } = kept.times ?? defaultTimes
  say(`It locks after ${inWords(idle)} untouched, and ${inWords(longest)} at most.`)
  if (kept.appsOnly) say("Apps only: browsers and assistants are refused.")
  return 0
}
