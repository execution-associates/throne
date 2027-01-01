// A second person on a machine, with all of throne behind them: let in over the link, an agent of
// theirs, its push, their answer seen at the machine, and then taken off the list.
import assert from "node:assert/strict"
import { createECDH, randomBytes } from "node:crypto"
import { join } from "node:path"
import { SQL } from "bun"
import type { AgentAskView } from "../src/agent-asks.ts"
import { IdentityFile } from "../src/managed/identity.ts"
import { pairWith, TestApp } from "../test/managed/app.ts"
import { TestRelay } from "../test/managed/relay.ts"
import { shell } from "./link.ts"
import { installCli, installThrone, type System, throne } from "./system.ts"

const ann = "a".repeat(20)

export async function run(s: System) {
  await installCli(s.home, "agent")
  await installThrone(s.home)
  // A push service of the journey's own, which notes whose device was told.
  const [key, cert] = [join(s.home, "push.key"), join(s.home, "push.crt")]
  await Bun.$`openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=127.0.0.1 -addext subjectAltName=IP:127.0.0.1 -keyout ${key} -out ${cert}`.quiet()
  const pushed: string[] = []
  const service = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    tls: { key: Bun.file(key), cert: Bun.file(cert) },
    fetch: (request) => {
      pushed.push(new URL(request.url).pathname)
      return new Response(null, { status: 201 })
    },
  })
  const relay = new TestRelay()
  const db = new SQL(s.database)
  try {
    s.env.NODE_TLS_REJECT_UNAUTHORIZED = "0"
    await s.restart()

    const joining = shell(s, "join", relay.site)
    joining.type("yes")
    const code = await s.until(
      async () => /^ {4}((?:[0-9A-Z]{4}-){6}[0-9A-Z]{2})$/m.exec(joining.said())?.[1],
      "the code",
    )
    const pinned = await pairWith(relay.site, code.replaceAll("-", ""), {
      name: "her laptop",
      compare: async () => {
        await s.until(async () => joining.said().includes("[y/N]"), "the question")
        joining.type("y")
        return true
      },
    })
    assert.equal(await joining.ended, 0)
    // Nobody is invited yet: the machine's file says that the app is Ann's.
    const identity = new IdentityFile(join(s.home, "state/managed"))
    identity.change(
      (now) =>
        now && {
          ...now,
          people: [{ id: ann, name: "Ann" }],
          devices: now.devices.map((one) => ({ ...one, person: ann })),
        },
    )
    await s.until(
      async () => (await db`SELECT 1 FROM people WHERE id = ${ann}`).length > 0,
      "throne to hear of her",
    )
    const app = await s.until(
      () => TestApp.open(relay.site, pinned).catch(() => undefined),
      "her app to open",
    )
    const news = app.open("/api/chat/stream")
    assert.equal((await app.request("GET", "/api/chat/me")).status, 200)
    // The owner's claude.ai chats are no guest's, nor what they are called.
    for (const path of ["claude-chats", "claude-sessions", "coordinators", "duet/session"])
      assert.equal((await app.request("GET", `/api/${path}`)).status, 403, path)

    // A device of the owner's added at the machine, and one of hers over the link.
    for (const whose of ["owner", "hers"]) {
      const browser = createECDH("prime256v1")
      browser.generateKeys()
      const device = {
        endpoint: `https://push.example.com/${whose}`,
        keys: {
          p256dh: browser.getPublicKey().toString("base64url"),
          auth: randomBytes(16).toString("base64url"),
        },
        name: whose,
      }
      if (whose === "owner") await s.api("push/devices", device)
      else assert.equal((await app.request("POST", "/api/push/devices", device)).status, 200)
    }
    const [her] = await db`SELECT value FROM chat_settings WHERE key = ${`person:${ann}`}`
    await db`UPDATE chat_push_subscriptions SET endpoint = replace(endpoint, 'https://push.example.com', ${`https://127.0.0.1:${service.port}`})`

    // She starts an agent, which is told under her name what she said.
    const created = await app.request("POST", "/api/agents", {
      scratch: true,
      prompt: "Survey the harbor",
    })
    assert.equal(created.status, 200, created.text)
    const { address } = created.json<{ address: string }>()
    const screen = app.open(`/ws/term?t=${address}&cols=100&rows=30`)
    await s.until(async () => screen.heard().includes("Echo Ann: Survey the harbor"), "its screen")

    const ask = async (question: string) => {
      const asked = await throne(
        s,
        ["throne-ask", question, "--option", "North", "--option", "South"],
        { HC_TERMINAL_ID: address },
      )
      assert.equal(asked.code, 0, asked.err)
    }
    await ask("Which pier?")
    await s.until(async () => news.heard().includes("Which pier?"), "her page to hear of the ask")
    await s.until(async () => pushed.includes("/hers"), "her push", 20_000)
    await Bun.sleep(1000)
    assert.ok(!pushed.includes("/owner"), "the owner is not told of her agent's question")

    // She answers, and the page that is open at the machine says who did.
    await s.page.goto(`${s.base}/now`, { waitUntil: "domcontentloaded" })
    await s.page.waitForSelector("#app button")
    const open = (await app.request("GET", "/api/agent-asks")).json<{ asks: AgentAskView[] }>()
    const found = open.asks.find((one) => one.question === "Which pier?")
    assert.ok(found)
    const answered = await app.request("POST", `/api/agent-asks/${found.id}/answer`, {
      choice: found.options[1]!.id,
    })
    assert.equal(answered.status, 200, answered.text)
    await s.page.waitForFunction(() =>
      document.body.textContent?.includes("Answered by Ann · South"),
    )

    // Taken off the list: all of hers is over at once, and her agent is the owner's.
    identity.change((now) => now && { ...now, people: [] })
    await s.until(
      async () => app.said.some((one) => one.t === "ended" && one.why === "revoked"),
      "her session to end",
      2000,
    )
    await assert.rejects(TestApp.open(relay.site, pinned), /revoked/)
    await s.until(
      async () =>
        (await db`SELECT 1 FROM chat_grants WHERE person_id = ${her.value}`).length === 0 &&
        (await db`SELECT 1 FROM works_for`).length === 0,
      "what was hers to be ended",
    )
    pushed.length = 0
    await ask("Which tide?")
    await s.until(async () => pushed.includes("/owner"), "the owner's push", 20_000)
    await Bun.sleep(1000)
    assert.ok(!pushed.includes("/hers"), "nothing reaches her devices any more")
  } finally {
    await db.end()
    relay.stop()
    void service.stop(true)
    delete s.env.NODE_TLS_REJECT_UNAUTHORIZED
  }
}
