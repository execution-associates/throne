// A secret in what a command printed, sent on to a model by every way throne has to one: Claude
// Code's own login through the tap, and throne's gateway to an OpenAI-format provider, an
// Anthropic-format one, Codex, and omp's own format. Each provider is a stand-in that keeps what it
// was sent. None ever holds the value, streamed or not, but for the session that unmasked it.
import { afterAll, beforeEach, expect, test } from "bun:test"
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { gzipSync } from "node:zlib"
import { fileSealer } from "../src/sealer-file.ts"
import { serveLlm } from "../src/llm/gateway.ts"
import { saveProviders } from "../src/llm/providers.ts"
import { GatewayMasks } from "../src/tap-client.ts"
import { serveMasks } from "../src/llm-service.ts"
import { MaskBook, sealMasks } from "../src/mask-book.ts"
import { maskedTerminal } from "../src/mask.ts"
import { memoryStore } from "../src/store.ts"
import { Tap } from "../src/tap.ts"

const secret = 'marigold-"lantern"-93'
const masks = [{ name: "WORD", value: secret }]
process.env.MASKING_TEST_KEY = "sk-masking-test-key"

const seen: Array<{ path: string; body: string }> = []
const events = (...all: ReadonlyArray<Record<string, unknown>>) =>
  new Response(all.map((one) => `event: ${one.type}\ndata: ${JSON.stringify(one)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  })
const upstream = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const { pathname } = new URL(request.url)
    const body = await request.text()
    seen.push({ path: pathname, body })
    const stream = (JSON.parse(body) as { stream?: boolean }).stream === true
    if (pathname.endsWith("/responses"))
      return events(
        { type: "response.created", response: { id: "r" } },
        { type: "response.completed", response: { id: "r", output: [], usage: {} } },
      )
    if (pathname.endsWith("/chat/completions"))
      return stream
        ? new Response(
            `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
            { headers: { "content-type": "text/event-stream" } },
          )
        : Response.json({ choices: [{ message: { role: "assistant", content: "ok" } }] })
    return stream
      ? events({ type: "message_start", message: { id: "m" } }, { type: "message_stop" })
      : Response.json({ type: "message", content: [{ type: "text", text: "ok" }] })
  },
})
const base = `http://127.0.0.1:${upstream.port}`
const dir = await mkdtemp(join(tmpdir(), "throne-masking-"))
const jwt = `h.${Buffer.from(JSON.stringify({ exp: 4_102_444_800 })).toString("base64url")}.s`
await writeFile(
  join(dir, "auth.json"),
  JSON.stringify({
    auth_mode: "chatgpt",
    tokens: { access_token: jwt, refresh_token: "r", account_id: "a" },
  }),
)
await writeFile(
  join(dir, "models_cache.json"),
  JSON.stringify({
    models: [
      {
        slug: "gpt-x",
        visibility: "list",
        priority: 1,
        model_messages: { instructions_template: "x" },
      },
    ],
  }),
)
const db = await memoryStore()
await saveProviders(db, [
  {
    name: "chatty",
    baseUrl: `${base}/v1`,
    api: "openai-chat",
    key: "env:MASKING_TEST_KEY",
    models: [{ id: "m" }],
  },
  {
    name: "claudish",
    baseUrl: base,
    api: "anthropic",
    key: "env:MASKING_TEST_KEY",
    models: [{ id: "m" }],
  },
])
afterAll(async () => {
  upstream.stop(true)
  await db.close()
  await rm(dir, { recursive: true })
})
beforeEach(() => {
  seen.length = 0
})

/** A turn after a command ran: its output holds the secret, as text and inside JSON of its own. */
const turn = (model: string, stream: boolean) => ({
  model,
  stream,
  max_tokens: 50,
  system: `be brief about ${secret}`,
  tools: [{ name: "Bash", description: "runs", input_schema: { type: "object", properties: {} } }],
  messages: [
    { role: "user", content: "read it" },
    {
      role: "assistant",
      content: [
        { type: "tool_use", id: "t1", name: "Bash", input: { command: `echo '${secret}'` } },
      ],
    },
    {
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: "t1",
          content: [{ type: "text", text: `out: ${secret}\n${JSON.stringify({ key: secret })}` }],
        },
      ],
    },
  ],
})
/** The same as omp says it, in OpenAI's format. */
const chat = (stream: boolean) => ({
  model: "m",
  stream,
  messages: [
    { role: "user", content: "read it" },
    {
      role: "assistant",
      tool_calls: [
        {
          id: "t1",
          type: "function",
          function: { name: "bash", arguments: JSON.stringify({ command: secret }) },
        },
      ],
    },
    { role: "tool", tool_call_id: "t1", content: `out: ${secret}` },
  ],
})

const book = new MaskBook()
book.set(masks, { allowed: ["WORD"], [maskedTerminal("t7")]: ["WORD"] })
const codex = { home: dir, base } as never
const post = (body: unknown, headers: Record<string, string>) =>
  new Request("http://throne/", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  })
