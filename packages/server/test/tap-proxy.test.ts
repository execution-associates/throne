import { expect, spyOn, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { MaskBook } from "../src/mask-book.ts"
import { Tap } from "../src/tap.ts"
import { ensureCertificates, routeOf, startTap } from "../src/tap-proxy.ts"

test("a CONNECT names where its tunnel goes", () => {
  expect(routeOf("CONNECT api.anthropic.com:443 HTTP/1.1\r\nHost: x\r\n\r\n")).toEqual({
    kind: "connect",
    host: "api.anthropic.com",
    port: 443,
  })
  expect(routeOf("CONNECT [::1]:8080 HTTP/1.1\r\n\r\n")).toEqual({
    kind: "connect",
    host: "::1",
    port: 8080,
  })
})

test("a plain http:// request is passed on in origin form, without the proxy's own headers", () => {
  const route = routeOf(
    "GET http://example.com:8081/a?b=1 HTTP/1.1\r\nHost: example.com\r\nProxy-Connection: keep-alive\r\nProxy-Authorization: x\r\n\r\n",
  )
  expect(route).toEqual({
    kind: "http",
    host: "example.com",
    port: 8081,
    head: "GET /a?b=1 HTTP/1.1\r\nHost: example.com\r\n\r\n",
  })
  expect(routeOf("GET http://example.com HTTP/1.1\r\n\r\n")).toMatchObject({
    port: 80,
    head: "GET / HTTP/1.1\r\n\r\n",
  })
})

test("anything else is not a proxy request", () => {
  expect(routeOf("GET /healthz HTTP/1.1\r\n\r\n")).toBeUndefined()
  expect(routeOf("CONNECT nowhere HTTP/1.1\r\n\r\n")).toBeUndefined()
})

const hasOpenssl = Bun.which("openssl") !== null

test.if(hasOpenssl)(
  "throne's authority may sign for api.anthropic.com only, and its keys stay private",
  () => {
    const dir = join(mkdtempSync(join(tmpdir(), "tap-")), "tap")
    try {
      const certs = ensureCertificates(dir)
      const run = (args: Array<string>) =>
        Bun.spawnSync(["openssl", ...args], { stdout: "pipe", stderr: "pipe" })
      const constraints = run(["x509", "-in", certs.ca, "-noout", "-ext", "nameConstraints"])
      expect(constraints.stdout.toString()).toContain("DNS:api.anthropic.com")
      expect(run(["verify", "-CAfile", certs.ca, certs.cert]).exitCode).toBe(0)
      expect(statSync(dir).mode & 0o777).toBe(0o700)
      expect(statSync(join(dir, "ca.key")).mode & 0o777).toBe(0o600)
      expect(statSync(certs.key).mode & 0o777).toBe(0o600)
      // Started again, it keeps the authority agents already trust.
      const before = readFileSync(certs.ca, "utf8")
      const again = ensureCertificates(dir)
      expect(readFileSync(again.ca, "utf8")).toBe(before)
      expect(run(["verify", "-CAfile", again.ca, again.cert]).exitCode).toBe(0)
    } finally {
      rmSync(join(dir, ".."), { recursive: true, force: true })
    }
  },
)

test("a login goes to Anthropic with its request and nowhere else, and a secret does not go at all", async () => {
  const dir = await mkdtemp(join(tmpdir(), "throne-tap-"))
  const login = "Bearer sk-ant-oat01-the-login-itself"
  const secret = "a-secret-of-the-persons"
  const seen: Array<{ authorization: string | null; key: string | null; body: string }> = []
  let answer = () => new Response("", { status: 500 })
  const anthropic = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      seen.push({
        authorization: request.headers.get("authorization"),
        key: request.headers.get("x-api-key"),
        body: await request.text(),
      })
      return answer()
    },
  })
  const said: string[] = []
  const spies = (["log", "error", "warn", "info"] as const).map((name) =>
    spyOn(console, name).mockImplementation(
      (...words: unknown[]) => void said.push(words.join(" ")),
    ),
  )
  const free = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } })
  const port = free.port
  free.stop(true)
  const tap = startTap({
    dir,
    port,
    tap: new Tap(`http://127.0.0.1:${anthropic.port}`, undefined, new MaskBook(undefined, 5000)),
  })
  const control = (path: string, init: RequestInit = {}) =>
    fetch(`http://tap${path}`, { unix: join(dir, "tap.sock"), ...init } as RequestInit)
  // As Claude Code is started: through the proxy, trusting the tap's own authority.
  const ask = () =>
    fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        authorization: login,
        "x-api-key": login,
        "x-claude-code-session-id": "s1",
        "x-claude-code-request-class": "main",
      },
      body: JSON.stringify({ stream: true, model: "m", said: `the key is ${secret}` }),
      proxy: `http://127.0.0.1:${port}`,
      tls: { ca: readFileSync(join(dir, "ca.crt"), "utf8") },
    } as RequestInit)
  try {
    const events = [{ type: "message_start", message: {} }, { type: "message_stop" }]
    answer = () =>
      new Response(events.map((one) => `data: ${JSON.stringify(one)}\n\n`).join(""), {
        headers: { "content-type": "text/event-stream" },
      })
    // Asked before throne has said what to mask: it waits for that.
    const early = ask()
    await Bun.sleep(300)
    expect(seen).toEqual([])
    await control("/rules", {
      method: "PUT",
      body: JSON.stringify({ generation: "g", rules: [], masks: [{ name: "KEY", value: secret }] }),
    })
    const told = [await (await early).text()]
    expect(seen.length).toBe(1)
    expect(seen[0]!.authorization).toBe(login)
    expect(seen[0]!.key).toBe(login)
    expect(seen[0]!.body).toContain("the key is ⟨secret KEY⟩")
    expect(seen[0]!.body).not.toContain(secret)

    // An answer that failed, and one that never came.
    answer = () => Response.json({ error: { message: "no" } }, { status: 401 })
    told.push(await (await ask()).text())
    anthropic.stop(true)
    const failed = await ask()
    expect(failed.status).toBe(529)
    told.push(await failed.text())

    // All that anything else can read of it: what throne asks the tap, what it says, what it keeps.
    told.push(await (await control("/healthz")).text(), await (await control("/live/s1")).text())
    expect(told.at(-1)).toContain("message_stop")
    const files = await Bun.$`grep -rlaF -e the-login-itself -e ${secret} ${dir}`.nothrow().quiet()
    expect(files.stdout.toString()).toBe("")
    for (const words of [...told, ...said]) {
      expect(words).not.toContain("the-login-itself")
      expect(words).not.toContain(secret)
    }
  } finally {
    for (const spy of spies) spy.mockRestore()
    tap.stop()
    anthropic.stop(true)
    await rm(dir, { recursive: true })
  }
})

