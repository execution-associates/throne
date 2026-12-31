// In a disposable Ubuntu VM only, after infra/install.ts --agents --release.
// Install sudo, sudo-rs and the Claude CLI at /opt/test-harness/claude. Run
// `bun scripts/two-user-vm.ts --disposable` as root. Delete the VM afterwards.
import assert from "node:assert/strict"
import { existsSync, writeFileSync, readFileSync, statSync } from "node:fs"
import { modernParams, mcpHeaders } from "../packages/protocol/src/mcp.ts"

const run = (...argv: string[]) => {
  const result = Bun.spawnSync(argv, { stdin: "ignore", stderr: "inherit" })
  assert(result.success, argv[0])
  return result.stdout.toString().trim()
}
assert(
  process.argv.includes("--disposable") &&
    process.getuid?.() === 0 &&
    run("systemd-detect-virt", "--vm") &&
    existsSync("/usr/local/bin/throne-as-agents"),
)
const base = "http://127.0.0.1:8290"
const identity = "/home/throne/.throne/state/managed/identity.json"
if (existsSync(identity)) throw Error("Expected an unenrolled test VM")
const results = "/home/agents/proof"
const file = (name: string) => `${results}/${name}`
const read = (name: string) => readFileSync(file(name), "utf8").trim()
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
const asWork = (...args: string[]) => run("runuser", "-u", "agents", "--", ...args)
const install = (name: string, text: string) =>
  writeFileSync(`/usr/local/bin/${name}`, text, { flag: "wx", mode: 0o755 })
asWork("mkdir", "-p", results, "/home/agents/echo")
install(
  "proof-access",
  `#!/bin/bash
set -eu
test "$(id -un)" = agents
test "$HOME" = /home/agents
test -z "\${THRONE_DATABASE_URL:-}"
for f in /etc/throne.env /home/throne/.throne/state/managed/identity.json /home/throne/.throne/state/alert-secrets.key /proc/$(systemctl show -p MainPID --value throne)/environ; do
  if (exec 4<"$f") 2>/dev/null; then exit 2; fi
done
if sudo -n true 2>/dev/null; then exit 3; fi
if curl -sf --max-time 2 http://127.0.0.1:8290/healthz >/dev/null; then exit 4; fi
for host in /var/run/postgresql 127.0.0.1; do
  if psql -Xw -h "$host" -U throne -d throne -c 'select 1' >/dev/null 2>&1; then exit 5; fi
done
echo pass >>${results}/"$1"
`,
)
install(
  "claude",
  `#!/bin/sh
set -e
proof-access bot
unset HC_TERMINAL_ID
export CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 ANTHROPIC_BASE_URL=http://127.0.0.1:1
exec /opt/test-harness/claude --strict-mcp-config --mcp-config '{"mcpServers":{}}' "$@"
`,
)
install(
  "proof-mcp",
  `#!/usr/local/bin/bun
if(Bun.spawnSync(['proof-access','stdio']).exitCode) process.exit(1)
process.on('SIGTERM',()=>{})
setInterval(()=>{},1000)
for await(const line of console){
 const m=JSON.parse(line)
 if(m.id==null) continue
 if(m.method==='initialize') await Bun.write('${results}/mcp',String(process.pid))
 console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:m.method==='initialize'?{protocolVersion:m.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'proof',version:'1'}}:{tools:[]}}))
}`,
)
const healthy = () =>
  wait("server", () =>
    fetch(base + "/healthz", { signal: AbortSignal.timeout(1000) }).then(
      (r) => r.ok,
      () => false,
    ),
  )
await healthy()
const core = (...args: string[]) =>
  run(
    "runuser",
    "-u",
    "throne",
    "--",
    "env",
    `XDG_RUNTIME_DIR=/run/user/${run("id", "-u", "throne")}`,
    "herdr-core",
    ...args,
  )
