import type { Html } from "effect/ui/html"

type Drawn = readonly [tag: "path" | "circle" | "rect", attrs: Readonly<Record<string, string>>]

const line = (d: string): Drawn => ["path", { d }]
const ring = (cx: number, cy: number, r: number): Drawn => [
  "circle",
  { cx: `${cx}`, cy: `${cy}`, r: `${r}` },
]
const dot = (cx: number, cy: number, r = 1): Drawn => [
  "circle",
  { cx: `${cx}`, cy: `${cy}`, r: `${r}`, fill: "currentColor", stroke: "none" },
]
const box = (x: number, y: number, width: number, height: number, rx: number): Drawn => [
  "rect",
  { x: `${x}`, y: `${y}`, width: `${width}`, height: `${height}`, rx: `${rx}` },
]

/** A shape filled in the text colour, its corners kept soft by a thin line of its own. */
const solid = (d: string): Drawn => ["path", { d, fill: "currentColor", "stroke-width": ".6" }]

// Shapes several icons are made from.
const screen = box(2.8, 3.8, 14.4, 12.4, 3)
const bubble = line(
  "M10 3.6c-3.9 0-7 2.7-7 6 0 1.9 1 3.5 2.5 4.6l-.4 2.4 2.7-1.3c.7.2 1.4.3 2.2.3 3.9 0 7-2.7 7-6s-3.1-6-7-6Z",
)
const sheet = [
  line(
    "M11.4 3H6.6a2.2 2.2 0 0 0-2.2 2.2v9.6A2.2 2.2 0 0 0 6.6 17h6.8a2.2 2.2 0 0 0 2.2-2.2V7.2L11.4 3Z",
  ),
  line("M11.2 3.2v2.6c0 .9.7 1.6 1.6 1.6h2.6"),
]
const written = [...sheet, line("M7.4 10.6h5.2M7.4 13.6h3.4")]
const turnBack = line("M4.2 10a5.8 5.8 0 1 0 1.9-4.3L4.2 7.4M4.2 3.9v3.5h3.5")
const sliders = [
  line("M3.2 6.6h6.6M14 6.6h2.8M3.2 13.4H6M10.2 13.4h6.6"),
  ring(11.9, 6.6, 2),
  ring(8.1, 13.4, 2),
]
const shell = [screen, line("m6.2 8 2.2 2-2.2 2M10.6 12.2h3.2")]
const robot = [
  box(3.3, 6.6, 13.4, 9.8, 3.4),
  line("M10 6.4V4.6M7.6 10.6v1.6M12.4 10.6v1.6"),
  dot(10, 3.6, 1.1),
]
const wrench = line(
  "M12.9 3.5a4.3 4.3 0 0 0-5 5.7l-4.3 4.3a2.05 2.05 0 0 0 2.9 2.9l4.3-4.3a4.3 4.3 0 0 0 5.7-5l-2.4 2.4-2.5-.7-.7-2.5 2-2.8Z",
)

/**
 * Throne's icons, its own: lines of one weight on a 20-unit grid, ends round, corners as
 * soft as the controls they sit in, 2.8 units clear at each side. Drawn inline in the text
 * colour, as virtual nodes, so they take part in the view like any other markup.
 */
