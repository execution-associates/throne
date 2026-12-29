// What the cloud's agents are kept in, beside throne's own tables (db/sqlite.ts makes and grows them).
import { channelTables } from "../bots/tables.ts"

export const agentTables = [
  // Its terminal, as herdr-core would report it (core.ts).
  `CREATE TABLE cloud_agents (
  "address" TEXT PRIMARY KEY,
  "sdk" TEXT NOT NULL,
  "session" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "labels" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "status_ms" INTEGER NOT NULL,
  "turn" INTEGER NOT NULL DEFAULT 0,
  "created_ms" INTEGER NOT NULL
)`,
  // Its conversation, which outlives the terminal: resumed, it is another terminal's.
  `CREATE TABLE cloud_sessions (
  "id" TEXT PRIMARY KEY,
  "model" TEXT NOT NULL,
  "effort" TEXT NOT NULL,
  "tools" TEXT NOT NULL DEFAULT ('[]'),
  "allowed" TEXT NOT NULL DEFAULT ('[]'),
  "going" INTEGER NOT NULL DEFAULT 0,
  "steps" INTEGER NOT NULL DEFAULT 0,
  "tries" INTEGER NOT NULL DEFAULT 0,
  "cut_before" INTEGER NOT NULL DEFAULT 0,
  "alone" INTEGER NOT NULL DEFAULT 0,
  "depth" INTEGER NOT NULL DEFAULT 0,
  "ratio" REAL NOT NULL DEFAULT 0,
  "links" INTEGER NOT NULL DEFAULT 0,
  "since" INTEGER NOT NULL DEFAULT 0,
  "summary" TEXT
)`,
  // Each line of it, as Claude Code writes a transcript's.
  `CREATE TABLE cloud_lines (
  "session" TEXT NOT NULL,
  "n" INTEGER NOT NULL,
  "record" TEXT NOT NULL,
  PRIMARY KEY (session, n)
)`,
  // What was said to it and it has not read yet.
  `CREATE TABLE cloud_inputs (
  "id" INTEGER PRIMARY KEY AUTOINCREMENT,
  "session" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  "by" TEXT NOT NULL DEFAULT ('other')
)`,
  // Which conversation is a bot's own (bots/bots.ts), and which are its with somebody else.
  `CREATE TABLE cloud_bots (
  "bot" TEXT PRIMARY KEY,
  "session" TEXT NOT NULL
)`,
  `CREATE TABLE cloud_talks (
  "bot" TEXT NOT NULL,
  "person" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "session" TEXT NOT NULL,
  PRIMARY KEY (bot, person)
)`,
  // What a bot asked the person in a conversation with somebody else, where the answer belongs.
  `CREATE TABLE cloud_talk_asks (
  "ask" TEXT PRIMARY KEY,
  "bot" TEXT NOT NULL,
  "person" TEXT NOT NULL,
  "name" TEXT NOT NULL
)`,
  ...channelTables,
  // The web addresses that the person typed to it, and that the pages it read gave it (turns.ts).
  `CREATE TABLE cloud_given (
  "id" INTEGER PRIMARY KEY AUTOINCREMENT,
  "session" TEXT NOT NULL,
  "urls" TEXT NOT NULL,
  "typed" INTEGER NOT NULL DEFAULT 0
)`,
  // How many agents and jobs lead to a run that one of them started (who.ts).
  `CREATE TABLE cloud_runs (
  "run" TEXT PRIMARY KEY,
  "depth" INTEGER NOT NULL
)`,
  // The jobs that an agent made, or changed what they do or what starts them, and how deep it was.
  `CREATE TABLE cloud_jobs (
  "job" TEXT PRIMARY KEY,
  "depth" INTEGER NOT NULL
)`,
  // The tool calls of its last message, until each has its result: how far each one got.
  `CREATE TABLE cloud_calls (
  "session" TEXT NOT NULL,
  "n" INTEGER NOT NULL,
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "input" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "result" TEXT,
  "bad" INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (session, n)
)`,
]
