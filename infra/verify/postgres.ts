// A throwaway Postgres 17 in the sandbox, for the tests that run on a Postgres
// server (THRONE_TEST_DATABASE_URL). Runs inside the sandbox, never on the host:
// installs Postgres there once (the PGDG apt repository), makes a cluster in
// memory (/dev/shm/pgtest; on disk where memory is short) that trusts every local connection and listens on 127.0.0.1:5433
// only, and starts it unless it runs. `bun infra/verify/postgres.ts` prints
// the URL the tests take. As root (a claude.ai cloud session, which is its own
// sandbox) the cluster is the postgres user's, since Postgres refuses root.
import { existsSync, statfsSync, statSync } from "node:fs"
import { join } from "node:path"

const bin = "/usr/lib/postgresql/17/bin"
const port = 5433
const fast = [
  "fsync=off",
  "synchronous_commit=off",
  "full_page_writes=off",
  "wal_level=minimal",
  "max_wal_senders=0",
  "autovacuum=off",
]
  .map((one) => `-c ${one}`)
  .join(" ")

const sh = (argv: Array<string>) => {
  const ran = Bun.spawnSync(argv, { stdin: "ignore", stdout: "ignore", stderr: "inherit" })
  if (ran.exitCode !== 0) throw new Error(`${argv.join(" ")} failed (exit ${ran.exitCode})`)
}

const root = process.getuid?.() === 0
const sudo = root ? [] : ["sudo", "-n"]
const asOwner = root ? ["runuser", "-u", "postgres", "--"] : []

/** Installs, makes and starts the sandbox's Postgres as needed; its URL. */
export const ensurePostgres = (): string => {
  const disk = join(root ? "/var/lib/postgresql" : (process.env.HOME ?? ""), "pgtest")
  // Each test makes and drops a database, which is mostly writing files.
  const memory = existsSync("/dev/shm") ? statfsSync("/dev/shm") : undefined
  const roomy = memory !== undefined && memory.bavail * memory.bsize > 4 * 1024 ** 3
  const data = roomy ? "/dev/shm/pgtest" : disk
  if (!existsSync(`${bin}/postgres`)) {
    sh([...sudo, "apt-get", "update", "-qq"])
    sh([...sudo, "apt-get", "install", "-y", "-q", "postgresql-common"])
    sh([...sudo, "/usr/share/postgresql-common/pgdg/apt.postgresql.org.sh", "-y"])
    sh([...sudo, "apt-get", "install", "-y", "-q", "postgresql-17"])
  }
  const version = join(data, "PG_VERSION")
  if (!existsSync(version) || statSync(version).size === 0)
    sh([...asOwner, `${bin}/initdb`, "-D", data, "-U", "dev", "--auth=trust", "-E", "UTF8"])
  const status = Bun.spawnSync([...asOwner, `${bin}/pg_ctl`, "-D", data, "status"], {
    stdout: "ignore",
    stderr: "ignore",
  })
  if (status.exitCode !== 0) {
    // One on disk from a checkout of before holds the port.
    if (data !== disk && existsSync(join(disk, "postmaster.pid")))
      Bun.spawnSync([...asOwner, `${bin}/pg_ctl`, "-D", disk, "-m", "immediate", "-w", "stop"], {
        stdout: "ignore",
        stderr: "ignore",
      })
    // Fast and unsafe on a crash (fsync off): it holds nothing but test databases.
    sh([
      ...asOwner,
      `${bin}/pg_ctl`,
      "-D",
      data,
      "-l",
      `${data}/log`,
      "-w",
      "-o",
      `-k ${data} -c listen_addresses=127.0.0.1 -p ${port} -c max_connections=400 ${fast}`,
      "start",
    ])
  }
  return `postgresql://dev@127.0.0.1:${port}/postgres`
}

if (import.meta.main) console.log(ensurePostgres())