const claude = (session: string) => ({
  "x-claude-code-session-id": session,
  "x-claude-code-request-class": "main",
})

const ways: Record<string, (session: string, stream: boolean) => Promise<Response>> = {
  "Claude Code's login, through the tap": (session, stream) =>
    new Tap(base, undefined, book).serve(
      post(turn("claude-x", stream), claude(session)),
      "/v1/messages",
    ),
  "an OpenAI-format provider": (session, stream) =>
    serveLlm(post(turn("chatty/m", stream), claude(session)), "/v1/messages", { db, book, codex }),
  "an Anthropic-format provider": (session, stream) =>
    serveLlm(post(turn("claudish/m", stream), claude(session)), "/v1/messages", {
      db,
      book,
      codex,
    }),
  Codex: (session, stream) =>
    serveLlm(post(turn("codex/gpt-x", stream), claude(session)), "/v1/messages", {
      db,
      book,
      codex,
    }),
  "omp, in its own format": (session, stream) =>
    serveLlm(
      post(chat(stream), { "x-throne-terminal": session === "allowed" ? "t7" : "t8" }),
      "/openai/chatty/chat/completions",
      { db, book, codex },
    ),
}

for (const [name, send] of Object.entries(ways)) {
  test(`${name}: a secret stays here, streamed or not, but where the person unmasked it`, async () => {
    for (const stream of [true, false]) {
      seen.length = 0
      const answer = await send("another", stream)
      expect(answer.status).toBe(200)
      await answer.text()
      expect(seen.length).toBe(1)
      expect(seen[0]!.body).not.toContain("marigold")
      expect(seen[0]!.body).toContain("out: ⟨secret WORD⟩")
      seen.length = 0
      await (await send("allowed", stream)).text()
      expect(seen[0]!.body).toContain("marigold")
      expect(seen[0]!.body).not.toContain("⟨secret")
    }
  })

  test(`${name}: while what to hide is not known, the request is refused and says what to do`, async () => {
    const unknown = new MaskBook()
    const refused =
      name === "omp, in its own format"
        ? await serveLlm(post(chat(true), {}), "/openai/chatty/chat/completions", {
            db,
            book: unknown,
            codex,
          })
        : name.startsWith("Claude Code")
          ? await new Tap(base, undefined, unknown).serve(
              post(turn("x", true), claude("a")),
              "/v1/messages",
            )
          : await serveLlm(
              post(turn(`${name === "Codex" ? "codex/gpt-x" : "chatty/m"}`, true), claude("a")),
              "/v1/messages",
              { db, book: unknown, codex },
            )
    expect(refused.status).toBe(503)
    expect(await refused.text()).toContain("sudo systemctl restart throne")
    expect(seen).toEqual([])
  })
}

test("a packed request is unpacked and masked, and one that cannot be is refused", async () => {
  const tap = new Tap(base, undefined, book)
  const packed = (encoding: string) =>
    new Request("http://throne/", {
      method: "POST",
      headers: { "content-encoding": encoding, ...claude("another") },
      body: gzipSync(JSON.stringify(turn("x", false))),
    })
  expect((await tap.serve(packed("gzip"), "/v1/messages")).status).toBe(200)
  expect(seen[0]!.body).toContain("out: ⟨secret WORD⟩")
  expect((await tap.serve(packed("snappy"), "/v1/messages")).status).toBe(503)
  expect(seen.length).toBe(1)
})

test("a process started while throne is down reads what it last knew, sealed; what it is told is newer", async () => {
  const file = join(dir, "masks.sealed")
  const sealer = fileSealer(join(dir, "key"))
  sealMasks(file, sealer, masks, { allowed: ["WORD"] })
  expect(await readFile(file, "utf8")).not.toContain("marigold")
  expect((await stat(file)).mode & 0o777).toBe(0o600)
  const started = new MaskBook({ file, sealer }, 5000)
  expect(await started.ready()).toBe(true)
  expect(started.mask(`a ${secret}`, null)).toBe("a ⟨secret WORD⟩")
  expect(started.mask(`a ${secret}`, "allowed")).toBe(`a ${secret}`)
  // Another key's, or none: it knows nothing until throne tells it, over the gateway's socket.
  const lost = new MaskBook({ file, sealer: fileSealer(join(dir, "other-key")) })
  expect(await lost.ready()).toBe(false)
  const socket = join(dir, "llm.sock")
  const server = serveMasks(socket, lost)
  try {
    const told = new GatewayMasks(socket)
    expect(await told.generation()).toBeNull()
    await told.tell("g1", masks, {})
    expect(await told.generation()).toBe("g1")
    expect(await lost.ready()).toBe(true)
    expect(lost.mask(secret, "allowed")).toBe("⟨secret WORD⟩")
    expect(await new GatewayMasks(join(dir, "none.sock")).generation()).toBeUndefined()
  } finally {
    server.stop(true)
  }
})
