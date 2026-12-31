// What install.sh runs on the machine it installs throne on, as the user throne
// runs as, from the checkout it made: what a deploy needs once (a key for ssh to
// this machine, deploy.env), then the deploy (infra/deploy.ts --release, or --source for a branch). Every
// step keeps what is there, so running it again updates throne.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { userInfo } from "node:os"
import { dirname, join } from "node:path"
import { fail, main, must, root } from "./src/checkout.ts"
import { deployEnvFile, loadDeployEnv } from "./src/deploy-env.ts"
import { firstDeployEnv, withDatabaseUrl } from "./src/first-deploy-env.ts"
import { onMachine } from "./src/machine.ts"

const home = process.env.HOME ?? fail("install: HOME is not set")

/** Adds a line to a file only this user may read, unless it is there. */
const ensureLine = (path: string, line: string): void => {
  const text = existsSync(path) ? readFileSync(path, "utf8") : ""
  if (text.split("\n").includes(line)) return
  appendFileSync(path, `${text === "" || text.endsWith("\n") ? "" : "\n"}${line}\n`, {
    mode: 0o600,
  })
}

/** Alchemy reaches this machine over ssh too: a key only the machine itself may use. */
const sshToSelf = async (): Promise<void> => {
  const ssh = join(home, ".ssh")
  mkdirSync(ssh, { recursive: true, mode: 0o700 })
  const key = join(ssh, "alchemy_localhost")
  if (!existsSync(key))
    await must(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", "throne deploys", "-f", key])
  const publicKey = readFileSync(`${key}.pub`, "utf8").trim()
  ensureLine(join(ssh, "authorized_keys"), `from="127.0.0.1,::1" ${publicKey}`)
  // Read from the machine's own file, so there is nothing to confirm.
  const [type, value] = readFileSync("/etc/ssh/ssh_host_ed25519_key.pub", "utf8").split(" ")
  ensureLine(join(ssh, "known_hosts"), `127.0.0.1 ${type} ${value?.trim()}`)
}

/**
 * This machine's settings, made on the first run. A Postgres given on a later
 * one goes in while no throne is deployed (the run before failed); a deployed
 * throne is not moved to another database, which would start it empty.
 */
const deployEnv = (): void => {
  const file = deployEnvFile()
  const url = process.env.THRONE_DATABASE_URL?.trim() || undefined
  if (existsSync(file)) {
    loadDeployEnv()
    const has = process.env.THRONE_ENV_THRONE_DATABASE_URL?.trim() || undefined
    if (url === undefined || url === has) return
    if (has !== undefined || process.env.THRONE_DB_NAME || existsSync("/etc/throne.env"))
      return fail(
        `install: throne here has another database than THRONE_DATABASE_URL; nothing was changed. To move it, bring its data over and set THRONE_ENV_THRONE_DATABASE_URL in ${file}`,
      )
    writeFileSync(file, withDatabaseUrl(readFileSync(file, "utf8"), url))
    return
  }
  const to = join(process.env.XDG_CONFIG_HOME ?? join(home, ".config"), "throne/deploy.env")
  mkdirSync(dirname(to), { recursive: true })
  const example = readFileSync(join(root, "deploy.env.example"), "utf8")
  const hasHc = Bun.which("hc") !== null || existsSync(join(home, ".local/bin/herdr-core"))
  writeFileSync(to, firstDeployEnv(example, { url, herdrCore: !hasHc }), { mode: 0o600 })
  console.error(`install: this machine's settings are in ${to}`)
}

/**
 * isb, which then runs throne's Postgres, when install.sh found the machine
 * needs it. Over ssh, for a login of its own: this one is from before the user
 * was in incus' group. A system unit for the same reason. One that does not come
 * up is taken away again, so the next run starts over.
 */
const installIsb = (): void => {
  if (process.env.THRONE_INSTALL_ISB !== "install") return
  console.error("install: installing isb, to run throne's Postgres")
  const done = onMachine(`set -e
export XDG_RUNTIME_DIR="/run/user/$(id -u)"
{ curl -fsSL https://github.com/execution-associates/isb/releases/latest/download/install.sh || echo 'exit 1'; } |
  ISB_INSTALL_DIR="$HOME/.local/bin" sh >&2
"$HOME/.local/bin/isb" serve install --system >&2 || { rm -f "$HOME/.local/bin/isb"; exit 1; }
echo done`)
  if (done !== "done") return fail("install: isb could not be set up; nothing was deployed")
}

const answers = async (url: string): Promise<boolean> => {
  for (let tries = 0; tries < 60; tries++) {
    const ok = await fetch(`${url}/healthz`).then(
      (response) => response.ok,
      () => false,
    )
    if (ok) return true
    await Bun.sleep(500)
  }
  return false
}

main(async () => {
  if (process.argv.includes("--agents")) {
    const { installAgents } = await import("./src/agent-install.ts")
    return installAgents()
  }
  await sshToSelf()
  deployEnv()
  loadDeployEnv()
  installIsb()
  // A branch has no release to fetch: it is built here.
  const how = process.env.THRONE_INSTALL_SOURCE === "yes" ? "--source" : "--release"
  if (how === "--source") console.error("install: building this branch here, a few minutes")
  await must([process.execPath, "infra/deploy.ts", how])
  const url = `http://127.0.0.1:${process.env.THRONE_ENV_THRONE_PORT || "8290"}`
  if (!(await answers(url)))
    return fail(`install: throne does not answer on ${url}: journalctl -u throne says why`)
  const user = userInfo().username
  console.log(`
throne runs on ${url}, on this machine only. From another one, with your ssh login here:
  ssh -L 8290:${url.slice("http://".length)} <login>@<this machine>   # then open http://127.0.0.1:8290
It opens on what its agents run on (Claude, Codex or another provider), and sets that up for ${user}.
Settings: ${deployEnvFile()}. Run the installer again to update throne.`)
})
