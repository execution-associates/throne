// Lasso.IsbDatabase: throne's Postgres as an isb database on the host,
// published on loopback, for a host that runs isb (titan). An isb database
// that exists is adopted as it is, and refused when its settings differ; one
// that does not is created. Its password goes from isb straight into the
// deploying user's ~/.pgpass on the host: it never reaches this process, a
// log or state. DockerDatabase.ts is the same for a host with Docker.
import * as Host from "@execution-associates/alchemy-host"
import { isResolved } from "alchemy/Diff"
import * as Provider from "alchemy/Provider"
import { Resource } from "alchemy/Resource"
import * as Effect from "effect/Effect"
import { checkedSettings, ISB, urlOf, type DatabaseSettings } from "./database.ts"
import type { Providers } from "./providers.ts"

export interface IsbDatabaseProps extends DatabaseSettings {
  readonly host: Host.Host
}

export interface IsbDatabaseAttributes {
  /** `postgresql://<user>@127.0.0.1:<port>/<database>`; the password is in ~/.pgpass. */
  readonly url: string
}

export type IsbDatabase = Resource<
  "Lasso.IsbDatabase",
  IsbDatabaseProps,
  IsbDatabaseAttributes,
  never,
  Providers
>
export const IsbDatabase = Resource<IsbDatabase>("Lasso.IsbDatabase")

/**
 * On the host: adopt or create the database, then put its password into
 * ~/.pgpass first (where it wins over a wildcard line), every other line kept.
 */
export const ensureIsb = (props: DatabaseSettings): string => {
  const q = (value: string | number) => Host.quote(String(value))
  return `set -e
org=${q(props.org)} project=${q(props.project)} name=${q(props.name)}
database=${q(props.database)} user=${q(props.user)} port=${q(props.port)}
if shown=$(${ISB} db show "$name" --org "$org" --json 2>/dev/null); then
  printf '%s' "$shown" | jq -e --arg project "$project" --arg database "$database" --arg user "$user" \\
    --arg publish "127.0.0.1:$port:5432" '
      .project == $project and .connection.engine == "postgres" and
      .connection.database == $database and .connection.user == $user and
      (.ports | index($publish) != null)' >/dev/null ||
    { echo "isb database $org/$name exists with other settings than declared; nothing was changed" >&2; exit 3; }
else
  ${ISB} project create "$project" --org "$org" >/dev/null 2>&1 || true # there already: db create says what is wrong otherwise
  ${ISB} db create "$name" --org "$org" --project "$project" --engine postgres \\
    --database "$database" --user "$user" --publish "127.0.0.1:$port" \\
    --memory ${q(props.memory)} --cpus ${q(props.cpus)} >/dev/null
fi
pw=$(${ISB} secret get --org "$org" "db.$name.password" 2>/dev/null) && [ -n "$pw" ] ||
  { echo "isb gave no password for $org/$name" >&2; exit 3; }
pw=$(printf '%s' "$pw" | sed -e 's/\\\\/\\\\\\\\/g' -e 's/:/\\\\:/g')
prefix="127.0.0.1:$port:$database:$user:"
umask 077
{ printf '%s%s\\n' "$prefix" "$pw"; [ ! -f ~/.pgpass ] || awk -v p="$prefix" 'index($0, p) != 1' ~/.pgpass; } >~/.pgpass.alchemy
chmod 600 ~/.pgpass.alchemy && mv ~/.pgpass.alchemy ~/.pgpass`
}

export const IsbDatabaseProvider = () =>
  Provider.succeed(
    IsbDatabase,
    IsbDatabase.Provider.of({
      // Every deploy: whether it is there, set up as declared, and its password
      // in ~/.pgpass is the host's to say, and a lost line is put back.
      diff: ({ news }) =>
        Effect.sync(() => (isResolved(news) ? ({ action: "update" } as const) : undefined)),

      // Whether it exists is the host's isb to say, at the next reconcile:
      // that adopts it as it is, or refuses one set up otherwise.
      read: ({ output }) => Effect.succeed(output),

      reconcile: ({ news }) =>
        Effect.map(
          Host.exec(news.host, ensureIsb(checkedSettings(news)), {
            what: `isb database ${news.org}/${news.name}`,
          }),
          () => ({ url: urlOf(news) }),
        ),

      // Never drops throne's database: removing the resource leaves it.
      delete: () => Effect.void,
      list: () => Effect.succeed([]),
    }),
  )
