// A pipeline's map, drawn with React Flow. Loaded only when a map opens
// (PipelineView.ts). A press on a box is an event of the element it is in.
import {
  Controls,
  type Edge,
  EdgeLabelRenderer,
  BaseEdge,
  type EdgeProps,
  getBezierPath,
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
import { type Box, boxSize, type Drawn, placed, type Wire } from "./pipeline-map.ts"
import "./flow.css"

const fit = { maxZoom: 1, padding: 0.04 }

type BoxNode = Node<{ box: Box; across: boolean; chosen: boolean; pick: () => void }>
function BoxView({ data: { box, across, chosen, pick } }: NodeProps<BoxNode>) {
  const handle = (type: "source" | "target", position: Position) =>
    el(Handle, { type, position, isConnectable: false })
  return el(
    Fragment,
    null,
    handle("target", across ? Position.Left : Position.Top),
    el(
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
        "aria-pressed": chosen,
        title: box.title,
        onClick: pick,
      },
      el("span", { className: "truncate-1 text-11 text-muted" }, box.word),
      el("span", { className: "truncate-1 text-13 font-medium text-strong" }, box.title),
      box.detail !== "" &&
        el("span", { className: "pipe-detail truncate-1 text-11 tabular text-muted" }, box.detail),
    ),
    handle("source", across ? Position.Right : Position.Bottom),
  )
}

type WireEdge = Edge<{ wire: Wire }>
function WireView({ data, markerEnd, ...at }: EdgeProps<WireEdge>) {
  const { wire } = data!
  const [path, x, y] = getBezierPath(at)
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
            : wire.held
              ? { stroke: "var(--warn)", strokeDasharray: "6 4" }
              : {}),
      },
    }),
    wire.label !== "" &&
      !wire.dim &&
      el(EdgeLabelRenderer, {
        children: el(
          "span",
          {
            className:
              "pipe-label absolute whitespace-nowrap rounded-chip bg-plate px-1 text-11 text-muted",
            style: { transform: `translate(-50%, -50%) translate(${x}px, ${y}px)` },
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
    ...boxSize,
    measured: boxSize,
    focusable: false,
    data: { box, across: spot.across, chosen: args.chosen === box.id, pick: () => pick(box.id) },
  }))
  const edges: WireEdge[] = args.wires.map((wire, at) => ({
    id: `wire-${at}`,
    type: "wire",
    source: wire.from,
    target: wire.to,
    animated: wire.busy,
    focusable: false,
    markerEnd: { type: MarkerType.ArrowClosed, color: "var(--muted)" },
    data: { wire },
  }))
  // Refitted when its boxes or its room change, never by a poll: a person's zoom stays.
  const layout = `${room}:${args.boxes.map((one) => one.id).join()}`
  useEffect(() => {
    if (!flow) return
    const frame = requestAnimationFrame(() => void flow.fitView(fit).then(ready))
    return () => cancelAnimationFrame(frame)
  }, [flow, layout])
  const scale = Math.min(1, room / (spot.width * 1.08))
  return el(
    "div",
    { style: { height: Math.min(1400, Math.max(180, spot.height * scale * 1.08 + 24)) } },
    el(
      ReactFlow<BoxNode, WireEdge>,
      {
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
        preventScrolling: false,
        panOnDrag: room >= 700,
        minZoom: 0.2,
        maxZoom: 2,
      },
      room >= 700 &&
        el(Controls, {
          className:
            "overflow-hidden rounded-control border border-faint bg-plate text-muted max-md:hidden",
          orientation: "horizontal",
          showInteractive: false,
          fitViewOptions: fit,
        }),
    ),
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
