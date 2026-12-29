// The Code tab's editor: CodeMirror 6 with TypeScript, in the app's own
// colours and type. Loaded only when a Code tab opens (editor.ts), so the
// rest of the app does not carry it.
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands"
import { javascript } from "@codemirror/lang-javascript"
import {
  bracketMatching,
  HighlightStyle,
  indentOnInput,
  syntaxHighlighting,
} from "@codemirror/language"
import { Compartment, EditorState } from "@codemirror/state"
import {
  Decoration,
  type DecorationSet,
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view"
import { tags } from "@lezer/highlight"
import { fileRefs } from "./spec.ts"

export interface CodeSession {
  /** Puts `code` in the editor, as when the job is loaded again. */
  readonly reset: (code: string) => void
  /** The job's files, whose names in the text are links. */
  readonly setFiles: (files: ReadonlyArray<string>) => void
  readonly close: () => void
}

// Its colours are the app's own classes, so they follow every theme as the
// rest of the page does; the editor itself only lays out.
const theme = EditorView.theme({
  "&": { color: "inherit", backgroundColor: "transparent", fontSize: "13px", height: "100%" },
  ".cm-scroller": { fontFamily: "var(--font-mono)", lineHeight: "1.55" },
  ".cm-content": { caretColor: "currentColor", padding: "12px 0" },
  ".cm-gutters": {
    backgroundColor: "transparent",
    color: "inherit",
    opacity: "0.5",
    border: "none",
    borderRight: "1px solid currentColor",
  },
  ".cm-activeLine": { backgroundColor: "transparent" },
  ".cm-activeLineGutter": { backgroundColor: "transparent", fontWeight: "600" },
  "&.cm-focused": { outline: "none" },
  ".cm-cursor": { borderLeftColor: "currentColor" },
})

const highlight = HighlightStyle.define([
  {
    tag: [tags.keyword, tags.controlKeyword, tags.moduleKeyword, tags.definitionKeyword],
    class: "text-strong font-semibold",
  },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], class: "text-good" },
  { tag: [tags.number, tags.bool, tags.null], class: "text-warn" },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], class: "text-muted italic" },
  { tag: [tags.typeName, tags.className, tags.namespace], class: "text-working" },
  {
    tag: [tags.function(tags.variableName), tags.function(tags.propertyName)],
    class: "text-strong",
  },
  { tag: [tags.operator, tags.punctuation, tags.bracket], class: "text-muted" },
])

/** Names of the job's other files in the text of `file`, as links that `open` hears clicked. */
const fileLinks = (file: string, files: ReadonlyArray<string>, open: (path: string) => void) => {
  const paths = new Set(files)
  const linksIn = (view: EditorView): DecorationSet => {
    const marks = view.visibleRanges.flatMap((range) => {
      // Whole lines, so that a name is never read from its middle.
      const from = view.state.doc.lineAt(range.from).from
      const to = view.state.doc.lineAt(range.to).to
      return fileRefs(view.state.sliceDoc(from, to), file, paths).map((ref) =>
        Decoration.mark({
          tagName: "a",
          class:
            "code-link cursor-pointer underline decoration-faint underline-offset-4 hover:text-accent hover:decoration-current",
          attributes: { role: "link", title: `Open ${ref.path}`, "data-file": ref.path },
        }).range(from + ref.from, from + ref.to),
      )
    })
    return Decoration.set(marks, true)
  }
  return ViewPlugin.fromClass(
    class {
      links: DecorationSet
      constructor(view: EditorView) {
        this.links = linksIn(view)
      }
      update(update: ViewUpdate) {
        if (update.docChanged || update.viewportChanged) this.links = linksIn(update.view)
      }
    },
    {
      decorations: (plugin) => plugin.links,
      eventHandlers: {
        click: (event, view) => {
          const link = event.target instanceof Element ? event.target.closest(".code-link") : null
          const path = link?.getAttribute("data-file")
          // A drag that selects the name ends in a click too: that one is no visit.
          if (path == null || !view.state.selection.main.empty) return false
          event.preventDefault()
          open(path)
          return true
        },
      },
    },
  )
}

/** What an editor holds: a script, JSON (a UI's json-render spec), a UI's HTML, or other text. */
export type CodeLanguage = "ts" | "json" | "html" | "text"

/**
 * Opens the editor in `node` with `code`; `changed` hears each edit, `save`
 * Mod-s, and `open` a click on the name of another of the job's `files`.
 */
export const openCode = (
  node: HTMLElement,
  code: string,
  changed: (code: string) => void,
  save: () => void,
  open: (path: string) => void,
  language: CodeLanguage,
  label: string,
  files: ReadonlyArray<string>,
): CodeSession => {
  const links = new Compartment()
  const view = new EditorView({
    parent: node,
    state: EditorState.create({
      doc: code,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        history(),
        drawSelection(),
        indentOnInput(),
        bracketMatching(),
        // JSON reads as JavaScript; the rest is left plain (no other grammar is bundled).
        ...(language === "html" || language === "text"
          ? []
          : [javascript({ typescript: language === "ts" })]),
        syntaxHighlighting(highlight),
        links.of(fileLinks(label, files, open)),
        theme,
        EditorState.tabSize.of(2),
        keymap.of([
          {
            key: "Mod-s",
            preventDefault: true,
            run: () => {
              save()
              return true
            },
          },
          indentWithTab,
          ...defaultKeymap,
          ...historyKeymap,
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) changed(update.state.doc.toString())
        }),
        EditorView.contentAttributes.of({ "aria-label": label, spellcheck: "false" }),
      ],
    }),
  })
  return {
    reset: (next) => {
      if (next === view.state.doc.toString()) return
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: next } })
    },
    setFiles: (next) => view.dispatch({ effects: links.reconfigure(fileLinks(label, next, open)) }),
    close: () => view.destroy(),
  }
}
