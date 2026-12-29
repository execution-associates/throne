// What is kept of the ways to a bot from outside (channels.ts).
export const channelTables = [
  // `secret` is sealed: the channel's token, and what its requests are known by.
  `CREATE TABLE cloud_channels (
  "id" TEXT PRIMARY KEY,
  "bot" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "secret" TEXT NOT NULL,
  "enabled" INTEGER NOT NULL DEFAULT 1,
  "created" INTEGER NOT NULL,
  "problem" TEXT
)`,
  // Who wrote there, by what they are called there; \`person\` is who they are in the chat, once let in.
  `CREATE TABLE cloud_callers (
  "channel" TEXT NOT NULL,
  "outside" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "person" TEXT,
  "device" TEXT,
  "said" TEXT,
  "sent" INTEGER NOT NULL DEFAULT 0,
  "retry" INTEGER,
  "tries" INTEGER NOT NULL DEFAULT 0,
  "asked" INTEGER NOT NULL,
  "ask" TEXT,
  PRIMARY KEY (channel, outside)
)`,
]
