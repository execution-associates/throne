import { expect, spyOn, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { networkInterfaces, tmpdir } from "node:os"
import { join } from "node:path"
import { brotliCompressSync, deflateSync, gzipSync, zstdCompressSync } from "node:zlib"
import type { Socket } from "bun"
import { MaskBook, unpacked } from "../src/mask-book.ts"
import { Tap } from "../src/tap.ts"
import { forwardInjected } from "../src/tap-inject.ts"
import { ensureCertificates, routeOf, Side, startTap } from "../src/tap-proxy.ts"
import { connectInTurn, Full, type Limits, remoteAddresses, Room } from "../src/tap-split.ts"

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

test("with two accounts, nothing that answers with this machine's own address is connected to", async () => {
  const to = (...addresses: string[]) => remoteAddresses("a.name", async () => addresses)
  const own = Object.values(networkInterfaces())
    .flat()
    .map((one) => one!.address)
  for (const address of ["127.0.0.1", "127.8.9.1", "0.0.0.0", "::", "::1", "0:0:0:0:0:0:0:1"]) {
    expect(await to(address)).toBeUndefined()
  }
  for (const address of ["::ffff:127.0.0.1", "169.254.169.254", "fe80::1%lo", ...own]) {
    expect(await to(address)).toBeUndefined()
  }
  // One of several is enough, and a name that answers with nothing is nowhere to go.
  expect(await to("203.0.113.7", "127.0.0.1")).toBeUndefined()
  expect(await to()).toBeUndefined()
  expect(await to("203.0.113.7", "2001:db8::7")).toEqual(["203.0.113.7", "2001:db8::7"])
  // As the system writes them, short forms and names of its own included.
  for (const host of ["localhost", "127.1", "2130706433", "::1"]) {
    expect(await remoteAddresses(host)).toBeUndefined()
  }
})

test.if(hasOpenssl)(
  "with two accounts the tap takes systemd's connections on a socket, and is no way to this machine",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "throne-tap-"))
    const trust = await mkdtemp(join(tmpdir(), "throne-trust-"))
    const socket = join(dir, "proxy.sock")
    let reached = 0
    const owner = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response(`${++reached}`),
    })
    const anthropic = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request) => new Response(await request.text()),
    })
    const book = new MaskBook()
    book.set([{ name: "KEY", value: "a-secret-value" }], {})
    const tap = startTap({
      dir,
      port: 8380,
      tap: new Tap(`http://127.0.0.1:${anthropic.port}`, undefined, book),
      split: { socket, trust },
    })
    // What systemd-socket-proxyd does: a port whose bytes go to the socket.
    const port = Bun.listen<{ far?: Socket<unknown>; early: Uint8Array[] }>({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        async open(near) {
          near.data = { early: [] }
          near.data.far = await Bun.connect({
            unix: socket,
            socket: { data: (_far, chunk) => void near.write(chunk), close: () => near.end() },
          })
          for (const early of near.data.early) near.data.far.write(early)
        },
        data(near, chunk) {
          if (near.data.far) near.data.far.write(chunk)
          else near.data.early.push(new Uint8Array(chunk))
        },
        close: (near) => void near.data.far?.end(),
      },
    })
    const proxy = `http://127.0.0.1:${port.port}`
    /** The status line of one request written to the proxy as it is. */
    const raw = (head: string) =>
      new Promise<string>((resolve, reject) => {
        let got = ""
        void Bun.connect({
          hostname: "127.0.0.1",
          port: port.port,
          socket: {
            open: (one) => void one.write(head),
            data: (one, chunk) => {
              got += chunk.toString()
              one.end()
            },
            close: () => resolve(got),
          },
        }).catch(reject)
      })
    try {
      // The authorities are where another account can read them, the keys are not.
      expect(readFileSync(join(trust, "trust.pem"), "utf8")).toContain("BEGIN CERTIFICATE")
      expect(statSync(socket).mode & 0o777).toBe(0o600)
      expect(await raw("GET /healthz HTTP/1.1\r\n\r\n")).toContain("\r\n\r\nthrone-tap ")
      for (const host of ["127.0.0.1", "localhost", "[::1]", "0.0.0.0", "127.1"]) {
        const at = `${host}:${owner.port}`
        expect(await raw(`CONNECT ${at} HTTP/1.1\r\n\r\n`)).toStartWith("HTTP/1.1 403")
        expect(await raw(`GET http://${at}/api/secrets HTTP/1.1\r\n\r\n`)).toStartWith(
          "HTTP/1.1 403",
        )
      }
      expect(reached).toBe(0)
      // Anthropic is still decrypted and masked, behind a socket of the tap's own.
      const answer = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        body: "it is a-secret-value",
        proxy,
        tls: { ca: readFileSync(join(trust, "trust.pem"), "utf8") },
      } as RequestInit)
      expect(await answer.text()).toBe("it is ⟨secret KEY⟩")
    } finally {
      tap.stop()
      port.stop(true)
      await owner.stop(true)
      await anthropic.stop(true)
      await rm(dir, { recursive: true, force: true })
      await rm(trust, { recursive: true, force: true })
    }
  },
)

