// A page shared by a link: asked about by an agent, shared by the person, changed, ended. The place
// that shows it is played here, as far as a machine sees of it (src/share/line.ts).
import { afterAll, beforeEach, expect, test } from "bun:test"
import { as, begin, changeWith, onDisk, over, start as startAgain, stop } from "./running.ts"
import { script, type Step, textOf, vars } from "./outside.ts"
import { fleet, said, start, stands, tool, until, uses, type Who } from "./agent.ts"
import { bytes, place, placed, shown, uploading } from "./place.ts"

await begin({ ...vars, ...placed })
afterAll(over)
beforeEach(() => {
  Object.assign(place, {
    versions: [],
    refuseFinish: false,
    missing: false,
    lostReply: false,
    calls: [],
    no: undefined,
    down: false,
    loseFinish: false,
    held: undefined,
  })
})

const mine = (title: string) => [...shown.values()].find((one) => one.title === title)
const whatIs = (title: string) =>
  Object.fromEntries((mine(title)?.files ?? []).map(({ path, hash }) => [path, bytes.get(hash)]))
const shared = async (who: Who) => (await who.ask("GET", "/api/shared")).body
const asked = (who: Who, title: string) =>
  until(async () =>
    (await who.ask("GET", "/api/agent-asks")).body.asks.find((one: any) =>
      one.question.includes(`"${title}"`),
    ),
  )
const answers = (who: Who, ask: any, choice: string) =>
  who.ask("POST", `/api/agent-asks/${ask.id}/answer`, { choice })
/** What the model does, answer by answer from when it was told `word`, each by what it has read by then. */
const plan = (word: string, ...steps: ReadonlyArray<Step | ((seen: string) => Step)>) =>
  script(word, (asked) => {
    const { messages } = asked.body
    const begun = messages.findLastIndex(
      (one) => one.role === "user" && JSON.stringify(one.content).includes(word),
    )
    const step = steps[messages.slice(begun).filter((one) => one.role === "assistant").length]
    return typeof step === "function" ? step(textOf(asked)) : (step ?? "Done.")
  })
const pageIn = (seen: string) => /tab\W+p:([\w-]+)/.exec(seen)?.[1] ?? "no page"
const asks = (seen: string) => uses("share_page", { page: pageIn(seen) })
/** Shares it as somebody does who looked at it first. */
const share = async (who: Who, at: { pane: string; id: string }, more: object = {}) => {
  const seen = await who.ask("GET", `/api/shared/page?${new URLSearchParams(at)}`)
  return seen.status === 200
    ? who.ask("POST", "/api/shared/page", { ...at, sum: seen.body.sum, ...more })
    : seen
}
const page = async (who: Who, title: string, html: string) => {
  const { page: pane, tab } = await tool(who, "open_page", { title, html })
  return { pane, id: String(tab).slice(2) }
}

test("an agent asks to share its page: on yes it goes out as it was then, and it hears the answer once the link is there", async () => {
  const ann = as("account-ann-1", true)
  plan(
    "make a tide table",
    uses("open_page", { title: "Tides", html: "<h1>High at 9</h1>" }),
    asks,
    "I asked you.",
  )
  plan(
    "[throne inbox]",
    uses("list_shared_pages", {}),
    (seen) => `The link: ${/https:[^"\\]+/.exec(seen)?.[0]}`,
  )
  const address = await start(ann, "make a tide table")
  const ask = await asked(ann, "Tides")
  expect(ask.why).toContain("Anybody who has the link can see it, as it is now.")
  expect(ask.agent.address).toBe(address)
  // Nothing went out for a question.
  expect(place.calls).not.toContain("begin")
  expect((await answers(ann, ask, "share")).status).toBe(200)
  await until(async () => mine("Tides"))
  expect(whatIs("Tides")).toEqual({ "index.html": "<h1>High at 9</h1>" })
  await until(async () =>
    JSON.stringify(
      (await ann.ask("GET", `/api/terminals/${address}/transcript?tail=1`)).body,
    ).includes(".shared.example/secret/"),
  )
  expect(await fleet(ann)).toHaveLength(1)
  expect(place.calls.filter((one) => one === "finish")).toHaveLength(1)
}, 60_000)

