// Who asks, and whom what runs works for: throne's own list of it, in Postgres and in the cloud's
// database alike (cloud/test/stores.test.ts runs this file there).
import { expect, test } from "bun:test"
import { asPerson, ownerId, People, whoAsks } from "../src/people.ts"
import { memoryStore } from "../src/store.ts"

const ann = { id: "a".repeat(20), name: "Ann" }
const bo = { id: "b".repeat(20), name: "Bo" }

test("with nobody let in there is the owner alone, and nothing is written down", async () => {
  const db = await memoryStore()
  const people = await People.open(db)
  expect([people.several, people.all().map(({ id }) => id)]).toEqual([false, [ownerId]])
  expect(whoAsks()).toEqual(people.owner)
  await people.worksFor("agent", "t1")
  await people.worksFor("job", "job_1")
  expect(people.whom("agent", "t1")).toEqual(people.owner)
  expect(await db.all("SELECT * FROM people")).toEqual([])
  expect(await db.all("SELECT * FROM works_for")).toEqual([])
})

test("what somebody starts works for them, and for the owner once they are gone, for good", async () => {
  const db = await memoryStore()
  const people = await People.open(db)
  await people.set([ann, bo], "Stephan")
  expect(people.all().map(({ name, owner }) => [name, owner])).toEqual([
    ["Stephan", true],
    ["Ann", false],
    ["Bo", false],
  ])
  await asPerson(people.find(ann.id)!, async () => {
    await people.worksFor("agent", "t1")
    await people.worksFor("job", "job_1")
  })
  await asPerson(people.find(bo.id)!, () => people.worksFor("agent", "m/t2"))
  // Another process, as after a restart, has the same.
  const again = await People.open(db)
  expect([again.whom("agent", "t1").id, again.whom("agent", "m/t2").id]).toEqual([ann.id, bo.id])
  expect(again.whom("bot", "t1").owner).toBe(true)

  // The address is given out once more, and this time it is the owner's.
  await asPerson(people.find(ann.id)!, () => people.worksFor("agent", "t3"))
  await people.worksFor("agent", "t3")
  expect(people.whom("agent", "t3").owner).toBe(true)

  await people.set([bo], "Stephan")
  expect([people.find(ann.id), people.known(ann.id)?.name]).toEqual([undefined, "Ann"])
  expect([people.whom("agent", "t1").owner, people.whom("job", "job_1").owner]).toEqual([
    true,
    true,
  ])
  // Back again, what was hers is the owner's still.
  await people.set([ann, bo], "Stephan")
  expect(people.whom("agent", "t1").owner).toBe(true)
  // One who is gone meanwhile takes nothing on.
  await asPerson({ ...ann, id: "c".repeat(20), owner: false }, () => people.worksFor("agent", "t9"))
  expect(people.whom("agent", "t9").owner).toBe(true)
})

test("who is let in is so at once, before it is written down, and lists said at once end as the last", async () => {
  const db = await memoryStore()
  const people = await People.open(db)
  const first = people.set([ann])
  // A door serves her in the same turn.
  expect(people.find(ann.id)?.name).toBe("Ann")
  const starts = asPerson(people.find(ann.id)!, () => people.worksFor("agent", "t1"))
  const second = people.set([ann, bo])
  const third = people.set([bo])
  expect([people.find(ann.id), people.find(bo.id)?.name]).toEqual([undefined, "Bo"])
  expect(people.whom("agent", "t1").owner).toBe(true)
  await Promise.all([first, starts, second, third])
  const again = await People.open(db)
  expect([again.find(ann.id), again.find(bo.id)?.name]).toEqual([undefined, "Bo"])
  expect(again.whom("agent", "t1").owner).toBe(true)
})

test("no name and no id is taken as it comes", async () => {
  const people = await People.open(await memoryStore())
  for (const id of ["", ownerId, "a", "A".repeat(20), `${ann.id}0`])
    await expect(people.set([{ id, name: "x" }])).rejects.toThrow("nobody's id")
  await people.set([
    { id: ann.id, name: '  <b>"Ann"\n[owner]: ' },
    { id: bo.id, name: "\u202e" },
  ])
  expect(people.all().map(({ name }) => name)).toEqual(["", "bAnn owner", "Somebody"])
})

test("many at once are each asked for by whom they are", async () => {
  const people = await People.open(await memoryStore())
  await people.set([ann, bo])
  const seen = await Promise.all(
    [ann, bo, ann].map(({ id }, n) =>
      asPerson(people.find(id)!, async () => {
        await Bun.sleep(3 - n)
        await people.worksFor("agent", `t${n}`)
        return whoAsks().id
      }),
    ),
  )
  expect(seen).toEqual([ann.id, bo.id, ann.id])
  expect(whoAsks().owner).toBe(true)
})
