// Who gets what of the gateway: everybody follows "agents" or "bots" until given access of their own.
import { Schema as S } from "effect"
import { Grant, Policy } from "./client.ts"

/** Every bot and agent, by the name that the gateway has for it. */
export const Principals = S.Array(S.Struct({ id: S.String, label: S.String }))
export const RulesOf = S.Struct({
  policy: Policy,
  /** Those with access of their own. */
  custom: S.Array(S.String),
  grants: S.Array(Grant),
})
export type Rules = typeof RulesOf.Type

export const sharedOf = (id: string): "agents" | "bots" =>
  id === "bots" || id.startsWith("bot:") ? "bots" : "agents"

/** What a bot or agent gets, and whose grants say so. */
export function resolve(rules: Rules, id: string) {
  const shared = sharedOf(id)
  const own = id !== shared && rules.custom.includes(id)
  const all = shared === "bots" ? rules.policy.botsDefault : rules.policy.agentsDefault
  const source = own ? id : shared
  return {
    shared,
    own,
    everything: !own && all !== "custom",
    source,
    grants: rules.grants.filter((g) => g.principal === source),
  }
}

/** Who can use one app and what of it: everybody first, then only those who get something else. */
export function reachOf(rules: Rules, app: string, principals: typeof Principals.Type) {
  const gets = (id: string) => {
    const at = resolve(rules, id)
    if (at.everything) return "All tools"
    const grant = at.grants.find((g) => g.kind === "server" && g.target === app)
    // With no tool ticked it still reaches the app's prompts and instructions.
    return grant === undefined
      ? "Nothing"
      : grant.tools?.length === 0
        ? "No tools"
        : grant.tools === null
          ? "All tools"
          : `Only ${grant.tools.join(", ")}`
  }
  const agents = gets("agents")
  const bots = gets("bots")
  const usual = (id: string) => (sharedOf(id) === "bots" ? bots : agents)
  // An agent that is done, or another's helper, is in no list here and still keeps its own access.
  const unlisted = rules.custom.filter(
    (id) => !principals.some((p) => p.id === id) && gets(id) !== usual(id),
  ).length
  const others = principals.filter((p) => rules.custom.includes(p.id))
  return [
    ...(agents === bots
      ? [{ who: "Every agent and bot", gets: agents }]
      : [
          { who: "Every agent", gets: agents },
          { who: "Every bot", gets: bots },
        ]),
    ...others
      .map((p) => ({ who: p.label, gets: gets(p.id), usual: usual(p.id) }))
      .filter((one) => one.gets !== one.usual)
      .map(({ who, gets }) => ({ who: `Except ${who}`, gets })),
    ...(unlisted > 0
      ? [
          {
            who: `Except ${unlisted} not running or helping another`,
            gets: "What each was given",
          },
        ]
      : []),
  ]
}
