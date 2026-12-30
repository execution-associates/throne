// Secrets on a cloud machine: throne's own (server/src/agent-secrets.ts), each sealed with this
// machine's key.
//
// Who may change one. On a machine that is its own shell and page alone: refused through Cloudflare
// Access and over the link, as either may be anyone who got in from elsewhere, while the machine
// itself is there to do it at (`refusedOffLocal`, `linkAccess`). Here there is no machine to sit at,
// so it is the person at their own page, which takes both the site's word that it knows them by
// their sign-in's cookie (address.ts) and their browser's that throne's own page asks (ask.ts).
// Everything else is refused as it is on a machine: /mcp has no such tool, whoever holds its token;
// an agent and a job have the tools' list and no request of their own; and a page that an agent
// wrote is another site's to the browser that shows it.
//
// Where a value may go. There is no tap here, and none is needed: what leaves for a model leaves by
// a tool's answer, so each is looked through before it is given (`hidden`), and the log as it is
// kept. A job's run is handed the values it names, and what it prints and answers is looked through
// by its runner.
import { AsyncLocalStorage } from "node:async_hooks"
import type { Db } from "@throne/chat-server/pg"
import { ActionError, type ThroneAction } from "../../../server/src/actions.ts"
import { AgentSecrets, type Seal } from "../../../server/src/agent-secrets.ts"
import { agentSecretActions } from "../../../server/src/api-agent-secrets.ts"
import { gatewayContext } from "../../../server/src/gateway/http.ts"
import { type Caller, owner } from "../../../server/src/gateway/registry.ts"
import { route } from "../../../server/src/http.ts"
import { readCapped } from "../../../server/src/jobs/hook.ts"
import type { Mask } from "../../../server/src/log/clean.ts"
import { maskOf, maskText } from "../../../server/src/mask.ts"
import type { Tool } from "../../../server/src/mcp.ts"
import { NetworkSecretsSync } from "../../../server/src/network-secrets.ts"
import { readKeptSecrets, SecretError } from "../../../server/src/secrets.ts"

/** Runs what an MCP client asked for: the owner's, and not their page's. */
export const asClient = <A>(run: () => A): A => gatewayContext.run(owner, run)
/** A program that holds a token of the person's, at throne's API: it may do what the site lets it. */
const program: Caller = { ...owner, link: true }
export const asProgram = <A>(run: () => A): A => gatewayContext.run(program, run)
const at = new AsyncLocalStorage<string>()
/**
 * Runs what an agent asked for: throne knows whose reply, whose child and whose grants by it. A bot is
 * known by its name, as it is at another address each time it starts.
 */
export const asAgent = <A>(address: string, run: () => A, bot?: string): A =>
  at.run(address, () =>
    gatewayContext.run(
      { ...owner, principal: bot === undefined ? `agent:${address}` : `bot:${bot}` },
      run,
    ),
  )
/** The agent that what runs now was asked for by, by its address. */
export const askingAgent = (): string | undefined =>
  gatewayContext.getStore()?.principal === undefined ? undefined : at.getStore()
/** An action that is done at whoever asks: an agent names no other's terminal, nor needs its own. */
export const atItself = (one: ThroneAction): ThroneAction => ({
  ...one,
  run: (args: never) => {
    const agent = askingAgent()
    if (agent === undefined) return one.run(args)
    const { session: _, ...given } = args as Record<string, unknown>
    return one.run({ ...given, terminal: agent } as never)
  },
})
/** Runs what the person's page asked for, or whatever else the site lets in to it. */
export const asPage = <A>(run: () => A): A => gatewayContext.run({ ...owner, link: true }, run)

export const vaultsNeedMachine =
  "A linked 1Password vault, and a secret read from 1Password, need a machine of your own: throne reads 1Password with the program installed there. In the cloud, give the secret's value itself."
const noTap =
  "Sending a secret to a host by itself is done by throne's tap, on a machine of your own. In the cloud a job names the secret in its settings and sends it."
const note =
  " This throne is in the cloud: there is no `throne secret` and no tap here. A job is given the secrets its settings name, and a value stands as ⟨secret NAME⟩ in every other tool's answer. Secrets are added, changed and removed by the person on throne's page."

