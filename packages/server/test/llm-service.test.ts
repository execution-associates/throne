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
