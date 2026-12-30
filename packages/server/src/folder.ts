// A bot's folder, wherever it is: on this machine, read and written with the
// file system, or on another machine herdr-core reaches (over ssh), read and
// written through herdr-core's `machine.exec` there. Everything throne keeps
// in a bot's folder (its .mcp.json, its fnox store, the relay) goes
// through this, so a bot on another machine is a bot like any other.
import { spawn } from "node:child_process"
import { chmod, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"

export type Call = <T>(method: string, params: Record<string, unknown>) => Promise<T>

export interface Ran {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

export interface BotFolder {
  /** The folder, as a path on its own machine. */
  readonly path: string
  /** Its machine, as herdr-core names it; null for this one. */
  readonly machine: string | null
  /** A file under the folder as text, or undefined when there is none. */
  read(relative: string): Promise<string | undefined>
  /** Writes a file under the folder whole, through a temporary one, making folders. */
  write(relative: string, data: string | Uint8Array, mode?: number): Promise<void>
  /**
   * The same, only while the file still says `was` (undefined: while there is none), looked at right
   * before the new one takes its place. Whether it did.
   */
  swap(relative: string, was: string | undefined, data: string, mode?: number): Promise<boolean>
  /** The names of the folders directly in a folder under it; none when it is missing. */
  folders(relative: string): Promise<ReadonlyArray<string>>
  /** Runs a program there, in the folder: argv as given, stdin when given. */
  exec(
    argv: ReadonlyArray<string>,
    stdin?: string | Uint8Array,
    env?: Record<string, string>,
  ): Promise<Ran>
}

const turns = new Map<string, Promise<unknown>>()
/** Does `work` once whatever was begun before for the same thing is over, whatever became of that. */
export async function inTurn<A>(of: string, work: () => Promise<A>): Promise<A> {
  const before = turns.get(of)
  const mine = (async () => {
    await before?.catch(() => undefined)
    return work()
  })()
  turns.set(of, mine)
  try {
    return await mine
  } finally {
    if (turns.get(of) === mine) turns.delete(of)
  }
}

/**
 * Changes a file that others write too: another part of throne, the bot itself, Claude Code. `change`
 * is given what the file says and answers what it is to say, or undefined to leave it. It is asked
 * again where somebody wrote it meanwhile, so it changes only what is its own.
 */
export const editFile = (
  folder: Pick<BotFolder, "path" | "machine" | "read" | "swap">,
  relative: string,
  change: (was: string | undefined) => string | undefined | Promise<string | undefined>,
  mode?: number,
): Promise<void> =>
  inTurn(`${folder.machine ?? ""}:${join(folder.path, relative)}`, async () => {
    for (let tries = 0; tries < 10; tries++) {
      const was = await folder.read(relative)
      const next = await change(was)
      if (next === undefined || next === was) return
      if (await folder.swap(relative, was, next, mode)) return
    }
    throw new Error(`${relative} is being written by another program all the time: try again`)
  })

const bytes = (data: string | Uint8Array): Uint8Array =>
  typeof data === "string" ? new TextEncoder().encode(data) : data

const run = (
  argv: ReadonlyArray<string>,
  options: { cwd?: string; stdin?: Uint8Array; env?: Record<string, string> } = {},
): Promise<Ran> =>
  new Promise((resolve) => {
    const child = spawn(argv[0]!, argv.slice(1), {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      stdio: ["pipe", "pipe", "pipe"],
    })
    const out: Array<Buffer> = []
    const err: Array<Buffer> = []
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk))
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk))
    child.on("error", (error) => resolve({ code: 127, stdout: "", stderr: error.message }))
    child.on("close", (code) =>
      resolve({
        code: code ?? 1,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      }),
    )
    // A program that exits without reading its input closes the pipe first
    // (EPIPE): its exit code is the answer, not the failed write.
    child.stdin.on("error", () => undefined)
    child.stdin.end(options.stdin ? Buffer.from(options.stdin) : undefined)
  })

