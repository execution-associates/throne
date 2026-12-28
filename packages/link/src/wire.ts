// What crosses the relay. The machine keeps one socket for all of its apps, so each frame on
// it says which one it is for; an app's socket carries the same payload bare. The relay reads
// these few bytes and nothing after them: every payload is a handshake message or sealed.

/** Relay → machine: an app came. Both ways: a payload. Both ways: it is over. */
export const frameOpen = 1
export const frameData = 2
export const frameClose = 3

export interface Frame {
  readonly channel: number
  readonly kind: number
  readonly payload: Uint8Array
}

export const packFrame = (
  channel: number,
  kind: number,
  payload?: Uint8Array,
): Uint8Array<ArrayBuffer> => {
  const frame = new Uint8Array(5 + (payload?.byteLength ?? 0))
  new DataView(frame.buffer).setUint32(0, channel)
  frame[4] = kind
  if (payload) frame.set(payload, 5)
  return frame
}

export const readFrame = (frame: Uint8Array): Frame | undefined => {
  if (frame.byteLength < 5) return undefined
  return {
    channel: new DataView(frame.buffer, frame.byteOffset, frame.byteLength).getUint32(0),
    kind: frame[4]!,
    payload: frame.subarray(5),
  }
}

/** Most of one payload: a Noise message. */
export const payloadLimit = 65_535
/** And of what is sealed in one, without Noise's tag. */
export const plainLimit = payloadLimit - 16
/** What a frame counts as on top of its bytes, so that many small ones count too. */
export const frameCost = 4096
/** What each end keeps itself to, a second, for one app. */
export const bytesPerSecond = 16 * 1024 * 1024
/** What the relay lets through: twice that, and as much again at once. Past it the app's channel ends. */
export const relayBytesPerSecond = 2 * bytesPerSecond
export const relayBurst = 4 * bytesPerSecond

/**
 * And what it lets through for one customer: every machine, app and direction together. As much
 * again at once is what two seconds bring, less than the relay's object is quiet for before it may
 * sleep and forget what it counted.
 */
export const customerBytesPerSecond = 4 * bytesPerSecond
export const customerBurst = 2 * customerBytesPerSecond

/** Said by either end on a quiet socket and answered by the relay itself. */
export const ping = "ping"
export const pong = "pong"
export const pingMs = 20_000
/** A socket with no pong for this long is dead. */
export const deadMs = 50_000

/** Why the relay, or an end, closed a socket. */
export const closed = {
  /** The other end is not there, or left. */
  gone: 4001,
  /** A newer socket of the same machine took its place. */
  replaced: 4002,
  /** Too much, too big, or not of this protocol. */
  refused: 4003,
  /** The sign-in behind it, or the machine's place in the account, is over. */
  ended: 4004,
} as const
