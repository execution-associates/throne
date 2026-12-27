import { afterEach, beforeEach, expect, test } from "bun:test"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { chooseDatabase, detectRuntime, urlOf, type DatabaseSettings } from "./database.ts"
import { firstDeployEnv } from "./first-deploy-env.ts"
import { checksumOf, platformOf } from "./published.ts"

const URL = "THRONE_ENV_THRONE_DATABASE_URL"
const settings = (env: Record<string, string>): DatabaseSettings => {
  const choice = chooseDatabase(env)
  if (choice.kind !== "managed") throw new Error("not managed")
  return choice.settings
}

test("a Postgres you name is used, and nothing is made", () => {
  const url = "postgresql://me@db.example.com/throne"
  expect(chooseDatabase({ [URL]: url, THRONE_DB_NAME: "" })).toEqual({ kind: "yours", url })
})

test("with none named the deploy makes one, on whatever the host runs", () => {
  const choice = chooseDatabase({ [URL]: "" })
  expect(choice).toMatchObject({ kind: "managed", runtime: undefined })
  expect(urlOf(settings({}))).toBe("postgresql://throne@127.0.0.1:5432/throne")
})

test("an install that names its isb database keeps it, with its URL given too", () => {
  const url = "postgresql://lasso@127.0.0.1:5432/lasso" // former-name
  const env = { THRONE_DB_NAME: "lasso-db", [URL]: url } // former-name
  expect(chooseDatabase(env)).toMatchObject({ kind: "managed", runtime: "isb" })
  expect(urlOf(settings(env))).toBe(url)
})

test("a name and a URL that disagree are refused", () => {
  expect(() => chooseDatabase({ THRONE_DB_NAME: "one", [URL]: "postgresql://x@y/z" })).toThrow(
    "names another database",
  )
})

test("a setting that is not a plain word is refused", () => {
  expect(() => chooseDatabase({ THRONE_DB_USER: "a'; rm -rf /" })).toThrow("not allowed")
  expect(() => chooseDatabase({ THRONE_DB_PORT: "70000" })).toThrow("not a port")
  expect(() => chooseDatabase({ THRONE_DB_RUNTIME: "podman" })).toThrow("isb or docker")
})

// The host's side, against stand-ins for its docker and isb.
let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "throne-detect-"))
  mkdirSync(join(dir, "bin"))
  for (const tool of ["id", "env"])
    Bun.spawnSync(["ln", "-s", Bun.which(tool)!, join(dir, "bin", tool)])
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const stub = (name: string, body: string) => {
  const path = join(dir, "bin", name)
  writeFileSync(path, `#!/bin/sh\n${body}\n`)
  chmodSync(path, 0o755)
}
const detect = () => {
  const ran = Bun.spawnSync([Bun.which("sh")!, "-c", detectRuntime(settings({}))], {
    env: { PATH: join(dir, "bin"), HOME: dir, ISB_BIN: join(dir, "bin/isb") },
  })
  return ran.exitCode === 0 ? ran.stdout.toString().trim() : `refused: ${ran.stderr.toString()}`
}
const dockerWith = (database: boolean) =>
  stub("docker", `[ "$1" = info ] && exit 0; exit ${database ? 0 : 1}`)

test("the host's isb is used, else its Docker", () => {
  dockerWith(false)
  expect(detect()).toBe("docker")
  stub("isb", "exit 0")
  expect(detect()).toBe("isb")
})

test("a Docker database stays the one used once the host has isb too", () => {
  dockerWith(true)
  stub("isb", "exit 0")
  expect(detect()).toBe("docker")
})

test("one that is installed and does not answer is not passed over for the other", () => {
  stub("docker", "exit 1")
  stub("isb", "exit 0")
  expect(detect()).toContain("Docker is installed but does not answer")
  dockerWith(false)
  stub("isb", "exit 1")
  expect(detect()).toContain("isb is installed but does not answer")
})

test("a host with neither is told what to do", () => {
  expect(detect()).toContain("THRONE_ENV_THRONE_DATABASE_URL")
})

test("the published archive is the machine's own, by its checksum", () => {
  expect(platformOf("Linux aarch64")).toBe("linux-arm64")
  expect(platformOf("Darwin arm64")).toBeUndefined()
  expect(checksumOf("aa  one.tar.gz\nbb  two.tar.gz\n", "two.tar.gz")).toBe("bb")
  expect(checksumOf("aa  one.tar.gz\n", "two.tar.gz")).toBeUndefined()
})

test("a new install's settings are the example's, with your Postgres and herdr-core when asked", () => {
  const example = readFileSync(join(import.meta.dir, "../../deploy.env.example"), "utf8")
  expect(firstDeployEnv(example, { url: undefined, herdrCore: false })).toBe(example)
  const url = "postgresql://me@db/it's$&"
  const text = firstDeployEnv(example, { url, herdrCore: true })
  const ran = Bun.spawnSync([
    "bash",
    "-c",
    `${text}\nprintf '%s %s' "$${URL}" "$THRONE_HERDR_CORE"`,
  ])
  expect(ran.stdout.toString()).toBe(`${url} install`)
})
