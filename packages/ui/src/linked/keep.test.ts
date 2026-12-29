import { goesTo } from "./gate.ts"
import { expect, it } from "@effect/vitest"
import { vi } from "vitest"
import { newOwnKey, place, usable } from "./keep.ts"
import { browserName } from "./web.ts"

it("takes no machine that claims a kept one's place, and marks one that borrows its name", () => {
  const key = (fill: number) => new Uint8Array(32).fill(fill)
  const home = { id: "m_AAAAAAAAAAAAAAAA", name: "home", key: key(1) }
  expect(place([home], { id: home.id, name: "bank", key: key(1) })).toBe("home")
  expect(() => place([home], { id: home.id, name: "home", key: key(2) })).toThrow(
    "This is not home",
  )
  const other = { id: "m_BBBBBBBBBBBBBBBB", key: key(2) }
  expect(place([home], { ...other, name: "cabin" })).toBe("cabin")
  expect(place([home], { ...other, name: "HOME" })).toBe("HOME (another, 2)")
  expect(place([], { ...other, name: "<b>\u202e</b>" })).toBe("bb")
  expect(place([], { ...other, name: "\u202e" })).toBe("a machine with no name")
  for (const id of ["", "m_short", "x_AAAAAAAAAAAAAAAA", "m_AAAAAAAA&room=AAA"])
    expect(() => place([], { id, name: "x", key: key(1) })).toThrow("not-a-machine")
})

it("says where an assistant's sign-in goes back to", () => {
  expect(["claude.ai", "this computer", "cursor:", "localhost:7777"].map(goesTo)).toEqual([
    "claude.ai",
    "this computer",
    "the app here that opens cursor: links",
    "localhost:7777",
  ])
})

it("calls itself by its browser and system", () => {
  const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15"
  expect(browserName(`${mac} (KHTML, like Gecko) Version/18.0 Safari/605.1.15`)).toBe(
    "Safari on Mac",
  )
  expect(browserName(`${mac} (KHTML, like Gecko) Chrome/140 Safari/537.36 Edg/140`)).toBe(
    "Edge on Mac",
  )
  expect(
    browserName("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) CriOS/140 Safari/604.1"),
  ).toBe("Chrome on iPhone")
  expect(browserName("curl")).toBe("A browser")
})

it("keeps a key that works, as it is or locked where a browser can't keep such a key", async () => {
  const other = await usable(await newOwnKey())
  // Safari's: it makes the key and uses it, and what it would store is nothing
  for (const cloned of [
    () => null,
    () => {
      throw new TypeError("Unable to deserialize data.")
    },
  ]) {
    vi.stubGlobal("structuredClone", cloned)
    const own = await newOwnKey()
    vi.unstubAllGlobals()
    if (!("locked" in own)) throw new Error("not locked")
    expect(own.lock.extractable).toBe(false)
    const held = await usable(own)
    expect(held.public).toEqual(own.publicKey)
    expect(await held.agree(other.public)).toEqual(await other.agree(held.public))
  }
  expect("privateKey" in (await newOwnKey())).toBe(true)
})
