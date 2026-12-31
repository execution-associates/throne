// How much one machine may compute and ask for in a day, and keep in all: counted by its guard, where
// nothing that the machine or a script does reaches, by the day in UTC. A deployment sets it, for all
// or for one machine. At a limit what is due waits, and what somebody asks for is refused with when
// it goes on; the person is told once a day in the Inbox, and so is the deployment.
import type { DurableObjectStorage } from "@cloudflare/workers-types"
import { inTime } from "./agents/time.ts"

export interface Most {
  /** Runs of jobs begun in a day. */
  readonly runs: number
  /** Runs that compute at the same time. One that sleeps or waits is none of them. */
  readonly runs_at_once: number
  /** Computing in a day, of jobs' scripts, `run_code` and code mode together. */
  readonly cpu_minutes: number
  /** Computing in a day of jobs' own checks of who calls their webhooks: mostly for strangers. */
  readonly check_minutes: number
  /** What one part of a run may ask of the network and of throne. */
  readonly requests: number
  /**
   * New isolates in a day: each version of a job's script or check that is loaded, and each `run_code`
   * and code mode's run. Cloudflare asks for each by the day; loading one again that day is free.
   */
  readonly isolates: number
  /**
   * Requests that leave the machine in a day, its browser's apart (guard.ts, `reaches`). The last of
   * them are for word to its person alone (`forThePerson`).
   */
  readonly requests_day: number
  /** What the pages in its browser ask for in a day (browser/browser.ts). */
  readonly browser_requests_day: number
  /** And of one host in a minute, past which the browser is closed. */
  readonly browser_host_minute: number
  /** The shortest time between two firings of a schedule. */
  readonly schedule_seconds: number
  /** How long one part of a run may go on, computing or waiting for an answer, before it is ended. */
  readonly part_minutes: number
  /** Agents at work at the same time. One that the person wrote to last goes on whatever there are. */
  readonly agents_at_once: number
  /** Agents that agents and jobs start in a day. */
  readonly agents: number
  /** What bots take up in a day that the person didn't write: their jobs, and what is pushed to them. */
  readonly bot_turns: number
  /** Questions in words that rules ask a model in a day, of what is pushed or goes through a pipeline. */
  readonly decisions: number
  /** Jobs that agents made, or gave what starts them, and that start by themselves. */
  readonly agent_jobs: number
  /** All that the machine's database holds. */
  readonly storage_mb: number
  /** Lines to the internet that its shell has open at the same time, in all its pages (shell/relay.ts). */
  readonly shell_lines: number
  /** Lines that it opens in a minute, and in a day, whether they come about or not. */
  readonly shell_lines_minute: number
  readonly shell_lines_day: number
  /** Addresses that it reaches in a day. */
  readonly shell_hosts: number
  /** Of those lines and addresses the ones for SSH, where passwords are guessed. */
  readonly shell_ssh_minute: number
  readonly shell_ssh_day: number
  readonly shell_ssh_hosts: number
  /** What it carries in a day, both ways. */
  readonly shell_mb: number
  /** How long containers run in all, in a month or in what the meter says instead (box/box.ts). */
  readonly container_minutes: number
  /** Containers that run at the same time: one for each run of a job that runs programs. */
  readonly containers_at_once: number
  /** How long those of one run may be there, all together. */
  readonly container_run_minutes: number
  /** How large they are: one of `sizes`, 1 the smallest. */
  readonly container_size: number
  /** What the programs of one run may ask of the web, and carry, both ways. */
  readonly container_requests: number
  /** And of how many different hosts, which are remembered for no longer than the run is looked after. */
  readonly container_hosts: number
  /** What the programs of all of a machine's runs may carry in a day, both ways. */
  readonly container_day_mb: number
  readonly container_mb: number
  /** How long its browser may be open in a day (browser/browser.ts). None at 0: it has no browser. */
  readonly browser_minutes: number
  /** The same for a month: the smaller of the two holds. */
  readonly browser_month_minutes: number
}
/** The sizes of a container, as Cloudflare is asked for them. */
export const sizes = [
  { vcpu: 0.5, memoryMib: 4096, diskMb: 8000 },
  { vcpu: 1, memoryMib: 6144, diskMb: 12_000 },
] as const
export const careful: Most = {
  runs: 2000,
  runs_at_once: 10,
  cpu_minutes: 30,
  check_minutes: 5,
  requests: 500,
  isolates: 200,
  requests_day: 20_000,
  browser_requests_day: 30_000,
  browser_host_minute: 3000,
  schedule_seconds: 60,
  part_minutes: 15,
  agents_at_once: 10,
  agents: 200,
  bot_turns: 500,
  decisions: 1000,
  agent_jobs: 20,
  storage_mb: 1024,
  shell_lines: 32,
  shell_lines_minute: 200,
  shell_lines_day: 5000,
  shell_hosts: 500,
  shell_ssh_minute: 10,
  shell_ssh_day: 100,
  shell_ssh_hosts: 10,
  shell_mb: 5000,
  container_minutes: 60,
  containers_at_once: 1,
  container_run_minutes: 30,
  container_size: 1,
  container_requests: 5000,
  container_hosts: 200,
  container_day_mb: 10_000,
  container_mb: 2000,
  browser_minutes: 60,
  // All of a month: the day's alone holds where nobody says otherwise.
  browser_month_minutes: 44_640,
}
export type Limit = keyof Most

/** What a deployment gives: some of `Most` for all, and in `machines` by a machine's id, as JSON. */
export interface LimitsEnv {
  readonly LIMITS?: string
}
const read = new Map<string, Record<string, unknown>>()
const object = (of: unknown): Record<string, unknown> =>
  typeof of === "object" && of !== null && !Array.isArray(of) ? (of as Record<string, unknown>) : {}
/** What a machine may. A setting that is not understood sets nothing: the careful one stands. */
export function mostOf(env: LimitsEnv, machine: string): Most {
  const text = env.LIMITS ?? "{}"
  let all = read.get(text)
  if (!all) {
    try {
      all = object(JSON.parse(text))
    } catch {
      all = {}
      console.error("LIMITS is not JSON: the limits are the careful ones")
    }
    read.set(text, all)
  }
  const own = object(object(all.machines)[machine])
  const most: Record<string, number> = {}
  for (const [name, otherwise] of Object.entries(careful))
    most[name] =
      [own[name], all[name]].find(
        (one): one is number => typeof one === "number" && Number.isFinite(one) && one >= 0,
      ) ?? otherwise
  return most as unknown as Most
}