test("an address that does not answer is given up for the next, and one that answers late is dropped", async () => {
  const dropped: string[] = []
  const slow = Promise.withResolvers<string>()
  const got = await connectInTurn(
    ["203.0.113.1", "203.0.113.2"],
    (address) => (address.endsWith(".1") ? slow.promise : Promise.resolve(address)),
    (late) => void dropped.push(late),
    () => false,
    20,
  )
  expect(got).toBe("203.0.113.2")
  slow.resolve("203.0.113.1")
  await Bun.sleep(0)
  expect(dropped).toEqual(["203.0.113.1"])
  // Nothing is tried for a client that is gone.
  const tried: string[] = []
  await expect(
    connectInTurn(
      ["203.0.113.1", "203.0.113.2"],
      (address) => (tried.push(address), new Promise<string>(() => {})),
      () => {},
      () => tried.length > 0,
      20,
    ),
  ).rejects.toThrow("no answer from 203.0.113.1")
  expect(tried).toEqual(["203.0.113.1"])
})

test.if(hasOpenssl)(
  "the far side of a client that is gone ends, and what one side will not take stops being read",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "throne-tap-"))
    let opened = 0
    let closed = 0
    let taken = 0
    let held: Socket<unknown> | undefined
    const far = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        open: (socket) => {
          opened++
          held = socket
          socket.pause()
        },
        data: (_socket, chunk) => void (taken += chunk.length),
        close: () => void closed++,
      },
    })
    const free = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } })
    const port = free.port
    free.stop(true)
    const tap = startTap({ dir, port, tap: new Tap() })
    const head = `CONNECT 127.0.0.1:${far.port} HTTP/1.1\r\n\r\n`
    const until = async (ready: () => boolean) => {
      for (let i = 0; i < 500 && !ready(); i++) await Bun.sleep(10)
      expect(ready()).toBe(true)
    }
    try {
      // Gone at once, while its connection is still being opened.
      for (let i = 0; i < 20; i++) {
        await Bun.connect({
          hostname: "127.0.0.1",
          port,
          socket: { open: (socket) => void (socket.write(head), socket.end()), data() {} },
        })
      }
      await Bun.sleep(100)
      // A far side reads nothing until it is resumed, and so learns of an end only then.
      const resumed = setInterval(() => held?.resume(), 10)
      await until(() => opened > 0 && closed === opened).finally(() => clearInterval(resumed))
      // Far more than any queue of the tap's: it stops reading the client instead.
      const chunk = new Uint8Array(1 << 20)
      const all = 128 * chunk.length
      let sent = 0
      const push = (socket: Socket<unknown>) => {
        while (sent < all) {
          const wrote = socket.write(chunk.subarray(0, Math.min(chunk.length, all - sent)))
          if (wrote <= 0) return
          sent += wrote
        }
      }
      const client = await Bun.connect({
        hostname: "127.0.0.1",
        port,
        socket: {
          data: (socket) => push(socket),
          open: (socket) => void socket.write(head),
          drain: push,
        },
      })
      await Bun.sleep(1000)
      expect(sent).toBeLessThan(all / 2)
      // Read again, all of it arrives.
      held!.resume()
      await until(() => taken === all)
      client.end()
    } finally {
      tap.stop()
      far.stop(true)
      await rm(dir, { recursive: true, force: true })
    }
  },
)

