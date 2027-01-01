// What the tap does differently on a machine with two accounts (agent-layout.ts):
// there it runs as throne and the sessions that reach it run as `agents`, so it
// must not be a way to do what only throne may.
//
// - systemd holds its loopback port and passes it on to a socket only throne
//   reaches, so `agents` can't listen there while the tap restarts.
// - Its own TLS servers listen on sockets in its folder, not on loopback.
// - It passes nothing on to this machine itself, where the firewall lets
//   throne reach what it refuses `agents`: the owner API above all. Its unit
//   refuses loopback to it in the kernel too.
// - The authorities sessions trust go to a folder `agents` can read.
import { lookup } from "node:dns/promises"
import { BlockList, isIPv6 } from "node:net"
import { networkInterfaces, totalmem } from "node:os"

export interface TapSplit {
  /** The socket systemd's proxy connects to, in place of the proxy's port. */
  readonly socket: string
  /** Where the authorities sessions trust are written, readable by them. */
  readonly trust: string
}

const own = new BlockList()
own.addSubnet("0.0.0.0", 8)
own.addSubnet("127.0.0.0", 8)
own.addSubnet("169.254.0.0", 16)
own.addAddress("::", "ipv6")
own.addAddress("::1", "ipv6")
own.addSubnet("fe80::", 10, "ipv6")

const family = (address: string) => (isIPv6(address) ? "ipv6" : "ipv4")

/**
 * The addresses `host` may be connected to: none when any of them is this
 * machine's own. They are what is then connected to, so a name that answers
 * otherwise a moment later changes nothing.
 */
export async function remoteAddresses(
  host: string,
  resolve: (host: string) => Promise<ReadonlyArray<string>> = async (name) =>
    (await lookup(name, { all: true, verbatim: true })).map((one) => one.address),
): Promise<ReadonlyArray<string> | undefined> {
  const found = await resolve(host)
  const mine = new BlockList()
  for (const one of Object.values(networkInterfaces()).flat()) {
    if (one) mine.addAddress(one.address.split("%")[0]!, family(one.address))
  }
  const local = found.some((address) => {
    const plain = address.split("%")[0]!
    return own.check(plain, family(plain)) || mine.check(plain, family(plain))
  })
  return local || found.length === 0 ? undefined : found
}

/**
 * What the tap holds at the most, with two accounts: agents reach it, and it must go on answering
 * Throne whatever they ask of it. Past one, the new one is refused.
 */
export interface Limits {
  /** Connects under way, those given up on until they really end: each holds a descriptor. */
  readonly pending: number
  /** Connections that ask for something. Under what systemd's proxy passes on at once. */
  readonly connections: number
  /** Bytes of the request bodies held together. */
  readonly bodies: number
}
export const splitLimits: Limits = {
  pending: 512,
  connections: 1536,
  bodies: Math.max(128 * 1024 ** 2, Math.min(512 * 1024 ** 2, Math.floor(totalmem() / 16))),
}

/** There is no room for one more. */
export class Full extends Error {}

/** So many at once, counted until each ends. */
export class Room {
  private held = 0
  constructor(private readonly most: number = Infinity) {}

  /** Takes `amount` more; what gives it back, once. */
  take(amount = 1): () => void {
    if (this.held + amount > this.most) throw new Full()
    this.held += amount
    let given = false
    return () => {
      if (!given) this.held -= amount
      given = true
    }
  }

  /** Starts what `start` does if there is room, and counts it until it ends, however long. */
  hold<T>(start: () => Promise<T>): Promise<T> {
    const done = this.take()
    const running = start()
    running.then(done, done)
    return running
  }
}

/**
 * A request's whole body, counted against `room` as it arrives, and what gives the count back.
 * Throws `Full`, with nothing kept, once there is no room for it.
 */
export async function heldBody(
  request: Request,
  room: Room,
): Promise<{ bytes: ArrayBuffer; done: () => void }> {
  const taken: Array<() => void> = []
  const done = () => taken.forEach((one) => one())
  try {
    const chunks: Array<Uint8Array> = []
    for await (const chunk of (request.body ?? []) as AsyncIterable<Uint8Array>) {
      taken.push(room.take(chunk.byteLength))
      chunks.push(chunk)
    }
    return { bytes: await new Blob(chunks as Array<BlobPart>).arrayBuffer(), done }
  } catch (error) {
    done()
    throw error
  }
}

/** How long one address has to answer before the next is tried. */
export const connectMs = 3000

/**
 * The first of `addresses` that `connect` reaches, each given `ms` but the last, which has as long
 * as the system gives it: a slow one alone must still be reached. One that answers after its time
 * is `drop`ped, and none is tried once whoever asked is `gone`.
 */
export async function connectInTurn<S>(
  addresses: ReadonlyArray<string>,
  connect: (address: string) => Promise<S>,
  drop: (late: S) => void,
  gone: () => boolean,
  ms: number = connectMs,
): Promise<S> {
  let failed: unknown = new Error("nothing to connect to")
  for (const [index, address] of addresses.entries()) {
    if (gone()) break
    const tried = connect(address)
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<never>((_, reject) => {
      if (index === addresses.length - 1) return
      timer = setTimeout(() => {
        tried.then(drop, () => {})
        reject(new Error(`no answer from ${address}`))
      }, ms)
    })
    try {
      return await Promise.race([tried, late])
    } catch (error) {
      failed = error
    } finally {
      clearTimeout(timer)
    }
  }
  throw failed
}