/** What the person and the deployment hear of a limit. */
export interface Reached {
  readonly limit: Limit
  readonly most: number
  /** What it means, for the person. */
  readonly why: string
  /** When it goes on, where the day says so. */
  readonly until: number | null
  /** It isn't reached yet, and soon will be. */
  readonly nearly?: true
}
/** Why something is not done now. */
export interface Refusal extends Pick<Reached, "why" | "until"> {
  readonly limit: Limit
  /**
   * What is left of the day's computing is only set aside for what computes now: most of it comes back
   * as that is over. No limit is reached, and nobody is told so.
   */
  readonly soon?: true
}
/** What one account may of something, where that differs by account. */
export interface OwnTerms {
  readonly limits: Partial<Record<Limit, number>>
  /** What was used before this doesn't count, and when what may be used begins anew; null: never. */
  readonly since: number
  readonly until: number | null
}
/** What a container was used for: told until it was heard, by the same id. */
export interface Contained {
  readonly machine: string
  readonly id: string
  readonly since: number
  readonly seconds: number
  /** One of `sizes`, from 1. */
  readonly size: number
}
/** What a run's container is let have. */
export interface BoxTerms {
  readonly id: string
  readonly until: number
  readonly size: number
  readonly requests: number
  readonly bytes: number
  /** How many different hosts they may ask. */
  readonly hosts?: number
}
/** What an account's own terms may set, by the method of `METER` that says them. */
const ownLimits = {
  browser: ["browser_minutes", "browser_month_minutes"],
  containers: [
    "container_minutes",
    "containers_at_once",
    "container_run_minutes",
    "container_size",
    "container_requests",
    "container_hosts",
    "container_day_mb",
    "container_mb",
  ],
} as const satisfies Record<string, ReadonlyArray<Limit>>
/** For how long what the meter said last holds while it doesn't answer. */
const holdsMs = 3_600_000
/** How long the browser was open, and may be, in minutes. */
export interface BrowserTime {
  readonly minutes: number
  readonly most: number
  readonly month: {
    readonly minutes: number
    readonly most: number
    readonly until: number | null
  } | null
}
/** Methods that the deployment's `METER` may have. Nothing of what the machine holds is in it. */
interface Reports {
  /** What this machine's browser may; null for what `LIMITS` says. */
  browser?(of: { machine: string }): Promise<OwnTerms | null>
  limited?(of: { machine: string; limit: Limit; most: number; until: number | null }): Promise<void>
  /** What this machine's containers may; null for what `LIMITS` says. */
  containers?(of: { machine: string }): Promise<OwnTerms | null>
  contained?(of: Contained): Promise<void>
  /**
   * One is to begin, for so long at the most: why it may not, in whole sentences for the person, or
   * null. What a deployment holds for it, it gives back when `contained` is told.
   */
  containing?(of: {
    machine: string
    id: string
    seconds: number
    size: number
  }): Promise<string | null>
}

/** Whose check an isolate is (jobs/host.ts, `check`); undefined for any other isolate. */
const checkOf = (
  isolate: string,
): { readonly job: string; readonly known: boolean } | undefined => {
  const [kind, who, , job = ""] = isolate.split(":")
  return kind === "check" ? { job, known: who === "known" } : undefined
}
const many = (n: number) => n.toLocaleString("en-US")
const some = (n: number, what: string) => `${many(n)} ${what}${n === 1 ? "" : "s"}`
const dayMs = 86_400_000
/** Of `requests_day`, what is kept for word to the person: a notice of a limit, a push to their devices. */
const forThePerson = (most: number) => Math.min(500, Math.floor(most / 10))
/** Of the day's isolates, so much `run_code` and code mode may take: the rest stays for jobs and webhooks. */
const forCode = (most: number) => Math.floor((most * 3) / 4)
/** Of the shell's megabytes and the browser's minutes: after so many of them its person hears that they come to an end. */
const nearly = 0.8
const dayOf = (at: number) => Math.floor(at / dayMs)
const dateOf = (at: number) =>
  new Date(at).toLocaleDateString("en-US", { timeZone: "UTC", month: "long", day: "numeric" })

export const atOnce = (most: Most): Reached => ({
  limit: "runs_at_once",
  most: most.runs_at_once,
  why: `${some(most.runs_at_once, "run")} of jobs may go at the same time here, and as many do. The next one begins as soon as one of them ends or waits.`,
  until: null,
})
export const agentsAtOnce = (most: Most): Reached => ({
  limit: "agents_at_once",
  most: most.agents_at_once,
  why: `${some(most.agents_at_once, "agent")} may be at work at the same time here, and as many are. The next one goes on as soon as one of them stops, and one that you write to goes on at once.`,
  until: null,
})
export const agentJobs = (most: Most): Reached => ({
  limit: "agent_jobs",
  most: most.agent_jobs,
  why: `Agents may have ${some(most.agent_jobs, "job")} here that start by themselves, and have as many. Another can have a schedule or a trigger once one of those is off or deleted, or if you give it one yourself.`,
  until: null,
})
export const full = (most: Most): Reached => ({
  limit: "storage_mb",
  most: most.storage_mb,
  why: `This throne is full: it keeps ${many(most.storage_mb)} MB in all. Nothing is lost, and it goes on once there is room: delete files, docs, jobs or log entries that you no longer need.`,
  until: null,
})

/** How often each container that is on the books is asked after. */
const boxAskMs = 60_000
/** Less than this is no time to run anything in. */
const leastMs = 60_000
/** The same of what is left for one run. */
const leastOfRunMs = 5_000
const boxesSpent = (may: Most, until: number | null): Reached => ({
  limit: "container_minutes",
  most: may.container_minutes,
  why:
    may.container_minutes === 0
      ? "Jobs may run no programs here now. What runs none goes on."
      : `Jobs have run programs here for ${some(may.container_minutes, "minute")}, which is as long as they may. ${until === null ? "What runs no programs goes on." : `They can again from ${dateOf(until)}. What runs no programs goes on.`}`,
  until,
})

/** The limits that a machine comes to by itself, and tells its guard of. */
export const seen = {
  runs_at_once: atOnce,
  agents_at_once: agentsAtOnce,
  agent_jobs: agentJobs,
  storage_mb: full,
}
export type Seen = keyof typeof seen

const tables = [
  "CREATE TABLE IF NOT EXISTS limits_days (day INTEGER PRIMARY KEY, runs INTEGER NOT NULL DEFAULT 0, cpu_ms INTEGER NOT NULL DEFAULT 0, agents INTEGER NOT NULL DEFAULT 0)",
  // Each run begun, so that one that is asked for again is not counted twice.
  "CREATE TABLE IF NOT EXISTS limits_runs (run TEXT PRIMARY KEY, day INTEGER NOT NULL)",
  // What computes, or did and was not measured yet. `counted` is what the day holds of it.
  `CREATE TABLE IF NOT EXISTS limits_uses (
  id TEXT PRIMARY KEY, isolate TEXT NOT NULL, day INTEGER NOT NULL, since INTEGER NOT NULL,
  most INTEGER NOT NULL, counted INTEGER NOT NULL, over INTEGER NOT NULL DEFAULT 0, measured INTEGER NOT NULL DEFAULT 0
)`,
  "CREATE INDEX IF NOT EXISTS limits_uses_isolate ON limits_uses (isolate, measured)",
  "CREATE INDEX IF NOT EXISTS limits_uses_over ON limits_uses (over, measured)",
  "CREATE TABLE IF NOT EXISTS limits_shell (day INTEGER PRIMARY KEY, lines INTEGER NOT NULL DEFAULT 0, ssh INTEGER NOT NULL DEFAULT 0, bytes INTEGER NOT NULL DEFAULT 0, minute INTEGER NOT NULL DEFAULT 0, lines_minute INTEGER NOT NULL DEFAULT 0, ssh_minute INTEGER NOT NULL DEFAULT 0)",
  // The addresses that were reached today, each as a hash: they are counted, and nobody reads them.
  "CREATE TABLE IF NOT EXISTS limits_shell_hosts (host TEXT NOT NULL, ssh INTEGER NOT NULL, day INTEGER NOT NULL, PRIMARY KEY (host, ssh))",
  // Each container, from before it is started. `ended` is when it was over, `seen` when it was last known to
  // be there. `ends`: 1, it is to be ended, 2, with all that its object keeps of the run (`kept`).
  `CREATE TABLE IF NOT EXISTS limits_boxes (
  id TEXT PRIMARY KEY, run TEXT NOT NULL, since INTEGER NOT NULL, until INTEGER NOT NULL,
  size INTEGER NOT NULL, ended INTEGER, told INTEGER NOT NULL DEFAULT 0, seen INTEGER,
  ends INTEGER NOT NULL DEFAULT 0, kept INTEGER NOT NULL DEFAULT 1
)`,
  "CREATE INDEX IF NOT EXISTS limits_boxes_run ON limits_boxes (run)",
  "CREATE INDEX IF NOT EXISTS limits_boxes_ended ON limits_boxes (ended, told)",
  "CREATE TABLE IF NOT EXISTS limits_box_history (id INTEGER PRIMARY KEY, ms INTEGER NOT NULL)",
  // What jobs' own checks of who calls computed (`check`): of which job, and whether for a caller that was
  // let in lately.
  "CREATE TABLE IF NOT EXISTS limits_checks (day INTEGER NOT NULL, job TEXT NOT NULL, known INTEGER NOT NULL, ms INTEGER NOT NULL, PRIMARY KEY (day, job, known))",
  // What the meter said last (`asked`).
  "CREATE TABLE IF NOT EXISTS limits_terms (what TEXT PRIMARY KEY, at INTEGER NOT NULL, own TEXT NOT NULL)",
  // The isolates that were loaded today, by their names.
  "CREATE TABLE IF NOT EXISTS limits_loads (isolate TEXT NOT NULL, day INTEGER NOT NULL, PRIMARY KEY (isolate, day))",
  "CREATE TABLE IF NOT EXISTS limits_told (name TEXT PRIMARY KEY, day INTEGER NOT NULL)",
]
/** What a day counts beside: added to a table that may be from before it was. */
const counts = [
  "bot_turns",
  "decisions",
  "browser_ms",
  "isolates",
  "requests",
  "browser_requests",
  "web_bytes",
]
interface ShellDay {
  readonly lines: number
  readonly ssh: number
  readonly bytes: number
  readonly minute: number
  readonly lines_minute: number
  readonly ssh_minute: number
}
type Use = {
  id: string
  isolate: string
  day: number
  since: number
  most: number
  counted: number
  over: number
}