test.if(hasOpenssl)(
  "a client gone while it was not being read from does not leave its far side open",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "throne-tap-"))
    let held: Socket<unknown> | undefined
    let closed = false
    const far = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        open: (socket) => {
          held = socket
          socket.pause()
        },
        data() {},
        close: () => void (closed = true),
      },
    })
    const free = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } })
    const port = free.port
    free.stop(true)
    const trust = await mkdtemp(join(tmpdir(), "throne-trust-"))
    const tap = startTap({
      dir,
      port,
      tap: new Tap(),
      stallMs: 500,
      split: { socket: join(dir, "proxy.sock"), trust },
      addressesOf: async () => ["127.0.0.1"],
    })
    const chunk = new Uint8Array(1 << 20)
    let sent = 0
    const push = (socket: Socket<unknown>) => {
      while (sent < 128 * chunk.length) {
        const wrote = socket.write(chunk)
        if (wrote <= 0) return
        sent += wrote
      }
    }
    try {
      // As systemd's proxy does, on the socket itself.
      const client = await Bun.connect({
        unix: join(dir, "proxy.sock"),
        socket: {
          data: push,
          open: (socket) => void socket.write(`CONNECT 127.0.0.1:${far.port} HTTP/1.1\r\n\r\n`),
          drain: push,
        },
      })
      await Bun.sleep(200)
      // Closed politely, which is not seen while nothing is read.
      client.end()
      await Bun.sleep(1000)
      held!.resume()
      for (let i = 0; i < 300 && !closed; i++) await Bun.sleep(10)
      expect(closed).toBe(true)
      expect(sent).toBeLessThan(64 * chunk.length)
    } finally {
      tap.stop()
      far.stop(true)
      await rm(dir, { recursive: true, force: true })
      await rm(trust, { recursive: true, force: true })
    }
  },
)

test("a small body that unpacks to more than the limit is refused", () => {
  const bomb = Bun.gzipSync(new Uint8Array(1 << 20))
  const body = bomb.buffer as ArrayBuffer
  for (const [encoding, packed] of [
    ["gzip", body],
    ["zstd", Bun.zstdCompressSync(new Uint8Array(1 << 20)).buffer as ArrayBuffer],
  ] as const) {
    expect(unpacked(packed, encoding, 1 << 20)?.length).toBe(1 << 20)
    expect(unpacked(packed, encoding, (1 << 20) - 1)).toBeUndefined()
  }
})

test("a packed body that does not unpack to its last byte is refused", async () => {
  const text = "the key is a-secret-value ".repeat(20_000)
  const pack = {
    gzip: (one: string) => gzipSync(one),
    deflate: (one: string) => deflateSync(one),
    br: (one: string) => brotliCompressSync(one),
    zstd: (one: string) => zstdCompressSync(one),
  }
  const read = (encoding: string, bytes: Uint8Array) =>
    unpacked(new Uint8Array(bytes).buffer as ArrayBuffer, encoding)
  for (const [encoding, make] of Object.entries(pack)) {
    const one = make(text)
    expect(new TextDecoder().decode(read(encoding, one))).toBe(text)
    for (const cut of [1, 4, 8, one.length >> 1, one.length - 3]) {
      expect(read(encoding, one.subarray(0, one.length - cut))).toBeUndefined()
    }
    const more = Buffer.from("a-secret-value")
    expect(read(encoding, Buffer.concat([one, more]))).toBeUndefined()
    expect(read(encoding, Buffer.concat([one, Buffer.alloc(16)]))).toBeUndefined()
    // A second part cut short, where a format takes parts one after another.
    expect(read(encoding, Buffer.concat([one, make(text).subarray(0, 12)]))).toBeUndefined()
  }
  // Whole parts one after another are all read, frames that are to be skipped passed over.
  const skipped = Buffer.from([0x50, 0x2a, 0x4d, 0x18, 3, 0, 0, 0, 1, 2, 3])
  const parts = Buffer.concat([pack.zstd("one "), skipped, pack.zstd(text)])
  expect(new TextDecoder().decode(read("zstd", parts))).toBe(`one ${text}`)
  const members = Buffer.concat([pack.gzip("one "), pack.gzip(text)])
  expect(new TextDecoder().decode(read("gzip", members))).toBe(`one ${text}`)

  // Through the tap: cut short nothing goes out, whole it goes out unpacked and masked.
  const heard: Array<{ encoding: string | null; body: string }> = []
  const anthropic = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      heard.push({
        encoding: request.headers.get("content-encoding"),
        body: await request.text(),
      })
      return new Response("")
    },
  })
  const book = new MaskBook()
  book.set([{ name: "KEY", value: "a-secret-value" }], {})
  const tap = new Tap(`http://127.0.0.1:${anthropic.port}`, undefined, book)
  const send = (body: Uint8Array) =>
    tap.serve(
      new Request("http://x/v1/messages", {
        method: "POST",
        headers: { "content-encoding": "zstd" },
        body: new Uint8Array(body),
      }),
      "/v1/messages",
    )
  try {
    const short = zstdCompressSync("the key is a-secr")
    expect((await send(short.subarray(0, short.length - 2))).status).toBe(503)
    const long = zstdCompressSync(text)
    expect((await send(long.subarray(0, long.length - 4))).status).toBe(503)
    expect(heard).toEqual([])
    expect((await send(zstdCompressSync("nothing to hide"))).status).toBe(200)
    expect((await send(zstdCompressSync("a-secret-value"))).status).toBe(200)
    expect(heard).toEqual([
      { encoding: null, body: "nothing to hide" },
      { encoding: null, body: "⟨secret KEY⟩" },
    ])
  } finally {
    await anthropic.stop(true)
  }
})

