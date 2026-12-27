// A pipeline's map, drawn with React Flow. Loaded only when a map opens
// (PipelineView.ts). A press on a box is an event of the element it is in.
import {
  type Edge,
  EdgeLabelRenderer,
  BaseEdge,
  type EdgeProps,
  Handle,
  MarkerType,
  type Node,
  type NodeProps,
  Position,
  ReactFlow,
  type ReactFlowInstance,
} from "@xyflow/react"
import "@xyflow/react/base.css"
import { createElement as el, Fragment, useEffect, useState } from "react"
import { createRoot } from "react-dom/client"
import { shapesOf } from "../icons.ts"
import {
  type Box,
  type Drawn,
  heightOf,
  placed,
  type Row,
  type Track,
  type Wire,
} from "./pipeline-map.ts"
import "./flow.css"

type BoxNode = Node<{
  box: Box
  across: boolean
  chosen: string | null
  pick: (id: string) => void
}>
/** A service is always on, and its dot is how it is. A script is not: what starts it is shown instead. */
function Mark({ starts }: { starts: Row["starts"] }) {
  if (starts === null)
    return el(
      "span",
      { className: "pipe-mark", "aria-hidden": true },
      el("span", { className: "pipe-dot rounded-full" }),
    )
  return el(
    "span",
    {
      className: "pipe-mark",
      role: "img",
      "aria-label": starts.words,
      title: starts.words,
      "data-starts": starts.by,
    },
    el(
      "svg",
      {
        viewBox: "0 0 20 20",
        fill: "none",
        stroke: "currentColor",
        strokeWidth: 1.8,
        strokeLinecap: "round",
        strokeLinejoin: "round",
        "aria-hidden": true,
      },
      ...shapesOf(starts.by).map(([tag, attrs], at) => el(tag, { key: at, ...attrs })),
    ),
  )
}

/** Where items come from, each by name with how it is; a press on one is about that one. */
function Sources({
  box,
  chosen,
  pick,
}: {
  box: Box
  chosen: string | null
  pick: (id: string) => void
}) {
  return el(
    "div",
    {
      className:
        "pipe-box pipe-sources flex h-full w-full flex-col overflow-hidden rounded-surface border border-line bg-fill",
      role: "group",
      "aria-label": box.title,
      "data-kind": box.kind,
      "data-dim": box.dim ? "" : undefined,
    },
    el(
      "span",
      { className: "flex min-h-0 flex-1 items-center px-3 text-11 text-muted" },
      box.title,
    ),
    ...box.rows.map((row) =>
      el(
        "button",
        {
          key: row.id,
          type: "button",
          className:
            "pipe-row flex w-full flex-none cursor-pointer items-center gap-1 border-t border-line px-3 text-left",
          "data-part": row.id,
          "data-tone": row.tone,
          "data-dim": row.dim && !box.dim ? "" : undefined,
          "data-change": row.change ?? undefined,
          "aria-pressed": chosen === row.id,
          title: row.title,
          onClick: () => pick(row.id),
        },
        el(Mark, { starts: row.starts }),
        el(
          "span",
          { className: "min-w-0 flex-1 truncate-1 text-12 font-medium text-strong" },
          row.title,
        ),
        row.detail !== "" &&
          el("span", { className: "flex-none text-11 tabular text-muted" }, row.detail),
      ),
    ),
  )
}

function BoxView({ data: { box, across, chosen, pick } }: NodeProps<BoxNode>) {
  const handle = (type: "source" | "target", position: Position) =>
    el(Handle, { type, position, isConnectable: false })
  return el(
    Fragment,
    null,
    handle("target", across ? Position.Left : Position.Top),
    box.rows.length > 0
      ? el(Sources, { box, chosen, pick })
      : el(
          "button",
          {
            type: "button",
            className:
              "pipe-box flex h-full w-full cursor-pointer flex-col justify-center gap-px rounded-surface border border-line bg-fill px-3 text-left",
            "data-tone": box.tone,
            "data-kind": box.kind,
            "data-part": box.id,
            "data-dim": box.dim ? "" : undefined,
            "data-change": box.change ?? undefined,
            "aria-pressed": chosen === box.id,
            title: box.title,
            onClick: () => pick(box.id),
          },
          el("span", { className: "truncate-1 text-11 text-muted" }, box.word),
          el("span", { className: "truncate-1 text-13 font-medium text-strong" }, box.title),
          box.detail !== "" &&
            el(
              "span",
              { className: "pipe-detail truncate-1 text-11 tabular text-muted" },
              box.detail,
            ),
        ),
    handle("source", across ? Position.Right : Position.Bottom),
  )
}

