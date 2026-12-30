// Where the Linux of this browser runs (unkernel), beside the page and not in it: the kernel, its disk
// (disk.ts) and its internet (net.ts), from the files that the site has of it
// (packages/cloud/scripts/shell.ts). The page says what to begin with, and gives a port for each
// connection to the herdr-core in it (boot.ts). It ends as the page ends the worker.
import { type Blocks, type DiskFolder, folderOf, isUnreadable, journalled, sealed } from "./disk.ts"
import { backend } from "./net.ts"
import { readRegistry, registry, settings } from "./npm.ts"

export interface Begin {
  /** Where the site has the files: a whole address that ends in their version and a slash. */
  readonly files: string
  /** The disk's name in this browser, and what it is sealed with. */
  readonly disk: string
  readonly key: Uint8Array
  /** The person has given up what is on a disk that can't be read or opened. */
  readonly anew: boolean
  /** Where its internet is had; none without. */
  readonly relay: string | undefined
}
/** What the page asks, and what it hears. */
export type Asked =
  | { readonly begin: Begin }
  | { readonly connect: MessagePort }
  | { readonly settle: number }
export type Heard =
  | { readonly begun: true }
  | { readonly cannot: true }
  | { readonly unreadable: true }
  | { readonly unopened: true }
  | { readonly mended: true }
  | { readonly failed: string }
  | { readonly settled: number }
  | { readonly over: string }

interface Pipe {
  readonly stdin: WritableStream<Uint8Array>
  readonly stdout: ReadableStream<Uint8Array>
  readonly stderr: ReadableStream<Uint8Array>
}
interface Kernel {
  spawn(file: string, args: ReadonlyArray<string>, options: { pty: false }): Promise<Pipe>
  exec(
    file: string,
    args: ReadonlyArray<string>,
    options?: { user?: string; input?: Uint8Array | string },
  ): Promise<{ stdout: string; stderr: string; exitCode: number | null }>
  readonly exited: Promise<{ kind: string }>
  /** Has Linux write down all that it holds, without a program for it: true once the disk has it. */
  sync(): Promise<boolean>
}
interface Unkernel {
  checkSupport(): Promise<{ ok: boolean }>
  createKernel(options: unknown): Promise<Kernel>
  bundledBoot(module: WebAssembly.Module): { datadisk?: Uint8Array }
  openDataDisk(options: unknown): Promise<Blocks>
  /** Answers plain HTTP to these names here, and has `inner` for all else. */
  fetchRoutes(
    inner: unknown,
    routes: Record<string, (request: Request) => Promise<Response>>,
    options: { log: (line: string) => void },
  ): unknown
}

const say = (heard: Heard) =>
  (self as unknown as { postMessage(of: Heard): void }).postMessage(heard)
const log = (line: string) => console.debug(`shell: ${line}`)

async function fetched(at: URL): Promise<Response> {
  const answer = await fetch(at)
  // A site that has no such file may answer with its page.
  if (!answer.ok || answer.headers.get("content-type")?.startsWith("text/html"))
    throw new Error("the shell's files could not be loaded")
  return answer
}
/** Its Alpine, four megabytes that are read and never written. */
const image = (bytes: Uint8Array) => ({
  size: bytes.length,
  readOnly: true,
  flags: 1,
  read(at: number, views: ReadonlyArray<Uint8Array>) {
    for (const view of views) {
      const part = bytes.subarray(at, at + view.length)
      view.set(part)
      view.fill(0, part.length)
      at += view.length
    }
  },
  write() {
    throw new Error("it is read alone")
  },
})
class Unreadable extends Error {}
class Unopened extends Error {}
/** What is written to it stays in the browser, sealed; in memory alone where a browser keeps nothing. */
async function disk(
  unkernel: Unkernel,
  module: WebAssembly.Module,
  { disk: name, key, anew }: Begin,
) {
  const template = unkernel.bundledBoot(module).datadisk
  let folder: DiskFolder
  try {
    folder = await folderOf(name)
  } catch (error) {
    log(`nothing is kept: ${String(error)}`)
    return unkernel.openDataDisk({ template, name, log, mode: "snapshot", snapshotLimit: -1 })
  }
  const dir = sealed(folder, key)
  // The person was asked and said so, of a disk that can't be read or opened.
  if (anew) for (const one of await folder.list()) await folder.remove(one)
  else if (await isUnreadable(dir)) throw new Unreadable()
  const made = await unkernel.openDataDisk({ template, name, log, backend: "opfs", dir })
  // It makes the disk safer, and one that can't be told so is opened all the same.
  const said = await journalled(made).catch((error: unknown) => log(String(error)))
  if (!said) log("the disk was not told to journal what is in files, and is taken as it is")
  return made
}