export class Limits {
  constructor(
    private readonly storage: DurableObjectStorage,
    private readonly env: LimitsEnv & { readonly METER?: unknown },
    private readonly machine: string,
    /** Tells the person. */
    private readonly tell: (reached: Reached) => Promise<void>,
    /** Computing that was set aside came back, after something was refused for it. */
    private readonly back: () => void = () => {},
    private readonly now: () => number = Date.now,
  ) {
    this.open()
    // A guard restart interrupts the meter call. No container may have started on that reservation.
    this.storage.sql.exec("UPDATE limits_boxes SET ended=since WHERE pending=1 AND ended IS NULL")
    this.cut()
  }
  /** Nothing goes on of what computed before: what was set aside for it counts as used. */
  cut(): void {
    this.storage.sql.exec("UPDATE limits_uses SET over=1 WHERE over=0")
  }
  /** Makes the tables: again after all of the storage went, as a use may end later. */
  open(): void {
    const { sql } = this.storage
    for (const one of tables) sql.exec(one)
    if (
      !sql.exec("SELECT 1 FROM pragma_table_info('limits_boxes') WHERE name='pending'").toArray()
        .length
    )
      sql.exec("ALTER TABLE limits_boxes ADD COLUMN pending INTEGER NOT NULL DEFAULT 0")
    const has = new Set(
      sql
        .exec<{ name: string }>("SELECT name FROM pragma_table_info('limits_days')")
        .toArray()
        .map(({ name }) => name),
    )
    for (const one of counts)
      if (!has.has(one))
        sql.exec(`ALTER TABLE limits_days ADD COLUMN ${one} INTEGER NOT NULL DEFAULT 0`)
  }

  private get most(): Most {
    return mostOf(this.env, this.machine)
  }
  private today(): { day: number; runs: number; cpu_ms: number } {
    const day = dayOf(this.now())
    const { sql } = this.storage
    const [row] = sql
      .exec<{ runs: number; cpu_ms: number }>(
        "SELECT runs,cpu_ms FROM limits_days WHERE day=?",
        day,
      )
      .toArray()
    if (row) return { day, ...row }
    // A new day: of those before only the browser's time is asked, which may count for good.
    sql.exec("DELETE FROM limits_days WHERE day<? AND browser_ms=0", day)
    for (const table of ["limits_runs", "limits_uses", "limits_checks", "limits_loads"])
      sql.exec(`DELETE FROM ${table} WHERE day<?`, day - 1)
    sql.exec("INSERT INTO limits_days(day) VALUES(?)", day)
    return { day, runs: 0, cpu_ms: 0 }
  }

  /** What is set aside for what computes now. */
  private aside(day: number): number {
    return this.storage.sql
      .exec<{ ms: number }>(
        "SELECT coalesce(sum(counted),0) AS ms FROM limits_uses WHERE over=0 AND measured=0 AND day=? AND isolate NOT LIKE 'check:%'",
        day,
      )
      .toArray()[0]!.ms
  }
  private wanted = false
  /** Why nothing may begin to compute now. */
  private why(kinds: ReadonlyArray<"runs" | "cpu_minutes">): Refusal | null {
    const no = this.spent(kinds)
    if (no) return this.refused(no)
    const { cpu_ms } = this.today()
    if (cpu_ms < this.most.cpu_minutes * 60_000) return null
    this.wanted = true
    return {
      limit: "cpu_minutes",
      why: "What is left of today's computing is set aside for what computes just now. Try again in a minute.",
      until: null,
      soon: true,
    }
  }
  private spent(kinds: ReadonlyArray<"runs" | "cpu_minutes">): Reached | undefined {
    const { day, runs, cpu_ms } = this.today()
    const { most } = this
    const until = (dayOf(this.now()) + 1) * dayMs
    const on = "It goes on at 00:00 UTC."
    if (kinds.includes("runs") && runs >= most.runs)
      return {
        limit: "runs",
        most: most.runs,
        why: `This throne has begun ${some(most.runs, "run")} of jobs today, which is as many as it may. ${on}`,
        until,
      }
    if (kinds.includes("cpu_minutes") && cpu_ms - this.aside(day) >= most.cpu_minutes * 60_000)
      return {
        limit: "cpu_minutes",
        most: most.cpu_minutes,
        why: `This throne has used its ${some(most.cpu_minutes, "minute")} of computing for today, which jobs, run_code and code mode share. ${on}`,
        until,
      }
    return undefined
  }

