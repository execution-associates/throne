// Whether an address and a key work, asked of the provider itself before throne keeps either:
// a person types both, so what comes back is one of the few things they can act on. The check
// runs on the machine, where an address could name something private to it. It resolves the name
// once, refuses what is not on the public internet unless the person said they mean this
// machine's own network, and connects to the very address it looked at.
import { lookup } from "node:dns/promises"
import { request as httpRequest } from "node:http"
import { request as httpsRequest } from "node:https"
import { isIP } from "node:net"
import { checkServerIdentity } from "node:tls"
import ipaddr from "ipaddr.js"
import type { ProviderModel } from "@throne/protocol"
import { modelCap, parseModels, scrub } from "../llm/model-list.ts"

export type CheckTrouble =
  /** The key was refused. */
  | "key"
  /** Nothing answered there. */
  | "unreachable"
  /** Something answered, and not as an OpenAI-compatible API does. */
  | "incompatible"
  /** The API does not serve this model, or not to this key. */
  | "model"
  /** The address is not one to connect to. */
  | "address"

export class CheckError extends Error {
  constructor(
    readonly trouble: CheckTrouble,
    message: string,
  ) {
    super(message)
  }
}

/** Where an address leads: the internet, this machine or its network, or nowhere a provider is. */
export type Reach = "public" | "local" | "never"

const globalV6 = ipaddr.IPv6.parse("2000::")

export const reachOf = (address: string): Reach => {
  if (!isIP(address) || address.includes("%")) return "never"
  const ip = ipaddr.process(address)
  const range = ip.range()
  if (range === "unicast")
    return ip instanceof ipaddr.IPv6 && !ip.match(globalV6, 3) ? "never" : "public"
  // Link-local is left out: a cloud machine's own credentials are served there.
  return ["loopback", "private", "uniqueLocal", "carrierGradeNat"].includes(range)
    ? "local"
    : "never"
}

export interface Endpoint {
  /** As it is kept: no slash at the end. */
  readonly baseUrl: string
  /** What the screens call it. */
  readonly host: string
  readonly url: URL
}

/** The address as typed, or why it is none. A bare host is taken as https. */
export const endpointOf = (typed: string): Endpoint => {
  const text = typed.trim()
  const bad = (why: string) => new CheckError("address", why)
  if (text === "") throw bad("Type the provider's address, such as https://api.example.com/v1.")
  let url: URL
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`)
  } catch {
    throw bad("That is not an address. It looks like https://api.example.com/v1.")
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    throw bad("The address starts with https://.")
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "")
    throw bad("The address holds no key, ? or #. The key has a field of its own.")
  // Pasted whole from a provider's example.
  const path = url.pathname.replace(/\/+$/, "").replace(/\/(?:chat\/completions|models)$/, "")
  return { baseUrl: `${url.origin}${path}`, host: url.host, url: new URL(`${url.origin}${path}`) }
}

export interface CheckOptions {
  /** The person said that the address is on this machine or its network. */
  readonly local: boolean
  /** Throne's own listeners, which are never a provider. */
  readonly ownPorts?: ReadonlyArray<number>
  readonly resolve?: (host: string) => Promise<ReadonlyArray<string>>
  readonly timeoutMs?: number
}

/** The address is on this machine or its network, and nobody said so yet. */
export class LocalAddress extends Error {
  constructor(readonly address: string) {
    super(`${address} is on this machine's own network`)
  }
}

const resolveAll = async (host: string) =>
  (await lookup(host, { all: true })).map((row) => row.address)

