// In a disposable Ubuntu VM only, after infra/install.ts --agents --release.
// Install sudo, sudo-rs, curl, openssl and the Claude CLI at /opt/test-harness/claude. Run
// `bun scripts/two-user-vm.ts --disposable` as root. Delete the VM afterwards.
import assert from "node:assert/strict"
import { connect, type Socket } from "node:net"
import { appendFileSync, existsSync, writeFileSync, readFileSync, statSync } from "node:fs"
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
const servicePid = () => run("systemctl", "show", "-p", "MainPID", "--value", "throne")
const state = "/home/throne/.throne/state"
const protectedFiles = ["/etc/throne.env", identity, `${state}/alert-secrets.key`]
// The tap's: its authority's key, and the sealed copy of what it masks.
const tapFiles = [`${state}/tap/ca.key`, `${state}/masks.sealed`]
const checkFiles = () => {
  for (const path of [...protectedFiles, ...tapFiles]) {
    const info = statSync(path)
    assert(info.isFile() && info.size > 0, `Missing or empty ${path}`)
  }
  assert(statSync(`/proc/${servicePid()}/environ`).isFile())
}
const apiKey = "sk-ant-api03-a-key-for-the-stand-in-only-0123456789"
asWork("mkdir", "-p", results, "/home/agents/echo")
writeFileSync(
  "/home/agents/.claude.json",
  JSON.stringify({
    hasCompletedOnboarding: true,
    theme: "dark",
    customApiKeyResponses: { approved: [apiKey.slice(-20)], rejected: [] },
  }),
)
run("chown", "agents:agents", "/home/agents/.claude.json")

