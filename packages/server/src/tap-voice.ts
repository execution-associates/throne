// Voice carries raw PCM and text on the same socket. Only outbound text and
// the query need the session's masks. Nothing here goes to the Chat or logs.
import { unknownMasks } from "./mask-book.ts"
import { refused, type Tap } from "./tap.ts"

const path = "/api/ws/speech_to_text/voice_stream"
const limit = 1024 * 1024

interface Voice {
  upstream: Bun.WebSocket
  mask: (text: string) => string
}

export const voiceSockets: Bun.WebSocketHandler<Voice> = {
  maxPayloadLength: limit,
  backpressureLimit: limit,
  closeOnBackpressureLimit: true,
  open(client) {
    const { upstream } = client.data
    upstream.onmessage = ({ data }) => {
      if (Buffer.byteLength(data) + client.getBufferedAmount() > limit) {
        client.close(1013, "Voice client too slow")
        upstream.terminate()
        return
      }
      client.send(data)
    }
    upstream.onerror = () => client.close(1011, "Voice connection failed")
    upstream.onclose = ({ code, reason }) =>
      client.close(
        // 1005: it closed without saying why, which is no failure.
        code === 1005
          ? 1000
          : (code >= 1000 && code <= 1014 && ![1004, 1005, 1006, 1010].includes(code)) ||
              (code >= 3000 && code < 5000)
            ? code
            : 1011,
        reason,
      )
  },
  message(client, data) {
    const { upstream, mask } = client.data
    if (upstream.readyState !== WebSocket.OPEN) return
    const frame = typeof data === "string" ? mask(data) : data
    if (upstream.bufferedAmount + Buffer.byteLength(frame) > limit) {
      client.close(1013, "Voice upstream too slow")
      upstream.terminate()
      return
    }
    upstream.send(frame)
  },
  close(client, code, reason) {
    const { upstream } = client.data
    if (upstream.readyState === WebSocket.OPEN)
      upstream.close(
        code === 1005 ? 1000 : code === 1000 || (code >= 3000 && code < 5000) ? code : 4000,
        reason,
      )
  },
}

export async function upgradeVoice(request: Request, server: Bun.Server<Voice>, tap: Tap) {
  const url = new URL(request.url)
  if (
    request.method !== "GET" ||
    url.pathname !== path ||
    request.headers.get("upgrade")?.toLowerCase() !== "websocket"
  )
    return new Response("Only voice may upgrade to WebSocket", { status: 403 })
  if (tap.book && !(await tap.book.ready())) return refused(unknownMasks)
  if (request.signal.aborted) return new Response(null, { status: 408 })
  const session = request.headers.get("x-claude-code-session-id")
  const mask = (text: string) => tap.book?.mask(text, session) ?? text
  const target = new URL(path, tap.upstream)
  target.protocol = target.protocol === "https:" ? "wss:" : "ws:"
  for (const [key, value] of url.searchParams) target.searchParams.append(mask(key), mask(value))
  const headers = new Headers(request.headers)
  const hop = new Set(
    headers
      .get("connection")
      ?.toLowerCase()
      .split(",")
      .map((name) => name.trim()),
  )
  const named = [...headers.keys()].filter((name) => hop.has(name))
  for (const name of named) headers.delete(name)
  for (const name of [
    "host",
    "connection",
    "upgrade",
    "content-length",
    "transfer-encoding",
    "keep-alive",
    "proxy-authorization",
    "proxy-authenticate",
    "proxy-connection",
    "te",
    "trailer",
    "sec-websocket-key",
    "sec-websocket-version",
    "sec-websocket-extensions",
    "sec-websocket-accept",
  ])
    headers.delete(name)
  const protocols = headers.get("sec-websocket-protocol")?.split(/,\s*/)
  headers.delete("sec-websocket-protocol")
  const failed = (status = 502) => new Response("Voice connection failed", { status })
  // Wait for the upstream handshake before issuing a 101. The client cannot
  // start sending audio until there is somewhere to send it.
  let upstream: Bun.WebSocket
  try {
    const Socket = WebSocket as unknown as new (
      url: string,
      options: Bun.WebSocketOptions,
    ) => Bun.WebSocket
    upstream = new Socket(target.href, { headers, protocols, perMessageDeflate: false })
  } catch {
    return failed()
  }
  upstream.binaryType = "arraybuffer"
  return new Promise<Response | undefined>((resolve) => {
    const abort = () => {
      cleanup()
      resolve(failed())
      upstream.terminate()
    }
    const timer = setTimeout(abort, 10_000)
    request.signal.addEventListener("abort", abort, { once: true })
    const cleanup = () => {
      clearTimeout(timer)
      request.signal.removeEventListener("abort", abort)
    }
    upstream.onerror = (event) => {
      // Bun reports a rejected handshake only in ErrorEvent.message. It also
      // contains the URL, so only carry the status across.
      const status = event.message.match(/Expected 101 status code: ([45]\d\d)$/)
      cleanup()
      resolve(failed(status ? Number(status[1]) : 502))
    }
    upstream.onclose = () => {
      cleanup()
      resolve(failed())
    }
    upstream.onopen = () => {
      cleanup()
      const response = upstream.protocol ? { "sec-websocket-protocol": upstream.protocol } : {}
      if (!server.upgrade(request, { data: { upstream, mask }, headers: response })) {
        upstream.terminate()
        resolve(failed(400))
        return
      }
      resolve(undefined)
    }
  })
}