/** Looks the name up once, and answers the one address every request then goes to. */
export const placeOf = async (to: Endpoint, options: CheckOptions): Promise<string> => {
  const name = to.url.hostname.replace(/^\[|\]$/g, "")
  let addresses: ReadonlyArray<string>
  try {
    addresses = isIP(name) ? [name] : await (options.resolve ?? resolveAll)(name)
  } catch {
    addresses = []
  }
  if (addresses.length === 0) throw unreachable(to.host)
  const reaches = addresses.map(reachOf)
  if (reaches.includes("never"))
    throw new CheckError("address", `${to.host} is not an address a provider can have.`)
  const local = reaches.includes("local")
  const port = Number(to.url.port || (to.url.protocol === "https:" ? 443 : 80))
  if (local && options.ownPorts?.includes(port))
    throw new CheckError("address", `${to.host} is Throne itself, not a provider.`)
  if (local && !options.local) throw new LocalAddress(addresses[reaches.indexOf("local")]!)
  const loopback = addresses.every((one) => ipaddr.process(one).range() === "loopback")
  if (to.url.protocol === "http:" && !loopback)
    throw new CheckError(
      "address",
      "The address must start with https://, or the key could be read on the way. Only this machine itself may use http://.",
    )
  return addresses[0]!
}

const unreachable = (host: string, why?: string) =>
  new CheckError(
    "unreachable",
    `${host} could not be reached${why ? ` (${why})` : ""}. Check the spelling, and that this machine is on the network.`,
  )
const incompatible = (host: string, what: string) =>
  new CheckError(
    "incompatible",
    `${host} is not a compatible API at this address: ${what}. The address often ends in /v1.`,
  )
/** A 403 may be a firewall's before the API: it refuses an unknown key as it does a wrong address. */
const refused = (host: string) =>
  new CheckError("key", `${host} refused us. Check the key first, then the address.`)

interface Reply {
  readonly status: number
  readonly body: string
}

const most = 8 * 1024 * 1024

const ask = (
  to: Endpoint,
  address: string,
  key: string,
  method: "GET" | "POST",
  path: string,
  body: unknown,
  timeoutMs: number,
): Promise<Reply> => {
  const bytes = body === undefined ? undefined : Buffer.from(JSON.stringify(body))
  const name = to.url.hostname.replace(/^\[|\]$/g, "")
  const secure = to.url.protocol === "https:"
  const { promise, resolve, reject } = Promise.withResolvers<Reply>()
  const signal = AbortSignal.timeout(timeoutMs)
  const req = (secure ? httpsRequest : (httpRequest as typeof httpsRequest))(
    {
      hostname: address,
      lookup: (_name, _options, done) => done(null, address, isIP(address)),
      port: to.url.port || (secure ? 443 : 80),
      // The certificate is the name's, though the address is what is dialled. Plain http has none.
      servername: isIP(name) ? "" : name,
      checkServerIdentity: (_, cert) => checkServerIdentity(name, cert),
      rejectUnauthorized: true,
      agent: false,
      signal,
      method,
      path: `${to.url.pathname.replace(/\/+$/, "")}${path}`,
      headers: {
        Host: to.url.host,
        Connection: "close",
        Accept: "application/json",
        Authorization: `Bearer ${key}`,
        ...(bytes ? { "Content-Type": "application/json", "Content-Length": bytes.length } : {}),
      },
    },
    (res) => {
      const chunks: Buffer[] = []
      let size = 0
      res.on("error", reject)
      res.on("data", (chunk: Buffer) => {
        size += chunk.length
        if (size > most) {
          res.destroy()
          reject(incompatible(to.host, "its answer has no end"))
        } else chunks.push(chunk)
      })
      res.on("end", () =>
        resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }),
      )
    },
  )
  req.on("error", reject)
  req.end(bytes)
  return promise.catch((error: unknown) => {
    if (error instanceof CheckError) throw error
    if (signal.aborted) throw unreachable(to.host, `no answer in ${timeoutMs / 1000} seconds`)
    const code = String((error as NodeJS.ErrnoException)?.code ?? "")
    if (/TLS|SSL|CERT|ISSUER|SELF_SIGNED|VERIFY/.test(code))
      throw unreachable(to.host, "its certificate is not valid")
    throw unreachable(to.host, code === "ECONNREFUSED" ? "nothing answers there" : undefined)
  })
}