test("a lone address has longer than the others are given, and what is given up on still counts", async () => {
  expect(
    await connectInTurn(
      ["203.0.113.1"],
      (address) => Bun.sleep(100).then(() => address),
      () => {},
      () => false,
      20,
    ),
  ).toBe("203.0.113.1")

  const room = new Room(2)
  const hanging: Array<PromiseWithResolvers<string>> = []
  const connect = () =>
    room.hold(() => {
      const one = Promise.withResolvers<string>()
      hanging.push(one)
      return one.promise
    })
  const first = connectInTurn(
    ["a", "b"],
    connect,
    () => {},
    () => false,
    20,
  )
  await Bun.sleep(60)
  // "a" was given up on and has not ended: it and "b" are all there is room for.
  expect(() => connect()).toThrow(Full)
  hanging[0]!.resolve("a")
  await Bun.sleep(0)
  void connect()
  expect(() => connect()).toThrow(Full)
  hanging[1]!.resolve("b")
  expect(await first).toBe("b")
})

test.if(hasOpenssl)(
  "with two accounts the tap refuses past what it holds, and still answers the health check",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "throne-tap-"))
    const trust = await mkdtemp(join(tmpdir(), "throne-trust-"))
    let reached = 0
    const anthropic = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response(`${++reached}`),
    })
    const socket = join(dir, "proxy.sock")
    const start = (limits: Partial<Limits>) => {
      const book = new MaskBook()
      book.set([], {})
      return startTap({
        dir,
        port: 8380,
        tap: new Tap(`http://127.0.0.1:${anthropic.port}`, undefined, book),
        split: { socket, trust },
        limits,
        addressesOf: async () => ["127.0.0.1"],
      })
    }
    /** The first answer to one head; the connection is left open. */
    const ask = async (head: string) => {
      const answered = Promise.withResolvers<string>()
      const client = await Bun.connect({
        unix: socket,
        socket: {
          open: (one) => void one.write(head),
          data: (_one, chunk) => answered.resolve(chunk.toString()),
          close: () => answered.resolve(""),
        },
      })
      return { client, answer: await answered.promise }
    }
    const tunnel = `CONNECT a.example:${anthropic.port} HTTP/1.1\r\n\r\n`
    const healthz = "GET /healthz HTTP/1.1\r\n\r\n"
    let tap = start({ pending: 0 })
    try {
      expect((await ask(tunnel)).answer).toStartWith("HTTP/1.1 503")
      expect((await ask(healthz)).answer).toStartWith("HTTP/1.1 200")
      tap.stop()

      tap = start({ connections: 1 })
      const first = await ask(tunnel)
      expect(first.answer).toStartWith("HTTP/1.1 200")
      expect((await ask(tunnel)).answer).toStartWith("HTTP/1.1 503")
      expect((await ask(healthz)).answer).toStartWith("HTTP/1.1 200")
      first.client.end()
      await Bun.sleep(100)
      expect((await ask(tunnel)).answer).toStartWith("HTTP/1.1 200")
    } finally {
      tap.stop()
      await anthropic.stop(true)
      await rm(dir, { recursive: true, force: true })
      await rm(trust, { recursive: true, force: true })
    }
  },
)

