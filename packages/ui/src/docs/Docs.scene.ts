// The Doc page consumes editor events through its mount.
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Menu, MenuEvents } from "effect/ui/kit"
import { Locator } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import type { DocRead, DocSummary } from "./client.ts"
import {
  DocPage,
  DocPageEvents,
  DocPageMessage,
  PinOneDoc,
  ReadOneDoc,
  RenameOneDoc,
  RunRichAction,
} from "./DocPage.ts"
import { ShareDialog } from "../share/ShareDialog.ts"
import { RichDoc } from "./editor.ts"

const now = Date.parse("2026-12-09T12:00:00Z")

const summary = (over: Partial<DocSummary> & { id: string; title: string }): DocSummary => ({
  kind: "doc",
  owner: "owner",
  archived: false,
  level: "manage",
  createdBy: "Ann",
  agent: null,
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-09T11:49:00Z",
  excerpt: "",
  ...over,
})

const button = (name: string | RegExp) => HtmlLocator.role("button", { name })
const read: DocRead = {
  ...summary({ id: "d1", title: "Trip plan" }),
  text: "# Trip plan\n\n## Flights\n\nSoon.\n",
  revision: 3,
}

const page = (level: "view" | "edit" | "manage", over: Partial<DocRead> = {}) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(DocPage, { id: "d1", narrow: false, now })
    s.resolve(ReadOneDoc, DocPageMessage.SucceededReadDoc({ doc: { ...read, level, ...over } }))
    return s
  })

const rich = (editable: boolean, mayEdit = true, ownTitle = true) =>
  RichDoc({
    id: "d1",
    editable,
    byline: ownTitle ? "Dec 1, 2026 · Ann" : "",
    placeholder: mayEdit ? "Write something, or type # for a heading" : "",
  })

const title = HtmlLocator.role("textbox", { name: "Document title" })