const jsonOf = (reply: Reply): unknown => {
  try {
    return JSON.parse(reply.body) as unknown
  } catch {
    return undefined
  }
}

/** What an API's own error says, with the key cut out of it. */
const said = (reply: Reply, key: string): string => {
  const body = jsonOf(reply) as { error?: { message?: unknown } | string; message?: unknown }
  const message =
    typeof body?.error === "string" ? body.error : (body?.error?.message ?? body?.message)
  return typeof message === "string" ? scrub(message, key) : ""
}

/** Whatever its body: some providers' bot protection answers an unknown key with a web page. */
const isRefusal = (reply: Reply): boolean => reply.status === 401 || reply.status === 403

export interface Checked {
  /** The models it lists; empty when it has no list. */
  readonly models: ReadonlyArray<ProviderModel>
}

/**
 * Whether the address answers as a compatible API and takes the key, and the models it lists.
 * A list alone proves nothing of the key, since some answer it to anyone, so an empty chat is
 * asked for as well: it is refused for the key first, and otherwise costs nothing.
 */
export const checkProvider = async (
  to: Endpoint,
  key: string,
  options: CheckOptions,
): Promise<Checked> => {
  const address = await placeOf(to, options)
  const timeoutMs = options.timeoutMs ?? 15_000
  const [list, chat] = await Promise.all([
    ask(to, address, key, "GET", "/models", undefined, timeoutMs),
    ask(to, address, key, "POST", "/chat/completions", { model: "", messages: [] }, timeoutMs),
  ])
  if (isRefusal(list) || isRefusal(chat)) throw refused(to.host)
  if ([list, chat].every((one) => one.status >= 300 && one.status < 400))
    throw incompatible(to.host, "it sends every request elsewhere")
  let models: ReadonlyArray<ProviderModel> = []
  let listed = false
  if (list.status === 200) {
    try {
      models = parseModels(jsonOf(list)).models.slice(0, modelCap)
      listed = true
    } catch {
      // An answer that is no list: the chat's answer decides.
    }
  }
  // Without a list, its refusal of an empty chat has to read as an API's own.
  const error = (jsonOf(chat) as { error?: unknown } | undefined)?.error
  if (!listed && (typeof error !== "object" || error === null)) {
    if (chat.status >= 500)
      throw unreachable(to.host, `it answered with an error of its own, ${chat.status}`)
    throw incompatible(to.host, "it has no /models and no /chat/completions")
  }
  return { models }
}

/** One short message to the model, answered or not: what an agent on it would meet. */
export const checkModel = async (
  to: Endpoint,
  key: string,
  model: string,
  options: CheckOptions,
): Promise<void> => {
  const address = await placeOf(to, options)
  const send = (limit: Record<string, number>) =>
    ask(
      to,
      address,
      key,
      "POST",
      "/chat/completions",
      { model, messages: [{ role: "user", content: "Say OK." }], ...limit },
      Math.max(options.timeoutMs ?? 0, 60_000),
    )
  let reply = await send({ max_tokens: 16 })
  // Newer models take the limit under its other name only.
  if (reply.status === 400 && /max_completion_tokens/.test(reply.body))
    reply = await send({ max_completion_tokens: 16 })
  if (isRefusal(reply)) throw refused(to.host)
  if (reply.status === 200) {
    const answer = jsonOf(reply) as { choices?: unknown } | undefined
    if (Array.isArray(answer?.choices)) return
    throw incompatible(to.host, "its answer to a chat is not one")
  }
  // Into a sentence of its own, which ends with a full stop already.
  const words = said(reply, key)
    .trim()
    .replace(/[.\s]+$/, "")
  throw new CheckError(
    "model",
    reply.status === 402 || reply.status === 429
      ? `${to.host} would not run ${model} now (${words || reply.status}). Check the account's credit and limits there.`
      : `${to.host} did not run ${model}: ${words || `it answered ${reply.status}`}. Pick or type another model.`,
  )
}