test.if(hasOpenssl)(
  "only voice upgrades through CONNECT, with the session's headers and masks",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "throne-voice-"))
    const path = "/api/ws/speech_to_text/voice_stream"
    const seen: Request[] = []
    const closed = Promise.withResolvers<[number, string]>()
    const upstream = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request, server) {
        seen.push(request)
        if (!request.headers.has("upgrade")) return new Response("ordinary")
        if (!request.headers.has("authorization")) return new Response(null, { status: 401 })
        if (
          server.upgrade(
            request,
            request.headers.has("sec-websocket-protocol")
              ? { headers: { "sec-websocket-protocol": "speech" } }
              : {},
          )
        )
          return
        return new Response(null, { status: 400 })
      },
      websocket: {
        open(ws) {
          ws.send("ready")
        },
        message(ws, data) {
          if (data === "finish") ws.close(4001, "finished")
          else ws.send(data)
        },
        close(_, code, reason) {
          if (code !== 4001) closed.resolve([code, reason])
        },
      },
    })
    const free = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } })
    const port = free.port
    free.stop(true)
    const book = new MaskBook()
    const tap = startTap({
      dir,
      port,
      tap: new Tap(`http://127.0.0.1:${upstream.port}`, undefined, book),
    })
    const options = {
      proxy: `http://127.0.0.1:${port}`,
      tls: { ca: readFileSync(join(dir, "ca.crt"), "utf8") },
    }
    const status = async (route: string) => {
      const response = await fetch(`https://api.anthropic.com${route}`, {
        ...options,
        headers: {
          connection: "Upgrade, X-Hop",
          "x-hop": "local",
          "sec-websocket-extensions": "permessage-deflate",
          upgrade: "websocket",
          "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
          "sec-websocket-version": "13",
        },
      })
      await response.text()
      return response.status
    }
    const connect = (protocols?: string[]) =>
      new WebSocket(`wss://api.anthropic.com${path}?language=en&hint=hide%20me`, {
        ...options,
        protocols,
        headers: {
          authorization: "Bearer test",
          "user-agent": "test-agent",
          "anthropic-beta": "voice",
          "x-claude-code-session-id": "s1",
        },
      } as unknown as string[])
    try {
      expect(await status(path + "/other")).toBe(403)
      expect(await status(path)).toBe(503)
      expect(seen).toHaveLength(0)
      book.set([{ name: "KEY", value: "hide me" }], {})
      expect(await status(path)).toBe(401)
      expect(seen[0]!.headers.get("x-hop")).toBeNull()
      expect(seen[0]!.headers.get("sec-websocket-extensions")).toBeNull()
      expect(seen[0]!.headers.get("sec-websocket-key")).not.toBe("dGhlIHNhbXBsZSBub25jZQ==")
      const client = connect(["speech"])
      client.binaryType = "arraybuffer"
      const messages: unknown[] = []
      const done = Promise.withResolvers<CloseEvent>()
      client.onmessage = ({ data }) =>
        messages.push(typeof data === "string" ? data : Buffer.from(data))
      client.onclose = done.resolve
      client.onopen = () => {
        client.send("hide me")
        client.send(Buffer.from("hide me"))
        client.send("last")
        client.send("finish")
      }
      const end = await done.promise
      expect([end.code, end.reason]).toEqual([4001, "finished"])
      expect(messages).toEqual(["ready", "⟨secret KEY⟩", Buffer.from("hide me"), "last"])
      expect(client.protocol).toBe("speech")
      const sent = seen[1]!
      expect(new URL(sent.url).pathname).toBe(path)
      expect([...new URL(sent.url).searchParams]).toEqual([
        ["language", "en"],
        ["hint", "⟨secret KEY⟩"],
      ])
      expect(sent.headers.get("authorization")).toBe("Bearer test")
      expect(sent.headers.get("user-agent")).toBe("test-agent")
      expect(sent.headers.get("anthropic-beta")).toBe("voice")
      expect(sent.headers.get("x-claude-code-session-id")).toBe("s1")
      expect(sent.headers.get("sec-websocket-protocol")).toBe("speech")
      const second = connect()
      second.onopen = () => second.close(4002, "cancelled")
      expect(await closed.promise).toEqual([4002, "cancelled"])
      expect(await (await fetch(`https://api.anthropic.com${path}`, options)).text()).toBe(
        "ordinary",
      )
    } finally {
      tap.stop()
      upstream.stop(true)
      await rm(dir, { recursive: true })
    }
  },
)