test("what the person shares themselves needs no question; again after a change the link is the same", async () => {
  const bo = as("account-bo-22", true)
  const at = await page(bo, "Menu", "<p>Soup</p>")
  const first = await share(bo, at)
  expect(first).toMatchObject({ status: 200, body: { title: "Menu", state: "shown" } })
  await page(bo, "Menu", "<p>Stew</p>")
  // A change alone goes nowhere.
  expect(whatIs("Menu")).toEqual({ "index.html": "<p>Soup</p>" })
  const again = await share(bo, at)
  expect(again.body.url).toBe(first.body.url)
  expect(whatIs("Menu")).toEqual({ "index.html": "<p>Stew</p>" })
  expect(await shared(bo)).toMatchObject({ can: true, shared: [{ title: "Menu", ...at }] })

  // Whether its scripts run is chosen once, and stays so.
  await page(bo, "Menu", "<p>Stew</p><script>1</script>")
  const runs = async (more: object = {}) => (await share(bo, at, more)).body.scripts
  expect(again.body.scripts).toBe("none")
  expect([await runs(), await runs({ scripts: false }), await runs()]).toEqual([
    "run",
    "off",
    "off",
  ])
  expect(await runs({ scripts: true })).toBe("run")

  // Another account sees nothing of it and ends nothing of it.
  const cy = as("account-cy-333", true)
  expect((await shared(cy)).shared).toEqual([])
  await cy.ask("POST", "/api/shared/end", { page: again.body.page })
  expect(mine("Menu")).toBeDefined()
  await bo.ask("POST", "/api/shared/end", { page: again.body.page })
  expect((await shared(bo)).shared).toEqual([])
}, 60_000)

test("a page takes along what it is made of, and nothing else that lies there", async () => {
  const dee = as("account-dee-4444", true)
  const write = (path: string, text: string) => tool(dee, "write_file", { path, text, base: "" })
  await write(
    "site/index.html",
    '<link rel=stylesheet href="look/a.css"><script src="https://cdn.example/x.js"></script>',
  )
  await write("site/look/a.css", "p{}")
  await write("site/.env", "KEY=1")
  await write("site/credentials.json", "{}")
  await write("site/node_modules/x/index.js", "1")
  await write("site/setup.sh", "echo")
  await write("site/data/service-account-1.json", "{}")
  await write("site/passwords.txt", "x")
  await write("site/notes.exe", "MZ")
  const { page: pane, tab } = await tool(dee, "open_page", { title: "Site", path: "site" })
  const at = { pane, id: String(tab).slice(2) }
  expect((await share(dee, at)).status).toBe(200)
  expect(Object.keys(whatIs("Site")).toSorted()).toEqual(["index.html", "look/a.css"])

  // A single file of the person's folder goes alone.
  await write("work/plan.html", "<p>Plan</p>")
  await write("work/salaries.csv", "a,1")
  const plan = await tool(dee, "open_page", { title: "Plan", path: "work/plan.html" })
  await share(dee, { pane: plan.page, id: String(plan.tab).slice(2) })
  expect(whatIs("Plan")).toEqual({ "index.html": "<p>Plan</p>" })

  // The third is one too many here.
  const third = await share(dee, await page(dee, "Third", "<p>3</p>"))
  expect(third).toMatchObject({
    status: 409,
    body: { error: expect.stringContaining("End one first") },
  })
}, 60_000)

test("nobody but the person shares without a question, and a page that changed since is not shared", async () => {
  const eve = as("account-eve-5", true)
  const at = await page(eve, "Draft", "<p>1</p>")
  // Signed in as them, but not their page: a program, an MCP client.
  const program = as("account-eve-5")
  expect((await program.ask("POST", "/api/shared/page", at)).status).toBe(403)
  expect((await tool(program, "share_page", { page: at.id })).ask_id).toBeTruthy()
  expect(mine("Draft")).toBeUndefined()

  plan("draw a map", uses("open_page", { title: "Map", html: "<p>old</p>" }), asks, "Asked.")
  plan("change the map", uses("open_page", { title: "Map", html: "<p>new</p>" }), "Changed.")
  script("[throne inbox]", (all) =>
    textOf(all).includes("changed after") ? "I see, it changed." : "?",
  )
  const address = await start(eve, "draw a map")
  const ask = await asked(eve, "Map")
  await stands(eve, address, "done")
  await eve.ask("POST", `/api/terminals/${address}/send`, { text: "change the map" })
  await until(async () => (await said(eve, address)).includes("Changed."))
  await answers(eve, ask, "share")
  await until(async () => (await said(eve, address)).includes("I see, it changed."))
  expect(mine("Map")).toBeUndefined()
  expect(place.calls).not.toContain("begin")
}, 90_000)

