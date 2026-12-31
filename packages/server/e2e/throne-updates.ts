import assert from "node:assert/strict"
import type { UpdateState } from "@throne/protocol"
import { type System, throne } from "./system.ts"

/** Bring the journey's server back with a local release feed. Only the server knows its URL. */
export async function restartWithReleases(s: System) {
  const status = (body?: object) => s.api<UpdateState>("throne-updates", body)
  const check = () => throne(s, ["throne", "update", "--check"])
  let latest = ""
  let unavailable = false
  let requests = 0
  const github = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      if (new URL(request.url).pathname !== "/releases" || request.method !== "GET")
        return new Response(null, { status: 404 })
      requests++
      if (unavailable) return new Response(null, { status: 503 })
      return Response.json([
        { tag_name: "v999999.0.0", draft: true },
        { tag_name: "v999998.0.0", prerelease: true },
        { tag_name: "v0.1.0", body: "Older release" },
        { tag_name: `v${latest}`, body: `## Release ${latest}` },
      ])
    },
  })
  try {
    s.env.NODE_ENV = "test"
    s.env.THRONE_TEST_RELEASE_API = new URL("/releases", github.url).href
    try {
      await s.restart()
    } finally {
      delete s.env.NODE_ENV
      delete s.env.THRONE_TEST_RELEASE_API
    }
    const { current, mode } = await status()
    assert.equal(mode, "source")
    latest = current
    assert.equal((await status()).checks, true)
    await status({ action: "save", checks: false })
    assert.equal((await status()).checks, false)
    const before = requests
    await assert.rejects(status({ action: "check" }), /400/)
    await assert.rejects(status({ action: "update", version: "1.2.3" }), /400/)
    assert.equal((await check()).code, 1)
    assert.equal(requests, before)
    await status({ action: "save", checks: true })
    const same = await check()
    assert.equal(same.code, 0, same.err)
    assert.match(same.out, /up to date/)
    assert.ok(requests > 0)
    assert.equal((await status()).latest, null)

    const [major, minor, patch] = current.split(".")
    latest = `${major}.${minor}.${Number(patch) + 1}`
    const found = await check()
    assert.equal(found.code, 0, found.err)
    assert.ok(found.out.includes(`Available version ${latest}`), found.out)
    assert.equal((await status()).notes, `Release ${latest}`)
    const dismissed = latest
    await status({ action: "dismiss", version: dismissed })
    assert.equal((await status()).dismissed, dismissed)

    latest = `${major}.${minor}.${Number(patch) + 2}`
    const next = await status({ action: "check" })
    assert.equal(next.latest, latest)
    assert.notEqual(next.dismissed, latest)
    await assert.rejects(status({ action: "dismiss", version: dismissed }), /400/)
    unavailable = true
    const failed = await check()
    assert.equal(failed.code, 1)
    const cached = await status()
    assert.ok(cached.checkingError && failed.err.includes(cached.checkingError), failed.err)
    assert.equal(cached.latest, latest)

    unavailable = false
    const refused = await throne(s, ["throne", "update"])
    assert.equal(refused.code, 1)
    assert.match(refused.err, /installer/i)
    await assert.rejects(status({ action: "save", enabled: true }), /400/)
    const after = await status()
    assert.equal(after.checkingError, null)
    assert.equal(after.current, current)
    assert.equal(after.busy, false)
    assert.equal(after.enabled, false)
  } finally {
    github.stop(true)
  }
}
