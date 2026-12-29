// Reading a public web page as text. What it says was written by strangers.
export interface Page {
  readonly url: string
  readonly status: number
  readonly type: string
  readonly text: string
}
/**
 * How much of a page is read, and how much of its words goes to the machine. More than it keeps
 * (turns.ts): it hides what is secret before it cuts, or half of a secret could stand at the cut.
 */
const mostBytes = 4 * 1024 * 1024
const mostText = 200_000

const drawnBy = "p,div,li,tr,br,h1,h2,h3,h4,h5,section,article,table,dt,dd,blockquote,pre"

/** Follows an address, each step looked at like the first, and reads what is there. */
export async function readPage(
  address: string,
  isPublic: (url: URL) => boolean,
  get: (request: Request) => Promise<Response>,
): Promise<Page> {
  let url = URL.parse(address)
  for (let hop = 0; hop < 6; hop++) {
    if (!url || !isPublic(url) || url.username !== "" || url.password !== "")
      throw new Error("only a public http or https address can be read")
    const got = await get(
      new Request(url, {
        redirect: "manual",
        signal: AbortSignal.timeout(20_000),
        headers: { accept: "text/html,text/*,application/json;q=0.9,*/*;q=0.5" },
      }),
    )
    const to = got.headers.get("location")
    if (got.status >= 300 && got.status < 400 && to) {
      await got.body?.cancel()
      url = URL.parse(to, url)
      continue
    }
    const type = got.headers.get("content-type") ?? ""
    const page = { url: url.href, status: got.status, type }
    if (!/text|html|json|xml|javascript/.test(type) || !got.body) {
      await got.body?.cancel()
      return { ...page, text: `(a file of the type ${type || "it does not say"}: not read)` }
    }
    const text = /html/.test(type) ? await wordsOf(cut(got), url) : await cut(got).text()
    return {
      ...page,
      text: text.length > mostText ? `${text.slice(0, mostText)}\n\n(cut here)` : text,
    }
  }
  throw new Error("it sends one on without end")
}

/** The response, ended where it is longer than is read. */
function cut(got: Response): Response {
  let left = mostBytes
  return new Response(
    got.body!.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(bytes, into) {
          into.enqueue(bytes.subarray(0, left))
          left -= bytes.length
          if (left <= 0) into.terminate()
        },
      }),
    ),
  )
}

/** A page's words, a line for each block, and where its links lead. */
async function wordsOf(got: Response, at: URL): Promise<string> {
  const parts: string[] = []
  let size = 0
  let hidden = 0
  const add = (text: string) => {
    if (hidden > 0 || size > mostText * 3) return
    parts.push(text)
    size += text.length
  }
  const read = new HTMLRewriter()
    .on("title", { element: (one) => one.onEndTag(() => add("\n\n")) })
    .on("script,style,noscript,svg,template,iframe", {
      element(one) {
        hidden++
        one.onEndTag(() => void hidden--)
      },
    })
    .on(drawnBy, {
      element: ({ tagName }) =>
        add(
          /^h\d$/.test(tagName)
            ? `\n\n${"#".repeat(Number(tagName[1]))} `
            : tagName === "li"
              ? "\n- "
              : "\n",
        ),
    })
    .on("td,th", { element: () => add(" | ") })
    .on("a[href]", {
      element(one) {
        const to = URL.parse(one.getAttribute("href") ?? "", at)
        if (!to || !/^https?:$/.test(to.protocol)) return
        to.hash = ""
        if (to.href !== at.href) one.onEndTag(() => add(` (${to.href}) `))
      },
    })
    // Every word: many a page has no body tag.
    .onDocument({ text: (one) => add(one.text) })
    .transform(got)
  await read.arrayBuffer()
  return plain(parts.join(""))
    .replaceAll(/[ \t\r\f]+/g, " ")
    .replaceAll(/ ?\n ?/g, "\n")
    .replaceAll(/\n{3,}/g, "\n\n")
    .trim()
}

const named: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  rsquo: "’",
  lsquo: "‘",
  ldquo: "“",
  rdquo: "”",
}
const plain = (text: string) =>
  text.replaceAll(/&(#x?[\da-f]+|\w+);/gi, (all, name: string) => {
    if (!name.startsWith("#")) return named[name.toLowerCase()] ?? all
    const code = /^#x/i.test(name) ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1))
    return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : all
  })
