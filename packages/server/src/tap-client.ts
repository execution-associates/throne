// throne's side of the tap (tap-proxy.ts): whether it is up, for an agent's
// or bot's launch, a session's live events, for its Chat, and the network
// secrets' rules, handed to it. Over the tap's socket in throne's state folder.
import type { LiveRead } from "./tap.ts"
import type { TapRule } from "./tap-inject.ts"
import { type TapStatus, tapSocket } from "./tap-proxy.ts"

/**
 * What a session going out through the tap starts with: the proxy, loopback
 * reached directly, and throne's authorities to trust. NODE_EXTRA_CA_CERTS adds
 * them to Node's (Claude Code, its MCP servers). While a host is allow-listed
 * for a network secret, the clients whose one file replaces the system's
 * (curl, Python's requests and ssl, Go) are pointed at the system's
 * authorities with throne's.
 */
export function tapEnv(tap: TapStatus): Record<string, string> {
  // Throne's own listeners and anything else on loopback are reached directly.
  const direct = "localhost,127.0.0.1,::1"
  return {
    HTTPS_PROXY: tap.proxy,
    https_proxy: tap.proxy,
    NO_PROXY: direct,
    no_proxy: direct,
    NODE_EXTRA_CA_CERTS: tap.ca,
    ...(tap.bundle
      ? { SSL_CERT_FILE: tap.bundle, REQUESTS_CA_BUNDLE: tap.bundle, CURL_CA_BUNDLE: tap.bundle }
      : {}),
  }
}

/** Every variable tapEnv may set, so a launch can tell whether another setting would win over it. */
export const tapEnvNames: ReadonlyArray<string> = [
  "HTTPS_PROXY",
  "https_proxy",
  "NO_PROXY",
  "no_proxy",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "REQUESTS_CA_BUNDLE",
  "CURL_CA_BUNDLE",
]

export interface TapReader {
  /** Where agents reach the tap and the authority they trust, or undefined while it is down. */
  status(): Promise<TapStatus | undefined>
  /** A session's live events after `after`. */
  read(session: string, after: number): Promise<LiveRead>
}

/** A secret's value the tap masks in what sessions send their model. */
export interface TapMask {
  readonly name: string
  readonly value: string
}

/** The tap as the secrets' sync drives it (network-secrets.ts). */
export interface TapRules {
  status(): Promise<TapStatus | undefined>
  /**
   * Hands the tap the send rules and the masks, values included, and which
   * session unmasked which secret; its status after, or undefined when it
   * did not take them.
   */
  push(
    generation: string,
    rules: ReadonlyArray<TapRule>,
    masks?: ReadonlyArray<TapMask>,
    unmasked?: Readonly<Record<string, ReadonlyArray<string>>>,
  ): Promise<TapStatus | undefined>
}

/** A process that masks what goes to models beside the tap: the gateway's own (llm-service.ts). */
export interface MaskHolder {
  /** What it was last told, null for nothing yet; undefined while it is down. */
  generation(): Promise<string | null | undefined>
  tell(
    generation: string,
    masks: ReadonlyArray<TapMask>,
    unmasked: Readonly<Record<string, ReadonlyArray<string>>>,
  ): Promise<void>
}

/** The gateway's process, over its socket in throne's state folder. */
export class GatewayMasks implements MaskHolder {
  constructor(private readonly socket: string) {}

  private ask(init: RequestInit = {}): Promise<Response | undefined> {
    return fetch("http://llm/masks", {
      unix: this.socket,
      signal: AbortSignal.timeout(5000),
      ...init,
    } as RequestInit).catch(() => undefined)
  }

  async generation(): Promise<string | null | undefined> {
    const answer = await this.ask()
    if (!answer?.ok) return undefined
    const { generation } = (await answer.json()) as { generation?: unknown }
    return typeof generation === "string" ? generation : null
  }

  async tell(
    generation: string,
    masks: ReadonlyArray<TapMask>,
    unmasked: Readonly<Record<string, ReadonlyArray<string>>>,
  ): Promise<void> {
    await this.ask({
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ generation, rules: [], masks, unmasked }),
    })
  }
}

export class TapClient implements TapReader, TapRules {
  constructor(private readonly socket: string = tapSocket()) {}

  private async get<T>(path: string): Promise<T | undefined> {
    try {
      const response = await fetch(`http://tap${path}`, {
        unix: this.socket,
        signal: AbortSignal.timeout(1000),
      } as RequestInit)
      return response.ok ? ((await response.json()) as T) : undefined
    } catch {
      return undefined
    }
  }

  async status(): Promise<TapStatus | undefined> {
    const status = await this.get<TapStatus>("/healthz")
    return status && typeof status.proxy === "string" && typeof status.ca === "string"
      ? status
      : undefined
  }

  async push(
    generation: string,
    rules: ReadonlyArray<TapRule>,
    masks: ReadonlyArray<TapMask> = [],
    unmasked: Readonly<Record<string, ReadonlyArray<string>>> = {},
  ): Promise<TapStatus | undefined> {
    try {
      const response = await fetch("http://tap/rules", {
        unix: this.socket,
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ generation, rules, masks, unmasked }),
        signal: AbortSignal.timeout(30_000),
      } as RequestInit)
      return response.ok ? ((await response.json()) as TapStatus) : undefined
    } catch {
      return undefined
    }
  }

  async read(session: string, after: number): Promise<LiveRead> {
    if (!/^[A-Za-z0-9-]{1,64}$/.test(session)) return { events: [], next: 0 }
    return (await this.get<LiveRead>(`/live/${session}?after=${after}`)) ?? { events: [], next: 0 }
  }
}
