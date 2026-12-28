import { expect, test } from "bun:test"
import { linkAccess } from "../../src/managed/routes.ts"
import {
  isMasked,
  masked,
  maskedActions,
  maskedEvents,
  maskValues,
} from "../../src/managed/masks.ts"

test("the names stay and the values go, wherever they are in an answer", () => {
  expect(
    maskValues({
      providers: [
        {
          name: "a",
          baseUrl: "https://host.example/v1/tok3n?key=tok3n",
          key: "op://vault/item/field",
          headers: { "x-org": "tok3n", "x-none": "" },
          models: [{ id: "m" }],
        },
        { name: "b", baseUrl: "https://api.example/v1" },
      ],
      profiles: [{ baseUrl: "throne", env: { A: "tok3n" } }],
      bot: { args: ["--debug", "--mcp-config", '{"k":"tok3n"}', "--set=tok3n"] },
      url: "not an address tok3n",
      empty: { baseUrl: "", env: {}, args: [] },
    }),
  ).toEqual({
    providers: [
      {
        name: "a",
        baseUrl: "https://host.example/v1/••••?••••",
        key: "op://vault/item/field",
        headers: { "x-org": "••••", "x-none": "••••" },
        models: [{ id: "m" }],
      },
      { name: "b", baseUrl: "https://api.example/v1" },
    ],
    profiles: [{ baseUrl: "throne", env: { A: "••••" } }],
    bot: { args: ["--debug", "--mcp-config", "••••", "--set=••••"] },
    url: "••••",
    empty: { baseUrl: "", env: {}, args: [] },
  })
  // Who signs in to an address is part of it too.
  expect(maskValues({ url: "https://me:tok3n@host.example/" })).toEqual({
    url: "https://host.example",
  })
})

test("only the answers that hold such values are changed, and one that can't be read is not given", async () => {
  const answer = () =>
    Response.json({ url: "https://host.example/tok3n" }, { headers: { etag: "1" } })
  expect(await (await masked("get_task", answer())).json()).toEqual(await answer().json())
  const changed = await masked("get_calendar", answer())
  expect(changed.headers.get("etag")).toBeNull()
  expect(await changed.json()).toEqual({ url: "https://host.example/••••" })
  await expect(masked("get_calendar", new Response("tok3n"))).rejects.toThrow()
  // Each is an action the link opens: a name that no action has would mask nothing.
  expect([...maskedActions].filter((name) => linkAccess[name] !== "open")).toEqual([])
})

test("an argument is shown only when it is a name and nothing more", () => {
  const { args } = maskValues({
    args: [
      "--debug",
      "-v",
      "-HAuthorization: tok3n",
      "-ptok3n",
      "--token:tok3n",
      "--k=tok3n",
      "--k=",
      "tok3n",
      "-",
      "--",
      7,
    ],
  }) as { args: string[] }
  expect(args).toEqual([
    "--debug",
    "-v",
    "-H••••",
    "-p••••",
    "--token••••",
    "--k=••••",
    "--k=••••",
    "••••",
    "••••",
    "••••",
    "••••",
  ])
})

test("a run's input, a watch's command and a job's own input keep their shape alone", async () => {
  expect(
    maskValues({
      job: {
        spec: {
          bot: { command: "curl -H tok3n", message: "Look" },
          settings: { retries: 2, input: { a: ["tok3n", 7, null] } },
        },
      },
    }),
  ).toEqual({
    job: {
      spec: {
        bot: { command: "••••", message: "Look" },
        settings: { retries: 2, input: { a: ["••••", "••••", null] } },
      },
    },
  })
  const run = await masked(
    "get_run",
    Response.json({ run: { n: 1 }, input: "tok3n", output: { url: "kept" } }),
  )
  expect(await run.json()).toEqual({ run: { n: 1 }, input: "••••", output: { url: "kept" } })
})

test("default flags are left out, so that nothing can hand them back changed", async () => {
  for (const name of ["get_agent_defaults", "set_agent_defaults"]) {
    const answer = await masked(name, Response.json({ kind: "git", extraArgs: "--k tok3n" }))
    expect(await answer.json()).toEqual({ kind: "git" })
  }
  expect([
    isMasked("--k=••••"),
    isMasked({ a: ["••••"] }),
    isMasked("--k"),
    isMasked(undefined),
    isMasked(null),
  ]).toEqual([true, true, false, false, false])
})

test("the flags a session was launched with are in no answer and no event, however it is cut up", async () => {
  const fleet = {
    terminals: [
      { address: "t1", labels: { "throne.args": '["--k=tok3n"]', "throne.kind": "agent" } },
    ],
  }
  const plain = { terminals: [{ address: "t1", labels: { "throne.kind": "agent" } }] }
  expect(await (await masked("get_fleet", Response.json(fleet))).json()).toEqual(plain)
  const text = `data: ${JSON.stringify(fleet)}\n\n: beat\n\n`
  const events = maskedEvents()
  let said = ""
  for (const char of text) said += events(char)
  expect(said).toBe(`data: ${JSON.stringify(plain)}\n\n: beat\n\n`)
})
