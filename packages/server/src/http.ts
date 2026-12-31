import { Context, Effect } from "effect"
import { FindMyWay, HttpRouter, HttpServerResponse } from "effect/http"
import type { AccessIdentity } from "./access.ts"
import {
  apiSegments,
  serveAction,
  serveMatchedAction,
  type ThroneAction,
  type Method,
} from "./actions.ts"
import { refusedOffLocal, refusedRoute } from "./api-server-settings.ts"
import { asWorker, fromDoor, fromHand, fromProof, type Person, sameAsNow } from "./people.ts"
import { refusedHere, routesHere } from "./people-routes.ts"

export type Role = "local" | "access" | "bots"

export interface Admitted {
  readonly request: Request
  readonly url: URL
  readonly caller: AccessIdentity | undefined
  /**
   * The person's own app, whose key this machine's shell let in (managed/). Said only by the link
   * itself, in this process: nothing a request holds sets it.
   */
  readonly link?: true
  /** A request carried by the MCP app bridge, even where Access admitted its caller. */
  readonly bridge?: true
  /**
   * The person themself, on their own page, where throne is kept in the cloud and has no machine
   * for them to sit at. Said only by what holds it there (packages/cloud), of a request that the
   * site knows is theirs and that their page made: never of a token's, an agent's or a job's.
   */
  readonly person?: true
  /**
   * Whom this is asked for (people.ts), as the door that let it in knows them: over the link (`link`)
   * that limits what may be done. Nothing a request holds sets it. Without it, what runs already stays.
   */
  readonly who?: Person
  /** A person's own word at the machine's page or through Access, and not a program's. */
  readonly hand?: true
  /** Access proved who they are. */
  readonly proved?: true
}

/** Runs a request's handler as whom the request is for. */
const saidBy = ({
  who,
  link,
  hand,
  proved,
  held,
}: Admitted & { held?: ReturnType<typeof sameAsNow> }) => {
  if (who === undefined) return held ?? sameAsNow()
  const as = link ? fromDoor : proved ? fromProof : hand ? fromHand : asWorker
  return <A>(work: () => A): A => as(who, work)
}

// Never reconstruct the caller from headers inside a route. The native listener
// admits the request once, before either a WebSocket upgrade or HTTP dispatch.
const Admission = Context.Service<Admitted>("throne/Admission")
export type Handler = (entry: Admitted) => Response | Promise<Response>

type Route = HttpRouter.Route<never, Admitted>
type Params = Readonly<Record<string, string | undefined>>

export function route(
  path: HttpRouter.PathInput,
  handle: (entry: Admitted, params: Params) => Response | Promise<Response>,
  method: "*" | Method = "*",
  /** It is refused by its action's name, wherever that is asked for (actions.ts), and not by its path. */
  named = false,
): Route {
  return HttpRouter.route(
    method,
    path,
    Effect.gen(function* () {
      const entry = yield* Admission
      const params = yield* HttpRouter.params
      // Said here, in the handler's own turn: Effect runs what belongs to several requests in one.
      const result = saidBy(entry)(() => {
        const no = named ? undefined : refusedHere(routesHere, path)
        return no ? Response.json({ error: no }, { status: 403 }) : handle(entry, params)
      })
      const response = result instanceof Response ? result : yield* Effect.promise(() => result)
      // Keep Bun.file, multipart headers and long-lived streams on the original
      // Response. Going through a byte stream here loses Bun's file fast path.
      return HttpServerResponse.raw(response, { status: response.status })
    }),
  )
}

const missing = () => Response.json({ error: "not found" }, { status: 404 })
const denied = (name: string) =>
  Response.json(
    {
      error: name.includes("network_secret")
        ? "the network secrets change only from this machine"
        : name.endsWith("_secret")
          ? "the secrets for agents change only from this machine"
          : "the Access settings change only from this machine",
    },
    { status: 403 },
  )

/** Register the shared action table once. A path using encoded literals or
 * extra slashes must use the same normalized match for admission and execution. */
export function actionRoutes(
  role: Exclude<Role, "bots">,
  actions: readonly ThroneAction[],
  withCaller: <A>(entry: Admitted, run: () => Promise<A>) => Promise<A>,
) {
  const alternate: Handler = async (entry) => {
    const { request, url } = entry
    const decoded = apiSegments(url.pathname)
    if (!decoded) return missing()
    const refused = refusedRoute(role, request.method, url.pathname, actions, entry.person)
    if (refused) return denied(refused)
    return (await withCaller(entry, () => serveAction(request, url, decoded, actions))) ?? missing()
  }
  const routes = [route("/api/*", alternate)]
  for (const one of actions) {
    // Fleet also negotiates a live response on this exact path.
    if (one.path === "fleet") continue
    routes.push(
      route(
        `/api/${one.path}`,
        (entry, params) => {
          const { request, url } = entry
          // An encoded literal or an empty segment may match a parameter.
          if (url.pathname.includes("%") || url.pathname.includes("//")) return alternate(entry)
          if (refusedOffLocal(role, one.name, entry.person)) return denied(one.name)
          return withCaller(entry, () => serveMatchedAction(request, url, one, params))
        },
        one.method,
        true,
      ),
    )
  }
  return { routes, alternate }
}

/** One immutable route table per role, independent of the Access port's lifetime. */
export function httpHandler(routes: ReadonlyArray<Route>) {
  const app = HttpRouter.toWebHandler(HttpRouter.addAll(routes), {
    disableLogger: true,
    // The guard and the special routes compare literal paths. Only the action
    // registry normalizes alternate spellings, for both policy and execution.
    routerConfig: { ...FindMyWay.strictConfig, maxParamLength: Number.MAX_SAFE_INTEGER },
  })
  return Object.assign(
    (entry: Admitted) =>
      app.handler(
        entry.request,
        // Held here: the router runs the handler in a turn that may be another request's.
        Context.make(Admission, { ...entry, held: sameAsNow() } as Admitted),
      ),
    // What was registered, for whoever has to decide about every route (managed/policy.ts).
    { registered: routes.map(({ method, path }): Registered => ({ method, path })) },
  )
}

export interface Registered {
  /** `*` for a route that looks at the method itself. */
  readonly method: string
  readonly path: string
}
