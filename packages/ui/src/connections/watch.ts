// How many apps need the person, for the mark on Connections wherever they are in throne.
import { Subscription } from "effect/ui"
import { Effect, Stream } from "effect"
import { listServers } from "../gateway/client.ts"
import type { GatewayView } from "@throne/protocol"

/** An app that does not work until somebody looks: signed out, or failing. */
export const needsPerson = ({ status }: Pick<GatewayView, "status">) =>
  status === "needs_auth" || status === "error"

/** The count, now and then every `every`; an answer that did not come changes nothing. */
export const watchApps = <M>(every: "3 seconds" | "30 seconds", counted: (waiting: number) => M) =>
  Subscription.make("apps-waiting", every, (every) =>
    Stream.tick(every).pipe(
      Stream.mapEffect(() => Effect.promise(listServers)),
      Stream.filter((answer) => answer.ok),
      Stream.map((answer) => counted(answer.value.servers.filter(needsPerson).length)),
    ),
  )
