// A real server, gateway and worker on the journey's database and herdr-core.
// The test owns their PIDs and supervises them instead of installing system units.
import { rawBytes } from "../test/release-certificate.ts"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { cpSync, existsSync, mkdirSync, unlinkSync, symlinkSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { packTar } from "modern-tar"
import pkg from "../../../package.json" with { type: "json" }
import type { UpdateState } from "@throne/protocol"
import { connectDb } from "@throne/chat-server/pg"
import { readUpdates } from "../src/throne-updates.ts"
import { ownPort, type System } from "./system.ts"

const source = resolve(import.meta.dir, "../../..")
const host = "a".repeat(40)
const digest = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex")

// Each fixture has its own release metadata. Its executable starts the same
// CLI and server sources as the installed binary. Only Sigstore is external.
function build(home: string, version: string, gateway: string) {
  const root = join(home, version)
  mkdirSync(join(root, "packages/server"), { recursive: true })
  for (const path of [
    "deploy",
    "infra",
    "mod",
    "node_modules",
    "packages/share",
    "packages/server/package.json",
    "packages/server/node_modules",
  ])
    symlinkSync(join(source, path), join(root, path))
  cpSync(join(source, "packages/server/src"), join(root, "packages/server/src"), {
    recursive: true,
  })
  writeFileSync(join(root, "package.json"), JSON.stringify({ ...pkg, version }))
  const child = join(root, "packages/server/launch.ts")
  writeFileSync(
    child,
    `
 import {mock} from 'bun:test'
 import {readFileSync,writeFileSync,existsSync} from 'node:fs'
 import {updateHost} from './src/update-host.ts'
 const home=process.env.HOME
 const dir=home+'/.local/share/throne'
 globalThis.THRONE_RELEASE_INFO='${host}.${"b".repeat(40)}.${gateway.repeat(64)}'
 mock.module('sigstore',()=>({createVerifier:async()=>({}),verify:async b=>{if(!b.fixture)throw Error('unsigned')}}))
 const {flush}=updateHost
 Object.assign(updateHost,{
   flush:()=>{flush();if(existsSync(home+"/cut-power"))process.kill(process.pid,"SIGKILL")},
   folder:dir,hasUnit:()=>true,tickMs:1000,healthMs:version=>version==="1.2.0"&&existsSync(home+"/hung")?2500:30000,graceMs:()=>1500,
   pid:name=>Number(readFileSync(home+'/'+name,'utf8')),
   start:async()=>{writeFileSync(home+'/start-worker','start')},
 })
 await import('./src/cli.ts')
 `,
  )
  return `#!/bin/sh\nexec "${process.execPath}" "${child}" "$@"\n`
}

export async function updateService(s: System) {
  await s.page.goto("about:blank")
  await s.stop()
  const dir = join(s.home, ".local/share/throne")
  const exe = join(dir, "throne")
  const recovery = join(dir, "../.throne-recovery")
  const trigger = join(s.home, "start-worker")
  mkdirSync(dir, { recursive: true })
  writeFileSync(exe, build(s.home, "1.0.0", "c"), { mode: 0o755 })
  const assets = new Map<string, BodyInit>()
  const api = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname
      const asset = assets.get(path)
      return asset ? new Response(asset) : new Response(null, { status: 404 })
    },
  })
  async function publish(version: string, gateway: string) {
    const root = `throne-${version}-${process.platform}-${process.arch}`
    const binary = build(s.home, version, gateway)
    const archive = Bun.gzipSync(
      await packTar([
        { header: { name: `${root}/throne`, size: Buffer.byteLength(binary) }, body: binary },
        { header: { name: `${root}/mod/.claude-plugin/plugin.json`, size: 2 }, body: "{}" },
        ...["throne-ask", "throne-ask-wait"].map((name) => ({
          header: {
            name: `${root}/${name}`,
            type: "symlink" as const,
            linkname: "throne",
            size: 0,
          },
        })),
      ]),
    )
    const sums = `${digest(archive)}  ${root}.tar.gz\n`
    const statement = {
      _type: "https://in-toto.io/Statement/v1",
      predicateType: "https://slsa.dev/provenance/v1",
      subject: [{ name: "checksums.txt", digest: { sha256: digest(sums) } }],
    }
    assets.set(`/v${version}/${root}.tar.gz`, archive)
    assets.set(`/v${version}/checksums.txt`, sums)
    assets.set(
      `/v${version}/checksums.txt.sigstore.json`,
      JSON.stringify({
        fixture: true,
        verificationMaterial: { certificate: { rawBytes } },
        dsseEnvelope: {
          payloadType: "application/vnd.in-toto+json",
          payload: Buffer.from(JSON.stringify(statement)).toString("base64"),
        },
      }),
    )
    assets.set(
      "/releases",
      JSON.stringify([{ tag_name: `v${version}`, assets: [{ name: `throne-host-${host}` }] }]),
    )
  }
  const env = {
    ...s.env,
    THRONE_DATABASE_URL: s.database,
    THRONE_INSTALL_KIND: "service",
    THRONE_LLM_PORT: String(ownPort()),
    NODE_ENV: "test",
    THRONE_TEST_RELEASES: api.url.origin,
    THRONE_TEST_RELEASE_API: api.url.origin + "/releases",
  }
  const db = await connectDb(s.database)
  const blocked = async () => (await readUpdates(db)).failedVersions ?? []
  const children = new Set<Bun.Subprocess>()
  let closing = false
  let server: Bun.Subprocess | undefined
  let stuck: Bun.Subprocess | undefined

  let gatewayStarts = 0
  let hang = false
  function spawn(path: string, args: string[]) {
    const p = Bun.spawn([path, ...args], { env, cwd: s.home, stdout: "ignore", stderr: "inherit" })
    children.add(p)
    void p.exited.then(() => children.delete(p))
    return p
  }
  function supervise(llm: boolean) {
    if (closing) return
    const child = spawn(exe, llm ? ["llm"] : [])
    writeFileSync(join(s.home, llm ? "throne-llm.service" : "throne.service"), String(child.pid))
    if (!llm) server = child
    if (llm) gatewayStarts++
    else if (hang) {
      hang = false
      child.kill("SIGSTOP")
      stuck = child
    }
    void child.exited.then(() => supervise(llm))
  }
  const status = () => s.api<UpdateState>("throne-updates")
  const wait = async (version: string) =>
    s.until(
      async () => {
        const state = await status().catch(() => undefined)
        return state?.current === version && !state.busy && state
      },
      `running ${version}`,
      30000,
    )
  const work = async () => {
    await s.until(async () => existsSync(trigger), "worker requested")
    unlinkSync(trigger)
    const worker = spawn(existsSync(recovery) ? recovery : exe, ["update-worker"])
    return worker
  }
  try {
    await publish("1.1.0", "c")
    supervise(true)
    supervise(false)
    await wait("1.0.0")
    await s.api("throne-updates", { action: "check" })
    // Cut power after saving the recovery record, before exchanging directories.
    const cut = join(s.home, "cut-power")
    writeFileSync(cut, "")
    await s.api("throne-updates", { action: "update", version: "1.1.0" })
    const before = await work()
    await before.exited
    assert.equal(before.signalCode, "SIGKILL")
    unlinkSync(cut)
    assert.equal(await spawn(recovery, ["update-worker"]).exited, 0)
    assert.equal((await wait("1.0.0")).failed, true)
    assert.deepEqual(await blocked(), [])
    // This same release remains eligible for the scheduled retry.
    const time = new Date(Date.now() - 60000).toISOString().slice(11, 16)
    const scheduled = await s.api<UpdateState>("throne-updates", {
      action: "save",
      enabled: true,
      time,
      zone: "UTC",
    })
    assert.equal(scheduled.enabled, true, scheduled.verificationError ?? "schedule rejected")
    assert.equal(await (await work()).exited, 0)
    assert.equal((await wait("1.1.0")).failed, false)
    assert.equal(gatewayStarts, 1)
    await publish("1.2.0", "d")
    await s.api("throne-updates", { action: "check" })
    hang = true
    writeFileSync(join(s.home, "hung"), "")
    await s.api("throne-updates", { action: "update", version: "1.2.0" })
    const interrupted = await work()
    const bad = await s.until(async () => stuck, "the new server to start")
    await s.until(async () => gatewayStarts === 2, "the changed gateway to start")
    interrupted.kill("SIGKILL")
    await interrupted.exited
    assert.ok(existsSync(recovery))
    // Cut the recovery worker after switching back but before signalling the hung server.
    writeFileSync(cut, "")
    const rollingBack = spawn(recovery, ["update-worker"])
    await rollingBack.exited
    assert.equal(rollingBack.signalCode, "SIGKILL")
    assert.deepEqual(await blocked(), ["1.2.0"])
    assert.ok((await readUpdates(db)).pending?.rollback)
    assert.equal(Bun.spawnSync([exe, "--version"], { env }).stdout.toString().trim(), "1.1.0")
    assert.equal(bad.exitCode, null)
    unlinkSync(cut)
    assert.equal(await spawn(recovery, ["update-worker"]).exited, 0)
    assert.equal(bad.signalCode, "SIGKILL")
    const restored = await wait("1.1.0")
    assert.match(restored.result ?? "", /Restored 1.1.0/)
    assert.equal(gatewayStarts, 3)
    assert.deepEqual(await blocked(), ["1.2.0"])
    unlinkSync(join(s.home, "hung"))
    assert.ok(!existsSync(recovery))
    await s.api("throne-updates", { action: "update", version: "1.2.0" })
    assert.equal(await (await work()).exited, 0)
    assert.equal((await wait("1.2.0")).failed, false)
    assert.equal(gatewayStarts, 4)
    assert.deepEqual(await blocked(), [])
    // A program install keeps running its original version across two swaps.
    env.THRONE_INSTALL_KIND = "program"
    const previous = server!
    previous.kill("SIGTERM")
    await previous.exited
    assert.equal((await wait("1.2.0")).mode, "program")
    for (const version of ["1.3.0", "1.4.0"]) {
      await publish(version, "d")
      await s.api("throne-updates", { action: "check" })
      await s.api("throne-updates", { action: "update", version })
      assert.equal(await (await work()).exited, 0)
      assert.equal((await wait("1.2.0")).failed, false)
      assert.equal(Bun.spawnSync([exe, "--version"], { env }).stdout.toString().trim(), version)
    }
  } finally {
    closing = true
    api.stop(true)
    for (const p of children) p.kill("SIGKILL")
    await Promise.all([...children].map((p) => p.exited))
    await db.close()
  }
}