// api.anthropic.com and an API a secret is sent to, on an address that is not loopback, and one
// more name that is: what the tap sends is what these hear.
const standIn = "/etc/tap-test"
const heard = `${standIn}/heard.jsonl`
const names = ["api.anthropic.com", "proof.example.test", "local.example.test"]
run("mkdir", "-p", standIn)
const ssl = (...args: string[]) => run("openssl", ...args)
const ec = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes"]
ssl(
  "req",
  "-x509",
  ...ec,
  "-days",
  "2",
  "-subj",
  "/CN=stand-in",
  "-keyout",
  `${standIn}/ca.key`,
  "-out",
  `${standIn}/ca.crt`,
)
ssl(
  "req",
  ...ec,
  "-subj",
  "/CN=stand-in",
  "-keyout",
  `${standIn}/key.pem`,
  "-out",
  `${standIn}/leaf.csr`,
)
writeFileSync(`${standIn}/ext`, `subjectAltName=${names.map((one) => `DNS:${one}`).join(",")}\n`)
ssl(
  "x509",
  "-req",
  "-days",
  "2",
  "-in",
  `${standIn}/leaf.csr`,
  "-CA",
  `${standIn}/ca.crt`,
  "-CAkey",
  `${standIn}/ca.key`,
  "-CAcreateserial",
  "-extfile",
  `${standIn}/ext`,
  "-out",
  `${standIn}/cert.pem`,
)
run("ip", "link", "add", "taptest", "type", "dummy")
run("ip", "addr", "add", "10.99.0.1/32", "dev", "taptest")
run("ip", "link", "set", "taptest", "up")
appendFileSync(
  "/etc/hosts",
  "10.99.0.1 api.anthropic.com proof.example.test\n127.0.0.1 local.example.test\n",
)
writeFileSync(
  `${standIn}/serve.ts`,
  `import {appendFileSync,readFileSync} from 'node:fs'
const tls={cert:readFileSync('${standIn}/cert.pem'),key:readFileSync('${standIn}/key.pem')}
const sse=(events)=>new Response(events.map(e=>'event: '+e.type+'\\ndata: '+JSON.stringify(e)+'\\n\\n').join(''),{headers:{'content-type':'text/event-stream'}})
async function fetch(request){
  const url=new URL(request.url), body=await request.text()
  appendFileSync('${heard}',JSON.stringify({host:request.headers.get('host'),path:url.pathname,authorization:request.headers.get('authorization'),session:request.headers.get('x-claude-code-session-id'),body})+'\\n')
  if(url.pathname.endsWith('/count_tokens')) return Response.json({input_tokens:1})
  if(url.pathname!=='/v1/messages') return Response.json({})
  const asked=JSON.parse(body)
  const message={id:'msg_1',type:'message',role:'assistant',model:asked.model,content:[],stop_reason:null,stop_sequence:null,usage:{input_tokens:1,output_tokens:1}}
  if(!asked.stream) return Response.json({...message,content:[{type:'text',text:'{}'}],stop_reason:'end_turn'})
  return sse([{type:'message_start',message},{type:'content_block_start',index:0,content_block:{type:'text',text:''}},{type:'content_block_delta',index:0,delta:{type:'text_delta',text:'Heard by the stand-in.'}},{type:'content_block_stop',index:0},{type:'message_delta',delta:{stop_reason:'end_turn',stop_sequence:null},usage:{output_tokens:5}},{type:'message_stop'}])
}
for(const hostname of ['10.99.0.1','127.0.0.1']) Bun.serve({hostname,port:443,tls,fetch})`,
)
run("systemd-run", "--unit=tap-stand-in", "/usr/local/bin/bun", `${standIn}/serve.ts`)
run("mkdir", "-p", "/etc/systemd/system/throne-tap.service.d")
writeFileSync(
  "/etc/systemd/system/throne-tap.service.d/test.conf",
  `[Service]\nEnvironment=NODE_EXTRA_CA_CERTS=${standIn}/ca.crt\n`,
)
run("systemctl", "daemon-reload")
run("systemctl", "restart", "throne-tap")
install(
  "proof-access",
  `#!/bin/bash
set -eu
test "$(id -un)" = agents
test "$HOME" = /home/agents
test -z "\${THRONE_DATABASE_URL:-}"
test "$(id -Gn)" = agents
for fd in /proc/$$/fd/*; do
  target=$(readlink "$fd") || continue
  case "$target" in
    /home/throne|/home/throne/*|/etc/throne.env*|/proc/*/environ*) exit 6 ;;
  esac
done
pid=$(systemctl show -p MainPID --value throne)
test "$pid" -gt 1
for f in ${protectedFiles.join(" ")} ${tapFiles.join(" ")} /proc/$pid/environ; do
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
export CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1
# Through the tap it talks to the stand-in below, as to Anthropic.
if [ -n "\${HTTPS_PROXY-}" ]; then export ANTHROPIC_API_KEY=${apiKey}; else export ANTHROPIC_BASE_URL=http://127.0.0.1:1; fi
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
const botsBase = "http://127.0.0.1:8390"
async function checkBotToken(address: string) {
  const config = JSON.parse(asWork("cat", "/home/agents/echo/.mcp.json"))
  const entry = Object.values<{ url?: string; headers?: { Authorization?: string } }>(
    config.mcpServers,
  ).find((item) => item.url === `${botsBase}/bot-mcp`)
  const authorization = entry?.headers?.Authorization
  assert(authorization?.startsWith("Bearer lbt_") && authorization)
  const request = async (method: string, input: Record<string, unknown>) => {
    const params = modernParams(input, { name: "proof", version: "1" })
    const headers = mcpHeaders(method, params)
    headers.set("authorization", authorization)
    const reply = await fetch(`${botsBase}/bot-mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    })
    assert(reply.status === 200 || (method === "tools/call" && reply.status === 400))
    return reply.json()
  }
  const listed = await request("tools/list", {})
  assert(listed.result.tools.length > 0)
  assert(!listed.result.tools.some((t: { name: string }) => t.name === "send_terminal"))
  const denied = await request("tools/call", {
    name: "send_terminal",
    arguments: { address, text: "bot" },
  })
  assert.equal(denied.error?.code, -32602, "expected an unknown bot tool")
  const direct = await fetch(`${botsBase}/api/terminals/${address}/send`, {
    method: "POST",
    headers: { authorization, "content-type": "application/json" },
    body: JSON.stringify({ text: "bot" }),
  })
  assert.equal(direct.status, 404)
}