test("request bodies are held only so far, and past that nothing of one is sent", async () => {
  const sent: string[] = []
  const slow = Promise.withResolvers<void>()
  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      sent.push(await request.text())
      if (sent.length === 1) await slow.promise
      return new Response("ok")
    },
  })
  const book = new MaskBook()
  book.set([], {})
  const origin = `http://127.0.0.1:${upstream.port}`
  const room = new Room(100)
  const tap = new Tap(origin, undefined, book, room)
  const post = (body: BodyInit, headers: Record<string, string> = {}) =>
    new Request("http://x/v1/messages", { method: "POST", body, headers })
  try {
    const first = tap.serve(post("x".repeat(60)), "/v1/messages")
    while (sent.length === 0) await Bun.sleep(5)
    // While the first is under way there is room for 40 more, packed or not.
    expect((await tap.serve(post("y".repeat(60)), "/v1/messages")).status).toBe(503)
    const packed = post(Bun.gzipSync("z".repeat(1000)), { "content-encoding": "gzip" })
    expect((await tap.serve(packed, "/v1/messages")).status).toBe(503)
    expect(
      (await forwardInjected(post("w".repeat(60)), "a.example", [], origin, room)).status,
    ).toBe(503)
    expect(sent).toHaveLength(1)
    slow.resolve()
    expect((await first).status).toBe(200)
    // And all of it is given back.
    expect((await tap.serve(post("y".repeat(100)), "/v1/messages")).status).toBe(200)
  } finally {
    slow.resolve()
    await upstream.stop(true)
  }
})

/** A Side on a socket that takes what it is told to, and what it does to the side it reads. */
function side(stallMs: number | undefined) {
  const did: string[] = []
  let takes = 0
  const socket = {
    write: (data: Uint8Array) => Math.min(takes, data.length),
    resume: () => {},
    end: () => {},
    terminate: () => void did.push("cut"),
  }
  const one = new Side(socket as unknown as Socket<unknown>, stallMs)
  one.source = {
    pause: () => {},
    resume: () => void did.push("resumed"),
    terminate: () => {},
  } as unknown as Socket<unknown>
  const drain = (bytes: number) => {
    takes = bytes
    one.drain()
  }
  return { one, drain, did }
}

test("a side that takes a little now and then is not cut off, however little waits", async () => {
  const { one, drain, did } = side(200)
  one.write(new Uint8Array(1024 * 1024 + 10))
  // Under the limit from the first of these on, and for longer than the stall in all.
  for (let i = 0; i < 12; i++) {
    await Bun.sleep(50)
    drain(1000)
  }
  expect(did).toEqual([])
  await Bun.sleep(300)
  expect(did).toEqual(["cut"])
})

test("on an ordinary install a side that takes nothing is waited for", async () => {
  const { one, drain, did } = side(undefined)
  one.write(new Uint8Array(2 * 1024 * 1024))
  await Bun.sleep(100)
  expect(did).toEqual([])
  drain(2 * 1024 * 1024)
  expect(did).toEqual(["resumed"])
})

test.if(hasOpenssl)("the tap of an ordinary install never cuts a paused transfer off", async () => {
  const dir = await mkdtemp(join(tmpdir(), "throne-tap-"))
  let held: Socket<unknown> | undefined
  let taken = 0
  const far = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open: (socket) => {
        held = socket
        socket.pause()
      },
      data: (_socket, chunk) => void (taken += chunk.length),
    },
  })
  const free = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } })
  const port = free.port
  free.stop(true)
  const tap = startTap({ dir, port, tap: new Tap(), stallMs: 200 })
  const all = 16 * 1024 * 1024
  const chunk = new Uint8Array(1 << 20)
  let sent = 0
  const push = (socket: Socket<unknown>) => {
    while (sent < all) {
      const wrote = socket.write(chunk.subarray(0, Math.min(chunk.length, all - sent)))
      if (wrote <= 0) return
      sent += wrote
    }
  }
  try {
    const client = await Bun.connect({
      hostname: "127.0.0.1",
      port,
      socket: {
        data: push,
        open: (socket) => void socket.write(`CONNECT 127.0.0.1:${far.port} HTTP/1.1\r\n\r\n`),
        drain: push,
      },
    })
    await Bun.sleep(800)
    held!.resume()
    for (let i = 0; i < 500 && taken < all; i++) await Bun.sleep(10)
    expect(taken).toBe(all)
    client.end()
  } finally {
    tap.stop()
    far.stop(true)
    await rm(dir, { recursive: true, force: true })
  }
})
