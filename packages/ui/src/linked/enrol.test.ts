import { afterEach, beforeEach, expect, test, vi } from "vitest"
import {
  codeParts,
  fromBase64url,
  fromJson,
  newKeyPair,
  pairingPattern,
  pairingPrologue,
  type PairingSaid,
  Responder,
  type Secure,
  sessionPattern,
  sessionPrologue,
  toBase64url,
  toJson,
} from "@throne/link"
import { setupMachine } from "./gate.ts"
import { keepMachine, type KeptMachine, orderOf, type PendingOrder, usable } from "./keep.ts"
import { setupOrder } from "./web.ts"

const order = "50e91a24-6811-42ba-a672-3a4e08e90369"
const prepare = new URLSearchParams({ prepare: order })
const enrol = new URLSearchParams({ enrol: order })
const machine = "m_AAAAAAAAAAAAAAAA"
const keys = newKeyPair()

// web.ts captures both browser transports at load time. The peer below tries to skip proof.
const site = vi.hoisted(() => {
  const fetch = vi.fn<(path: string, init?: RequestInit) => Promise<Response>>()
  window.fetch = fetch as unknown as typeof window.fetch
  const sockets = vi.fn<(url: URL, socket: WebSocket) => void>()
  // A link's timer may close its socket when the file is over and the page's own Event is gone.
  const Happened = Event
  class Socket extends EventTarget {
    constructor(url: URL) {
      super()
      queueMicrotask(() => {
        sockets(url, this as unknown as WebSocket)
        this.dispatchEvent(new Happened("open"))
      })
    }
    close() {
      this.dispatchEvent(new Happened("close"))
    }
  }
  window.WebSocket = Socket as unknown as typeof WebSocket
  return { fetch, sockets }
})

// happy-dom has no IndexedDB. Model the unique keys and structured cloning at its boundary.
const storage = () => {
  const orders = new Map<string, PendingOrder>()
  const machines = new Map<string, KeptMachine>()
  return {
    open() {
      const request = {
        onsuccess: () => {},
        result: {
          close: () => {},
          transaction(name: string) {
            const change = {
              error: null as DOMException | null,
              oncomplete: () => {},
              onerror: () => {},
              objectStore: () => ({
                get: (key: unknown) => ({
                  result:
                    name === "tokens"
                      ? { token: "token" }
                      : structuredClone(orders.get(JSON.stringify(key))),
                }),
                getAll: () => ({ result: structuredClone([...machines.values()]) }),
                put(value: KeptMachine) {
                  machines.set(value.id, structuredClone(value))
                  return { result: value.id }
                },
                delete(key: unknown) {
                  orders.delete(JSON.stringify(key))
                  return { result: undefined }
                },
                add(value: PendingOrder) {
                  const key = JSON.stringify([value.user, value.order])
                  if (orders.has(key)) change.error = new DOMException("taken", "ConstraintError")
                  else orders.set(key, structuredClone(value))
                  return { result: key }
                },
              }),
            }
            queueMicrotask(() => (change.error ? change.onerror() : change.oncomplete()))
            return change
          },
        },
      }
      queueMicrotask(() => request.onsuccess())
      return request
    },
  }
}

