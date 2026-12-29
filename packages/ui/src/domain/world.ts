// What the app knows of throne, as one value: each part comes from its own
// endpoint and is kept whole in the root component, so the views stay pure
// functions of it. Parts the
// server cannot answer yet are absent here and drawn as "not available yet"
// by the screen that wants them (see `client.ts`).
import {
  Bot,
  Changes,
  Machine,
  Meeting,
  ModelSettings,
  Parked,
  Project,
  Provider,
  Terminal,
} from "@throne/protocol"
import { Schema } from "effect"
import { Ask } from "./chat.ts"
import { FrontMachine, OtherMachine, PageKept } from "./others.ts"
import { ChatEvent } from "./transcript.ts"

/** One quota window, as `GET /api/usage` reports it */
export const UsageLimit = Schema.Struct({
  label: Schema.String,
  percent: Schema.Number,
  resetsAt: Schema.optionalKey(Schema.String),
  countdown: Schema.optionalKey(Schema.Boolean),
  elapsedPct: Schema.Number,
  /** How long the window is, so elapsed and the countdown tick live between readings. */
  windowMs: Schema.optionalKey(Schema.Number),
  /** A dollar grant (the plan's monthly API credits): what remains, and whose spend it counts. */
  amount: Schema.optionalKey(
    Schema.Struct({
      remainingUsd: Schema.Number,
      grantUsd: Schema.Number,
      source: Schema.Literals(["organization", "throne"]),
      error: Schema.optionalKey(Schema.String),
    }),
  ),
})
export type UsageLimit = typeof UsageLimit.Type

export const UsageProvider = Schema.Struct({
  name: Schema.String,
  plan: Schema.optionalKey(Schema.String),
  limits: Schema.Array(UsageLimit),
  /** When the figures were read: the server repeats its last ones while it cannot read new ones. */
  asOf: Schema.optionalKey(Schema.String),
  err: Schema.optionalKey(Schema.String),
  /** Whether the footer shows it: Settings › Appearance picks. */
  shown: Schema.optionalKey(Schema.Boolean),
})
export type UsageProvider = typeof UsageProvider.Type

/** What uses most of one of the machine's resources, the largest first. */
export const HostTopList = Schema.Struct({
  asOf: Schema.String,
  rows: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      detail: Schema.optionalKey(Schema.String),
      percent: Schema.Number,
      bytes: Schema.optionalKey(Schema.Number),
    }),
  ),
  err: Schema.optionalKey(Schema.String),
})
export type HostTopList = typeof HostTopList.Type

/** How much of the server's machine is in use, as percents. */
export const HostStats = Schema.Struct({
  cpu: Schema.Number,
  ram: Schema.Number,
  disk: Schema.Number,
  /** How much there is of each: the cores, and RAM and the disk in bytes. */
  total: Schema.optionalKey(
    Schema.Struct({ cores: Schema.Number, ram: Schema.Number, disk: Schema.Number }),
  ),
  /** What uses most of each; one is absent while the server first reads it. */
  top: Schema.optionalKey(
    Schema.Struct({
      cpu: Schema.optionalKey(HostTopList),
      ram: Schema.optionalKey(HostTopList),
      disk: Schema.optionalKey(HostTopList),
    }),
  ),
})
export type HostStats = typeof HostStats.Type

/**
 * One question of Claude Code's AskUserQuestion, which carries up to four,
 * each single or multi-select. herdr-core's status holds only the first;
 * the full set needs the server to report it (`questions` on a terminal's
 * status, owed).
 */
export const AskQuestion = Schema.Struct({
  header: Schema.String,
  text: Schema.String,
  options: Schema.Array(Schema.String),
  multi: Schema.Boolean,
})
export type AskQuestion = typeof AskQuestion.Type

/**
 * An agent's session as far as it has been read: its transcript's records,
 * the chat they make, and the cursor the next page starts from.
 */
export const Transcript = Schema.Struct({
  state: Schema.Literals(["unknown", "present", "absent"]),
  records: Schema.Array(Schema.Unknown),
  events: Schema.Array(ChatEvent),
  cursor: Schema.String,
  /**
   * Where the records shown begin, to read further back from (a chat opens on
   * the newest page); null or absent once the first record is shown.
   */
  older: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** An earlier page is on its way. */
  loadingOlder: Schema.optionalKey(Schema.Boolean),
  /**
   * How many events earlier pages have added in front of the first one read:
   * an event's index less this is its place for good, so a row keeps its key
   * (and its element) as pages arrive above it and the reader stays put.
   */
  base: Schema.optionalKey(Schema.Number),
  /** Pages read back in a row without a turn's start showing yet; capped, so one gesture never reads the whole file. */
  chained: Schema.optionalKey(Schema.Number),
})
export type Transcript = typeof Transcript.Type

