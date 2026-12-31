// A first-boot unit runs this as the server user and disposes of its input when it exits.
// Only the setup file chooses the origins, the ordering browser and the allowed passkeys.
import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs"
import { hostname } from "node:os"
import { join } from "node:path"
import { fromBase64url, toBase64url } from "@throne/link"
import { IdentityError, type IdentityFile, keysOf, newIdentity, siteOf } from "./identity.ts"
import { deviceOf, type Enrolment, pair, PairingError, plainName } from "./pairing.ts"
import { publicKeyOf } from "./passkey.ts"

interface Setup extends Enrolment {
  readonly site: string
  readonly passkeyOrigin: string
}

const origin = (value: string) =>
  typeof value === "string" && value.startsWith("https://") && siteOf(value) === value

const bytes = (value: string, size?: number) => {
  if (typeof value !== "string" || !value) return false
  const decoded = fromBase64url(value)
  return (size === undefined || decoded.length === size) && toBase64url(decoded) === value
}

const openInput = (path: string) =>
  openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)

export function readSetup(path: string): Setup {
  const fd = path === "-" ? 0 : openInput(path)
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || (stat.mode & 0o077) !== 0 || stat.size > 64 * 1024)
      throw new Error("Expected a private setup file.")
    const setup = JSON.parse(readFileSync(fd, "utf8")) as Setup
    const { site, passkeyOrigin, secret, browserKey, passkeys, expiresAt } = setup
    if (
      !origin(site) ||
      !origin(passkeyOrigin) ||
      !bytes(secret, 32) ||
      !bytes(browserKey, 32) ||
      !Number.isSafeInteger(expiresAt) ||
      expiresAt > Date.now() + 86_400_000 ||
      !Array.isArray(passkeys) ||
      !passkeys.length ||
      !passkeys.every(
        ({ id, publicKey }) =>
          bytes(id) &&
          bytes(publicKey) &&
          publicKeyOf(fromBase64url(publicKey)).key.type === "public",
      )
    )
      throw new Error("Invalid setup file.")
    return { site, passkeyOrigin, secret, browserKey, passkeys, expiresAt }
  } finally {
    if (path !== "-") closeSync(fd)
  }
}

export async function enrol(file: IdentityFile, setup: Setup) {
  const { site, passkeyOrigin, expiresAt } = setup
  const identity = {
    ...newIdentity(site, plainName(hostname().split(".")[0])),
    ...(passkeyOrigin === site ? {} : { passkeys: passkeyOrigin }),
  }
  const keys = keysOf(identity)
  while (Date.now() < expiresAt) {
    if (!file.canEnrol()) throw new IdentityError("This machine has already been set up.")
    try {
      await pair(identity, keys, setup, (paired) => {
        file.enrol(identity, deviceOf(paired), expiresAt)
      })
      // The CLI exits immediately on return. Give the final ticket time to leave the socket.
      await Bun.sleep(250)
      return
    } catch (error) {
      if (!(error instanceof PairingError)) throw error
      // A dropped browser or an impostor must not consume the invitation. Keep the same machine
      // key and registration across attempts. RelayLink handles idle room timeouts itself.
      await Bun.sleep(Math.max(0, Math.min(1000, expiresAt - Date.now())))
    }
  }
  throw new IdentityError("The setup invitation has expired.")
}

// The installer runs as root. Pass its already-open file, never the secret in argv or the
// environment. runuser supplies the same home and ownership as the installed server.
async function asServerUser(path: string) {
  if (path === "-") throw new Error("Expected the setup file path.")
  const fd = openInput(path)
  try {
    const entry = process.argv[1]?.startsWith("/$bunfs") ? [] : [join(import.meta.dir, "../cli.ts")]
    const child = Bun.spawn(
      ["/usr/sbin/runuser", "-u", "throne", "--", process.execPath, ...entry, "enrol", "-"],
      { stdin: fd, stdout: "inherit", stderr: "inherit", cwd: "/" },
    )
    return await child.exited
  } finally {
    closeSync(fd)
  }
}

export async function runEnrol(file: IdentityFile, args: ReadonlyArray<string>) {
  if (args.length !== 1 || !args[0]) {
    console.error("Usage: throne enrol <file>")
    return 2
  }
  try {
    if (process.getuid?.() === 0) return await asServerUser(args[0])
    await enrol(file, readSetup(args[0]))
    return 0
  } catch (error) {
    // Even a JSON parse error can include the secret.
    console.error(error instanceof IdentityError ? error.message : "Throne could not finish setup.")
    return 1
  }
}