/** Alpine's other half, where most programs are, is there from the start. */
const programs = `
more=$(sed -n 's#/main/*$#/community#p' /etc/apk/repositories)
grep -q '/community' /etc/apk/repositories || echo "$more" >> /etc/apk/repositories`

/**
 * Whether it is the person's Linux that runs. Where its own files are so broken that it can't
 * (`/bin/sh` is gone), unkernel starts a plain one in memory, whose home is empty and goes with the
 * page. Then all that had been changed in it but the home folders is put aside on the disk, and the
 * next start is whole.
 */
const whole = `base=/run/kw-base
grep -q ' /data ext4 ' /proc/mounts || { echo unopened; exit 0; }
if ! grep -qx upper=data $base; then
  grep -q '^why=safe mode' $base || { echo unopened; exit 0; }
  of=$(sed -n 's/^state=//p' $base)
  to=$of/set-aside-$(date +%Y%m%d-%H%M%S)
  mkdir -p "$to" && cd "$of/upper" || exit 1
  for one in * .[!.]*; do
    case "$one" in home | root) continue ;; esac
    [ -e "$one" ] || [ -L "$one" ] || continue
    mv "$one" "$to/" || exit 1
  done
  sync
  echo mended
  exit 0
fi`

/** So soon after it was written, a file is on the disk. */
const soonMs = 100
/**
 * A page goes without a word, and takes with it what Linux only holds in memory: files of the last
 * moment would be missing afterwards, or be there and empty. So Linux is had to write down what it
 * holds all the time, which costs a tenth of a millisecond where there is nothing to write.
 */
async function writesDown(made: Kernel): Promise<void> {
  let over = false
  void made.exited.then(() => (over = true))
  while (!over) {
    const began = performance.now()
    await made.sync().catch(() => false)
    const took = performance.now() - began
    // A rest as long as that took, for the programs; never so long that much could be lost by then.
    await new Promise((done) => setTimeout(done, Math.min(Math.max(took, soonMs), 3 * soonMs)))
  }
}

let kernel: Kernel | undefined
/** How long one try to have it all written down may take, and all of them. */
const [settledMs, settlesMs] = [3000, 10_000]
/**
 * What was written so far is on the disk. The kernel's own sync goes first, as a page that leaves may
 * have no time for a program; but it is through at the next flush, which may be another's. The program
 * waits for the whole of it, and what it says of itself is looked at: whoever waits here takes what
 * was done for kept.
 */