const icons = {
  sun: [
    ring(10, 10, 3.2),
    line(
      "M10 2.8v1.4M10 15.8v1.4M2.8 10h1.4M15.8 10h1.4M4.9 4.9l1 1M14.1 14.1l1 1M4.9 15.1l1-1M14.1 5.9l1-1",
    ),
  ],
  moon: [line("M16.6 11.4A6.8 6.8 0 1 1 8.6 3.4a5.4 5.4 0 0 0 8 8Z")],
  system: [
    ring(10, 10, 6.6),
    ["path", { d: "M10 3.4a6.6 6.6 0 0 1 0 13.2Z", fill: "currentColor", stroke: "none" }],
  ],
  check: [line("m4.6 10.6 3.5 3.5 7.3-8")],
  settings: sliders,
  chevron: [line("m8 5.4 4.6 4.6L8 14.6")],
  left: [line("M12 5.4 7.4 10l4.6 4.6")],
  // On to a page of its own.
  onward: [line("M4 10h12M11.2 5.2 16 10l-4.8 4.8")],
  prompt: [line("m4.6 5.6 4.4 4.4-4.4 4.4M10.8 14.4h5")],
  // Claude's channels and projects, drawn by the names Claude gives their icons.
  "chat-check": [box(3.4, 4.4, 11.2, 11.2, 2.4), line("m7 9.6 2.6 2.6 7-7.4")],
  "chat-mail": [box(3, 4.6, 14, 10.8, 2.4), line("m3.6 6.6 6.4 4.6 6.4-4.6")],
  "chat-edit": [line("M4 16l.8-3.4 8.4-8.4a1.8 1.8 0 0 1 2.6 2.6l-8.4 8.4L4 16Z")],
  "chat-plane": [line("m3 10.4 14-6.6-4.4 13-2.8-5-6.8-1.4ZM9.8 11.8 17 3.8")],
  "chat-chart": [line("M4.4 16.4v-4M10 16.4V7.6M15.6 16.4V3.6")],
  "chat-people": [
    box(4.6, 4, 5.4, 5.4, 2.7),
    line(
      "M2.8 16c.4-2.8 2.2-4.2 4.5-4.2s4.100 1.4 4.500 4.2M12.800 4.600a2.500 2.500 0 0 1 0 4.700M13.800 12c1.900.4 3.100 1.800 3.400 4",
    ),
  ],
  "chat-code": [box(2.8, 4, 14.4, 12, 2.4), line("m8 8-2.4 2.4L8 12.8M12 8l2.4 2.4-2.4 2.4")],
  "chat-home": [line("M3.4 9.4 10 3.600l6.600 5.800M5 8.600v7.800h10V8.600")],
  "chat-megaphone": [
    line("M3.4 8.200v3.600l2.400.4 8.800 3.600V4.200L5.800 7.800l-2.400.4ZM6.400 12.400l1 4"),
  ],
  "chat-note": [line("M4 5h12M4 8.400h12M4 11.800h8M4 15.200h10")],
  "chat-star": [
    line(
      "m10 3 2.100 4.400 4.800.6-3.500 3.300.9 4.700L10 13.700 5.700 16l.9-4.700L3.100 8l4.800-.6L10 3Z",
    ),
  ],
  "chat-globe": [
    box(3, 3, 14, 14, 7),
    line(
      "M3.200 10h13.600M10 3.200c2 2 2.900 4.200 2.900 6.800S12 14.800 10 16.800c-2-2-2.900-4.200-2.900-6.800S8 5.200 10 3.200Z",
    ),
  ],
  "chat-image": [
    box(3.2, 3.6, 13.6, 12.8, 2.6),
    line("m3.600 14 3.800-3.800 3 3 2.400-2.400 3.600 3.600"),
    dot(12.8, 7.2, 1.1),
  ],
  "chat-atom": [
    dot(10, 10, 1.3),
    line("M10 3c2.200 0 3.400 3.100 3.400 7S12.200 17 10 17s-3.400-3.100-3.400-7S7.800 3 10 3Z"),
    line(
      "M3.400 10c0-2.200 3-3.400 6.600-3.400s6.600 1.200 6.600 3.400-3 3.400-6.600 3.400S3.400 12.200 3.400 10Z",
    ),
  ],
  "chat-orbit": [
    box(6.6, 6.6, 6.8, 6.8, 3.4),
    line(
      "M5.400 7.200C3.800 8 2.800 9 2.800 10c0 1.900 3.200 3.400 7.200 3.400s7.200-1.500 7.200-3.400c0-1-1-2-2.600-2.800",
    ),
  ],
  "chat-keyboard": [
    box(2.6, 5.2, 14.8, 9.6, 2.2),
    line("M5.600 8.400h.1M8.500 8.400h.1M11.400 8.400h.1M14.300 8.400h.1M6.800 11.800h6.400"),
  ],
  "chat-ticket": [
    line(
      "M3 6.400c0-.8.6-1.400 1.400-1.400h11.200c.8 0 1.400.6 1.400 1.400v2a1.600 1.600 0 0 0 0 3.200v2c0 .8-.6 1.4-1.400 1.400H4.400c-.8 0-1.400-.6-1.400-1.400v-2a1.600 1.600 0 0 0 0-3.200v-2ZM12 5.400v9.200",
    ),
  ],
  // Claude's own monogram, for the main Duet channel.
  claude: [
    solid(
      "M6.19 1.5L6.92 1.57L7.26 1.84L8.35 4.34L9.83 7.2L10.08 8L10.22 7.82L10.67 2.73L10.92 2.11L11.51 1.75L11.92 1.98L12.22 2.45L11.33 7.5L11.69 7.27L13.49 4.95L14.74 3.61L15.03 3.39L15.74 3.39L16.28 4.18L16.06 5L13.78 7.95L13.24 9.02L17.81 8.18L18.42 8.45L18.49 8.73L18.26 9.3L12.74 10.57L13.94 10.75L17.6 10.91L18.19 11.27L18.49 11.66L18.47 12.09L17.56 12.5L12.67 11.39L16.65 15.14L16.74 15.57L16.56 15.84L16.28 15.84L15.19 15.02L12.76 12.98L12.65 13.11L14.6 16.02L14.72 16.84L14.58 17.09L14.19 17.23L13.72 17.16L12.6 15.59L10.85 12.86L10.31 18.07L10.08 18.34L9.67 18.5L9.15 18.2L8.92 17.68L9.94 12.32L7.33 15.8L6.22 17L5.78 17.27L5.28 17L5.33 16.52L5.62 16.09L8.99 11.86L8.97 11.73L4.44 14.66L3.63 14.77L3.28 14.45L3.33 13.93L3.53 13.73L4.85 12.82L8.12 11L8.26 10.8L8.17 10.66L2.24 10.43L1.88 10.34L1.51 9.86L1.56 9.59L1.88 9.39L8.28 9.82L8.1 9.57L3.22 6.25L2.92 5.89L2.83 5.16L3.24 4.7L4.03 4.75L8.06 7.82L8.19 7.73L5.62 3.23L5.44 2.3L5.9 1.66Z",
    ),
  ],
  chat: [bubble],
  // A crown in the bubble.
  feedback: [bubble, solid("M7.3 12.1 6.2 7.5l2.3 1.7L10 6.2l1.5 3 2.3-1.7-1.1 4.6Z")],
  terminal: shell,
  inbox: [
    line(
      "m3 11.2 1.9-5.4a2 2 0 0 1 1.9-1.4h6.4a2 2 0 0 1 1.9 1.4L17 11.2v2.6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2.6Z",
    ),
    line("M3.2 11.2h3.1c.5 0 .8.3 1 .7.4.9 1.4 1.5 2.7 1.5s2.3-.6 2.7-1.5c.2-.4.5-.7 1-.7h3.1"),
  ],
  // Now, throne's home: what needs the person.
  now: [
    line("M3.4 9.1 8.9 4.2a1.7 1.7 0 0 1 2.2 0l5.5 4.9"),
    line("M4.9 8v6.6a2 2 0 0 0 2 2h6.2a2 2 0 0 0 2-2V8M10 16.4v-3.2"),
  ],
  bots: robot,
  // Jobs: steps that run in order, on a schedule or a trigger.
  jobs: [
    box(3, 3, 5.6, 5.6, 1.8),
    box(11.4, 11.4, 5.6, 5.6, 1.8),
    line("M5.8 8.8v2.6a2.8 2.8 0 0 0 2.8 2.8h2.6"),
  ],
  asks: [bubble, line("M8.2 7.9a1.85 1.85 0 1 1 2.7 1.7c-.6.3-.9.6-.9 1.1"), dot(10, 12.5, 0.85)],
  gear: sliders,
  external: [
    line("M11.6 3.6h4.8v4.8M16.2 3.8 9.4 10.6"),
    line(
      "M8.6 4.6H5.8a2.2 2.2 0 0 0-2.2 2.2v7.4a2.2 2.2 0 0 0 2.2 2.2h7.4a2.2 2.2 0 0 0 2.2-2.2v-2.8",
    ),
  ],
  expand: [line("M11.8 3.6h4.6v4.6M8.2 16.4H3.6v-4.6M16.2 3.8l-4.8 4.8M3.8 16.2l4.8-4.8")],
  restore: [line("M16 8.4h-4.4V4M4 11.6h4.4V16M11.8 8.2l4.6-4.6M8.2 11.8l-4.6 4.6")],
  close: [line("m5.2 5.2 9.6 9.6M14.8 5.2l-9.6 9.6")],
  beside: [screen, line("M10 4v12")],
  below: [screen, line("M3 10h14")],
  // An agent's or a bot's header: its pane shown or put away, the side area where it sits.
  "pane-beside": [screen, line("M12.6 4v12")],
  "pane-below": [screen, line("M3 12h14")],
  // The rail, shown or put away.
  rail: [screen, line("M7.6 4v12")],
  search: [ring(9, 9, 5.3), line("m13 13 3.6 3.6")],
  keys: [
    box(2.4, 5.2, 15.2, 9.6, 2.6),
    line("M5.8 8.5h.01M8.6 8.5h.01M11.4 8.5h.01M14.2 8.5h.01M7.2 11.7h5.6"),
  ],
  // The headers' actions, one glyph each (their words are in the tooltip and the ⋯).
  enter: [line("M15.6 5.2v3.6a2.6 2.6 0 0 1-2.6 2.6H4.6M8.2 7.8l-3.6 3.6L8.2 15")],
  plus: [line("M10 4v12M4 10h12")],
  down: [line("M10 4v12M5.2 11.2 10 16l4.8-4.8")],
  microphone: [box(7.4, 2.8, 5.2, 9, 2.6), line("M4.6 9.6a5.4 5.4 0 0 0 10.8 0M10 15v2.4")],
  up: [line("M10 16V4M5.2 8.8 10 4l4.8 4.8")],
  locate: [ring(10, 10, 5), dot(10, 10, 1.5), line("M10 2.6V5M10 15v2.4M2.6 10H5M15 10h2.4")],
  download: [
    line("M10 3.4v8.8M6.2 8.6l3.8 3.8 3.8-3.8"),
    line("M3.6 13.4v.8A2.4 2.4 0 0 0 6 16.6h8a2.4 2.4 0 0 0 2.4-2.4v-.8"),
  ],
  split: [box(2.8, 4, 6, 12, 2), box(11.2, 4, 6, 12, 2)],
  changes: [...sheet, line("M10 9v3.4M8.3 10.7h3.4M8.3 14.4h3.4")],
  start: [line("M6.4 5.1c0-1 1.1-1.6 2-1.1l7.4 4.9c.8.5.8 1.7 0 2.2L8.4 16c-.9.5-2-.1-2-1.1V5.1Z")],
  stop: [box(4.8, 4.8, 10.4, 10.4, 2.6)],
  restart: [turnBack],
  park: [
    box(2.8, 3.8, 14.4, 3.8, 1.4),
    line("M4.2 7.8v6.4a2.2 2.2 0 0 0 2.2 2.2h7.2a2.2 2.2 0 0 0 2.2-2.2V7.8M8.2 11h3.6"),
  ],
  fork: [
    ring(5.6, 4.9, 1.7),
    ring(14.4, 4.9, 1.7),
    ring(10, 15.1, 1.7),
    line("M5.6 6.8v.6A2.4 2.4 0 0 0 8 9.8h4a2.4 2.4 0 0 0 2.4-2.4v-.6M10 9.8v3.4"),
  ],
  pin: [
    line(
      "M7.4 3.4h5.2M8 3.6v4.6l-2.2 2.6c-.5.6-.1 1.5.7 1.5h7c.8 0 1.2-.9.7-1.5L12 8.2V3.6M10 12.4v4.4",
    ),
  ],
  "close-agent": [line("M10 3.2v6M14 5.4a6.2 6.2 0 1 1-8 0")],
  // An agent or bot header's menu: every action that is not its view.
  menu: [line("M3.8 5.8h12.4M3.8 10h12.4M3.8 14.2h12.4")],
  // A chat's code block copy button, and the mark claude.ai puts on an artifact link.
  copy: [
    box(7, 7, 9.6, 9.6, 2.4),
    line("M13 4.6a2 2 0 0 0-1.6-1.2H5.6a2.2 2.2 0 0 0-2.2 2.2v5.8A2 2 0 0 0 4.6 13"),
  ],
  artifact: [
    line("M12.4 3H9a2 2 0 0 0-2 2v6.6a2 2 0 0 0 2 2h5a2 2 0 0 0 2-2V6.6L12.4 3Z"),
    line("M12.2 3.2v2c0 .9.6 1.5 1.4 1.5h2.2M4 6.8v7.6A2.6 2.6 0 0 0 6.6 17h5.6"),
  ],
  // A chat's app links (sms:, tel:, mailto:, facetime:), one glyph per app.
  browser: [
    ring(10, 10, 6.8),
    line("M3.2 10h13.6M10 3.2c-4.6 4.4-4.6 9.2 0 13.6 4.6-4.4 4.6-9.2 0-13.6"),
  ],
  "link-sms": [bubble],
  "link-tel": [
    line(
      "M6.9 3.4H5a1.8 1.8 0 0 0-1.8 1.9c.4 6.2 5.3 11.1 11.5 11.5a1.8 1.8 0 0 0 1.9-1.8v-1.9c0-.7-.4-1.3-1.1-1.5l-2-.6c-.6-.2-1.3 0-1.7.5l-.6.7a10.4 10.4 0 0 1-3.4-3.4l.7-.6c.5-.4.7-1.1.5-1.7l-.6-2a1.6 1.6 0 0 0-1.5-1.1Z",
    ),
  ],
  "link-mailto": [box(2.8, 4.4, 14.4, 11.2, 2.8), line("m3.6 6.4 5.2 4a2 2 0 0 0 2.4 0l5.2-4")],
  "link-facetime": [
    box(2.6, 5.2, 10.2, 9.6, 2.6),
    line("m12.8 9 3.2-2.1c.6-.4 1.4 0 1.4.7v4.8c0 .7-.8 1.1-1.4.7L12.8 11"),
  ],
  file: sheet,
  image: [screen, ring(7.2, 7.8, 1.4), line("m4.4 15.4 5.7-5a1.7 1.7 0 0 1 2.2 0l4.7 4.1")],
  docs: written,
  library: [line("M4 4.4v11.2M7.4 4.4v11.2M10.8 4.4v11.2M13.6 5l2.9 10.4")],
  // Connections: a plug and its lead.
  connections: [
    line(
      "M7.2 2.8v3.6M12.8 2.8v3.6M5.4 6.4h9.2a1.2 1.2 0 0 1 1.2 1.2v1.6a5.8 5.8 0 0 1-11.6 0V7.6a1.2 1.2 0 0 1 1.2-1.2ZM10 15v2.4",
    ),
  ],
  list: [
    line("M7.6 5.6h8.8M7.6 10h8.8M7.6 14.4h8.8"),
    dot(4.2, 5.6, 0.9),
    dot(4.2, 10, 0.9),
    dot(4.2, 14.4, 0.9),
  ],
  grid: [
    box(3.2, 3.2, 5.6, 5.6, 1.7),
    box(11.2, 3.2, 5.6, 5.6, 1.7),
    box(3.2, 11.2, 5.6, 5.6, 1.7),
    box(11.2, 11.2, 5.6, 5.6, 1.7),
  ],
  clock: [ring(10, 10, 6.8), line("M10 6.2V10l2.6 1.7")],
  // What something else sets off.
  trigger: [line("M11.4 3 4.9 11.2h4.7L8.6 17l6.5-8.2h-4.7l1-5.8Z")],
  history: [turnBack, line("M10 6.9V10l2.3 1.4")],
  "text-style": [line("M4.4 6.2V4.6h11.2v1.6M10 4.6v10.8M7.8 15.4h4.4")],
  table: [box(2.8, 3.8, 14.4, 12.4, 2.8), line("M3 8h14M3 12.1h14M10 8v8")],
  checklist: [line("m3.4 6 1.2 1.2 2.2-2.4M3.4 13.4l1.2 1.2 2.2-2.4M9.8 6.2h6.8M9.8 13.6h6.8")],
  more: [dot(4.6, 10, 1.15), dot(10, 10, 1.15), dot(15.4, 10, 1.15)],
  pen: [line("m12.6 4.5-7.9 7.9-1.1 4 4-1.1 7.9-7.9a2.05 2.05 0 0 0-2.9-2.9ZM11.2 5.9l2.9 2.9")],
  eye: [
    line("M2.6 10c1.5-3.1 4.3-5 7.4-5s5.9 1.9 7.4 5c-1.5 3.1-4.3 5-7.4 5s-5.9-1.9-7.4-5Z"),
    ring(10, 10, 2.3),
  ],
  outline: [
    line("M3.6 5.6h8.8M3.6 10h8.8M3.6 14.4h8.8"),
    dot(15.8, 5.6, 0.9),
    dot(15.8, 10, 0.9),
    dot(15.8, 14.4, 0.9),
  ],
  folder: [
    line(
      "M3 6.4a2 2 0 0 1 2-2h2.7c.5 0 1 .2 1.4.6l.9.9c.4.4.9.6 1.4.6H15a2 2 0 0 1 2 2v5.1a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6.4Z",
    ),
  ],
  "folder-open": [
    line(
      "M4.6 15.6A1.6 1.6 0 0 1 3 14V6.4a2 2 0 0 1 2-2h2.7c.5 0 1 .2 1.4.6l.9.9c.4.4.9.6 1.4.6H14a2 2 0 0 1 2 2V9",
    ),
    line(
      "M4.6 15.6h9.3a2 2 0 0 0 1.9-1.4l1.3-3.6A1.2 1.2 0 0 0 16 9H7.4a2 2 0 0 0-1.9 1.4l-1.7 4.8",
    ),
  ],
  // A chat's tool calls, one glyph per kind.
  "tool-command": shell,
  "tool-read": written,
  "tool-edit": [
    line("M8.4 17H6.6a2.2 2.2 0 0 1-2.2-2.2V5.2A2.2 2.2 0 0 1 6.6 3h4.8l3.4 3.4"),
    line("m15.7 9.6-4.6 4.6-.6 2.4 2.4-.6 4.6-4.6a1.27 1.27 0 0 0-1.8-1.8Z"),
  ],
  "tool-write": [...sheet, line("M10 9.4v4.8M7.6 11.8h4.8")],
  "tool-list": [
    line(
      "M8.2 15.5H5a2 2 0 0 1-2-2V6.4a2 2 0 0 1 2-2h2.7c.5 0 1 .2 1.4.6l.9.9c.4.4.9.6 1.4.6H15a2 2 0 0 1 2 2v.7",
    ),
    ring(12.8, 12.8, 2.5),
    line("m14.7 14.7 2 2"),
  ],
  "tool-web": [
    ring(10, 10, 6.7),
    line(
      "M3.4 10h13.2M10 3.4c1.8 1.9 2.7 4.1 2.7 6.6s-.9 4.7-2.7 6.6c-1.8-1.9-2.7-4.1-2.7-6.6S8.2 5.3 10 3.4Z",
    ),
  ],
  "tool-subagent": robot,
  "tool-todos": [
    box(3.2, 3.8, 4.4, 4.4, 1.4),
    line("m3.4 13.6 1.3 1.3 2.5-2.7M10.4 6h6.2M10.4 13.6h6.2"),
  ],
  "tool-mcp": [
    line("M7.4 3.2v3.4M12.6 3.2v3.4M10 14.2V17M5.2 6.8h9.6v2.4a4.8 4.8 0 0 1-9.6 0V6.8Z"),
  ],
  "tool-other": [wrench],
  channel: [
    dot(10, 10, 1.4),
    line(
      "M7.2 12.8a4 4 0 0 1 0-5.6M12.8 7.2a4 4 0 0 1 0 5.6M4.9 15.1a7.2 7.2 0 0 1 0-10.2M15.1 4.9a7.2 7.2 0 0 1 0 10.2",
    ),
  ],
  tools: [wrench],
  machine: [box(2.8, 3.6, 14.4, 9.8, 2.6), line("M10 13.6v3M6.8 16.6h6.4")],
  calendar: [box(3.2, 4.2, 13.6, 12.4, 2.8), line("M3.4 8.2h13.2M7 2.8v2.6M13 2.8v2.6")],
  ai: [
    line(
      "M8.8 3.6c.5 3.4 2 4.9 5.4 5.4-3.4.5-4.9 2-5.4 5.4-.5-3.4-2-4.9-5.4-5.4 3.4-.5 4.9-2 5.4-5.4Z",
    ),
    line(
      "M15 12.4c.2 1.5.9 2.2 2.4 2.4-1.5.2-2.2.9-2.4 2.4-.2-1.5-.9-2.2-2.4-2.4 1.5-.2 2.2-.9 2.4-2.4Z",
    ),
  ],
} as const satisfies Record<string, ReadonlyArray<Drawn>>

export type IconName = keyof typeof icons

/** An icon's shapes, for what is not drawn with Html: the pipeline's map. */
export const shapesOf = (name: IconName): ReadonlyArray<Drawn> => icons[name]

/** `small`: beside 11 to 13px words, or in a control of that size. */
export const Icon = <M>(h: Html.H<M>, name: IconName, how: { readonly small?: boolean } = {}) =>
  h.svg
    .class("glyph", how.small === true && "glyph-small", `glyph-${name}`)
    .attrs({
      viewBox: "0 0 20 20",
      width: "18",
      height: "18",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.4",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
    })
    .children(
      ...(icons[name] as ReadonlyArray<Drawn>).map(([tag, attrs]) =>
        (h[tag] as Html.H<M>["path"]).attrs({ ...attrs }),
      ),
    )

export const modeIcon = { system: "system", light: "sun", dark: "moon" } as const satisfies Record<
  string,
  IconName
>