/** A folder on this machine. */
export function localFolder(path: string): BotFolder {
  const read = (relative: string) => readFile(join(path, relative), "utf8").catch(() => undefined)
  /** Beside the file, by a name of its own: two at once don't write into one. */
  const beside = async <A>(
    relative: string,
    data: string | Uint8Array,
    mode: number,
    take: (temporary: string, file: string) => Promise<A>,
  ): Promise<A> => {
    const file = join(path, relative)
    await mkdir(dirname(file), { recursive: true })
    const temporary = `${file}.${crypto.randomUUID()}.tmp`
    try {
      await writeFile(temporary, bytes(data), { mode })
      await chmod(temporary, mode)
      return await take(temporary, file)
    } finally {
      // Gone already where it took the file's place. It may hold a token, so none is left behind.
      await rm(temporary, { force: true })
    }
  }
  return {
    path,
    machine: null,
    read,
    write: (relative, data, mode = 0o600) => beside(relative, data, mode, rename),
    swap: (relative, was, data, mode = 0o600) =>
      beside(relative, data, mode, async (temporary, file) => {
        if ((await read(relative)) !== was) return false
        await rename(temporary, file)
        return true
      }),
    folders: async (relative) =>
      (await readdir(join(path, relative), { withFileTypes: true }).catch(() => []))
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name),
    exec: (argv, stdin, env) =>
      run(argv, {
        cwd: path,
        ...(stdin === undefined ? {} : { stdin: bytes(stdin) }),
        ...(env ? { env } : {}),
      }),
  }
}

const decode = (base64: string | undefined): string =>
  Buffer.from(base64 ?? "", "base64").toString("utf8")

/** Each path is given as an argument, never put into the shell line. */
const writeLine = `set -e; umask 077
mkdir -p "$(dirname "$1")"
t="$1.throne-tmp.$$"
trap 'rm -f "$t"' EXIT
cat > "$t"
chmod "$2" "$t"
mv "$t" "$1"`
/**
 * What it said (`$3` bytes; none for no file) comes before what it is to say. A Mac's head takes no
 * 0. 3 is said for one
 * thing alone: the file says another. Whatever else goes wrong ends it with its own words.
 */
const swapLine = `set -e; umask 077
mkdir -p "$(dirname "$1")"
t="$1.throne-tmp.$$"
trap 'rm -f "$t" "$t.all"' EXIT
cat > "$t.all"
tail -c "+$(($3 + 1))" "$t.all" > "$t"
chmod "$2" "$t"
if [ "$4" = there ]; then
  [ -e "$1" ] || exit 3
  was=$({ [ "$3" -eq 0 ] || head -c "$3" "$t.all"; } && echo x)
  now=$(cat "$1" && echo x)
  [ "$was" = "$now" ] || exit 3
else
  [ ! -e "$1" ] || exit 3
fi
mv "$t" "$1"`

/** A folder on another machine, reached through herdr-core. */
export function remoteFolder(call: Call, machine: string, path: string): BotFolder {
  const exec: BotFolder["exec"] = async (argv, stdin, env) => {
    const ran = await call<{ code: number | null; stdout?: string; stderr?: string }>(
      "machine.exec",
      {
        on: machine,
        argv,
        cwd: path,
        timeout: 120,
        ...(stdin === undefined ? {} : { input: Buffer.from(bytes(stdin)).toString("base64") }),
        ...(env ? { env } : {}),
      },
    )
    return { code: ran.code ?? 1, stdout: decode(ran.stdout), stderr: decode(ran.stderr) }
  }
  const at = (relative: string) => `${path.replace(/\/+$/, "")}/${relative}`
  return {
    path,
    machine,
    exec,
    read: async (relative) => {
      const ran = await exec(["sh", "-c", 'test -f "$1" && cat "$1"', "sh", at(relative)])
      return ran.code === 0 ? ran.stdout : undefined
    },
    write: async (relative, data, mode = 0o600) => {
      const ran = await exec(["sh", "-c", writeLine, "sh", at(relative), mode.toString(8)], data)
      if (ran.code !== 0) {
        throw new Error(
          `writing ${at(relative)} on ${machine}: ${ran.stderr.trim() || `exit ${ran.code}`}`,
        )
      }
    },
    swap: async (relative, was, data, mode = 0o600) => {
      const ran = await exec(
        [
          "sh",
          "-c",
          swapLine,
          "sh",
          at(relative),
          mode.toString(8),
          String(bytes(was ?? "").length),
          was === undefined ? "none" : "there",
        ],
        `${was ?? ""}${data}`,
      )
      if (ran.code === 3) return false
      if (ran.code !== 0) {
        throw new Error(
          `writing ${at(relative)} on ${machine}: ${ran.stderr.trim() || `exit ${ran.code}`}`,
        )
      }
      return true
    },
    folders: async (relative) => {
      const ran = await exec([
        "sh",
        "-c",
        'cd "$1" 2>/dev/null && for f in */; do [ -d "$f" ] && printf "%s\\n" "${f%/}"; done',
        "sh",
        at(relative),
      ])
      return ran.code === 0 ? ran.stdout.split("\n").filter((one) => one !== "") : []
    },
  }
}
