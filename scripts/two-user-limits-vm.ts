// In a disposable Ubuntu VM only, on a two-account install: what one program of
// `agents` can do to the others and to throne, and what root may be asked.
//
//   bun scripts/two-user-limits-vm.ts --disposable
import assert from "node:assert/strict"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { modernParams, mcpHeaders } from "../packages/protocol/src/mcp.ts"

const run = (...argv: string[]) => {
  const result = Bun.spawnSync(argv, { stdin: "ignore", stderr: "inherit" })
  assert(result.success, argv.join(" "))
  return result.stdout.toString().trim()
}
assert(
  process.argv.includes("--disposable") &&
    process.getuid?.() === 0 &&
    run("systemd-detect-virt", "--vm") &&
    existsSync("/usr/local/bin/throne-as-agents"),
)
const base = "http://127.0.0.1:8290"
const asWork = (...args: string[]) => run("runuser", "-u", "agents", "--", ...args)
const nonce = Date.now()
const wait = async (what: string, ready: () => Promise<boolean> | boolean) => {
  for (let i = 0; i < 300; i++) {
    if (await ready()) return
    await Bun.sleep(200)
  }
  throw Error(`Timed out waiting for ${what}`)
}
async function api(path: string, body?: unknown, method = body ? "POST" : "GET") {
  const response = await fetch(`${base}/api/${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(120000),
  })
  const answer = await response.json()
  if (!response.ok) throw Error(`${path} ${response.status} ${answer.error}`)
  return answer
}
async function tool(name: string, args: Record<string, unknown>) {
  const params = modernParams({ name, arguments: args }, { name: "test", version: "1" })
  const reply = await (
    await fetch(`${base}/mcp`, {
      method: "POST",
      headers: mcpHeaders("tools/call", params),
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params }),
    })
  ).json()
  assert(!reply.error && !reply.result.isError, name)
  return JSON.parse(reply.result.content[0].text)
}
const healthy = () =>
  wait("server", () =>
    fetch(base + "/healthz", { signal: AbortSignal.timeout(1000) }).then(
      (r) => r.ok,
      () => false,
    ),
  )

// One account's connections are capped, well under what the proxy takes.
const flood = `let open = 0, refused = 0
for (let i = 0; i < 1200; i++)
  Bun.connect({ hostname: "127.0.0.1", port: 8390, socket: { data() {}, open() { open++ }, connectError() { refused++ } } })
    .catch(() => {})
await Bun.sleep(8000)
console.log(open, refused)`
async function capped() {
  const [open = 0, refused = 0] = asWork("bash", "-c", `ulimit -n 4096; exec bun -e '${flood}'`)
    .split(" ")
    .map(Number)
  assert(open <= 1024 && open > 900 && refused > 100, `${open} open, ${refused} refused`)
  console.log("agents held", open, "connections to the bots port and were refused the rest")
}
await healthy()
await capped()
// `--quick` leaves out the quarter of an hour this takes.
if (!process.argv.includes("--quick"))
// Four builds stopped with SIGSTOP: a webhook with a check of its own answers at
// once, and a fifth build gets its turn when the deadline has passed.
{
  const script = (name: string) => `import {Effect} from 'effect'
import {Script} from 'throne'
export default Script.make('${name}',{run:()=>Effect.succeed('${name}')})`
  const checked = await api("jobs", {
    name: `checked-${nonce}`,
    code: script("checked"),
    files: {
      "webhook.ts": `import {answer,check} from 'throne/webhook'
export default check(() => answer({body:{heard:true}}))`,
    },
  })
  assert(checked.job.build.ok, checked.job.build.error)
  const hook = await tool("add_trigger", {
    job: `checked-${nonce}`,
    kind: "webhook",
    config: { check: true },
  })
  // Restarted, so that what it knows of the check was read by this process.
  run("systemctl", "restart", "throne")
  await healthy()
  await wait("agents machine", async () =>
    (await api("machines")).machines.some(
      (m: { name: string; state: string }) => m.name === "home" && m.state === "connected",
    ),
  )
  const agents = run("id", "-u", "agents")
  const workers = () =>
    readdirSync("/proc").filter((pid) => {
      if (!/^\d+$/.test(pid)) return false
      try {
        const argv = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean)
        const uid = readFileSync(`/proc/${pid}/status`, "utf8").match(/^Uid:\s+(\d+)/m)?.[1]
        return uid === agents && argv.join(" ") === "/usr/local/bin/throne job-work"
      } catch {
        return false
      }
    })
  const call = () =>
    fetch(`${base}${hook.webhook.path}`, {
      method: "POST",
      body: "{}",
      signal: AbortSignal.timeout(5000),
    })
  assert.equal((await call()).status, 200)
  await wait("its other work to end", () => workers().length === 0)
  const started = Date.now()
  const create = (name: string) =>
    fetch(`${base}/api/jobs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, code: script(name) }),
      signal: AbortSignal.timeout(900_000),
      // Bun's own five minutes would end the wait before throne's deadline.
      timeout: false,
    } as RequestInit).then((r) => r.json())
  const first = [1, 2, 3, 4].map((n) => create(`stopped-${n}-${nonce}`))
  const stopped = new Set<string>()
  for (let i = 0; i < 2000 && stopped.size < 4; i++) {
    for (const pid of workers()) {
      if (stopped.has(pid)) continue
      process.kill(Number(pid), "SIGSTOP")
      stopped.add(pid)
    }
    await Bun.sleep(5)
  }
  assert.equal(stopped.size, 4, "expected four build workers")
  const fifth = create(`fifth-${nonce}`)
  const asked = Date.now()
  const answer = await call()
  assert.equal(answer.status, 200)
  console.log("webhook answered in", Date.now() - asked, "ms with four builds stopped")
  assert.deepEqual(
    workers().filter((pid) => !stopped.has(pid)),
    [],
    "the fifth build waits",
  )
  const made = await fifth
  const waited = Math.round((Date.now() - started) / 1000)
  assert(made.job.build.ok, made.job.build.error)
  assert(waited >= 780, `the fifth build started early, after ${waited}s`)
  await Promise.all(first)
  console.log("the fifth build ran after", waited, "s")
  // At their deadline throne ends them from their own account.
  await wait("stopped workers gone", () => workers().every((pid) => !stopped.has(pid)))
}
// Without one of its sockets throne does not start, and says which. Its units
// bring the sockets up with it, so this runs the program the way a machine whose
// units lack one would: by itself.
run("systemctl", "stop", "throne-access-proxy.socket")
const refusal = Bun.spawnSync(
  ["runuser", "-u", "throne", "--", "env", "THRONE_AGENT_MACHINE=home", "/usr/local/bin/throne"],
  { cwd: "/", stdout: "pipe", stderr: "pipe", timeout: 30_000 },
)
assert.equal(refusal.exitCode, 1)
assert(refusal.stderr.toString().includes("does not hold throne-access-proxy.socket"))
run("systemctl", "start", "throne-access-proxy.socket")
run("systemctl", "start", "throne")
await healthy()
console.log("throne refused to start without its Access socket")
// Postgres is reached through its socket alone: `agents` holding the TCP port
// gets nothing, and it cannot take the socket's place while Postgres is away.
const socketFolder = "/var/run/postgresql"
const throneEnv = readFileSync("/etc/throne.env", "utf8")
assert(throneEnv.includes(`postgresql://throne@localhost:5432/throne?host=${socketFolder}\n`))
assert.equal(run("ss", "-Hlnt", "sport = :5432"), "", "Postgres listens on TCP")
const squatter = Bun.spawn(
  [
    "runuser",
    "-u",
    "agents",
    "--",
    "bun",
    "-e",
    `let taken = 0
Bun.listen({ hostname: "127.0.0.1", port: 5432, socket: { data() {}, open() { console.log("connected", ++taken) } } })
console.log("listening")`,
  ],
  { cwd: "/", stdout: "pipe", stderr: "inherit" },
)
const heard = squatter.stdout.getReader()
assert.equal(new TextDecoder().decode((await heard.read()).value), "listening\n")
// Nor can it open the socket, to sign in or to use up its connections.
const socket = `${socketFolder}/.s.PGSQL.5432`
const closed = () => {
  assert.equal(run("stat", "-c", "%U %G %a", socket), "postgres throne-db 770")
  const tried = Bun.spawnSync(
    [
      "runuser",
      "-u",
      "agents",
      "--",
      "bun",
      "-e",
      `try { await Bun.connect({ unix: "${socket}", socket: { data() {} } }); console.log("open") }
catch (error) { console.log(error.code) }
process.exit(0)`,
    ],
    { cwd: "/" },
  )
  assert.match(tried.stdout.toString(), /EACCES|ENOENT|Failed to connect/)
}
closed()
run("systemctl", "stop", "postgresql")
await wait("Postgres stopped", () => !existsSync(`${socketFolder}/.s.PGSQL.5432`))
assert.equal(run("stat", "-L", "-c", "%U %G %a", socketFolder), "postgres postgres 2775")
assert(
  !Bun.spawnSync(["runuser", "-u", "agents", "--", "touch", `${socketFolder}/.s.PGSQL.5432`], {
    stderr: "ignore",
  }).success,
)
run("systemctl", "restart", "throne")
run("systemctl", "start", "postgresql")
await healthy()
closed()
squatter.kill()
let taken = ""
for (;;) {
  const { value, done } = await heard.read()
  if (done) break
  taken += new TextDecoder().decode(value)
}
assert.equal(taken, "", "something connected to the TCP port")
console.log("Postgres came back on its socket alone; agents' listener on 5432 heard nothing")
// A program running under a user id that is not `agents`, as a rootless
// container's would, reaches no port of the owner's either.
for (const file of ["/etc/subuid", "/etc/subgid"])
  assert(!existsSync(file) || !/^agents:/m.test(readFileSync(file, "utf8")), file)