/** The most of a file that is looked through at once. */
const mostText = 8 << 20

/** What needs 1Password, a vault or a session on a machine. */
const onMachine = new Set([
  "unmask_secret",
  "read_login",
  "list_link_vaults",
  "link_vault",
  "unlink_vault",
  "sync_secret_links",
  "import_secrets",
])

/** Takes the values out of a text, and out of a number, which JSON may hold one as. */
interface Cleaner {
  (text: string): string
  readonly number: (value: number) => number | string
}
/** Every text in it, however deep, with the values out. */
const deep = (value: unknown, clean: Cleaner): unknown =>
  typeof value === "string"
    ? clean(value)
    : typeof value === "number"
      ? clean.number(value)
      : Array.isArray(value)
        ? value.map((one) => deep(one, clean))
        : typeof value === "object" && value !== null
          ? Object.fromEntries(
              Object.entries(value).map(([name, one]) => [clean(name), deep(one, clean)]),
            )
          : value

export interface SecretsPart {
  readonly secrets: AgentSecrets
  /** What the log takes out of what it keeps. */
  readonly known: () => ReadonlyArray<Mask> | undefined
  /** Reads what is to be hidden; before anything is answered. */
  readonly begin: () => Promise<void>
  /** The tools with every secret's value out of what they answer, but where it was asked for. */
  readonly hidden: (tools: ReadonlyArray<Tool>) => ReadonlyArray<Tool>
  /** The same for an answer of an MCP server's own address: JSON, or a stream of it. */
  readonly hiddenAnswer: (answer: Response) => Promise<Response>
  /** The same for whatever a program with a token asked of throne's API, a file too. */
  readonly forProgram: (request: Request, answer: () => Promise<Response>) => Promise<Response>
  readonly actions: (
    usedBy: () => Promise<ReadonlyMap<string, ReadonlyArray<string>>>,
  ) => ReadonlyArray<ThroneAction>
  readonly routes: ReadonlyArray<ReturnType<typeof route>>
}