  /** Why a run may not begin (`begins`), or go on, now; null when it may, and one that begins is counted. */
  run(run: string, begins: boolean, isolate?: string): Refusal | null {
    const { storage } = this
    const known =
      storage.sql.exec("SELECT 1 FROM limits_runs WHERE run=?", run).toArray().length > 0
    const no =
      this.why(begins && !known ? ["runs", "cpu_minutes"] : ["cpu_minutes"]) ??
      this.requestsSpent() ??
      (isolate === undefined ? null : this.needs(isolate))
    if (no) return no
    if (begins && !known) {
      const { day } = this.today()
      storage.sql.exec("INSERT INTO limits_runs(run,day) VALUES(?,?)", run, day)
      storage.sql.exec("UPDATE limits_days SET runs=runs+1 WHERE day=?", day)
    }
    return null
  }
  /** Why agents and jobs may start no agent now; null when they may, and then it is counted. */
  agent(): Refusal | null {
    const { most } = this
    const { day } = this.today()
    const { sql } = this.storage
    const [row] = sql
      .exec<{ agents: number }>("SELECT agents FROM limits_days WHERE day=?", day)
      .toArray()
    if (row!.agents >= most.agents)
      return this.refused({
        limit: "agents",
        most: most.agents,
        why: `Agents and jobs have started ${some(most.agents, "agent")} here today, which is as many as they may. It goes on at 00:00 UTC. You can start one yourself at any time.`,
        until: (day + 1) * dayMs,
      })
    sql.exec("UPDATE limits_days SET agents=agents+1 WHERE day=?", day)
    return null
  }
  /** Why a bot takes up nothing now but what the person writes; null when it may, and then it is counted. */
  turn(): Refusal | null {
    const { most } = this
    const { day } = this.today()
    const { sql } = this.storage
    const [row] = sql
      .exec<{ bot_turns: number }>("SELECT bot_turns FROM limits_days WHERE day=?", day)
      .toArray()
    const until = (day + 1) * dayMs
    if (row!.bot_turns >= most.bot_turns)
      return this.refused({
        limit: "bot_turns",
        most: most.bot_turns,
        why: `Your bots have taken up ${some(most.bot_turns, "thing")} today beside what you wrote to them, which is as many as they may. What else comes in waits until 00:00 UTC. What you write to them they answer at any time.`,
        until,
      })
    sql.exec("UPDATE limits_days SET bot_turns=bot_turns+1 WHERE day=?", day)
    return null
  }
  /** Why no rule asks a model now; null when it may, and then it is counted. */
  decision(): Refusal | null {
    const { most } = this
    const { day } = this.today()
    const { sql } = this.storage
    const [row] = sql
      .exec<{ decisions: number }>("SELECT decisions FROM limits_days WHERE day=?", day)
      .toArray()
    if (row!.decisions >= most.decisions)
      return this.refused({
        limit: "decisions",
        most: most.decisions,
        why: `Rules have asked a model ${some(most.decisions, "time")} here today, which is as many as they may. What they would ask about waits until 00:00 UTC, unless the rule says otherwise.`,
        until: (day + 1) * dayMs,
      })
    sql.exec("UPDATE limits_days SET decisions=decisions+1 WHERE day=?", day)
    return null
  }
  /**
   * Why a job's own check isn't run now, for whoever calls; null when it may. No webhook has more than half
   * of what there is, and strangers no more than half of that: so a flood at one leaves the others theirs,
   * and those who were let in lately theirs at this one.
   */
  check(isolate: string): Refusal | null {
    const { most } = this
    const { day } = this.today()
    const { job, known } = checkOf(isolate)!
    const rows = this.storage.sql
      .exec<{ job: string; known: number; ms: number }>(
        "SELECT job, known, ms FROM limits_checks WHERE day=?",
        day,
      )
      .toArray()
    const used = (of: (row: { job: string; known: number }) => boolean) =>
      rows.reduce((sum, row) => sum + (of(row) ? row.ms : 0), 0)
    const all = most.check_minutes * 60_000
    const spent =
      used(() => true) >= all ||
      used((row) => row.job === job) >= all / 2 ||
      (!known &&
        (used((row) => row.known === 0) >= all / 2 ||
          used((row) => row.known === 0 && row.job === job) >= all / 4))
    if (!spent) return null
    return this.refused({
      limit: "check_minutes",
      most: most.check_minutes,
      why: `So many calls came to webhooks whose jobs check who calls, perhaps from strangers, that a part of the ${some(most.check_minutes, "minute")} of computing for that is used for today. Until 00:00 UTC some of those calls are answered that the webhook is busy: first those from where nobody was let in this week. All else goes on, webhooks with a key too.`,
      until: (day + 1) * dayMs,
    })
  }
  /** Why no run could begin now, or null. Nothing is counted. */
  may(kind: "run" | "compute"): Refusal | null {
    return this.why(kind === "run" ? ["runs", "cpu_minutes"] : ["cpu_minutes"])
  }

  private loadsSpent(code: boolean): Reached {
    const { isolates } = this.most
    return {
      limit: "isolates",
      most: isolates,
      why: code
        ? `This throne has run as much new code today as run_code may, ${many(forCode(isolates))} of the ${many(isolates)} new scripts of a day. Jobs go on. It goes on at 00:00 UTC.`
        : `This throne has loaded ${some(isolates, "new script")} today, which is as many as it may: each version of a job is one, and each run_code. What was loaded today runs on; a new one waits until 00:00 UTC.`,
      until: (dayOf(this.now()) + 1) * dayMs,
    }
  }
  private column(name: "isolates" | "requests" | "browser_requests" | "web_bytes"): number {
    const { day } = this.today()
    return this.storage.sql
      .exec<{ n: number }>(`SELECT ${name} AS n FROM limits_days WHERE day=?`, day)
      .toArray()[0]!.n
  }
  private loadedToday(isolate: string): boolean {
    const { day } = this.today()
    return (
      this.storage.sql
        .exec("SELECT 1 FROM limits_loads WHERE isolate=? AND day=?", isolate, day)
        .toArray().length > 0
    )
  }
  /** Why a run whose script is this isolate may not go on, or null. Nothing is counted. */
  private needs(isolate: string): Refusal | null {
    if (this.loadedToday(isolate) || this.column("isolates") < this.most.isolates) return null
    return this.refused(this.loadsSpent(false))
  }
  /**
   * Why this isolate may not be loaded; null when it may, and then it is counted, once a day however
   * often it is loaded. `beyond`: how many more than the limit, for the parts of runs that were let go on
   * before it was reached. Asked and counted in one, so loads at the same time can't pass it.
   */
  load(isolate: string, beyond = 0): Refusal | null {
    if (this.loadedToday(isolate)) return null
    const { day } = this.today()
    const { sql } = this.storage
    if (isolate.startsWith("code:")) {
      const { n } = sql
        .exec<{ n: number }>(
          "SELECT count(*) AS n FROM limits_loads WHERE day=? AND isolate LIKE 'code:%'",
          day,
        )
        .toArray()[0]!
      if (n >= forCode(this.most.isolates)) return this.refused(this.loadsSpent(true))
    }
    if (this.column("isolates") >= this.most.isolates + beyond)
      return this.refused(this.loadsSpent(false))
    sql.exec("INSERT INTO limits_loads(isolate,day) VALUES(?,?)", isolate, day)
    sql.exec("UPDATE limits_days SET isolates=isolates+1 WHERE day=?", day)
    return null
  }