const destinations: string[] = []
beforeEach(() => {
  document.body.innerHTML = '<div id="gate"></div><div id="app"></div>'
  destinations.length = 0
  vi.spyOn(location, "replace").mockImplementation((url) => void destinations.push(String(url)))
  vi.stubGlobal("indexedDB", storage())
  site.fetch.mockReset().mockImplementation(async () => Response.json({ user: { id: "owner" } }))
  site.sockets.mockReset()
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test("two setup tabs return the same public key, secret and room in the fragment only", async () => {
  await Promise.all([setupOrder(prepare, vi.fn()), setupOrder(prepare, vi.fn())])
  await setupOrder(prepare, vi.fn())
  const pending = (await orderOf("owner", order))!
  if ("privateKey" in pending.own) expect(pending.own.privateKey.extractable).toBe(false)
  else expect(pending.own.lock.extractable).toBe(false)
  expect(fromBase64url(pending.secret)).toHaveLength(32)
  const fragment = new URLSearchParams({
    browserKey: toBase64url((await usable(pending.own)).public),
    secret: pending.secret,
    room: codeParts(pending.secret).room,
  })
  expect(destinations).toEqual(Array(3).fill(`/start/setup?order=${order}#${fragment}`))
  expect(JSON.stringify(site.fetch.mock.calls)).not.toContain(pending.secret)
  await setupOrder(new URLSearchParams({ prepare: crypto.randomUUID() }), vi.fn())
  expect(destinations[3]).not.toContain(pending.secret)
})

test("an invalid or ambiguous order never reaches the site", async () => {
  const both = `prepare=${order}&enrol=${order}`
  for (const query of [`enrol=${order.toUpperCase()}`, both, "prepare="])
    await expect(setupOrder(new URLSearchParams(query), vi.fn())).rejects.toThrow("invalid-order")
  expect(site.fetch).not.toHaveBeenCalled()
  expect(destinations).toEqual([])
})

test("the wrong account cannot resume setup and gets a way back", async () => {
  await setupOrder(prepare, vi.fn())
  site.fetch.mockResolvedValueOnce(Response.json({ user: { id: "another" } }))
  await setupMachine(enrol, setupOrder)
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("browser and account")
  expect(site.sockets).not.toHaveBeenCalled()
  expect(await orderOf("another", order)).toBeUndefined()
})

test("a peer with the order secret cannot skip the browser passkey step", async () => {
  await setupOrder(prepare, vi.fn())
  const pending = (await orderOf("owner", order))!
  const { room, key } = codeParts(pending.secret)
  const peer = new Responder(pairingPattern, {
    staticKeypair: keys,
    preSharedKeys: [key],
    prologue: pairingPrologue,
  })
  let secure: Secure | undefined
  const messages: PairingSaid[] = []
  site.sockets.mockImplementation((url, socket) => {
    expect(url.search).toBe(`?room=${room}`)
    const send = (data: Uint8Array) => socket.dispatchEvent(new MessageEvent("message", { data }))
    let offered = false
    socket.send = (data) => {
      const bytes = data as Uint8Array
      if (!offered) {
        offered = true
        send(peer.reply(bytes, toJson({ machine, name: "home", opening: "" })))
      } else if (!secure) {
        secure = peer.finish(bytes).secure
      } else {
        messages.push(fromJson<PairingSaid>(secure.open(bytes)))
        send(secure.seal(toJson({ t: "agreed", tokenHash: "skip" })))
      }
    }
  })
  await expect(setupOrder(enrol, vi.fn())).rejects.toThrow("differ")
  expect(secure?.remote).toEqual((await usable(pending.own)).public)
  expect(messages).toEqual([{ t: "same" }])
  expect(site.fetch.mock.calls.map(([path]) => path)).toEqual(["/api/me", "/api/me"])
  expect((await orderOf("owner", order))?.secret).toBe(pending.secret)
})

test("a lost final setup reply reopens the pinned machine without repeating enrolment", async () => {
  await setupOrder(prepare, vi.fn())
  const pending = (await orderOf("owner", order))!
  await keepMachine({
    order,
    user: "owner",
    id: machine,
    key: keys.public,
    name: "home",
    own: pending.own,
  })
  const peer = new Responder(sessionPattern, {
    staticKeypair: keys,
    prologue: sessionPrologue(machine),
  })
  let offered = false
  let secure: Secure | undefined
  site.sockets.mockImplementation((url, socket) => {
    expect(url.pathname).toBe("/api/link/app/connect")
    socket.send = (data) => {
      const bytes = data as Uint8Array
      if (offered) secure = peer.finish(bytes).secure
      else {
        offered = true
        const reply = peer.reply(bytes, new Uint8Array())
        socket.dispatchEvent(new MessageEvent("message", { data: reply }))
      }
    }
  })
  await expect(setupOrder(enrol, vi.fn())).resolves.toEqual({ id: machine, name: "home" })
  expect(secure?.remote).toEqual((await usable(pending.own)).public)
  expect(await orderOf("owner", order)).toBeUndefined()
})
