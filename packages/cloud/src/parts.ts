// What a cloud machine has beside its docs, asks and jobs (machine.ts), put together: its files and
// pages, the apps it is connected to, and what it tells the person.
import type { Db } from "@throne/chat-server/pg"
import type { ThroneAction } from "../../server/src/actions.ts"
import type { route } from "../../server/src/http.ts"
import type { Seal } from "../../server/src/agent-secrets.ts"
import { asPage, cloudSecrets, type SecretsPart } from "./apps/secrets.ts"
import { cloudFiles } from "./files/files.ts"
import { cloudPages } from "./pages/pages.ts"

export interface PartsDeps {
  readonly db: Db
  readonly machine: string
  readonly sealer: Seal
}
export interface Parts {
  readonly secrets: SecretsPart
  /** Runs an action as whoever asked for it. */
  readonly asking: <A>(run: () => Promise<A>) => Promise<A>
  readonly actions: ReadonlyArray<ThroneAction>
  readonly routes: ReadonlyArray<ReturnType<typeof route>>
}

export function parts(deps: PartsDeps): Parts {
  const secrets = cloudSecrets(deps.db, deps.sealer)
  const files = cloudFiles(deps.db)
  const pages = cloudPages({ db: deps.db, files, machine: deps.machine })
  return {
    secrets,
    asking: asPage,
    actions: [...files.actions, ...pages.actions],
    routes: [...secrets.routes, ...files.routes, ...pages.routes],
  }
}