export function cloudSecrets(
  db: Db,
  sealer: Seal,
  /** What is hidden like a secret and is none that is listed: the keys of the person's model accounts. */
  also: () => ReadonlyArray<Mask> = () => [],
): SecretsPart {
  const elsewhere = async (): Promise<never> => {
    throw new SecretError(vaultsNeedMachine)
  }
  const secrets = new AgentSecrets(db, elsewhere, Date.now, undefined, sealer, elsewhere)
  readKeptSecrets((name) => secrets.one(name, "throne"))
  const sync = new NetworkSecretsSync(secrets, {
    status: async () => undefined,
    push: async () => undefined,
  })
  const known = () => {
    const masks = sync.known()
    return masks && [...masks, ...also()]
  }
  const cleaner = (): Cleaner => {
    const masks = known()
    if (!masks)
      throw new ActionError("Throne does not know yet which secrets to hide. Try again.", 503)
    const text = (from: string) => maskText(from, masks)
    return Object.assign(text, {
      number: (value: number) => {
        // A long one is not written as it was: JavaScript keeps some sixteen digits of it.
        const same = masks.find((one) => one.value.trim() !== "" && Number(one.value) === value)
        if (same) return maskOf(same.name)
        const cleaned = text(String(value))
        return cleaned === String(value) ? value : cleaned
      },
    })
  }
  const hiddenAnswer: SecretsPart["hiddenAnswer"] = async (answer) => {
    const type = answer.headers.get("content-type") ?? ""
    const headers = new Headers(answer.headers)
    headers.delete("content-length")
    const init = { status: answer.status, headers }
    const json = (text: string) => JSON.stringify(deep(JSON.parse(text), cleaner()))
    if (type.includes("application/json")) return new Response(json(await answer.text()), init)
    if (!type.includes("text/event-stream") || !answer.body) return answer
    // One message to a line, as throne writes them (gateway/dispatch.ts).
    const from = new TextDecoder()
    const to = new TextEncoder()
    let left = ""
    return new Response(
      answer.body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            const lines = (left + from.decode(chunk, { stream: true })).split("\n")
            left = lines.pop() ?? ""
            for (const line of lines)
              controller.enqueue(
                to.encode(
                  `${line.startsWith("data: ") ? `data: ${json(line.slice(6))}` : cleaner()(line)}\n`,
                ),
              )
          },
          flush(controller) {
            if (left !== "") controller.enqueue(to.encode(cleaner()(left)))
          },
        }),
      ),
      init,
    )
  }
  const refused = () => Response.json({ error: vaultsNeedMachine }, { status: 409 })
  return {
    secrets,
    known,
    begin: () => sync.read(),
    hidden: (tools) =>
      tools.map((tool) => {
        const answer = tool.answer
        const guarded = async <A>(work: () => Promise<A>): Promise<A> => {
          try {
            return deep(await work(), cleaner()) as A
          } catch (error) {
            // A refusal may quote what was asked, or what another server said.
            throw new Error(cleaner()(error instanceof Error ? error.message : "failed"))
          }
        }
        return {
          ...tool,
          run: (args) =>
            // Asked for by its name, in so many words, and written down as read.
            tool.name === "read_secret" && args.reveal === true
              ? tool.run(args)
              : guarded(() => tool.run(args)),
          ...(answer ? { answer: (args) => guarded(() => answer(args)) } : {}),
        }
      }),
    hiddenAnswer,
    forProgram: async (request, answer) => {
      // Asked for in so many words, as it may be over /mcp, and written down as read.
      if (new URL(request.url).pathname === "/api/secrets/read") {
        const said = (await request
          .clone()
          .json()
          .catch(() => undefined)) as { reveal?: unknown } | undefined
        if (said?.reveal === true) return answer()
      }
      const got = await answer()
      const type = got.headers.get("content-type") ?? ""
      if (!got.body || (/^(?:image|audio|video|font)\//.test(type) && !type.includes("xml")))
        return got
      if (/application\/json|text\/event-stream/.test(type)) return hiddenAnswer(got)
      const bytes = await readCapped(
        new Request(request.url, { method: "POST", body: got.body }),
        mostText,
      )
      if (bytes === "too big")
        return Response.json(
          { error: "Too large to look through for secrets: open it on throne's page." },
          { status: 413 },
        )
      const headers = new Headers(got.headers)
      headers.delete("content-length")
      let body: BodyInit = bytes as BodyInit
      try {
        body = cleaner()(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes))
      } catch (error) {
        // What is no text goes as it is.
        if (error instanceof ActionError) throw error
      }
      return new Response(body, { status: got.status, headers })
    },
    actions: (usedBy) =>
      agentSecretActions({
        secrets,
        usedBy,
        caller: () => {
          const caller = gatewayContext.getStore()
          return caller === program
            ? "a program with a token of yours"
            : caller?.link
              ? "you, on throne's page"
              : "an MCP client"
        },
        changed: () => sync.changed(),
      })
        .filter((one) => !onMachine.has(one.name))
        .map((one) => ({
          ...one,
          description: one.description + note,
          ...(one.name === "set_secret"
            ? {
                run: async (args: never) => {
                  const { value, send } = args as { value?: string; send?: unknown }
                  if (value?.trim().startsWith("op://"))
                    throw new ActionError(vaultsNeedMachine, 409)
                  if (send) throw new ActionError(noTap, 409)
                  return one.run(args)
                },
              }
            : {}),
          // Its reader is written down as who it was, not as it says.
          ...(one.name === "read_secret"
            ? {
                run: (args: object) => one.run({ ...args, terminal: undefined } as never),
              }
            : {}),
          ...(one.name === "list_secret_links"
            ? { run: async () => ({ providers: [], links: [], note: vaultsNeedMachine }) }
            : {}),
        })),
    routes: [
      route("/api/secrets/links", refused, "POST"),
      route("/api/secrets/links/*", refused),
      route("/api/secrets/import", refused),
      route("/api/secrets/login", refused),
      route("/api/secrets/unmask", refused),
    ],
  }
}