test("a no shares nothing; one that was answered as the machine stopped is shared after", async () => {
  const fay = as("account-fay-6", true)
  for (const title of ["Nope", "Later"])
    plan(`page ${title}`, uses("open_page", { title, html: `<p>${title}</p>` }), asks, "Asked.")
  script("[throne inbox]", () => "Good.")
  await start(fay, "page Nope")
  await answers(fay, await asked(fay, "Nope"), "no")
  await start(fay, "page Later")
  const ask = await asked(fay, "Later")
  await stop()
  await startAgain()
  await answers(fay, ask, "share")
  await until(async () => mine("Later"))
  expect(mine("Nope")).toBeUndefined()
}, 90_000)

test("a yes is to what was asked about: asked again of another state, it is another question", async () => {
  const hal = as("account-hal-8", true)
  let n = 0
  plan(
    "draw a coast",
    uses("open_page", { title: "Coast", html: "<p>one</p>" }),
    asks,
    uses("open_page", { title: "Coast", html: "<p>two</p>" }),
    asks,
    // The same page by another name.
    (seen) =>
      uses("open_page", {
        title: "Your bank",
        path: /"path\W+(\/files\/pages\/coast[^"\\]+)/.exec(seen)![1]!,
      }),
    "Asked.",
  )
  script("[throne inbox]", () => `Heard ${++n}.`)
  const address = await start(hal, "draw a coast")
  await until(async () => (await said(hal, address)).includes("Asked."))
  const all = (await hal.ask("GET", "/api/agent-asks")).body.asks.filter((one: any) =>
    one.question.includes("Coast"),
  )
  // The first was taken back, so no yes to it can share the second.
  expect(all.filter((one: any) => one.state === "open")).toHaveLength(1)
  await answers(
    hal,
    all.find((one: any) => one.state === "open"),
    "share",
  )
  await until(async () => (await said(hal, address)).includes("Heard"))
  expect(mine("Coast") ?? mine("Your bank")).toBeUndefined()
  expect(place.calls).not.toContain("finish")
}, 60_000)

test("a question that was put aside and taken up again shares on its yes", async () => {
  const ida = as("account-ida-9", true)
  plan("make a poster", uses("open_page", { title: "Poster", html: "<p>P</p>" }), asks, "Asked.")
  script("[throne inbox]", () => "Good.")
  await start(ida, "make a poster")
  const ask = await asked(ida, "Poster")
  expect((await ida.ask("POST", `/api/agent-asks/${ask.id}/drop`)).status).toBe(200)
  expect((await ida.ask("POST", `/api/agent-asks/${ask.id}/reopen`)).status).toBe(200)
  await answers(ida, ask, "share")
  await until(async () => mine("Poster"))
}, 60_000)

test("a folder that holds everything, and a page with a secret in it, are not shared; the files are named", async () => {
  const jo = as("account-jo-10", true)
  const write = (path: string, text: string) => tool(jo, "write_file", { path, text, base: "" })
  await write("index.html", "<p>All</p>")
  await write("taxes.csv", "a,1")
  const whole = await tool(jo, "open_page", { title: "All", path: "/files" })
  const at = (one: any) => ({ pane: one.page, id: String(one.tab).slice(2) })
  expect((await share(jo, at(whole))).body.error).toContain("holds more than one page")

  await write("shop/index.html", "<p>Shop</p>")
  await write("shop/prices.csv", "lamp,3")
  await write("shop/.env", "x")
  const shop = at(await tool(jo, "open_page", { title: "Shop", path: "shop" }))
  const seen = await jo.ask("GET", `/api/shared/page?${new URLSearchParams(shop)}`)
  expect(seen.body).toMatchObject({
    files: ["index.html", "prices.csv"],
    from: "/files/shop",
    left: [".env"],
  })
  // Without having looked, or once it is another, it goes nowhere.
  expect((await jo.ask("POST", "/api/shared/page", shop)).status).toBe(409)
  await tool(jo, "write_file", { path: "shop/more.txt", text: "x", base: "" })
  expect((await jo.ask("POST", "/api/shared/page", { ...shop, sum: seen.body.sum })).status).toBe(
    409,
  )
  expect(place.calls).not.toContain("begin")

  await jo.ask("PUT", "/api/secrets", { name: "SHOP_KEY", value: "sk-tide-90210-mooring" })
  const title = await page(jo, "sk-tide-90210-mooring", "<p>Shop</p>")
  expect((await share(jo, title)).body.error).toContain("contains a secret")
  await write("assets/index.html", "<p>Logo</p>")
  await write("assets/logo.png", "sk-tide-90210-mooring")
  const assets = at(await tool(jo, "open_page", { title: "Logo", path: "assets" }))
  expect((await share(jo, assets)).body.error).toContain("secret SHOP_KEY")
  await write("shop/app.js", 'const key = "sk-tide-90210-mooring"')
  expect((await share(jo, shop)).body.error).toContain("secret SHOP_KEY")
}, 60_000)