  private requestsNo(): Refusal {
    const { requests_day: most } = this.most
    return this.refused({
      limit: "requests_day",
      most,
      why: `This throne has made ${some(most - forThePerson(most), "request")} to the internet today, which is as many as it may. It goes on at 00:00 UTC.`,
      until: (dayOf(this.now()) + 1) * dayMs,
    })
  }
  /** Why nothing that may ask the internet goes on, or null. Nothing is counted. */
  requestsSpent(): Refusal | null {
    const { requests_day: most } = this.most
    return this.column("requests") < most - forThePerson(most) ? null : this.requestsNo()
  }
  /**
   * Why no request may go out now; null when it may, and then it is counted. `person`: it is word to the
   * person, who has a part of the day's to the end.
   */
  reach(person = false): Refusal | null {
    const { requests_day: most } = this.most
    if (this.column("requests") >= (person ? most : most - forThePerson(most)))
      return this.requestsNo()
    this.storage.sql.exec(
      "UPDATE limits_days SET requests=requests+1 WHERE day=?",
      this.today().day,
    )
    return null
  }
  /**
   * The programs of its jobs carried so many more bytes of the web today, or so many fewer than were
   * counted ahead. False once that is more than a day may; a number and nothing more.
   */
  carried(bytes: number): boolean {
    if (!Number.isSafeInteger(bytes)) throw new Error("that is no number of bytes")
    const before = this.column("web_bytes")
    this.storage.sql.exec(
      "UPDATE limits_days SET web_bytes=max(0, web_bytes+?) WHERE day=?",
      bytes,
      this.today().day,
    )
    // As the meter said it of this machine, where it did.
    const [had] = this.storage.sql
      .exec<{ own: string }>("SELECT own FROM limits_terms WHERE what='containers'")
      .toArray()
    const said = had && (JSON.parse(had.own) as OwnTerms | null)?.limits.container_day_mb
    const most = typeof said === "number" && said >= 0 ? said : this.most.container_day_mb
    return bytes < 0 || before < most * 1_000_000
  }
  /**
   * The browser's pages asked for so many more. Answers how many they may still ask for today, and why
   * none where that is none.
   */
  browsed(requests: number): { left: number; minute: number; why?: string } {
    const { browser_requests_day: most, browser_host_minute: minute } = this.most
    const { day } = this.today()
    this.storage.sql.exec(
      "UPDATE limits_days SET browser_requests=browser_requests+? WHERE day=?",
      requests,
      day,
    )
    const left = Math.max(0, most - this.column("browser_requests"))
    if (left > 0) return { left, minute }
    const { why } = this.refused({
      limit: "browser_requests_day",
      most,
      why: `The pages in your agents' browser have asked for ${some(most, "thing")} today, which is as many as they may, so it was closed. It works again from 00:00 UTC.`,
      until: (day + 1) * dayMs,
    })
    return { left, minute, why }
  }
  /**
   * Something begins to compute, `most` ms at the most: all of that counts until it is over, so that
   * what is cut off and never heard of again is counted too.
   */
  begins(id: string, isolate: string, most: number): void {
    const { day } = this.today()
    // One that lasted longer than any may was never heard of again.
    this.storage.sql.exec(
      "UPDATE limits_uses SET over=1 WHERE over=0 AND since<?",
      this.now() - (this.most.part_minutes + 1) * 60_000,
    )
    this.storage.sql.exec(
      "INSERT INTO limits_uses(id,isolate,day,since,most,counted) VALUES(?,?,?,?,?,?)",
      id,
      isolate,
      day,
      this.now(),
      most,
      most,
    )
    this.add(day, most, isolate)
  }
  /** It is over. Until Cloudflare says what it took, that is as long as it lasted. */
  over(id: string): void {
    const { sql } = this.storage
    const [use] = sql
      .exec<Use & { measured: number }>("SELECT * FROM limits_uses WHERE id=?", id)
      .toArray()
    if (!use) return
    if (use.measured === 1) {
      sql.exec("DELETE FROM limits_uses WHERE id=?", id)
      return
    }
    this.count(use, Math.min(use.most, Math.max(this.now() - use.since, 1)))
    sql.exec("UPDATE limits_uses SET over=1 WHERE id=?", id)
    this.returned()
  }
  private returned(): void {
    if (!this.wanted) return
    this.wanted = false
    this.back()
  }
  /**
   * What one use of an isolate took, as Cloudflare measured it. It does not say which one: of the same
   * isolate's any will do, as each is replaced once, what is left over is added, and the sum is the same.
   */
  measured(isolate: string, cpuMs: number): void {
    // Nothing takes nothing: it was not measured.
    if (!(cpuMs > 0) || !Number.isFinite(cpuMs)) return
    const { sql } = this.storage
    const [use] = sql
      .exec<Use>(
        "SELECT * FROM limits_uses WHERE isolate=? AND measured=0 ORDER BY over DESC, since LIMIT 1",
        isolate,
      )
      .toArray()
    if (!use) {
      // One that a script called of itself, beside what it was begun for.
      this.add(this.today().day, Math.ceil(cpuMs), isolate)
      return
    }
    this.count(use, Math.ceil(cpuMs))
    if (use.over === 1) sql.exec("DELETE FROM limits_uses WHERE id=?", use.id)
    else sql.exec("UPDATE limits_uses SET measured=1 WHERE id=?", use.id)
    this.returned()
  }
  private count(use: Use, ms: number): void {
    this.storage.sql.exec("UPDATE limits_uses SET counted=? WHERE id=?", ms, use.id)
    this.add(use.day, ms - use.counted, use.isolate)
  }
  /** To the day's computing, or to what jobs' own checks have of it. */
  private add(day: number, ms: number, isolate: string): void {
    const { sql } = this.storage
    const check = checkOf(isolate)
    if (!check) {
      sql.exec("UPDATE limits_days SET cpu_ms=cpu_ms+? WHERE day=?", ms, day)
      return
    }
    sql.exec(
      "INSERT INTO limits_checks(day,job,known,ms) VALUES(?,?,?,?) ON CONFLICT(day,job,known) DO UPDATE SET ms=ms+excluded.ms",
      day,
      check.job,
      check.known ? 1 : 0,
      ms,
    )
  }

  // ---- the shell's internet (shell/link.ts) ---------------------------------------------------

