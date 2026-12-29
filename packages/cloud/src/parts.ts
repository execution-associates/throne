// What a cloud machine has beside its docs, asks and jobs (machine.ts), put together: its files and
// pages, the apps it is connected to, and what it tells the person.
import type { Db } from "@throne/chat-server/pg"
import type { ThroneAction } from "../../server/src/actions.ts"
import type { route } from "../../server/src/http.ts"
import { cloudFiles } from "./files/files.ts"
import { cloudPages } from "./pages/pages.ts"

export interface PartsDeps {
  readonly db: Db
  readonly machine: string
}
export interface Parts {
  readonly actions: ReadonlyArray<ThroneAction>
  readonly routes: ReadonlyArray<ReturnType<typeof route>>
}

export function parts(deps: PartsDeps): Parts {
  const files = cloudFiles(deps.db)
  const pages = cloudPages({ db: deps.db, files, machine: deps.machine })
  return {
    actions: [...files.actions, ...pages.actions],
    routes: [...files.routes, ...pages.routes],
  }
}