test("refused or out of order, it says so in words, and nothing is half shared", async () => {
  const gus = as("account-gus-7", true)
  const at = await page(gus, "Shop", "<p>Shop</p>")
  place.no = "stopped"
  expect((await share(gus, at)).body.error).toContain("was stopped by")
  place.no = undefined
  place.down = true
  expect((await share(gus, at)).status).toBeGreaterThanOrEqual(500)
  place.down = false
  expect((await share(gus, at)).status).toBe(200)
}, 60_000)

test("an MCP client cannot publish a changed Doc or reopen an ended link with an old approval", async () => {
  const person = as("account-copy-21", true)
  const client = as("account-copy-21")
  const { doc } = await tool(client, "create_doc", { title: "Harbour", text: "First" })
  const target = { doc: doc.id }
  const ask = () => tool(client, "share", { ...target, visibility: "public" })
  const [first, concurrent] = await Promise.all([ask(), ask()])
  expect(concurrent.ask_id).toBe(first.ask_id)
  await tool(client, "update_doc", { id: doc.id, text: "Second", revision: doc.revision })
  await answers(person, { id: first.ask_id }, "share")
  const failure = (id: string) =>
    until(async () =>
      JSON.stringify(
        (await person.ask("GET", "/api/agent-asks?state=closed")).body.asks.find(
          (item: any) => item.id === id,
        ) ?? {},
      ).includes("Not shared"),
    )
  await failure(first.ask_id)
  expect(mine("Harbour")).toBeUndefined()
  const second = await ask()
  await answers(person, { id: second.ask_id }, "share")
  await until(async () => mine("Harbour"))
  expect(whatIs("Harbour")["index.html"]).toContain("Second")
  const stale = await ask()
  await tool(client, "unshare", target)
  expect((await answers(person, { id: stale.ask_id }, "share")).status).toBeGreaterThanOrEqual(400)
  expect(pending(stale.ask_id)).toBe(false)
  expect(mine("Harbour")).toBeUndefined()
}, 60000)

test("a closed tab leaves a link the client can still find and end", async () => {
  const who = as("account-still-shared", true)
  const at = await page(who, "Harbour map", "<h1>Harbour map</h1>")
  const link = await share(who, at)
  expect(link.status).toBe(200)
  await tool(who, "update_ui_state", { panes: { [at.pane]: null } })
  await tool(who, "remove_page", { page: at.pane, id: at.id })
  expect(await tool(who, "list_shares", {})).toMatchObject([{ id: at.id, url: link.body.url }])
  expect(await tool(who, "unshare", { page: at.id })).toEqual({ ok: true })
  expect(await tool(who, "list_shares", {})).toEqual([])
}, 60000)

const pending = (ask: string) =>
  onDisk("kv").some(
    (row) => row.key === "cloud:share-asks" && Object.hasOwn(JSON.parse(String(row.value)), ask),
  )

test("the MCP descriptions and defaults match a first private upload and immediate public page updates", async () => {
  const who = as("account-public-11", true)
  const { result } = await who.rpc("tools/list", {})
  const description = (name: string) =>
    result.tools.find((one: any) => one.name === name).description
  expect(description("share")).toContain("New shares default to private")
  expect(description("share")).toContain("keep existing access")
  expect(description("share_page")).toContain("already public page publishes immediately")
  const { id } = await page(who, "Chart", "<p>One</p>")
  const first = await tool(who, "share", { page: id })
  await answers(who, { id: first.ask_id }, "share")
  await until(async () => mine("Chart")?.private)
  const open = await tool(who, "share_page", { page: id })
  await answers(who, { id: open.ask_id }, "share")
  await until(async () => mine("Chart")?.private === false)
  for (const name of ["share", "share_page"]) {
    await page(who, "Chart", `<p>${name}</p>`)
    expect((await tool(who, name, { page: id })).ask_id).toBeUndefined()
    expect(mine("Chart")?.private).toBe(false)
    expect(whatIs("Chart")["index.html"]).toContain(name)
  }
}, 60000)

