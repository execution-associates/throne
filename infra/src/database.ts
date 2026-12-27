// Which Postgres a deploy gives throne. One you name in
// THRONE_ENV_THRONE_DATABASE_URL is used as it is and nothing is made.
// Otherwise the deploy makes one on the host: an isb database where the host
// runs isb, a Docker container where it runs Docker.
import { FORMER_NAME } from "./former-name.ts"

export type DatabaseRuntime = "isb" | "docker"

export interface DatabaseSettings {
  readonly org: string
  readonly project: string
  readonly name: string
  readonly database: string
  readonly user: string
  readonly port: number
  readonly memory: string
  readonly cpus: number
}

export type DatabaseChoice =
  | { readonly kind: "yours"; readonly url: string }
  | {
      readonly kind: "managed"
      /** What runs it, or undefined for the host to say (`detectRuntime`). */
      readonly runtime: DatabaseRuntime | undefined
      readonly settings: DatabaseSettings
    }

type Env = Record<string, string | undefined>

/** The managed database's name when deploy.env gives none. */
export const DEFAULT_NAME = "throne-db"

const RULES: Record<keyof DatabaseSettings, RegExp> = {
  org: /^[a-z0-9][a-z0-9-]{0,62}$/,
  project: /^[a-z0-9][a-z0-9-]{0,62}$/,
  name: /^[a-z0-9][a-z0-9-]{0,62}$/,
  database: /^[a-z_][a-z0-9_]{0,62}$/,
  user: /^[a-z_][a-z0-9_]{0,62}$/,
  port: /^[1-9][0-9]{0,4}$/,
  memory: /^[1-9][0-9]{0,5}[mg]$/,
  cpus: /^[1-9][0-9]?$/,
}

/** The settings, or an error for one that could not go into a shell script or a URL as it is. */
export const checkedSettings = <S extends DatabaseSettings>(settings: S): S => {
  for (const [key, rule] of Object.entries(RULES)) {
    const value = settings[key as keyof DatabaseSettings]
    if (!rule.test(String(value)))
      throw new Error(`database ${key} ${JSON.stringify(value)} is not allowed`)
  }
  if (settings.port > 65535) throw new Error(`database port ${settings.port} is not a port`)
  return settings
}

/** Where a managed database answers; its password is in the deploying user's ~/.pgpass. */
export const urlOf = (settings: DatabaseSettings): string =>
  `postgresql://${settings.user}@127.0.0.1:${settings.port}/${settings.database}`

export const chooseDatabase = (env: Env): DatabaseChoice => {
  const get = (name: string) => env[name]?.trim() || undefined
  const url = get("THRONE_ENV_THRONE_DATABASE_URL")
  const named = get("THRONE_DB_NAME")
  if (url !== undefined && named === undefined) return { kind: "yours", url }

  const runtime = get("THRONE_DB_RUNTIME")
  if (runtime !== undefined && runtime !== "isb" && runtime !== "docker")
    throw new Error(`THRONE_DB_RUNTIME is ${JSON.stringify(runtime)}: it is isb or docker`)
  // A database named in deploy.env takes the defaults it was first made with.
  const base = named === undefined ? "throne" : FORMER_NAME
  const settings = checkedSettings({
    org: get("THRONE_DB_ORG") ?? "default",
    project: get("THRONE_DB_PROJECT") ?? base,
    name: named ?? DEFAULT_NAME,
    database: get("THRONE_DB_DATABASE") ?? base,
    user: get("THRONE_DB_USER") ?? base,
    port: Number(get("THRONE_DB_PORT") ?? "5432"),
    memory: get("THRONE_DB_MEMORY") ?? "2g",
    cpus: Number(get("THRONE_DB_CPUS") ?? "2"),
  })
  // Taking either would move throne to another database without a word.
  // (An op:// reference is compared once it is resolved, in the stack.)
  if (url !== undefined && !url.startsWith("op://") && url !== urlOf(settings))
    throw new Error(
      `THRONE_ENV_THRONE_DATABASE_URL names another database than THRONE_DB_NAME (${urlOf(settings)}): clear THRONE_DB_NAME to use your own Postgres, or the URL to have the deploy make one`,
    )
  return {
    kind: "managed",
    runtime: runtime ?? (named === undefined ? undefined : "isb"),
    settings,
  }
}

/** The path of the host's isb, over ssh, where ~/.local/bin may not be on the PATH. */
const ISB_PATH = `"\${ISB_BIN:-$([ -x "$HOME/.local/bin/isb" ] && echo "$HOME/.local/bin/isb" || command -v isb || echo isb)}"`

/** The host's isb as its user, with the user manager's address over ssh. */
export const ISB = `env XDG_RUNTIME_DIR="/run/user/$(id -u)" ${ISB_PATH}`

/**
 * `docker` as whoever may use it: this user, else root, so that nobody has to
 * join the docker group, which is as good as root.
 */
export const DOCKER = `docker() { command docker "$@"; }
if ! docker info >/dev/null 2>&1 && sudo -n docker info >/dev/null 2>&1; then
  docker() { sudo -n docker "$@"; }
fi`

/**
 * On the host: prints `isb` or `docker`. A Docker database already there stays
 * the one used when the host gets isb later. One of the two that is installed
 * and does not answer stops the deploy: it may hold throne's database, and
 * going on to the other would start throne on an empty one.
 */
export const detectRuntime = (settings: DatabaseSettings): string => `
name='${settings.name}' org='${settings.org}'
hint='start it, or set THRONE_DB_RUNTIME (isb or docker) in deploy.env'
docker=no
if command -v docker >/dev/null 2>&1; then
  ${DOCKER}
  docker info >/dev/null 2>&1 || { echo "Docker is installed but does not answer $(id -un): $hint" >&2; exit 3; }
  docker=yes
  if docker container inspect "$name" >/dev/null 2>&1 || docker volume inspect "$name" >/dev/null 2>&1; then
    echo docker; exit 0
  fi
fi
if [ -x ${ISB_PATH} ]; then
  ${ISB} db ls --org "$org" --json >/dev/null 2>&1 || { echo "isb is installed but does not answer $(id -un): $hint" >&2; exit 3; }
  echo isb; exit 0
fi
[ "$docker" = no ] || { echo docker; exit 0; }
echo "throne needs a Postgres, and this machine has neither Docker nor isb to run one: install Docker, or give your own in THRONE_ENV_THRONE_DATABASE_URL" >&2
exit 3
`