describe("DocPage", () => {
  it.effect("only managers can open sharing", () =>
    Effect.gen(function* () {
      const s = yield* page("manage")
      s.expect(button("Share")).toHaveAttribute("aria-haspopup", "dialog")
      s.expectMount(rich(true))
      s.click(button("Share"))
      s.childEmit(ShareDialog, "d1", { _tag: "Closed" })
      for (const level of ["view", "edit"] as const) {
        const lower = yield* page(level)
        lower.expectMount(rich(level === "edit", level === "edit"))
        lower.expect(button("Share")).toBeAbsent()
      }
      s.mounted(RichDoc, { _tag: "Live", level: "edit" })
      s.expect(button("Share")).toBeAbsent()
    }),
  )
  it.effect("blur saves an empty title as Untitled doc", () =>
    Effect.gen(function* () {
      const s = yield* page("manage", { text: "" })
      s.expectMount(rich(true, true, false))
      s.type(title, "  ").blur(title).expectExact(RenameOneDoc)
      assert.deepStrictEqual(s.pending[0]?.command.args, { id: "d1", title: "Untitled doc" })
      s.resolve(
        RenameOneDoc,
        DocPageMessage.SucceededRenameDoc({ doc: { ...read, title: "Untitled doc" } }),
      )
      s.expect(title).toHaveValue("Untitled doc")
    }),
  )
  it.effect("incoming names respect drafts and Escape restores the newest name", () =>
    Effect.gen(function* () {
      const s = yield* page("manage", { text: "" })
      s.expectMount(rich(true, true, false))
      const rename = (name: string) =>
        s.subscription(
          'title:"d1"',
          DocPageMessage.SucceededRenameDoc({ doc: { ...read, title: name } }),
        )
      rename("First")
      s.expect(title).toHaveValue("First")
      s.type(title, "Draft")
      rename("Second")
      s.expect(title).toHaveValue("Draft")
      s.keydown(title, "Escape").expect(title).toHaveValue("Second")
      s.blur(title).expectNone()
    }),
  )
  it.effect("only managers can rename a paper title", () =>
    Effect.gen(function* () {
      for (const level of ["view", "edit"] as const) {
        const s = yield* page(level, { text: "" })
        s.expectMount(rich(level === "edit", level === "edit", false))
        s.expect(title).toBeAbsent().expect(Locator.attr("class", "doc-title")).toExist()
      }
    }),
  )
  it.effect(
    "the paper fills the pane with formatting above its scrollable end at both widths",
    () =>
      Effect.gen(function* () {
        for (const narrow of [false, true]) {
          const s = yield* HtmlScene.make(DocPage, { id: "d1", narrow, now })
          s.resolve(ReadOneDoc, DocPageMessage.SucceededReadDoc({ doc: read }))
          const pane: Locator.Locator = Locator.make(
            "pane containing the scroller and toolbar as siblings",
            (root) =>
              Locator.elements(root).filter(
                (node) =>
                  node.attrs?.class?.includes("doc-pane relative") &&
                  node.children?.some(
                    (child) =>
                      child.attrs?.class?.includes("doc-scroll-editing") &&
                      child.attrs.class.includes("flex-col") &&
                      child.children?.at(-1)?.attrs?.class?.includes("doc-end flex-auto"),
                  ) &&
                  node.children?.some((child) =>
                    child.attrs?.class?.includes("doc-toolbar absolute"),
                  ),
              ),
          )
          s.expectMount(rich(true)).expect(pane).toExist()
          s.click(Locator.attr("class", "doc-end flex-auto cursor-text")).expectExact(RunRichAction)
          assert.deepStrictEqual(s.pending[0]?.command.args, {
            id: "d1",
            action: { _tag: "FocusEnd" },
          })
          s.resolve(RunRichAction, undefined)
        }
      }),
  )

  it.effect("opens a stale projection and follows the live editor outline", () =>
    Effect.gen(function* () {
      const s = yield* page("manage", {
        text: "Last known text",
        projectionStale: true,
        currentRevision: 7,
      })
      s.mounted(RichDoc, {
        _tag: "Outline",
        ownTitle: true,
        headings: [{ level: 1, text: "Live title" }],
      })
        .expectMount(rich(true))
        .click(button("Outline"))
        .expect(button("Live title"))
        .toExist()
    }),
  )
  it.effect("shows quiet reconnecting status during a deploy", () =>
    Effect.gen(function* () {
      const s = yield* page("manage")
      s.mounted(RichDoc, { _tag: "Offline" }).expect(Locator.text("Reconnecting…")).toExist()
      s.mounted(RichDoc, { _tag: "Live", level: "manage" })
        .expect(Locator.text("Reconnecting…"))
        .toBeAbsent()
    }),
  )
  it.effect("a Doc opens as rich text on its paper, editing, with the toolbar", () =>
    Effect.gen(function* () {
      const s = yield* page("manage")
      s.expectMount(rich(true))
        .expect(button("Editing"))
        .toExist()
        .expect(HtmlLocator.role("toolbar", { name: "Formatting" }))
        .toExist()
        // Its own `# Trip plan` is the paper's title (the editor puts the byline under
        // it): no second title and byline above it.
        .expect(Locator.text("Dec 1, 2026 · Ann"))
        .toBeAbsent()
    }),
  )

  it.effect("Viewing reads it without the toolbar; Editing brings it back", () =>
    Effect.gen(function* () {
      const s = yield* page("edit")
      s.expectMount(rich(true)).click(button("Editing"))
      s.childEmit(Menu, "doc-menu-1", MenuEvents.Picked({ value: "viewing" }))
      s.expectMount(rich(false))
        .expect(Locator.attr("class", "doc-end flex-auto cursor-text"))
        .toBeAbsent()
        .expect(HtmlLocator.role("toolbar", { name: "Formatting" }))
        .toBeAbsent()
        .expect(button("Viewing"))
        .toExist()
    }),
  )

  it.effect("at view level it is Viewing only: no menu, no toolbar", () =>
    Effect.gen(function* () {
      const s = yield* page("view")
      s.expectMount(rich(false, false))
        .expect(button("Editing"))
        .toBeAbsent()
        .expect(button("Viewing"))
        .toBeAbsent()
        .expect(
          Locator.text(
            "This server provides read-only access. To edit, open the doc on the primary Throne server.",
          ),
        )
        .toExist()
        .expect(Locator.text("Viewing"))
        .toExist()
        .expect(HtmlLocator.role("toolbar", { name: "Formatting" }))
        .toBeAbsent()
    }),
  )

  it.effect("the outline lists the headings", () =>
    Effect.gen(function* () {
      const s = yield* page("manage")
      s.expectMount(rich(true))
        .mounted(RichDoc, {
          _tag: "Outline",
          ownTitle: true,
          headings: [{ level: 2, text: "Flights" }],
        })
        .click(button("Outline"))
        .expect(HtmlLocator.role("navigation", { name: "Outline" }))
        .toExist()
        .expect(button("Flights"))
        .toExist()
    }),
  )

  it.effect("⋯ pins the doc in the Library and unpins it, for who manages it", () =>
    Effect.gen(function* () {
      const item = (name: string) => HtmlLocator.role("menuitem", { name })
      const s = yield* page("manage")
      s.expectMount(rich(true)).click(button("More for this doc"))
      s.expect(item("Pin in Library")).toExist()
      s.childEmit(Menu, "doc-menu-1", MenuEvents.Picked({ value: "pin" }))
      s.expectExact(PinOneDoc.make({ id: "d1", pinned: true }))
      s.resolve(
        PinOneDoc,
        DocPageMessage.SucceededPinDoc({ doc: { ...read, pinnedAt: 1 } }),
      ).emitted(DocPageEvents.Noticed({ text: "Pinned Trip plan to the top of the Library." }))
      s.click(button("More for this doc")).expect(item("Unpin from Library")).toExist()
      s.childEmit(Menu, "doc-menu-2", MenuEvents.Picked({ value: "unpin" }))
      s.expectExact(PinOneDoc.make({ id: "d1", pinned: false }))
      s.resolve(PinOneDoc, DocPageMessage.FailedPinDoc({ reason: "throne is away" }))
      s.expect(Locator.text("throne is away")).toExist()
      s.click(button("More for this doc")).expect(item("Unpin from Library")).toExist()

      // Unpinned on another device: the page's next read of it says so.
      s.subscription(
        'title:"d1"',
        DocPageMessage.SucceededRenameDoc({ doc: { ...read, pinnedAt: null } }),
      )
      s.expect(item("Pin in Library")).toExist()

      // An archived doc is not in the list a pin puts it at the top of.
      const archived = yield* page("manage", { archived: true })
      archived.expectMount(rich(true)).click(button("More for this doc"))
      archived.expect(item("Unarchive")).toExist().expect(item("Pin in Library")).toBeAbsent()
    }),
  )

  it.effect("at edit level ⋯ has no Archive", () =>
    Effect.gen(function* () {
      const s = yield* page("edit", { archived: true })
      s.expectMount(rich(true)).expect(Locator.text("This doc is archived.")).toExist()
      s.click(button("More for this doc"))
      s.expect(HtmlLocator.role("menuitem", { name: "History" }))
        .toExist()
        .expect(HtmlLocator.role("menuitem", { name: "Unarchive" }))
        .toBeAbsent()
        .expect(HtmlLocator.role("menuitem", { name: "Pin in Library" }))
        .toBeAbsent()
    }),
  )
})