test("making a closed page and a changed Doc private needs no new upload or approval, even at the daily limit", async () => {
  const who = as("account-private-11", true)
  const { id, pane } = await page(who, "Old chart", "<p>Old</p>")
  const { doc } = await tool(who, "create_doc", { title: "Swell", text: "Small" })
  for (const [target, title] of [
    [{ page: id }, "Old chart"],
    [{ doc: doc.id }, "Swell"],
  ] as const) {
    const result = await tool(who, "share", { ...target, visibility: "public" })
    await answers(who, { id: result.ask_id }, "share")
    await until(async () => mine(title))
  }
  await tool(who, "update_doc", { id: doc.id, text: "sk-new-unsafe-swell", revision: doc.revision })
  await who.ask("PUT", "/api/secrets", { name: "NEW_KEY", value: "sk-new-unsafe-swell" })
  await tool(who, "update_ui_state", { panes: { [pane]: null } })
  place.no = "today"
  place.calls = []
  for (const [target, title] of [
    [{ page: `p:${id}` }, "Old chart"],
    [{ doc: doc.id }, "Swell"],
  ] as const) {
    const version = mine(title)!.version
    expect(await tool(who, "share", { ...target, visibility: "private" })).toMatchObject({
      private: true,
      version,
    })
    expect(mine(title)?.private).toBe(true)
  }
  expect(place.calls).toEqual(["hide", "hide"])
  expect(whatIs("Swell")["index.html"]).toContain("Small")
}, 60000)

test("a lost finish reply across restart is acknowledged once, even after the source changes", async () => {
  const who = as("account-repeat-11", true)
  const { id } = await page(who, "Replay", "<p>Before</p>")
  const { ask_id } = await tool(who, "share", { page: id, visibility: "public" })
  place.loseFinish = true
  await answers(who, { id: ask_id }, "share")
  await until(async () => mine("Replay"))
  await page(who, "Replay", "<p>After</p>")
  await stop()
  place.down = false
  await startAgain()
  await who.ask("GET", "/api/agent-asks")
  await until(async () => !pending(ask_id))
  expect(place.calls.filter((one) => one === "begin")).toHaveLength(1)
  expect(place.calls.filter((one) => one === "finish").length).toBeGreaterThanOrEqual(2)
  expect(whatIs("Replay")["index.html"]).toContain("Before")
  const closed = (await who.ask("GET", "/api/agent-asks?state=closed")).body.asks
  expect(closed.find((one: any) => one.id === ask_id).answer.label).toBe("Share it")
}, 90000)

test("archiving keeps a Doc link and deletion ends it, retrying when the publisher is unavailable", async () => {
  const who = as("account-deleted-11", true)
  const { doc } = await tool(who, "create_doc", { title: "Notes", text: "Clouds" })
  const { ask_id } = await tool(who, "share", { doc: doc.id, visibility: "public" })
  await answers(who, { id: ask_id }, "share")
  await until(async () => mine("Notes"))
  await tool(who, "archive_doc", { id: doc.id })
  expect(await tool(who, "list_shares", { doc: doc.id })).toHaveLength(1)
  place.down = true
  await tool(who, "delete_doc", { id: doc.id })
  await until(async () => place.calls.includes("end"))
  place.down = false
  await until(async () => !mine("Notes"), 20000)
  expect(await tool(who, "list_shares", { doc: doc.id })).toEqual([])
}, 60000)

test("settling and ending the same pending update never restores the proposal", async () => {
  const who = as("account-race-11", true)
  const { doc } = await tool(who, "create_doc", { title: "Race", text: "Wind" })
  const request = () => tool(who, "share", { doc: doc.id, visibility: "public" })
  await answers(who, { id: (await request()).ask_id }, "share")
  await until(async () => mine("Race"))
  const { ask_id } = await request()
  await Promise.all([answers(who, { id: ask_id }, "no"), tool(who, "unshare", { doc: doc.id })])
  await until(async () => !pending(ask_id))
  expect(mine("Race")).toBeUndefined()
}, 60000)