// Require a health response on every connection, then keep them all open
// while a fresh client goes through the same proxy.
async function connections() {
  const sockets: Socket[] = []
  try {
    await Promise.all(
      Array.from(
        { length: 384 },
        () =>
          new Promise<void>((resolve, reject) => {
            const socket = connect(8290, "127.0.0.1", () =>
              socket.write(
                "GET /healthz HTTP/1.1\r\nHost: 127.0.0.1:8290\r\nConnection: keep-alive\r\n\r\n",
              ),
            )
            sockets.push(socket)
            socket.setTimeout(10000, () => socket.destroy(Error("health timeout")))
            socket.on("error", reject)
            socket.on("close", () => reject(Error("proxy closed connection")))
            let response = ""
            socket.on("data", (chunk) => {
              response += chunk.toString()
              if (response.includes("\r\n\r\n")) {
                if (!response.startsWith("HTTP/1.1 200 ")) reject(Error("health request failed"))
                else resolve()
              }
            })
          }),
      ),
    )
    const response = await fetch(`${base}/healthz`, {
      keepalive: false,
      signal: AbortSignal.timeout(3000),
    })
    assert.equal((await response.text()).trim(), "ok")
    const established = run("ss", "-Hnt", "state", "established", "sport = :8290").split("\n")
    assert(established.length >= sockets.length)
    assert(sockets.every((s) => !s.destroyed && !s.readableEnded))
    console.log(sockets.length, "simultaneous local connections")
  } finally {
    for (const socket of sockets) socket.destroy()
  }
}
function reservedPorts() {
  for (const port of [8290, 8390, 8381, 8096, 8380]) {
    assert(
      run("ss", "-Hlnpt", `sport = :${port}`).includes(`127.0.0.1:${port}`),
      `No listener on ${port}`,
    )
    asWork(
      "bun",
      "-e",
      `try {Bun.serve({hostname:'127.0.0.1',port:${port},fetch:()=>new Response()}); process.exit(1)} catch(e) {if(e.code!=='EADDRINUSE') throw e}`,
    )
  }
}
await healthy()
assert.equal((await api("server-settings")).accessListener.listening, false)
reservedPorts()
await connections()
const before = servicePid()
assert(Number(before) > 1)
run("systemctl", "kill", "--kill-whom=main", "--signal=SIGKILL", "throne.service")
await wait("systemd restart", () => {
  const after = servicePid()
  return Number(after) > 1 && after !== before && !existsSync(`/proc/${before}`)
})
await healthy()
assert.equal(run("systemctl", "is-active", "throne"), "active")
assert.equal((await api("server-settings")).accessListener.listening, false)
reservedPorts()
console.log("systemd recovered Throne after SIGKILL, Access off and port 8096 reserved")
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
  reservedPorts()
  run("systemctl", "start", "throne")
  await healthy()
  writeFileSync(identity, crypto.randomUUID(), { mode: 0o600, flag: "wx" })
  run("chown", "throne:throne", identity)
  checkFiles()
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
  const bot = (await api("fleet")).terminals.find(
    (t: { labels: Record<string, string> }) => t.labels["throne.bot"] === "echo",
  )
  assert.equal(bot?.labels["throne.tap"], "1", "the bot goes through the tap")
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
  const { address: target } = JSON.parse(
    core("run", "--bg", "--json", "--no-parent", "--cwd", "/home/throne", "--", "/bin/cat"),
  )
  try {
    const live = async () =>
      (await api("fleet")).terminals.some((t: { address: string }) => t.address === target)
    await wait("token test terminal", live)
    assert(!target.includes("/"))
    await checkBotToken(target)
    const code = `import {Effect} from 'effect'
import {Script,Command,Step} from 'throne'
export default Script.make('proof',{run:Effect.fn(function*(){
 if(!process.env.PROOF_VALUE || Bun.spawnSync(['proof-access','job']).exitCode) throw Error('job access')
 yield* Effect.promise(async () => {
   const token = process.env.THRONE_JOB_TOKEN
   const run = process.env.THRONE_RUN_ID
   if (!token || !run) throw Error('missing job credentials')
   const address = ${JSON.stringify(target)}
   const post = (path:string) => fetch('${botsBase}/api/' + path, {
     method:'POST', headers:{authorization:'Bearer ' + token,'content-type':'application/json'},
     body:JSON.stringify({run,address,text:'job'})
   })
   if ((await post('job-sdk/history')).status !== 200) throw Error('job token not accepted')
   if ((await post('terminals/' + address + '/send')).status !== 404) throw Error('job terminal route exposed')
   const denied = await post('job-sdk/send_terminal')
   if (denied.status !== 404 || !(await denied.text()).includes('no SDK call send_terminal')) throw Error('job SDK terminal write not refused')
 })
 yield* Step.run('shell',Effect.orDie(Command.run(['proof-access','shell'])))
 return 'pass'
})})`
    const made = await api("jobs", { name: job, code, settings: { secrets: ["PROOF_VALUE"] } })
    assert(made.job.build.ok, made.job.build.error)
    const { run: started } = await api(`jobs/${job}/runs`, {})
    await wait("job", async () => (await api(`runs/${started.id}`)).output === "pass")
    assert(await live())
    console.log(kind, "bot and job tokens refused local terminal writes")
  } finally {
    core("kill", target)
  }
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
  checkFiles()
  run("rm", identity)
  console.log(
    kind,
    "MCP stopped, job, command, bot, groups, protected files and inherited descriptor checks passed",
  )
}
// The tap. A secret is kept, and one that is sent to a host.
const secret = `proof-${crypto.randomUUID()}`
const sent = `sent-${crypto.randomUUID()}`
await api("secrets", { name: "PROOF_MASKED", value: secret }, "PUT")
await api(
  "secrets",
  {
    name: "PROOF_SENT",
    value: sent,
    send: { host: "proof.example.test", header: "Authorization", template: "Bearer {secret}" },
  },
  "PUT",
)
await api(
  "secrets",
  {
    name: "PROOF_LOCAL",
    value: `local-${crypto.randomUUID()}`,
    send: { host: "local.example.test", header: "X-Local", template: "{secret}" },
  },
  "PUT",
)
type Heard = {
  host: string
  path: string
  authorization: string | null
  session: string | null
  body: string
}
const hearings = (): Heard[] =>
  existsSync(heard)
    ? readFileSync(heard, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : []
const heardOf = (word: string) => hearings().find((one) => one.body.includes(word))
type Seen = { address: string; labels: Record<string, string>; status?: { state: string } | null }
const terminal = async (address: string): Promise<Seen | undefined> =>
  (await api("fleet")).terminals.find((t: Seen) => t.address === address)
const started = async (prompt: string) => {
  const { address } = await api("agents", { scratch: true, prompt })
  assert(address.startsWith("home/"), address)
  await wait("a tapped agent", async () => (await terminal(address))?.labels["throne.tap"] === "1")
  return address as string
}
const idle = (address: string) =>
  wait("an idle agent", async () =>
    ["idle", "done"].includes((await terminal(address))?.status?.state ?? ""),
  )
const say = async (address: string, text: string) => {
  await idle(address)
  await api(`terminals/${encodeURIComponent(address)}/send`, { text })
}

const first = await started(`first-agent keeps ${secret}`)
await wait("the first prompt", () => !!heardOf("first-agent keeps ⟨secret PROOF_MASKED⟩"))
assert(!heardOf(secret), "the model never reads the value")
await wait("its live reply", async () =>
  JSON.stringify((await api(`terminals/${encodeURIComponent(first)}/stream`)).events).includes(
    "Heard by the stand-in.",
  ),
)
console.log("an agent's prompt reached the model masked, and its reply streamed")
const second = await started("second-agent is ready")
await wait("the second agent", () => !!heardOf("second-agent is ready"))
assert.equal(
  (await api("secrets/unmask", { name: "PROOF_MASKED", terminal: first })).unmasked,
  true,
)
await say(first, `first-again ${secret}`)
await wait("the unmasked value", () => !!heardOf(`first-again ${secret}`))
await say(second, `second-again ${secret}`)
await wait("the other masked", () => !!heardOf("second-again ⟨secret PROOF_MASKED⟩"))
assert(!heardOf(`second-again ${secret}`))
console.log("unmask holds for its session alone")

/** A request a program of agents makes through the tap, as curl says it: its code and body. */
const through = (url: string, ...more: string[]) => {
  const result = Bun.spawnSync([
    "runuser",
    "-u",
    "agents",
    "--",
    "curl",
    "-s",
    "--noproxy",
    "",
    "--max-time",
    "30",
    "-x",
    "http://127.0.0.1:8380",
    "--cacert",
    "/var/lib/throne-tap/trust.pem",
    "-o",
    "-",
    "-w",
    "\n%{http_code} %{http_connect}",
    ...more,
    url,
  ])
  const out = result.stdout.toString()
  const cut = out.lastIndexOf("\n")
  const [code, connect] = out.slice(cut + 1).split(" ")
  return { code, connect, body: out.slice(0, cut) }
}
const own = run("hostname", "-I").split(" ")[0]!
for (const host of ["127.0.0.1", "localhost", "[::1]", "0.0.0.0", "127.1", own, run("hostname")]) {
  assert.equal(through(`http://${host}:8290/api/secrets`).code, "403", host)
  assert.equal(through(`http://${host}:8290/api/secrets`, "-p").connect, "403", host)
}
console.log("the tap passes nothing on to this machine itself")
// Past the tap's own look, which reads only what it tunnels: the kernel keeps it off loopback.
await wait("the send rules", () => through("https://proof.example.test/v1").code === "200")
assert(
  hearings().some(
    (one) => one.host === "proof.example.test" && one.authorization === `Bearer ${sent}`,
  ),
)
// The name answers, to whoever is not the tap: there the kernel drops what it sends.
run(
  "curl",
  "-sf",
  "--max-time",
  "10",
  "--cacert",
  `${standIn}/ca.crt`,
  "https://local.example.test/",
)
assert.notEqual(through("https://local.example.test/v1", "--max-time", "10").code, "200")
assert(!hearings().some((one) => one.host === "local.example.test" && one.path === "/v1"))
console.log("a sent secret reached its host, and the kernel refuses the tap loopback")
asWork(
  "bash",
  "-c",
  `for f in ${state}/tap/ca.key ${state}/tap/tap.sock ${state}/tap.sock ${state}/masks.sealed; do
  test ! -e "$f" || exit 1
done
if curl -s --unix-socket ${state}/tap/tap.sock http://tap/healthz; then exit 2; fi
grep -q CERTIFICATE /var/lib/throne-tap/trust.pem
if touch /var/lib/throne-tap/x 2>/dev/null; then exit 3; fi`,
)
// With its tap down Throne says so, and so does a session started then.
run("systemctl", "stop", "throne-tap")
await wait("the tap said down", async () => (await api("setup?fresh=1")).tap === "down")
const { address: untapped } = await api("agents", { scratch: true, prompt: "without the tap" })
await wait(
  "the session labelled",
  async () => (await terminal(untapped))?.labels["throne.unmasked"] === "tap",
)
run("systemctl", "start", "throne-tap")
await wait("the tap said up", async () => (await api("setup?fresh=1")).tap === "up")
console.log("with the tap down Throne and a new session say so")
// Throne restarts, then the tap without it, then without even the sealed copy.
run("systemctl", "kill", "--kill-whom=main", "--signal=SIGKILL", "throne.service")
await healthy()
await say(second, `after-restart ${secret}`)
await wait("masked after a restart", () => !!heardOf("after-restart ⟨secret PROOF_MASKED⟩"))
run("systemctl", "stop", "throne")
run("systemctl", "stop", "throne-tap")
reservedPorts()
run("systemctl", "start", "throne-tap")
const message = () =>
  through(
    "https://api.anthropic.com/v1/messages",
    "-H",
    "content-type: application/json",
    "-d",
    JSON.stringify({ model: "m", said: `alone ${secret}` }),
  )
await wait("the tap alone", () => message().code === "200")
assert(heardOf("alone ⟨secret PROOF_MASKED⟩"))
run("mv", `${state}/masks.sealed`, `${state}/masks.kept`)
run("systemctl", "restart", "throne-tap")
await wait("a refusal", () => message().code === "503")
run("mv", `${state}/masks.kept`, `${state}/masks.sealed`)
run("systemctl", "start", "throne")
await healthy()
assert(!heardOf(`alone ${secret}`))
console.log("masked through restarts, and refused while the secrets are not known")

console.log(
  "Outside this script's coverage are real enrollment (identity is a fixture), configured Access, external model calls and sustained load. Connection caps, stopped builds and what root may be asked are two-user-limits-vm.ts; updates and reboots two-user-update-vm.ts.",
)