  private shellDay(): { day: number } & ShellDay {
    const day = dayOf(this.now())
    const { sql } = this.storage
    const read = () =>
      sql
        .exec<ShellDay & Record<string, number>>("SELECT * FROM limits_shell WHERE day=?", day)
        .toArray()[0]
    let row = read()
    if (!row) {
      for (const table of ["limits_shell", "limits_shell_hosts"])
        sql.exec(`DELETE FROM ${table} WHERE day<?`, day)
      sql.exec("INSERT INTO limits_shell(day) VALUES(?)", day)
      row = read()!
    }
    const minute = Math.floor(this.now() / 60_000)
    return row.minute === minute
      ? { ...row, day }
      : { ...row, day, minute, lines_minute: 0, ssh_minute: 0 }
  }
  private shellNo(limit: Limit, what: string, daily: boolean): string {
    const until = daily ? (dayOf(this.now()) + 1) * dayMs : null
    return this.refused({
      limit,
      most: this.most[limit],
      why: `The shell ${what}, which is as many as it may. ${daily ? "It goes on at 00:00 UTC." : "It goes on in a minute."}`,
      until,
    }).why
  }
  /** Why the shell may open no line now, with so many open; null when it may, and then it is counted. */
  shellLine(ssh: boolean, open: number): string | null {
    const { most } = this
    const now = this.shellDay()
    if (open >= most.shell_lines)
      return this.shellNo(
        "shell_lines",
        `has ${some(most.shell_lines, "connection")} open at the same time`,
        false,
      )
    if (now.lines >= most.shell_lines_day)
      return this.shellNo(
        "shell_lines_day",
        `has opened ${some(most.shell_lines_day, "connection")} today`,
        true,
      )
    if (now.lines_minute >= most.shell_lines_minute)
      return this.shellNo(
        "shell_lines_minute",
        `has opened ${some(most.shell_lines_minute, "connection")} in a minute`,
        false,
      )
    if (ssh && now.ssh >= most.shell_ssh_day)
      return this.shellNo(
        "shell_ssh_day",
        `has opened ${some(most.shell_ssh_day, "SSH connection")} today`,
        true,
      )
    if (ssh && now.ssh_minute >= most.shell_ssh_minute)
      return this.shellNo(
        "shell_ssh_minute",
        `has opened ${some(most.shell_ssh_minute, "SSH connection")} in a minute`,
        false,
      )
    const more = ssh ? 1 : 0
    this.storage.sql.exec(
      "UPDATE limits_shell SET lines=?, ssh=?, minute=?, lines_minute=?, ssh_minute=? WHERE day=?",
      now.lines + 1,
      now.ssh + more,
      now.minute,
      now.lines_minute + 1,
      now.ssh_minute + more,
      now.day,
    )
    return null
  }
  /** Why it may not reach this address, by its hash; null when it may. One that it reached today it may again. */
  shellHost(host: string, ssh: boolean): string | null {
    const { most } = this
    const { day } = this.shellDay()
    const { sql } = this.storage
    // Every address is counted among all, and one that SSH goes to among those as well.
    for (const [kind, limit, what] of [
      [0, "shell_hosts", "address"],
      ...(ssh ? [[1, "shell_ssh_hosts", "address"] as const] : []),
    ] as const) {
      if (
        sql.exec("SELECT 1 FROM limits_shell_hosts WHERE host=? AND ssh=?", host, kind).toArray()
          .length > 0
      )
        continue
      const { n } = sql
        .exec<{ n: number }>("SELECT count(*) AS n FROM limits_shell_hosts WHERE ssh=?", kind)
        .toArray()[0]!
      if (n >= most[limit])
        return this.shellNo(
          limit,
          `has reached ${many(most[limit])} ${what}${most[limit] === 1 ? "" : "es"} ${kind ? "by SSH " : ""}today`,
          true,
        )
      sql.exec("INSERT INTO limits_shell_hosts(host,ssh,day) VALUES(?,?,?)", host, kind, day)
    }
    return null
  }
  /** It carried so much more. Whether that was all for today. */
  shellCarried(bytes: number): boolean {
    // A sum that something was taken from, or that is no number, would be a day without a limit.
    if (!Number.isSafeInteger(bytes) || bytes < 0) throw new Error("that is no number of bytes")
    const { day, bytes: before } = this.shellDay()
    this.storage.sql.exec("UPDATE limits_shell SET bytes=? WHERE day=?", before + bytes, day)
    return this.shellSpent()
  }
  shellSpent(): boolean {
    const { most } = this
    const { bytes } = this.shellDay()
    if (bytes < most.shell_mb * 1_000_000) {
      if (bytes >= most.shell_mb * 1_000_000 * nearly)
        this.nearlySpent(
          "shell_mb",
          `The shell has carried ${many(most.shell_mb * nearly)} of the ${many(most.shell_mb)} MB that it may to and from the internet today. After that it has no internet until 00:00 UTC.`,
        )
      return false
    }
    this.refused({
      limit: "shell_mb",
      most: most.shell_mb,
      why: `The shell has carried ${many(most.shell_mb)} MB to and from the internet today, which is as much as it may. It goes on at 00:00 UTC.`,
      until: (dayOf(this.now()) + 1) * dayMs,
    })
    return true
  }