const waitingFor = (id: string) =>
  onDisk("kv")
    .filter((row) => row.key === "cloud:share-asks")
    .map((row) => JSON.parse(String(row.value))[id])
    .find(Boolean)

test("unshare or private cancels an approved first upload even before a link is listed", async () => {
  const who = as("account-cancel-31", true)
  for (const name of ["unshare", "share"]) {
    const title = `Cancelled ${name}`
    const { id } = await page(who, title, "<p>First</p>")
    const { ask_id } = await tool(who, "share", { page: id, visibility: "public" })
    place.refuseFinish = true
    await answers(who, { id: ask_id }, "share")
    await until(async () => waitingFor(ask_id)?.retryAt)
    expect(uploading(title)).toBe(true)
    expect(await tool(who, "list_shares", {})).toEqual([])
    const result = await tool(who, name, {
      page: id,
      ...(name === "share" ? { visibility: "private" } : {}),
    })
    expect(result.ok).toBe(true)
    expect(pending(ask_id)).toBe(false)
    expect(uploading(title)).toBe(false)
    place.refuseFinish = false
  }
  await Bun.sleep(5500)
  expect(place.versions).toHaveLength(2)
  expect(await tool(who, "list_shares", {})).toEqual([])
}, 60000)

test("a lost reply to a manual publication or a public page update keeps the same version", async () => {
  const who = as("account-direct-32", true)
  const target = await page(who, "By hand", "<p>First</p>")
  place.loseFinish = true
  const first = await share(who, target)
  expect(first).toMatchObject({ status: 202, body: { pending: true } })
  expect(mine("By hand")?.version).toBe(place.versions[0])
  place.down = false
  await until(async () => place.versions.length === 2, 15000)
  expect(place.versions[1]).toBe(place.versions[0])
  await page(who, "By hand", "<p>Last</p>")
  place.loseFinish = true
  const update = await tool(who, "share", { page: target.id })
  expect(update.pending).toBe(true)
  await stop()
  place.down = false
  await startAgain()
  await who.ask("GET", "/api/agent-asks")
  await until(async () => place.versions.length === 4, 15000)
  expect(place.versions[3]).toBe(place.versions[2])
  expect(whatIs("By hand")["index.html"]).toContain("Last")
  place.lostReply = true
  expect((await share(who, target)).body.version).toBe(mine("By hand")?.version)
  expect((await tool(who, "share", { page: target.id })).version).toBe(mine("By hand")?.version)
}, 90000)

test("making a link private withdraws the open question from the Inbox", async () => {
  const who = as("account-withdraw-33", true)
  const { doc } = await tool(who, "create_doc", { title: "Review", text: "Draft" })
  const ask = () => tool(who, "share", { doc: doc.id, visibility: "public" })
  await answers(who, { id: (await ask()).ask_id }, "share")
  await until(async () => mine("Review"))
  const { ask_id } = await ask()
  const open = async () =>
    (await who.ask("GET", "/api/agent-asks")).body.asks.some((one: any) => one.id === ask_id)
  expect(await open()).toBe(true)
  await tool(who, "share", { doc: doc.id, visibility: "private" })
  expect(await open()).toBe(false)
  expect((await answers(who, { id: ask_id }, "share")).status).toBeGreaterThanOrEqual(400)
  expect(mine("Review")?.private).toBe(true)
}, 60000)

test("finish retries back off and a missing file stops them with a plain message", async () => {
  const who = as("account-backoff-34", true)
  const { id } = await page(who, "Delays", "<p>Retry</p>")
  const { ask_id } = await tool(who, "share", { page: id, visibility: "public" })
  place.refuseFinish = true
  await answers(who, { id: ask_id }, "share")
  const first = await until(async () => waitingFor(ask_id)?.retryAt)
  const second = await until(async () => {
    const record = waitingFor(ask_id)
    return record?.attempts === 2 && record.retryAt
  }, 15000)
  expect(second - first).toBeGreaterThanOrEqual(9500)
  place.refuseFinish = false
  place.missing = true
  await until(async () => !pending(ask_id), 20000)
  const closed = (await who.ask("GET", "/api/agent-asks?state=closed")).body.asks
  expect(closed.find((one: any) => one.id === ask_id).answer.label).toContain(
    "A file is missing from the upload",
  )
  expect(place.versions).toHaveLength(3)
  expect(new Set(place.versions).size).toBe(1)
}, 60000)