const asOther = (port: number) =>
  Bun.spawnSync([
    "setpriv",
    "--reuid=100000",
    "--regid=100000",
    "--clear-groups",
    "curl",
    "-s",
    "--max-time",
    "3",
    `http://127.0.0.1:${port}/healthz`,
  ]).exitCode
assert.equal(asOther(8290), 7, "a subordinate id reached the owner's port")
assert.notEqual(asOther(8390), 7)
console.log("a user id that is neither root's nor throne's was refused the owner's port")
// The agents account may ask root for nothing.
for (const argv of [
  ["sudo", "-n", "/usr/local/sbin/throne-update-request", "99.0.0"],
  ["systemctl", "start", "throne-update"],
])
  assert(
    !Bun.spawnSync(["runuser", "-u", "agents", "--", ...argv], { stdout: "ignore" }).success,
    argv.join(" "),
  )
// throne's account may ask for a newer version and nothing else.
for (const sudo of ["/usr/bin/sudo.ws", "/usr/lib/cargo/bin/sudo"]) {
  run("update-alternatives", "--set", "sudo", sudo)
  for (const args of [["0.0.1"], ["99.0.0", "99.0.1"], ["99.0.0;id"], ["/tmp/release"], []]) {
    const asked = Bun.spawnSync(
      [
        "runuser",
        "-u",
        "throne",
        "--",
        "sudo",
        "-n",
        "/usr/local/sbin/throne-update-request",
      ].concat(args),
      { stdout: "ignore", stderr: "pipe" },
    )
    assert(!asked.success, args.join(" "))
    assert(/newer version|published version/.test(asked.stderr.toString()), args.join(" "))
  }
  assert(
    !Bun.spawnSync(["runuser", "-u", "throne", "--", "sudo", "-n", "/usr/bin/id"], {
      stdout: "ignore",
    }).success,
  )
}
assert(!existsSync("/usr/local/lib/throne-update/request"))
console.log("root took no request from agents, and only a newer version from throne")