type WireEdge = Edge<{ wire: Wire; track: Track; across: boolean }>
function WireView({ data, markerEnd }: EdgeProps<WireEdge>) {
  const {
    wire,
    across,
    track: { path, label },
  } = data!
  return el(
    Fragment,
    null,
    el(BaseEdge, {
      path,
      ...(markerEnd ? { markerEnd } : {}),
      className: "pipe-wire",
      style: {
        opacity: wire.dim ? 0.25 : 1,
        ...(wire.change === "added"
          ? { stroke: "var(--good)" }
          : wire.change === "removed"
            ? { stroke: "var(--coral)", strokeDasharray: "4 4" }
            : wire.tells
              ? { strokeDasharray: "2 4" }
              : wire.held
                ? { stroke: "var(--warn)", strokeDasharray: "6 4" }
                : {}),
      },
    }),
    wire.label !== "" &&
      label !== null &&
      !wire.dim &&
      el(EdgeLabelRenderer, {
        children: el(
          "span",
          {
            className:
              "pipe-label absolute whitespace-nowrap rounded-chip bg-plate px-1 text-11 text-muted",
            style: {
              transform: `translate(${across ? "-50%" : "0"}, -50%) translate(${label.x}px, ${label.y}px)`,
            },
          },
          wire.label,
        ),
      }),
  )
}
const nodeTypes = { box: BoxView }
const edgeTypes = { wire: WireView }

export interface MapArgs extends Drawn {
  readonly chosen: string | null
}

function Map_({
  args,
  room,
  pick,
  ready,
}: {
  args: MapArgs
  room: number
  pick: (id: string) => void
  ready: () => void
}) {
  const [flow, setFlow] = useState<ReactFlowInstance<BoxNode, WireEdge> | null>(null)
  const spot = placed(args.boxes, args.wires, room)
  const nodes: BoxNode[] = args.boxes.map((box) => ({
    id: box.id,
    type: "box",
    position: spot.at.get(box.id)!,
    width: spot.wide,
    height: heightOf(box),
    measured: { width: spot.wide, height: heightOf(box) },
    focusable: false,
    data: { box, across: spot.across, chosen: args.chosen, pick },
  }))
  const edges: WireEdge[] = args.wires.map((wire, at) => ({
    id: `wire-${at}`,
    type: "wire",
    source: wire.from,
    target: wire.to,
    animated: wire.busy,
    focusable: false,
    markerEnd: { type: MarkerType.ArrowClosed, color: "var(--muted)" },
    data: { wire, track: spot.tracks[at]!, across: spot.across },
  }))
  const scale = Math.min(1, room / (spot.width + 8))
  // Laid out by its own numbers, so it need not be measured to fit. Again when
  // its boxes or its room change, never by a poll: a person's zoom stays.
  const layout = `${room}:${args.boxes.map((one) => one.id).join()}`
  useEffect(() => {
    if (!flow) return
    void flow
      .setViewport({ x: Math.max(4, (room - spot.width * scale) / 2), y: 12, zoom: scale })
      .then(ready)
  }, [flow, layout])
  return el(
    "div",
    { style: { height: Math.ceil(spot.height * scale) + 28 } },
    el(ReactFlow<BoxNode, WireEdge>, {
      nodes,
      edges,
      nodeTypes,
      edgeTypes,
      onInit: setFlow,
      proOptions: { hideAttribution: true },
      nodesDraggable: false,
      nodesConnectable: false,
      elementsSelectable: false,
      edgesFocusable: false,
      deleteKeyCode: null,
      zoomOnScroll: false,
      zoomOnDoubleClick: false,
      preventScrolling: false,
      panOnDrag: spot.across,
      minZoom: 0.2,
      maxZoom: 2,
    }),
  )
}

export function openMap(host: HTMLElement, pick: (id: string) => void) {
  const root = createRoot(host)
  let args: MapArgs = { boxes: [], wires: [], chosen: null }
  const ready = () => {
    host.dataset.ready = ""
    host.style.minHeight = ""
  }
  const draw = () => {
    if (args.boxes.length > 0) root.render(el(Map_, { args, room: host.clientWidth, pick, ready }))
  }
  let width = host.clientWidth
  const resize = new ResizeObserver(() => {
    if (host.clientWidth === width) return
    width = host.clientWidth
    draw()
  })
  resize.observe(host)
  return {
    render(next: MapArgs) {
      args = next
      draw()
    },
    unmount() {
      resize.disconnect()
      root.unmount()
    },
  }
}