  /**
   * What this machine may of `what`, by the meter where it says so. While that doesn't answer, what it
   * said last holds for an hour, and then what `LIMITS` says. A 0 in it holds until the meter says
   * otherwise: what somebody switched off doesn't come back by a failure.
   */
  private async asked(what: keyof typeof ownLimits): Promise<{ may: Most; terms: OwnTerms }> {
    const { sql } = this.storage
    const now = this.now()
    const meter = this.env.METER as Reports | undefined
    let own: OwnTerms | null = null
    if (meter)
      try {
        own = await inTime(Promise.resolve(meter[what]!({ machine: this.machine })), 10_000)
        sql.exec(
          "INSERT INTO limits_terms(what,at,own) VALUES(?,?,?) ON CONFLICT(what) DO UPDATE SET at=excluded.at, own=excluded.own",
          what,
          now,
          JSON.stringify(own),
        )
      } catch (error) {
        // A binding has every name, and says only once it is called that there is none.
        if (!/does not implement|is not a function/.test(String(error))) {
          console.error(`the meter did not say what the ${what} may:`, String(error))
          const [had] = sql
            .exec<{ at: number; own: string }>("SELECT at,own FROM limits_terms WHERE what=?", what)
            .toArray()
          own = had ? (JSON.parse(had.own) as OwnTerms | null) : null
          if (own && had!.at <= now - holdsMs && !Object.values(own.limits).includes(0)) own = null
          // Of a time that is over: what was used in it is no part of what may be used now.
          if (own && own.until !== null && own.until <= now) own = null
        }
      }
    const day = new Date(now)
    const month = (of: number) => Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + of)
    const terms = own ?? { limits: {}, since: month(0), until: month(1) }
    const may: Record<string, number> = { ...this.most }
    for (const name of ownLimits[what]) {
      const said = terms.limits[name]
      if (typeof said === "number" && Number.isFinite(said) && said >= 0) may[name] = said
    }
    return { may: may as unknown as Most, terms }
  }

  /** How long it was open today, and in the days from `since` on. */
  private browserMs(since: number): { today: number; month: number } {
    const { day } = this.today()
    return this.storage.sql
      .exec<{ today: number; month: number }>(
        "SELECT coalesce(sum(CASE WHEN day=? THEN browser_ms END),0) AS today, coalesce(sum(CASE WHEN day>=? THEN browser_ms END),0) AS month FROM limits_days",
        day,
        dayOf(since),
      )
      .toArray()[0]!
  }
  /** Its browser was open for so much longer. Why it may not go on, or be opened, now; null when it may. */
  async browser(ms: number): Promise<string | null> {
    // Counted before anybody is asked: what is asked may fail.
    this.storage.sql.exec(
      "UPDATE limits_days SET browser_ms=browser_ms+? WHERE day=?",
      ms,
      this.today().day,
    )
    const { may, terms } = await this.asked("browser")
    const { browser_minutes: ofDay, browser_month_minutes: ofMonth } = may
    if (ofDay === 0) return "Your agents' browser is switched off here."
    if (ofMonth === 0) return "Your agents' browser has no time left here."
    const { today, month } = this.browserMs(terms.since)
    const period = dayOf(terms.since)
    const { until } = terms
    const inAll = until === null ? "in all" : "this month"
    // First what ends for longer.
    if (month >= ofMonth * 60_000)
      return this.refused(
        {
          limit: "browser_month_minutes",
          most: ofMonth,
          why: `Your agents' browser was open for ${some(ofMonth, "minute")} ${inAll}, and that is all it has. ${until === null ? "A plan has more." : `It works again on ${dateOf(until)}.`}`,
          until,
        },
        period,
      ).why
    if (today >= ofDay * 60_000)
      return this.refused({
        limit: "browser_minutes",
        most: ofDay,
        why: `Your agents' browser was open for ${some(ofDay, "minute")} today, and that is all for one day. It works again from 00:00 UTC.`,
        until: (dayOf(this.now()) + 1) * dayMs,
      }).why
    if (month >= ofMonth * 60_000 * nearly)
      this.nearlySpent(
        "browser_month_minutes",
        `Your agents' browser was open for ${many(Math.floor(month / 60_000))} of the ${some(ofMonth, "minute")} it has ${inAll}. After that it is closed${until === null ? ", and a plan has more" : ` until ${dateOf(until)}`}.`,
        ofMonth,
        period,
      )
    if (today >= ofDay * 60_000 * nearly)
      this.nearlySpent(
        "browser_minutes",
        `Your agents' browser was open for ${many(Math.floor(today / 60_000))} of the ${some(ofDay, "minute")} it has for today. After that it is closed until 00:00 UTC.`,
        ofDay,
      )
    return null
  }

  /** For how many minutes it was open, and may be: today, and in the month where that is the narrower. */
  async browserToday(): Promise<BrowserTime> {
    const { may, terms } = await this.asked("browser")
    const { browser_minutes: most, browser_month_minutes: ofMonth } = may
    const used = this.browserMs(terms.since)
    const minutes = (ms: number, of: number) => Math.min(of, Math.ceil(ms / 60_000))
    return {
      minutes: minutes(used.today, most),
      most,
      month:
        ofMonth < most * 31
          ? { minutes: minutes(used.month, ofMonth), most: ofMonth, until: terms.until }
          : null,
    }
  }

  /**
   * The person hears while there is still some left, once a day, or in the time that began on `day`; the
   * deployment hears of the end alone.
   */
  private nearlySpent(limit: Limit, why: string, most = this.most[limit], day?: number): void {
    void this.once(
      `person:${limit}:nearly`,
      () => this.tell({ limit, most, why, until: null, nearly: true }),
      day,
    )
  }

  // ---- containers (box/box.ts) ----------------------------------------------------------------

  /** What containers may now, by the meter where it says so, and what they used of it. */
  private containers({ may, terms }: { may: Most; terms: OwnTerms }) {
    // One that goes on is counted for all that it may still take, or several at once would take it twice.
    const { ms } = this.storage.sql
      .exec<{ ms: number }>(
        "SELECT coalesce(sum(max(0, coalesce(ended,until)-max(since,?))),0) AS ms FROM limits_boxes WHERE coalesce(ended,until)>?",
        terms.since,
        terms.since,
      )
      .toArray()[0]!
    const { over, open } = this.storage.sql
      .exec<{ over: number; open: number }>(
        "SELECT coalesce(sum(CASE WHEN ended IS NULL THEN 0 ELSE max(0, ended-max(since,?)) END),0) AS over, count(*)-count(ended) AS open FROM limits_boxes WHERE coalesce(ended,until)>?",
        terms.since,
        terms.since,
      )
      .toArray()[0]!
    // Said once in the time that it is for; that it is switched off, once a day.
    const period = may.container_minutes === 0 ? undefined : dayOf(terms.since)
    const history =
      terms.since === 0
        ? (this.storage.sql
            .exec<{ ms: number }>("SELECT ms FROM limits_box_history WHERE id=1")
            .toArray()[0]?.ms ?? 0)
        : 0
    return { may, terms, ms: ms + history, over: over + history, open, period }
  }
  /** Why no run may have a container now, for one that is due; null when it may. Nothing is counted. */
  async mayBox(): Promise<Refusal | null> {
    const { may, terms, over, period } = this.containers(await this.asked("containers"))
    return over >= may.container_minutes * 60_000 - leastMs
      ? this.refused(boxesSpent(may, terms.until), period)
      : null
  }
  /**
   * A run is to have a container: what it may, or why none now. It is on the books from before it is
   * there, for as long as it may last, and until somebody says that it ended.
   */
  async boxOpens(run: string): Promise<BoxTerms | Refusal> {
    // Read the reservations after the last await so simultaneous runs cannot take the same place.
    const { may, terms, ms, over, open, period } = this.containers(await this.asked("containers"))
    const had = this.storage.sql
      .exec<{ id: string; until: number; size: number; ends: number; pending: number }>(
        "SELECT id,until,size,ends,pending FROM limits_boxes WHERE run=? AND ended IS NULL",
        run,
      )
      .toArray()[0]
    if (had?.ends || had?.pending)
      return {
        limit: "containers_at_once",
        why: had.pending
          ? "waiting for a container reservation"
          : "the container that this run had is being ended",
        until: null,
        soon: true,
      }
    const rest = {
      requests: may.container_requests,
      hosts: may.container_hosts,
      bytes: may.container_mb * 1_000_000,
    }
    if (had) return { id: had.id, until: had.until, size: had.size, ...rest }
    const { used } = this.storage.sql
      .exec<{ used: number }>(
        "SELECT coalesce(sum(ended-since),0) AS used FROM limits_boxes WHERE run=?",
        run,
      )
      .toArray()[0]!
    const left = may.container_run_minutes * 60_000 - used
    if (used > 0 && left < leastOfRunMs)
      return {
        limit: "container_run_minutes",
        why: `The programs of one run may go on for ${some(may.container_run_minutes, "minute")} here, all together, and those of this run have.`,
        until: null,
      }
    const all = may.container_minutes * 60_000
    if (over >= all - leastMs) return this.refused(boxesSpent(may, terms.until), period)
    if (open >= may.containers_at_once || ms >= all - leastMs)
      return {
        limit: "containers_at_once",
        why: `${some(may.containers_at_once, "run")} of jobs may run programs at the same time here, and as many do. The next one begins as soon as one of them ends.`,
        until: null,
        soon: true,
      }
    if (over >= all * nearly)
      this.nearlySpent(
        "container_minutes",
        `Jobs have run programs here for ${many(Math.floor(over / 60_000))} of the ${some(may.container_minutes, "minute")} that they may. After that they can't${terms.until === null ? "" : ` until ${dateOf(terms.until)}`}.`,
        may.container_minutes,
        period,
      )
    const box = {
      id: crypto.randomUUID(),
      until: this.now() + Math.min(left, all - ms),
      size: Math.min(Math.max(Math.floor(may.container_size), 1), sizes.length),
    }
    this.storage.sql.exec(
      "INSERT INTO limits_boxes(id,run,since,until,size,pending) VALUES(?,?,?,?,?,1)",
      box.id,
      run,
      this.now(),
      box.until,
      box.size,
    )
    const no = await this.noRoomFor(box, terms)
    if (no === null) {
      this.storage.sql.exec("UPDATE limits_boxes SET pending=0 WHERE id=?", box.id)
      return { ...box, ...rest }
    }
    this.boxEnded(box.id, 0)
    return { limit: "container_minutes", until: null, ...no }
  }
  /**
   * Why the deployment has no room for one of this machine's now, as it says it. Where it can't be asked,
   * one whose terms say that the deployment holds room for them (`container_room`) does not begin, and is
   * asked for again as one that waits for a place (`soon`); any other begins.
   */
  private async noRoomFor(
    box: {
      id: string
      until: number
      size: number
    },
    terms: OwnTerms,
  ): Promise<{ why: string; soon?: true } | null> {
    const meter = this.env.METER as Reports | undefined
    if (!meter) return null
    const { id, size } = box
    const seconds = Math.max(1, Math.ceil((box.until - this.now()) / 1000))
    try {
      const { machine } = this
      const why = await inTime(
        Promise.resolve(meter.containing!({ machine, id, seconds, size })),
        10_000,
      )
      return why === null ? null : { why }
    } catch (error) {
      if ((terms.limits as { container_room?: number }).container_room !== 1) return null
      console.error("the meter did not say whether there is room for a container:", String(error))
      return {
        why: "Throne could not ask whether there is room for free programs right now. Try again in a few minutes.",
        soon: true,
      }
    }
  }
  /** It is over, since `at`, or never began. Said twice, the first is true. */
  boxEnded(id: string, at = this.now()): void {
    this.storage.sql.exec(
      "UPDATE limits_boxes SET ended=max(since,min(until,?)) WHERE id=? AND ended IS NULL",
      at,
      id,
    )
  }
  /**
   * The site switched them off. While the meter doesn't answer, that stands, and not what it said before:
   * a 0 holds until it says otherwise (`asked`).
   */
  boxesOff(): void {
    this.storage.sql.exec(
      "INSERT INTO limits_terms(what,at,own) VALUES('containers',?1,?2) ON CONFLICT(what) DO UPDATE SET at=excluded.at, own=excluded.own",
      this.now(),
      JSON.stringify({
        limits: { container_minutes: 0 },
        since: 0,
        until: null,
      } satisfies OwnTerms),
    )
  }
  /** Whether this one is still wanted: asked just before it is started. */
  boxStands(id: string): boolean {
    return (
      this.storage.sql
        .exec(
          "SELECT 1 FROM limits_boxes WHERE id=? AND ended IS NULL AND ends=0 AND pending=0",
          id,
        )
        .toArray().length > 0
    )
  }
  /**
   * The containers of this run, or of all, are to be ended, and with `whole` nothing is to be left of the
   * run in their object. It is on the books until it is done (`boxesToEnd`).
   */
  boxesEnd(run: string | null, whole: boolean): void {
    this.storage.sql.exec(
      `UPDATE limits_boxes SET ends=max(ends,?1) WHERE ${whole ? "(ended IS NULL OR kept=1)" : "ended IS NULL"} AND (?2 IS NULL OR run=?2)`,
      whole ? 2 : 1,
      run,
    )
  }
  /** The runs whose container, or what is kept of them beside it, is still to be ended. */
  boxesToEnd(): Array<{ readonly run: string; readonly whole: boolean }> {
    return this.storage.sql
      .exec<{ run: string; ends: number }>(
        "SELECT run, max(ends) AS ends FROM limits_boxes WHERE (ends>0 AND ended IS NULL) OR (ends=2 AND kept=1) GROUP BY run",
      )
      .toArray()
      .map(({ run, ends }) => ({ run, whole: ends === 2 }))
  }
  /** It is done: the run has no container, and with `whole` nothing else there. */
  boxesOver(run: string, whole: boolean): void {
    const { sql } = this.storage
    sql.exec(
      "UPDATE limits_boxes SET ended=max(since,min(until,?)) WHERE run=? AND ended IS NULL AND ends>0",
      this.now(),
      run,
    )
    if (whole) sql.exec("UPDATE limits_boxes SET kept=0 WHERE run=?", run)
  }
  /** Those that are thought to be there. Each is asked after next once this was called. */
  boxesOpen(): Array<{ readonly id: string; readonly run: string }> {
    this.asksBoxes = undefined
    return this.storage.sql
      .exec<{ id: string; run: string }>(
        "SELECT id,run FROM limits_boxes WHERE ended IS NULL AND ends=0",
      )
      .toArray()
  }
  /**
   * What was found of one. "unknown": its object has not heard of it, which it may still in a moment.
   * One that is not there any more ended `at`, or when it was last seen.
   */
  boxFound(id: string, how: "there" | "unknown" | { readonly at: number | null }): void {
    const { sql } = this.storage
    if (how === "there")
      return void sql.exec("UPDATE limits_boxes SET seen=? WHERE id=?", this.now(), id)
    const { since, seen } = sql
      .exec<{ since: number; seen: number | null }>(
        "SELECT since,seen FROM limits_boxes WHERE id=?",
        id,
      )
      .toArray()[0]!
    if (how === "unknown" && this.now() - since < 3 * boxAskMs) return
    this.boxEnded(id, (how === "unknown" ? null : how.at) ?? seen ?? since)
  }
  /** Nobody could say for so long after its time, or nobody is there to ask any more: it ended then. */
  boxesLost(after: number): void {
    this.storage.sql.exec(
      "UPDATE limits_boxes SET ended=until, kept=0 WHERE ended IS NULL AND until<?",
      this.now() - after,
    )
  }
  /** Tells the deployment how long each was there. Never rejects. */
  async tellBoxes(): Promise<void> {
    const { sql } = this.storage
    const meter = this.env.METER as Reports | undefined
    for (const { id, since, ended, size } of sql
      .exec<{ id: string; since: number; ended: number; size: number }>(
        "SELECT id,since,ended,size FROM limits_boxes WHERE ended IS NOT NULL AND told=0",
      )
      .toArray()) {
      if (meter)
        try {
          const seconds = Math.ceil((ended - since) / 1000)
          const { machine } = this
          await inTime(
            Promise.resolve(meter.contained!({ machine, id, since, seconds, size })),
            10_000,
          )
        } catch (error) {
          if (!/does not implement|is not a function/.test(String(error))) {
            console.error("the meter did not hear of a container:", String(error))
            return
          }
        }
      sql.exec("UPDATE limits_boxes SET told=1 WHERE id=?", id)
    }
    // Lifetime allowances still count the time after individual run records expire.
    const before = this.now() - 400 * dayMs
    sql.exec(
      `INSERT INTO limits_box_history(id,ms)
      SELECT 1, sum(ended-since) FROM limits_boxes WHERE told=1 AND ended<? HAVING count(*)>0
      ON CONFLICT(id) DO UPDATE SET ms=ms+excluded.ms`,
      before,
    )
    sql.exec("DELETE FROM limits_boxes WHERE told=1 AND ended<?", before)
  }
  /** When containers are looked at next: while one is there, or something of one is still to be done. */
  boxesOwe(): number | undefined {
    const { owed } = this.storage.sql
      .exec<{ owed: number }>(
        "SELECT count(*) AS owed FROM limits_boxes WHERE ended IS NULL OR told=0 OR (ends=2 AND kept=1)",
      )
      .toArray()[0]!
    if (owed === 0) return (this.asksBoxes = undefined)
    // The first time that was said stands: whoever asks again puts it off no further.
    return (this.asksBoxes ??= this.now() + boxAskMs)
  }
  private asksBoxes: number | undefined
  private refused(no: Reached, day?: number): Refusal {
    void this.reached(no, day)
    return { limit: no.limit, why: no.why, until: no.until }
  }
  /**
   * A limit is reached: said once a day, or in the time that began on `day`, to the person and to the
   * deployment. Never rejects.
   */
  async reached(of: Reached, day?: number): Promise<void> {
    await Promise.all([
      this.once(`person:${of.limit}`, () => this.tell(of), day),
      this.once(`deployment:${of.limit}`, () => this.report(of), day),
    ])
  }
  private async once(
    name: string,
    work: () => Promise<void>,
    day = dayOf(this.now()),
  ): Promise<void> {
    const { sql } = this.storage
    if (
      sql.exec("SELECT 1 FROM limits_told WHERE name=? AND day=?", name, day).toArray().length > 0
    )
      return
    // Marked first: what is refused meanwhile says it no second time.
    sql.exec(
      "INSERT INTO limits_told(name,day) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET day=excluded.day",
      name,
      day,
    )
    try {
      await work()
    } catch (error) {
      // The next one that is refused says it.
      sql.exec("DELETE FROM limits_told WHERE name=?", name)
      console.error("a limit was not told:", String(error))
    }
  }
  /** A browser would not close: the deployment hears it, once a day. */
  async unclosed(): Promise<void> {
    console.error(JSON.stringify({ throne: "a browser was not closed", machine: this.machine }))
    await this.once("deployment:browser_close", () =>
      this.report({ limit: "browser_close" as Limit, most: 0, why: "", until: null }),
    )
  }
  private async report({ limit, most, until }: Reached): Promise<void> {
    const { machine } = this
    const meter = this.env.METER as Reports | undefined
    if (meter) {
      try {
        // A binding has every name, and says only once it is called that there is none.
        await inTime(Promise.resolve(meter.limited!({ machine, limit, most, until })), 10_000)
        return
      } catch (error) {
        if (!/does not implement|is not a function/.test(String(error))) throw error
      }
    }
    console.warn(JSON.stringify({ throne: "limit reached", machine, limit, most, until }))
  }
}