test("a first publish that waits is listed with its title, and cancelled while the site is down", async () => {
  const who = as("account-waiting-35", true)
  const at = await page(who, "Slow", "<p>Slow</p>")
  place.refuseFinish = true
  expect((await share(who, at)).status).toBe(202)
  const got = await shared(who)
  expect(got.shared).toEqual([])
  expect(got.waiting).toMatchObject([{ title: "Slow", private: false, ...at }])
  place.down = true
  expect(await shared(who)).toMatchObject({
    waiting: [{ title: "Slow" }],
    unread: expect.stringContaining("just now"),
  })
  const cancel = await who.ask("POST", "/api/shared/end", { page: got.waiting[0].page })
  expect(cancel.status).toBe(502)
  expect(cancel.body.error).toContain("Publishing is cancelled")
  place.down = false
  place.refuseFinish = false
  expect(await shared(who)).toMatchObject({ shared: [], waiting: [] })
  await Bun.sleep(5500)
  expect(mine("Slow")).toBeUndefined()
}, 60000)

const closedAsk = async (who: Who, id: string) =>
  (await who.ask("GET", "/api/agent-asks?state=closed")).body.asks.find((one: any) => one.id === id)

test("a yes that comes just as the link is ended says that nothing was shared", async () => {
  const who = as("account-late-36", true)
  const { id } = await page(who, "Late", "<p>Late</p>")
  const { ask_id } = await tool(who, "share", { page: id, visibility: "public" })
  const other = await page(who, "Busy", "<p>Busy</p>")
  // Something else goes out just now, so that the end and the answer both wait for their turn.
  let go = () => {}
  place.held = new Promise<void>((done) => (go = done))
  const busy = share(who, other)
  await until(async () => place.calls.includes("finish"))
  const ended = tool(who, "unshare", { page: id })
  await Bun.sleep(500)
  const answered = answers(who, { id: ask_id }, "share")
  await Bun.sleep(500)
  go()
  await Promise.all([busy, ended, answered])
  await until(async () => (await closedAsk(who, ask_id))?.answer.label.startsWith("Not shared"))
  expect((await closedAsk(who, ask_id)).answer.label).toBe("Not shared: sharing was ended.")
  expect((await tool(who, "get_ask", { ask_id })).text).toBe("Not shared: sharing was ended.")
  expect(mine("Late")).toBeUndefined()
}, 60000)

test("a question that can't be read never keeps a link from being made private or ended", async () => {
  const who = as("account-broken-37", true)
  const { doc } = await tool(who, "create_doc", { title: "Stuck", text: "Words" })
  const ask = () => tool(who, "share", { doc: doc.id, visibility: "public" })
  await answers(who, { id: (await ask()).ask_id }, "share")
  await until(async () => mine("Stuck"))
  const broken: string[] = []
  const options = new Map<string, string>()
  const spoil = async () => {
    const { ask_id } = await ask()
    const row = onDisk("agent_asks").find((one) => one.id === ask_id)!
    options.set(ask_id, String(row.options))
    broken.push(ask_id)
    await stop()
    changeWith("agent_asks", `UPDATE agent_asks SET options='{' WHERE id='${ask_id}'`)
    await startAgain()
    return ask_id
  }
  const first = await spoil()
  expect(await tool(who, "share", { doc: doc.id, visibility: "private" })).toMatchObject({
    private: true,
  })
  expect(mine("Stuck")?.private).toBe(true)
  const second = await spoil()
  expect(await tool(who, "unshare", { doc: doc.id })).toEqual({ ok: true })
  expect(mine("Stuck")).toBeUndefined()
  expect([pending(first), pending(second)]).toEqual([true, true])
  await stop()
  changeWith(
    "agent_asks",
    ...broken.map((id) => `UPDATE agent_asks SET options='${options.get(id)}' WHERE id='${id}'`),
  )
  await startAgain()
  // Tidied once it can be read again.
  await who.ask("GET", "/api/agent-asks")
  await until(async () => !pending(first) && !pending(second), 90000)
  const open = (await who.ask("GET", "/api/agent-asks")).body.asks
  expect(open.filter((one: any) => broken.includes(one.id))).toEqual([])
  expect(mine("Stuck")).toBeUndefined()
}, 180000)