/** Whether a source has answered: not yet, it is there, or the server has no such endpoint. */
export const Availability = Schema.Literals(["unknown", "present", "absent"])
export type Availability = typeof Availability.Type

export const World = Schema.Struct({
  /** Whether herdr-core is connected, and this machine's name in it. */
  connected: Schema.Boolean,
  core: Schema.String,
  /** Whether the fleet stream has delivered once: until then nothing is known to be gone. */
  fleetLoaded: Schema.Boolean,
  terminals: Schema.Array(Terminal),
  /** What the page may offer where throne is on no machine (domain/can.ts). */
  can: Schema.optionalKey(Schema.Array(Schema.String)),
  /** The fleet's `news`, where throne says when to read and the clock does not (domain/news.ts). */
  news: Schema.optionalKey(Schema.Number),
  bots: Schema.Array(Bot),
  botsLoaded: Schema.Boolean,
  /** Whether throne has answered for its providers and its projects: until then an empty list means not read yet. */
  providersLoaded: Schema.optionalKey(Schema.Boolean),
  projectsLoaded: Schema.optionalKey(Schema.Boolean),
  /** The bots' asks chat holds for the person: open, or dropped a moment ago. */
  asks: Schema.Array(Ask),
  /** A newer read, stream event or settlement invalidates an outstanding Inbox snapshot. */
  askRev: Schema.Number,
  /** The machine in front and those beside it, on a page that has several (machines/). */
  front: Schema.optionalKey(FrontMachine),
  others: Schema.optionalKey(Schema.Array(OtherMachine)),
  /** All of them, the one in front too, in the person's order. */
  machineOrder: Schema.optionalKey(Schema.Array(Schema.String)),
  machineNames: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  page: Schema.optionalKey(PageKept),
  /** Agents archived on the machines beside this one, where every machine's are drawn (together.ts). */
  parkedOn: Schema.optionalKey(
    Schema.Array(Schema.Struct({ machine: Schema.String, away: Schema.Boolean, parked: Parked })),
  ),
  /** Asks settled lately, bots' and agents', newest first: Done's. */
  closedAsks: Schema.Array(Ask),
  chat: Availability,
  /** The archived agents, and the deleted ones (`deletedMs`), which Done leaves out. */
  parked: Schema.Array(Parked),
  models: Schema.NullOr(ModelSettings),
  providers: Schema.Array(Provider),
  machines: Schema.Array(Machine),
  projects: Schema.Array(Project),
  usage: Schema.Array(UsageProvider),
  usageAvailable: Availability,
  /** The CPU, RAM and disk of the machine throne runs on, read with usage. */
  host: Schema.NullOr(HostStats),
  /** The next meeting on the person's calendar, when throne is set up with one (`calendar`). */
  meeting: Schema.NullOr(Meeting),
  calendar: Availability,
  /** What each agent's folder has changed, read for the agent on screen. */
  changes: Schema.Record(Schema.String, Changes),
  /** Agents' sessions as chats, read for the agent on screen, by address. */
  transcripts: Schema.Record(Schema.String, Transcript),
  /**
   * Agents whose dialog was answered here, by address, while herdr-core still
   * reports it: out of the Inbox and their cards gone, their status untouched
   * until herdr-core moves on (set by the screen, never by the server).
   */
  answering: Schema.optionalKey(Schema.Array(Schema.String)),
})
export type World = typeof World.Type

export const emptyWorld: World = {
  connected: false,
  core: "",
  fleetLoaded: false,
  terminals: [],
  bots: [],
  botsLoaded: false,
  asks: [],
  askRev: 0,
  closedAsks: [],
  chat: "unknown",
  parked: [],
  models: null,
  providers: [],
  machines: [],
  projects: [],
  usage: [],
  usageAvailable: "unknown",
  host: null,
  meeting: null,
  calendar: "unknown",
  changes: {},
  transcripts: {},
}
