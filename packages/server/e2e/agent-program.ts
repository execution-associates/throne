import { givenServers } from "./given-servers.ts"
import { history, permissionPrompt, ran, status, turn } from "./session.ts"

/** The command a permission dialog on screen asks to run, while one is up. */
let asking: string | null = null

/**
 * Files an ask as an agent on any harness does: a command on the PATH, run with
 * only the environment that Throne and herdr-core gave this process.
 */
async function file(command: string[], question: string) {
  const child = Bun.spawn([...command, question, "--option", "Alpha", "--option", "Beta"], {
    stdout: "pipe",
    stderr: "pipe",
  })
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  if (code !== 0) throw new Error(`${command.join(" ")} failed (${code}): ${out}${err}`)
  return (JSON.parse(out) as { ask_id: string }).ask_id
}

// Match Claude Code's discovery, probe and recording sequence on Linux.
const recorderAvailable = () => Bun.spawnSync(["arecord", "--version"]).success
async function hear(input: string) {
  if (!recorderAvailable()) return "Recorder missing"
  const args = ["arecord", "-f", "S16_LE", "-r", "16000", "-c", "1", "-t", "raw"]
  const probe = Bun.spawn([...args, "/dev/null"])
  // Model the hold before Claude starts listening. The warm recording must
  // include sound from this interval, even before the recorder exists.
  await Bun.sleep(input.startsWith("RECORD WARM") ? 550 : 150)
  if (probe.exitCode !== null) return "Recorder probe failed"
  probe.kill("SIGTERM")
  await probe.exited
  if (!recorderAvailable()) return "Recorder disappeared"
  const recorder = Bun.spawn([...args, "-q", "-"], { stdout: "pipe" })
  const chunks: Uint8Array[] = []
  let heard = 0
  for await (const bytes of recorder.stdout) {
    chunks.push(bytes)
    heard += bytes.length
    // Two seconds: the first may be silence, while the page is still opening its microphone.
    if (heard >= 64_000) {
      recorder.kill("SIGTERM")
      break
    }
  }
  const code = await recorder.exited
  await Bun.write(`${process.env.HOME}/${input}.pcm`, Buffer.concat(chunks))
  return `${input} heard ${heard ? "audio" : "0 bytes"} (${recorder.signalCode ?? code})`
}

/**
 * Claude Code's voice input, once `VOICE ON` turned it on: Space held records, and what it
 * heard is at the prompt, which its mod's hook (mod/hooks/draft.ts) lets throne read and clear.
 */
const voice = { on: false, spaces: 0, last: 0, prompt: "" }
async function offerPrompt() {
  const at = (path: string) => new URL(path, process.env.THRONE_MIC_URL)
  const headers = { "x-throne-terminal": process.env.HC_TERMINAL_ID! }
  const post = (path: string, body: unknown) =>
    fetch(at(path), { method: "POST", headers, body: JSON.stringify(body) })
  for (;;) {
    const job = await post("/api/draft/mine", {})
      .then((answer) => answer.json() as Promise<{ id?: string; expected?: string; text?: string }>)
      .catch(() => ({ id: undefined, expected: undefined, text: undefined }))
    if (!job.id) {
      await Bun.sleep(250)
      continue
    }
    const same = job.expected === undefined || job.expected === voice.prompt
    if (same && job.text !== undefined) voice.prompt = job.text
    const status = same ? "ok" : "conflict"
    await post("/api/draft/mine/result", { id: job.id, status, text: voice.prompt, cursor: 0 })
  }
}
async function listen() {
  const recorder = Bun.spawn(
    ["arecord", "-f", "S16_LE", "-r", "16000", "-c", "1", "-t", "raw", "-q", "-"],
    { stdout: "pipe" },
  )
  const quiet = setInterval(() => {
    if (Date.now() - voice.last > 300) recorder.kill("SIGTERM")
  }, 50)
  // What it shows as it listens is not yet what it makes of it.
  const before = voice.prompt
  let sound = false
  const heard = (words: string) => {
    if (sound) voice.prompt = `${before} ${words}`.trim()
  }
  for await (const bytes of recorder.stdout) {
    if (sound || bytes.every((one) => one === 0)) continue
    sound = true
    heard("Survey the wreath")
  }
  clearInterval(quiet)
  await Bun.sleep(900)
  heard("Survey the reef")
  voice.spaces = 0
}

