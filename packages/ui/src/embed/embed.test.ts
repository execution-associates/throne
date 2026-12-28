import { describe, expect, it } from "vitest"
import { Bridge } from "./bridge.ts"
import { pageAt } from "./drive.ts"
import { find, type Named } from "./find.ts"
import type { ToolAnswer } from "./host.ts"
import { outside } from "./links.ts"
import { outline } from "./outline.ts"
import { bridgedEventSource, bridgedFetch, bridgedWebSocket, readEvents } from "./shims.ts"

const told = (value: unknown): ToolAnswer => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
})

describe("throne's page inside Claude", () => {
  it("opens a stream over the bridge only at its own address, as it asks and dials", () => {
    const opened: string[] = []
    const bridge = {
      open: (path: string) => {
        opened.push(path)
        return { send: () => undefined, close: () => undefined }
      },
    }
    const native: string[] = []
    class Native {
      constructor(address: string | URL) {
        native.push(String(address))
      }
    }
    const Source = bridgedEventSource(bridge, Native as unknown as typeof EventSource)
    new Source("/api/fleet?a=1")
    new Source(`${location.origin}/api/log`)
    new Source("https://elsewhere.example/api/fleet")
    expect(opened).toEqual(["/api/fleet?a=1", "/api/log"])
    expect(native).toEqual(["https://elsewhere.example/api/fleet"])
    expect(Source.CLOSED).toBe(2)
    const Alone = bridgedEventSource(bridge, undefined)
    expect(() => new Alone("https://elsewhere.example/api/fleet")).toThrow()
    expect(opened).toHaveLength(2)
  })

  it("reads events split anywhere, their names and ids, and keeps an unfinished one", () => {
    const { events, rest } = readEvents("id: 4\nevent: ask\ndata: a\ndata: b\n\n: ping\n\ndata: c")
    expect(events).toEqual([{ type: "ask", id: "4", data: "a\nb" }])
    expect(readEvents(`${rest}\r\n\r\n`).events).toEqual([{ type: "message", id: "", data: "c" }])
  })

  it("gives links that leave the panel throne's own address", () => {
    const here = "https://x.claudemcpcontent.com/mcp_apps?a=1#/now"
    const origin = "https://throne.example.test"
    expect(outside("#/agent/t7", origin, here)).toBe(`${origin}/agent/t7`)
    expect(outside("/api/file/raw?path=%2Fa%20b.txt&host=mac&download=1", origin, here)).toBe(
      `${origin}/file?path=%2Fa+b.txt&host=mac`,
    )
    expect(outside("/api/pages/bot%3Aclem/ab1", origin, here)).toBe(
      `${origin}/library/page/bot%3Aclem/ab1`,
    )
    expect(outside("https://example.com/x", origin, here)).toBe("https://example.com/x")
    expect(outside("javascript:alert(1)", origin, here)).toBe("")
  })

  it("goes only to pages of throne's own", () => {
    expect(pageAt("/agent/laptop~t7")?._tag).toBe("Agent")
    expect(pageAt("/jobs/nightly/runs")?._tag).toBe("JobAt")
    for (const path of ["/nowhere", "//evil.test/now", "https://evil.test/", "jobs", "", 7])
      expect(pageAt(path)).toBeUndefined()
  })

  it("finds what a few spoken words mean, and does not guess between two", () => {
    const names: Named[] = [
      { kind: "page", name: "Jobs", path: "/jobs" },
      { kind: "job", name: "intake-feed", path: "/jobs/intake-feed" },
      { kind: "job", name: "intake-people", path: "/jobs/intake-people" },
      { kind: "bot", name: "clem", path: "/bot/clem" },
      { kind: "job", name: "clem-digest", path: "/jobs/clem-digest" },
      { kind: "task", name: "Fix the intake feed job", path: "/plan/task/1" },
      { kind: "archived", name: "Voice notes", path: "/parked/1" },
      { kind: "agent", name: "Voice notes", path: "/agent/t9" },
      { kind: "link", name: "Code", path: "/jobs/intake-feed/code", here: true },
    ]
    const one = (asked: string) => {
      const found = find(asked, names)
      return "one" in found ? found.one.path : Object.keys(found)[0]
    }
    expect(one("the intake feed job")).toBe("/jobs/intake-feed")
    expect(one("in take feed")).toBe("/jobs/intake-feed")
    expect(one("intake fead")).toBe("/jobs/intake-feed")
    expect(one("open the jobs page")).toBe("/jobs")
    expect(one("code tab")).toBe("/jobs/intake-feed/code")
    expect(one("clem")).toBe("/bot/clem")
    expect(one("voice notes")).toBe("/agent/t9")
    expect(one("intake")).toBe("many")
    expect(one("intake feed bot")).toBe("nearest")
    expect(one("payroll export")).toBe("nearest")
  })

  it("outlines names and never what a field holds or plain text shows", () => {
    document.body.innerHTML = `<main><h1>Setup</h1><a href="#/jobs/x">Nightly</a>
      <label for="v">Value</label><input id="v" type="text" value="hunter2">
      <textarea aria-label="Note">hunter3</textarea><span>hunter4</span></main>`
    const read = outline().map(({ role, name, path }) => [role, name, path])
    expect(read).toEqual([
      ["heading", "Setup", undefined],
      ["link", "Nightly", "/jobs/x"],
      ["field", "Value", undefined],
      ["field", "Note", undefined],
    ])
    document.body.innerHTML = ""
  })

  it("asks once for what changes something, and again for what only reads", async () => {
    const calls: string[] = []
    const bridge = new Bridge(
      "t",
      () => {},
      async (args) => {
        calls.push(String(args.method ?? args.op))
        if (calls.length % 2 === 1) throw new Error("lost")
        return told({
          status: 200,
          headers: [["content-type", "application/json"]],
          size: 2,
          text: "{}",
        })
      },
    )
    const ask = bridgedFetch(bridge, fetch)
    expect((await ask("/api/fleet")).status).toBe(200)
    expect(calls).toEqual(["GET", "GET"])
    await expect(ask("/api/agents", { method: "DELETE" })).rejects.toThrow("lost")
    expect(calls).toHaveLength(3)
  })

  it("closes every socket when throne has let the page go, so each is opened anew", async () => {
    let polls = 0
    const bridge = new Bridge(
      "t",
      () => {},
      async (args) => {
        if (args.op !== "poll") return told({})
        polls++
        if (polls === 1) return told({ events: [{ seq: 1, id: opened, type: "open" }] })
        if (polls === 2) return told({ gone: true })
        return new Promise(() => {})
      },
    )
    let opened = ""
    const open = bridge.open.bind(bridge)
    bridge.open = (path, hear) => {
      const real = crypto.randomUUID
      crypto.randomUUID = () => (opened = real.call(crypto))
      try {
        return open(path, hear)
      } finally {
        crypto.randomUUID = real
      }
    }
    const Socket = bridgedWebSocket(bridge, WebSocket)
    const socket = new Socket(`ws://${location.host}/ws/term?t=t1`)
    const seen: string[] = []
    // Heard by listener: happy-dom calls an `on…` property itself, as no browser does.
    socket.addEventListener("open", () => seen.push("open"))
    await new Promise<void>((resolve) => {
      socket.addEventListener("close", ({ code }) => {
        seen.push(`close ${code}`)
        resolve()
      })
    })
    expect(seen).toEqual(["open", "close 1006"])
  })

  it("keeps a listener's mistake to itself: the others still hear", async () => {
    const reported: unknown[] = []
    const real = globalThis.reportError
    globalThis.reportError = (error) => void reported.push(error)
    try {
      const bridge = new Bridge(
        "t",
        () => {},
        async (args) => (args.op === "poll" ? told({ gone: true }) : told({})),
      )
      const heard = await new Promise<string>((resolve) => {
        bridge.open("/ws/mods?t=t1", () => {
          throw new Error("mine")
        })
        bridge.open("/ws/term?t=t1", (event) => resolve(event.type))
      })
      expect(heard).toBe("close")
      expect(reported).toHaveLength(1)
    } finally {
      globalThis.reportError = real
    }
  })
})
