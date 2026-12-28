import { expect, test } from "bun:test"
import { linkAccess } from "../../src/managed/routes.ts"
import { masked, maskedActions, maskValues } from "../../src/managed/masks.ts"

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
