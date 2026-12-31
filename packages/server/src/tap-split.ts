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
import { networkInterfaces } from "node:os"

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

/** How long one address has to answer before the next is tried. */
export const connectMs = 3000

/**
 * The first of `addresses` that `connect` reaches, each given `ms`. One that answers after its
 * time is `drop`ped, and none is tried once whoever asked is `gone`.
 */
export async function connectInTurn<S>(
  addresses: ReadonlyArray<string>,
  connect: (address: string) => Promise<S>,
  drop: (late: S) => void,
  gone: () => boolean,
  ms: number = connectMs,
): Promise<S> {
  let failed: unknown = new Error("nothing to connect to")
  for (const address of addresses) {
    if (gone()) break
    const tried = connect(address)
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<never>((_, reject) => {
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
