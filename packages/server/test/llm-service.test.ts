import { expect, test } from "bun:test"
import { memoryDb } from "@throne/chat-server/pg"
import { LlmService, llmHealth, sessionGateway, untilTables } from "../src/llm-service.ts"
import { schemaReady } from "../src/schema.ts"
import { migrateAll } from "../src/store.ts"

// Use a child so the real signal handler can exit even with a stream still open.
async function terminateDuringStream(stalled: boolean) {
  const service = JSON.stringify(`${import.meta.dir}/../src/llm-service.ts`)
  const run = `
    import { drainLlmOnTerm } from ${service}
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        return new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(Buffer.from("start"))
            if (!${stalled}) process.once("SIGTERM", () => setTimeout(() => {
              controller.enqueue(Buffer.from("end"))
              controller.close()
            }, 50))
          }
        }))
      }
    })
    drainLlmOnTerm(server, ${stalled ? 200 : 30_000})
    console.log(server.url.href)
  `
  const child = Bun.spawn([process.execPath, "-e", run], { stdout: "pipe", stderr: "inherit" })
  const watchdog = setTimeout(() => child.kill("SIGKILL"), 8000)
  try {
    const { value } = await child.stdout.getReader().read()
    const url = new TextDecoder().decode(value).trim()
    const response = await fetch(url, { keepalive: false })
    const reader = response.body!.getReader()
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("start")
    const sent = performance.now()
    child.kill("SIGTERM")
    expect(await child.exited).toBe(0)
    if (stalled) {
      expect(performance.now() - sent).toBeGreaterThanOrEqual(180)
      await reader.cancel().catch(() => {})
    } else {
      expect(new TextDecoder().decode((await reader.read()).value)).toBe("end")
      expect((await reader.read()).done).toBe(true)
    }
  } finally {
    clearTimeout(watchdog)
    if (child.exitCode === null) child.kill("SIGKILL")
    await child.exited
  }
}

test("SIGTERM lets an active gateway stream finish", () => terminateDuringStream(false), 10_000)
test("SIGTERM limits the wait for a stalled stream", () => terminateDuringStream(true), 10_000)

const ours = llmHealth("postgresql://throne@127.0.0.1:5432/throne")

const answering = (status: number, text: string) =>
  (async () => new Response(text, { status })) as unknown as typeof fetch

test("throne llm is used only while its own health answer comes back", async () => {
  const url = "http://127.0.0.1:8381"
  const up = new LlmService(url, answering(200, ours), ours)
  expect(up.current()).toBeUndefined()
  expect(await up.check()).toBe(true)
  expect(up.current()).toBe(url)

  // Another server on the port is not the gateway, nor is another throne's gateway.
  expect(await new LlmService(url, answering(200, "ok"), ours).check()).toBe(false)
  const theirs = llmHealth("postgresql://throne@127.0.0.1:5433/other")
  expect(theirs).not.toBe(ours)
  expect(await new LlmService(url, answering(200, theirs), ours).check()).toBe(false)
  expect(await new LlmService(url, answering(502, ours), ours).check()).toBe(false)
  const refused = new LlmService(
    url,
    (async () => {
      throw new Error("connection refused")
    }) as unknown as typeof fetch,
    ours,
  )
  expect(await refused.check()).toBe(false)
  expect(refused.current()).toBeUndefined()
})

test("a session goes to throne llm while it answers, else to throne's own gateway, and nowhere where throne serves none", () => {
  const own = "http://127.0.0.1:8290/llm"
  expect(sessionGateway(own, "http://127.0.0.1:8381")).toBe("http://127.0.0.1:8381/llm")
  expect(sessionGateway(own, undefined)).toBe(own)
  expect(sessionGateway(undefined, "http://127.0.0.1:8381")).toBeUndefined()
})

test("throne llm waits on a new machine until throne has made its tables", async () => {
  const db = await memoryDb(async () => {})
  try {
    let through = false
    const waiting = untilTables(() => schemaReady(db), 5).then(() => (through = true))
    await Bun.sleep(50)
    expect(through).toBe(false)
    await migrateAll(db)
    await waiting
    expect(await schemaReady(db)).toBe(true)
  } finally {
    await db.close()
  }
})

test("an idle keep-alive client cannot hold the gateway open through its grace period", async () => {
  const service = JSON.stringify(`${import.meta.dir}/../src/llm-service.ts`)
  const p = Bun.spawn(
    [
      process.execPath,
      "-e",
      `
 import {drainLlmOnTerm} from ${service}
 const server=Bun.serve({hostname:'127.0.0.1',port:0,idleTimeout:0,fetch:()=>new Response('ready')})
 drainLlmOnTerm(server,10000)
 console.log(server.port)
 `,
    ],
    { stdout: "pipe", stderr: "inherit" },
  )
  try {
    const port = Number(new TextDecoder().decode((await p.stdout.getReader().read()).value))
    const { connect } = await import("node:net")
    const client = connect(port, "127.0.0.1")
    try {
      client.write("GET /healthz HTTP/1.1\r\nHost: localhost\r\nConnection: keep-alive\r\n\r\n")
      await new Promise((resolve, reject) => client.once("data", resolve).once("error", reject))
      expect(client.destroyed).toBe(false)
      p.kill("SIGTERM")
      expect(await Promise.race([p.exited, Bun.sleep(1500).then(() => -1)])).toBe(0)
    } finally {
      client.destroy()
    }
  } finally {
    if (p.exitCode === null) p.kill("SIGKILL")
    await p.exited
  }
}, 15000)

test("the mod waits for a loopback gateway to return and delivers one POST", async () => {
  const { routeModel } = await import("../../../mod/hooks/subagents.ts")
  const { serveLlm } = await import("../src/llm/gateway.ts")
  const db = await memoryDb(migrateAll)
  const hostname = "127.0.0.1"
  let posts = 0
  const open = (port: number) =>
    Bun.serve({
      hostname,
      port,
      fetch(req) {
        posts++
        return serveLlm(req, new URL(req.url).pathname.slice(4), { db })
      },
    })
  let server = open(0)
  const base = server.url.origin,
    port = server.port!
  await server.stop(true)
  const model = "fixture/not-installed"
  const start = Date.now()
  let attempts = 0
  const timer = setTimeout(() => {
    server = open(port)
  }, 2200)
  try {
    const answer = await routeModel(
      base,
      new Set([model]),
      {
        url: "https://api.anthropic.com/v1/messages",
        init: { body: JSON.stringify({ model, messages: [] }) },
      },
      async (event) => {
        attempts++
        expect(new URL(event.url).origin).toBe(base)
        const response = await fetch(event.url, event.init)
        return { value: { status: response.status, text: await response.text() } }
      },
      undefined,
      {
        signal: new AbortController().signal,
        now: async () => Date.now(),
        pause: (ms) => Bun.sleep(ms),
        reachable: async () => true,
      },
    )
    expect(Date.now() - start).toBeGreaterThanOrEqual(2100)
    expect(attempts).toBeGreaterThan(1)
    expect(posts).toBe(1)
    expect(answer.value.status).toBe(404)
    expect(answer.value.text).toContain("has no model")
  } finally {
    clearTimeout(timer)
    await server.stop(true)
    await db.close()
  }
}, 20000)
