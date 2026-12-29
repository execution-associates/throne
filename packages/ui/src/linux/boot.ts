// Linux in this browser (unkernel), with herdr-core in it, from the files that the site has of them
// (packages/cloud/scripts/shell.ts). They are loaded when somebody first opens a terminal.
//
// It runs in a worker of its own beside the page, on one processor. The page needn't be isolated from
// other origins for that: only several processors and shared memory would ask for it, and it would cost
// the page its sign-in windows and the frames of agents' pages.
import { nativeFetch } from "../machines/machines.ts"
import { Hc } from "./hc.ts"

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
}

export interface Linux {
  /** Its herdr-core, connected; another one when that one was ended. */
  readonly hc: () => Promise<Hc>
  readonly exited: Promise<string>
  /** Everything written so far is on the browser's disk after this. */
  readonly settle: () => Promise<unknown>
}

export const cannot =
  "This browser can't run the shell. It needs a current Chrome or Edge (137), Firefox (153) or Safari (27)."

/**
 * Its image, which is read by parts. Not every site answers for a part of a file (Cloudflare's static
 * assets send the whole), and it is four megabytes: so the page has all of it, and gives the parts
 * itself, where the browser can do that.
 */
async function image(at: URL): Promise<object | string> {
  const answer = await nativeFetch(at)
  if (!answer.ok) throw new Error("the shell's files could not be loaded")
  const url = URL.createObjectURL(await answer.blob())
  const part = await nativeFetch(url, { headers: { range: "bytes=0-7" } }).catch(() => undefined)
  if (part?.status === 206) return { kind: "http", url, cacheTurns: false }
  URL.revokeObjectURL(url)
  return at.href
}

export async function startLinux(options: {
  /** Where the site has the files: a path that ends in their version. */
  readonly files: string
  /** The disk's name in this browser: another account's is another. */
  readonly disk: string
  /** Where its internet is had; none without. */
  readonly relay: string | undefined
}): Promise<Linux> {
  const at = new URL(options.files.replace(/\/?$/, "/"), location.href)
  const unkernel = (await import(/* @vite-ignore */ new URL("web.mjs", at).href)) as {
    checkSupport(): Promise<{ ok: boolean }>
    createKernel(options: unknown): Promise<Kernel>
  }
  if (!(await unkernel.checkSupport()).ok) throw new Error(cannot)
  const kernel = await unkernel.createKernel({
    worker: true,
    // By the browser's own way: the page's goes to a machine, and these files are the site's.
    kernel: await nativeFetch(new URL("unkernel.wasm", at)),
    distro: await image(new URL("alpine.erofs", at)),
    disks: [{ kind: "data", template: "bundled", backend: "opfs", name: options.disk }],
    ...(options.relay === undefined
      ? {}
      : { net: { kind: "net", backend: { kind: "wisp", servers: options.relay } } }),
    log: (line: string) => console.debug(`shell: ${line}`),
  })
  const root = async (script: string, input?: Uint8Array) => {
    const ran = await kernel.exec("sh", ["-c", script], {
      user: "root",
      ...(input ? { input } : {}),
    })
    if (ran.exitCode !== 0)
      throw new Error(`Linux could not be made ready: ${ran.stderr.slice(0, 300)}`)
    return ran.stdout.trim()
  }
  // A page goes without a word, and what was written by then is to be there again: it goes to the
  // disk every second, and not after the half a minute that Linux would take.
  const had = await root(
    `setsid sh -c 'while sleep 1; do sync; done' </dev/null >/dev/null 2>&1 &
cat /usr/local/share/throne-shell 2>/dev/null || true`,
  )
  if (had !== at.pathname) {
    const answer = await nativeFetch(new URL("hc", at))
    if (!answer.ok) throw new Error("the shell's programs could not be loaded")
    await root(
      `cat > /usr/local/bin/hc.new && chmod 755 /usr/local/bin/hc.new && mv /usr/local/bin/hc.new /usr/local/bin/hc && echo '${at.pathname.replaceAll("'", "")}' > /usr/local/share/throne-shell`,
      new Uint8Array(await answer.arrayBuffer()),
    )
  }

  let alive = true
  let connected: Promise<Hc> | undefined
  const connect = async (): Promise<Hc> => {
    // A login shell's surroundings are what its terminals have.
    const started = await kernel.exec("sh", ["-lc", "hc server start >/dev/null"])
    if (started.exitCode !== 0)
      throw new Error(`the terminals could not be started: ${started.stderr.slice(0, 300)}`)
    const pipe = await kernel.spawn("hc", ["connect"], { pty: false })
    void pipe.stderr.cancel().catch(() => undefined)
    const writer = pipe.stdin.getWriter()
    const hc = new Hc(
      (bytes) => void writer.write(bytes).catch(() => hc.end()),
      () => {
        connected = undefined
        void writer.close().catch(() => undefined)
      },
    )
    void (async () => {
      const reader = pipe.stdout.getReader()
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          hc.feed(value)
        }
      } catch {
        // It is over either way.
      }
      hc.end()
    })()
    await hc.hello
    return hc
  }
  return {
    hc: () => {
      if (!alive) return Promise.reject(new Error("Linux has stopped."))
      const now = (connected ??= connect())
      now.catch(() => (connected = undefined))
      return now
    },
    exited: kernel.exited.then(({ kind }) => {
      alive = false
      void connected?.then((hc) => hc.end())
      return kind
    }),
    settle: () => kernel.exec("sync", []),
  }
}