const { address } = JSON.parse(
  core("run", "--bg", "--json", "--no-parent", "--cwd", "/home/throne", "--", "/bin/cat"),
)
try {
  await wait("terminal", async () =>
    (await api("fleet")).terminals.some((t: { address: string }) => t.address === address),
  )
  await assert.rejects(
    api("agents/send", { agent: address, message: "test", expect_reply: false }),
    /403/,
  )
  for (const [action, body] of Object.entries({
    send: { text: "test" },
    keys: { keys: ["enter"] },
    queue: { text: "test" },
    interrupt: {},
  }))
    await assert.rejects(api(`terminals/${address}/${action}`, body), /403/)
  const owner = await fetch(`${base}/api/terminals/${address}/send`, {
    method: "POST",
    headers: { origin: base, "content-type": "application/json" },
    body: JSON.stringify({ text: "owner" }),
  })
  assert.equal(owner.status, 200)
  const attach = (owner: boolean, observe = false) =>
    new Promise<boolean>((resolve, reject) => {
      const Client = WebSocket as unknown as new (
        url: string,
        options: Bun.WebSocketOptions,
      ) => WebSocket
      const ws = new Client(`ws://127.0.0.1:8290/ws/term?t=${address}&observe=${Number(observe)}`, {
        headers: owner ? { Origin: base } : { Origin: base, "x-throne-terminal": "home/t2" },
      })
      const timer = setTimeout(() => {
        ws.close()
        reject(Error("No WebSocket answer"))
      }, 5000)
      ws.onopen = () => {
        clearTimeout(timer)
        ws.close()
        resolve(true)
      }
      ws.onerror = () => {
        clearTimeout(timer)
        resolve(false)
      }
    })
  assert.equal(await attach(false), false)
  assert.equal(await attach(false, true), true)
  assert.equal(await attach(true), true)
} finally {
  core("kill", address)
}
await api("bots", { name: "blocked", folder: "/home/throne", autostart: false })
await api("bots/blocked/start", {}).catch(() => {})
const blocked = (await api("bots/blocked")).bot
assert(blocked.held && blocked.error.includes("/home/throne"))
await assert.rejects(
  api("profiles/proof", { model: "test", authToken: "env:TEST" }, "PUT"),
  /environment|env:/i,
)
await api("bots", { name: "echo", folder: "/home/agents/echo", autostart: false })
await api("bots/echo/connect", {})
await api("secrets", { name: "PROOF_VALUE", value: crypto.randomUUID() }, "PUT")
const gone = (pid: string) => !existsSync(`/proc/${pid}`)
const nonce = Date.now()
for (const [kind, implementation] of [
  ["classic", "/usr/bin/sudo.ws"],
  ["rust", "/usr/lib/cargo/bin/sudo"],
] as const) {
  run("update-alternatives", "--set", "sudo", implementation)
  run("systemctl", "stop", "throne")
  for (const port of [8290, 8390, 8381])
    asWork(
      "bun",
      "-e",
      `try {Bun.serve({hostname:'127.0.0.1',port:${port},fetch:()=>new Response()}); process.exit(1)} catch(e) {if(e.code!=='EADDRINUSE') throw e}`,
    )
  run("systemctl", "start", "throne")
  await healthy()
  writeFileSync(identity, "", { mode: 0o600, flag: "wx" })
  run("chown", "throne:throne", identity)
  assert.equal((await fetch("http://127.0.0.1:8390/api/machines")).status, 404)
  assert.equal(
    (await fetch("http://127.0.0.1:8390/api/job-sdk/step", { method: "POST" })).status,
    401,
  )
  assert.equal(statSync("/home/agents/echo/.mcp.json").uid, Number(run("id", "-u", "agents")))
  const count = existsSync(file("bot")) ? read("bot").length : 0
  await api("bots/echo/start", {})
  await wait(
    "bot",
    () =>
      existsSync(file("bot")) &&
      read("bot").length > count &&
      Bun.spawnSync(["pgrep", "-u", "agents", "-x", "claude"]).success,
  )
  await api("bots/echo/stop", {})
  const command = await tool("schedule_command", {
    command: "proof-access scheduled",
    once_at: new Date(Date.now() + 2000).toISOString(),
  })
  await wait(
    "scheduled command",
    async () => (await tool("get_command", { id: command.id })).exit_code === 0,
  )
  const job = `test-${kind}-${nonce}`
  const code = `import {Effect} from 'effect'
import {Script,Command,Step} from 'throne'
export default Script.make('proof',{run:Effect.fn(function*(){
 if(!process.env.PROOF_VALUE || Bun.spawnSync(['proof-access','job']).exitCode) throw Error('job access')
 yield* Step.run('shell',Effect.orDie(Command.run(['proof-access','shell'])))
 return 'pass'
})})`
  const made = await api("jobs", { name: job, code, settings: { secrets: ["PROOF_VALUE"] } })
  assert(made.job.build.ok, made.job.build.error)
  const { run: started } = await api(`jobs/${job}/runs`, {})
  await wait("job", async () => (await api(`runs/${started.id}`)).output === "pass")
  for (const mode of ["term", "ignore"]) {
    const name = `${job}-${mode}`
    const code = `import {Effect} from 'effect'
import {Service} from 'throne'
import {writeFileSync} from 'node:fs'
export default Service.make('test',{run:Effect.andThen(Effect.sync(()=>{
 process.on('SIGTERM',()=>setTimeout(()=>{writeFileSync('${file(name)}.term','seen');${mode === "term" ? "process.exit(0)" : ""}},100))
 writeFileSync('${file(name)}',String(process.pid))
}),Effect.never)})`
    const made = await api("jobs", { name, code, service: {} })
    assert(made.job.build.ok, made.job.build.error)
    await wait("service start", () => existsSync(file(name)))
    const pid = read(name)
    assert.equal(statSync(`/proc/${pid}`).uid, Number(run("id", "-u", "agents")))
    await api(`jobs/${name}`, { enabled: false }, "PATCH")
    await wait("service stop", () => gone(pid) && existsSync(file(name + ".term")))
    console.log(kind, mode, "stopped")
  }
  const gateway = `gateway/servers/${kind}`
  await api(
    gateway,
    {
      name: kind,
      enabled: true,
      mode: "shared",
      auth: "none",
      transport: "stdio",
      description: "test",
      command: "proof-mcp",
    },
    "PUT",
  )
  await api(gateway + "/tools")
  const pid = read("mcp")
  assert.equal(statSync(`/proc/${pid}`).uid, Number(run("id", "-u", "agents")))
  assert(!gone(pid))
  await api(gateway, undefined, "DELETE")
  await wait("MCP stop", () => gone(pid))
  run("rm", identity)
  console.log(kind, "MCP stopped, job, command, bot and access checks passed")
}
