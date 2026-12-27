// Throne.DockerDatabase: throne's Postgres as a Docker container on the host,
// published on loopback, its data in a volume of the same name. The deploying
// user's ~/.pgpass on the host holds its password, made there: it never
// reaches this process, a log or state.
import * as Host from "@execution-associates/alchemy-host"
import { isResolved } from "alchemy/Diff"
import * as Provider from "alchemy/Provider"
import { Resource } from "alchemy/Resource"
import * as Effect from "effect/Effect"
import { checkedSettings, DOCKER, urlOf, type DatabaseSettings } from "./database.ts"
import type { Providers } from "./providers.ts"

export interface DockerDatabaseProps extends DatabaseSettings {
  readonly host: Host.Host
}

export interface DockerDatabaseAttributes {
  /** `postgresql://<user>@127.0.0.1:<port>/<database>`; the password is in ~/.pgpass. */
  readonly url: string
}

export type DockerDatabase = Resource<
  "Throne.DockerDatabase",
  DockerDatabaseProps,
  DockerDatabaseAttributes,
  never,
  Providers
>
export const DockerDatabase = Resource<DockerDatabase>("Throne.DockerDatabase")

/** A major version's data is not readable by the next: a new one needs a dump and restore. */
const IMAGE = "postgres:17"

/**
 * On the host: start the container (made when it is not there, on the volume
 * when that is), then make the role's password the one in ~/.pgpass. The
 * password is set over the container's own socket, so a lost ~/.pgpass line,
 * or a container made again on its old volume, mends itself.
 */
export const ensureDocker = (props: DatabaseSettings): string => {
  const s = checkedSettings(props)
  return `set -e
name='${s.name}' database='${s.database}' user='${s.user}' port='${s.port}'
umask 077
${DOCKER}
prefix="127.0.0.1:$port:$database:$user:"
pw=$([ ! -f ~/.pgpass ] || awk -v p="$prefix" 'index($0, p) == 1 { print substr($0, length(p) + 1); exit }' ~/.pgpass)
printf '%s' "$pw" | grep -Eq '^[0-9a-f]{48}$' || pw=$(od -An -N24 -tx1 /dev/urandom | tr -d ' \\n')
if docker container inspect "$name" >/dev/null 2>&1; then
  bound=$(docker container inspect "$name" --format '{{range $p, $b := .HostConfig.PortBindings}}{{range $b}}{{.HostIp}}:{{.HostPort}}:{{$p}} {{end}}{{end}}')
  [ "$bound" = "127.0.0.1:$port:5432/tcp " ] ||
    { echo "Docker container $name exists and is not a Postgres published on 127.0.0.1:$port; nothing was changed" >&2; exit 3; }
  docker start "$name" >/dev/null
else
  # The password over stdin: sudo drops the environment, and an argument would show.
  printf 'POSTGRES_PASSWORD=%s\\n' "$pw" | docker run -d --name "$name" --restart unless-stopped \\
    --label ai.throne.database=1 --memory '${s.memory}' --cpus '${s.cpus}' --shm-size 256m \\
    -p "127.0.0.1:$port:5432" -v "$name:/var/lib/postgresql/data" \\
    -e POSTGRES_USER="$user" -e POSTGRES_DB="$database" --env-file /dev/stdin ${IMAGE} >/dev/null ||
    { docker rm -f "$name" >/dev/null 2>&1; echo "Docker could not start $name (is something else on port $port? THRONE_DB_PORT picks another)" >&2; exit 3; }
fi
# Over TCP: the server the image runs while it sets itself up answers its socket only.
tries=0
until docker exec "$name" pg_isready -q -h 127.0.0.1 -U "$user" -d "$database" 2>/dev/null; do
  tries=$((tries + 1))
  [ "$tries" -lt 60 ] || { echo "Postgres in $name did not come up:" >&2; docker logs --tail 20 "$name" >&2; exit 3; }
  sleep 1
done
printf "ALTER ROLE \\"%s\\" PASSWORD '%s';\\n" "$user" "$pw" |
  docker exec -i "$name" psql -qX -v ON_ERROR_STOP=1 -U "$user" -d "$database" >/dev/null ||
  { echo "$name has no database $database for user $user; ~/.pgpass was not changed" >&2; exit 3; }
{ printf '%s%s\\n' "$prefix" "$pw"; [ ! -f ~/.pgpass ] || awk -v p="$prefix" 'index($0, p) != 1' ~/.pgpass; } >~/.pgpass.alchemy
chmod 600 ~/.pgpass.alchemy && mv ~/.pgpass.alchemy ~/.pgpass`
}

export const DockerDatabaseProvider = () =>
  Provider.succeed(
    DockerDatabase,
    DockerDatabase.Provider.of({
      // Every deploy: whether it runs, and its password in ~/.pgpass, is the host's to say.
      diff: ({ news }) =>
        Effect.sync(() => (isResolved(news) ? ({ action: "update" } as const) : undefined)),
      read: ({ output }) => Effect.succeed(output),
      reconcile: ({ news }) =>
        Effect.map(
          Host.exec(news.host, ensureDocker(news), { what: `Docker database ${news.name}` }),
          () => ({ url: urlOf(news) }),
        ),
      // Never drops throne's database: removing the resource leaves it.
      delete: () => Effect.void,
      list: () => Effect.succeed([]),
    }),
  )