async function settled(): Promise<void> {
  await kernel?.sync().catch(() => false)
  for (const until = performance.now() + settlesMs; kernel && performance.now() < until;) {
    const wrong = await Promise.race([
      kernel.exec("sync", []).then(
        ({ exitCode, stderr }) => (exitCode === 0 ? undefined : `${exitCode} ${stderr}`),
        (error: unknown) => String(error),
      ),
      new Promise<string>((done) => setTimeout(() => done("no answer"), settledMs)),
    ])
    if (wrong === undefined) return
    log(`what was written may not be on the disk yet: ${wrong}`)
    await new Promise((done) => setTimeout(done, soonMs))
  }
}
async function begin(options: Begin): Promise<void> {
  const at = (name: string) => new URL(name, options.files)
  const unkernel = (await import(/* @vite-ignore */ at("web.mjs").href)) as Unkernel
  if (!(await unkernel.checkSupport()).ok) return say({ cannot: true })
  const [module, alpine] = await Promise.all([
    fetched(at("unkernel.wasm")).then((one) => WebAssembly.compileStreaming(one)),
    fetched(at("alpine.erofs")).then((one) => one.arrayBuffer()),
  ])
  const made = await unkernel.createKernel({
    kernel: module,
    distro: image(new Uint8Array(alpine)),
    disks: [await disk(unkernel, module, options)],
    ...(options.relay === undefined
      ? {}
      : {
          net: unkernel.fetchRoutes(
            backend(options.relay),
            { [registry]: (request) => readRegistry(request) },
            { log },
          ),
        }),
    log,
  })
  const root = async (script: string, input?: Uint8Array) => {
    const ran = await made.exec("sh", ["-c", script], {
      user: "root",
      ...(input ? { input } : {}),
    })
    if (ran.exitCode !== 0)
      throw new Error(`Linux could not be made ready: ${ran.stderr.slice(0, 300)}`)
    return ran.stdout.trim()
  }
  void writesDown(made)
  const had = await root(
    `${whole}
grep -qx data=journal /proc/fs/ext4/*/options || echo not-journalled
${settings}
${programs}
cat /usr/local/share/throne-shell 2>/dev/null || true`,
  )
  if (had === "unopened") throw new Unopened()
  if (had === "mended") return say({ mended: true })
  if (had.startsWith("not-journalled"))
    log(
      "files are written without the journal: what was just saved can be empty after a page has gone",
    )
  const version = new URL(options.files).pathname.replaceAll("'", "")
  if (had.split("\n").at(-1) !== version)
    await root(
      `cat > /usr/local/bin/hc.new && chmod 755 /usr/local/bin/hc.new && mv /usr/local/bin/hc.new /usr/local/bin/hc && echo '${version}' > /usr/local/share/throne-shell`,
      new Uint8Array(await (await fetched(at("hc"))).arrayBuffer()),
    )
  kernel = made
  void made.exited.then(({ kind }) => {
    kernel = undefined
    say({ over: kind })
  })
  say({ begun: true })
}

/** Its herdr-core, started if it isn't there, over this port: bytes either way, and null at the end. */
async function connect(port: MessagePort): Promise<void> {
  try {
    // A login shell's surroundings are what its terminals have.
    const started = await kernel!.exec("sh", ["-lc", "hc server start >/dev/null"])
    if (started.exitCode !== 0) throw new Error(started.stderr.slice(0, 300))
    const pipe = await kernel!.spawn("hc", ["connect"], { pty: false })
    void pipe.stderr.cancel().catch(() => undefined)
    const writer = pipe.stdin.getWriter()
    port.onmessage = ({ data }: MessageEvent<Uint8Array | null>) =>
      void (data === null ? writer.close() : writer.write(data)).catch(() => port.postMessage(null))
    const reader = pipe.stdout.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      port.postMessage(value.slice())
    }
  } catch (error) {
    log(`no way to its terminals: ${String(error)}`)
  }
  port.postMessage(null)
}

self.addEventListener("message", ({ data }: MessageEvent<Asked>) => {
  if ("begin" in data)
    void begin(data.begin).catch((error: unknown) =>
      say(
        error instanceof Unreadable
          ? { unreadable: true }
          : error instanceof Unopened
            ? { unopened: true }
            : { failed: error instanceof Error ? error.message : String(error) },
      ),
    )
  else if ("connect" in data) void connect(data.connect)
  else void settled().then(() => say({ settled: data.settle }))
})