// The agent asks through throne's ask command, by its link's name (ASK:) or as
// `throne ask` (THRONE ASK:). The answer comes back over the PTY.
async function respond(input: string) {
  status("working")
  if (/^RECORD (COLD|WARM|STALE)( AGAIN)?$/.test(input)) {
    turn(input, await hear(input))
  } else if (input.endsWith("VOICE ON")) {
    voice.on = true
    void offerPrompt()
    turn(input, "Listening from now on")
  } else if (input.startsWith("ASK: ")) {
    turn(input, `Filed ${await file(["throne-ask"], input.slice(5))}`)
  } else if (input.startsWith("THRONE ASK: ")) {
    turn(input, `Filed ${await file(["throne", "ask"], input.slice(11))}`)
  } else if (input.startsWith("PERMIT: ")) {
    // Blocked until a key answers it: 1 allows, 2 denies.
    asking = input.slice(8)
    permissionPrompt(asking)
  } else if (input.startsWith("/pet ")) {
    ran("pet", input.slice(5), "Pick a companion.\n  1  Pebble\n  2  Fern")
  } else if (input.startsWith("PONDER: ")) {
    // At work for as long as it is told, and then it answers.
    await Bun.sleep(Number(input.slice(8)) * 1000)
    turn(input, "Pondered it")
  } else if (input.startsWith("FINISH: ")) {
    // A turn that ends as done, for the person to look at.
    turn(input, `Finished ${input.slice(8)}`, "done")
  } else if (input === "TABLE") {
    const finding = "The evening tide comes in through every one of the harbor's gates. ".repeat(8)
    turn(input, `| Severity | Finding |\n| --- | --- |\n| **Medium** | ${finding}|`)
  } else if (input === "Which servers?") {
    turn(input, await givenServers(process.argv))
  } else if (input === "Which flags?") {
    const after = (flag: string) => process.argv[process.argv.indexOf(flag) + 1] ?? ""
    const told = process.argv.some((one) => one.includes("# Archiving yourself when finished"))
    turn(input, `Flags ${after("--model")} ${after("--effort")} ${told ? "archives" : "stays"}`)
  } else if (input === "Which mod?") {
    const mod = process.argv.find((one) => one.startsWith("--plugin-dir="))
    turn(input, `Mod ${mod ?? "missing"}`)
  } else if (input === "Which endpoint?") {
    const { ANTHROPIC_BASE_URL, ANTHROPIC_MODEL } = process.env
    turn(input, `Endpoint ${ANTHROPIC_BASE_URL ?? "none"} for ${ANTHROPIC_MODEL ?? "none"}`)
  } else if (input.startsWith("[throne inbox]")) {
    turn(input, `Acknowledged: ${input}`)
  } else {
    turn(input, history.length ? `Remembered ${history[0]}. Received ${input}` : `Echo ${input}`)
  }
}

process.stdin.setRawMode(true)
process.stdout.write("\x1b[?2004h")
if (history.length) status("idle")
else await respond(process.argv.at(-1)!)
// These journeys send single-line messages; a PTY read can split a paste.
let pending = ""
process.stdin.setEncoding("utf8")
for await (const chunk of process.stdin) {
  if (chunk === "\x03") process.exit(0)
  if (asking !== null) {
    const key = chunk.trim()
    if (key !== "1" && key !== "2") continue
    const command = asking
    asking = null
    turn(`PERMIT: ${command}`, `${key === "1" ? "Allowed" : "Denied"} ${command}`)
    continue
  }
  if (voice.on && /^ +$/.test(chunk)) {
    if (Date.now() - voice.last > 1000) voice.spaces = 0
    voice.last = Date.now()
    const before = voice.spaces
    voice.spaces += chunk.length
    if (before < 5 && voice.spaces >= 5) void listen()
    continue
  }
  const lines = (pending + chunk).split("\r")
  pending = lines.pop()!
  for (const line of lines) {
    const typed = line.replaceAll("\x1b[200~", "").replaceAll("\x1b[201~", "").trim()
    const input = voice.prompt + typed
    voice.prompt = ""
    if (input) await respond(input)
  }
}
