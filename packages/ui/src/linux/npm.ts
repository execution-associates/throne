// npm's registry for the Linux in this browser. It is behind Cloudflare, whose addresses the machine's
// relay can't reach (cloud/src/shell/relay.ts), and it lets any page read it: so this browser reads it,
// as itself and for nobody. A program there asks http://registry.npmjs.org, which goes no further than
// this worker, and from here on it is HTTPS as the browser has it. What it asks by HTTPS itself goes to
// the relay as any other line does, with the program's own look at the certificate.
export const registry = "registry.npmjs.org"
/** An answer is no larger, unpacked, and takes no longer. Packages of a hundred megabytes are rare. */
const mostBytes = 200 << 20
const mostMs = 120_000

/**
 * What the registry says of a package names its archives by HTTPS. npm asks for them where it asked for
 * the rest, and writes the address into the project as it was; others go to the address that they read.
 */
const byNpm = /^npm\//
/** A header that a browser sends along without asking the registry first, which would say no. */
const plain = (value: string) =>
  // oxlint-disable-next-line no-control-regex
  value.length <= 128 && !/[\u0000-\u0008\u000a-\u001f\u007f"():<>?@[\\\]{}]/.test(value)

/** Reads and nothing else: no sign-in, token or cookie goes along, whatever the program sent. */
export async function readRegistry(
  request: Request,
  limits = { bytes: mostBytes, ms: mostMs },
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD")
    return new Response("npm's registry is only read from here\n", { status: 405 })
  const { pathname, search } = new URL(request.url)
  const accept = request.headers.get("accept") ?? ""
  const over = AbortSignal.any([request.signal, AbortSignal.timeout(limits.ms)])
  const answer = await fetch(`https://${registry}${pathname}${search}`, {
    method: request.method,
    headers: accept !== "" && plain(accept) ? { accept } : {},
    credentials: "omit",
    referrerPolicy: "no-referrer",
    redirect: "error",
    signal: over,
  })
  let left = limits.bytes
  const body = answer.body?.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(bytes, to) {
        left -= bytes.length
        if (left < 0) to.error(new Error("that is too large"))
        else to.enqueue(bytes)
      },
    }),
  )
  const type = answer.headers.get("content-type") ?? "application/json"
  const said =
    request.method === "HEAD"
      ? null
      : /json/.test(type) && !byNpm.test(request.headers.get("user-agent") ?? "")
        ? (await new Response(body).text()).replaceAll(
            `"tarball":"https://${registry}/`,
            `"tarball":"http://${registry}/`,
          )
        : body
  // Its length is left out: that is of the answer as it was packed on the way.
  return new Response(said, { status: answer.status, headers: { "content-type": type } })
}

/**
 * Where each tool is told of it, once, in the person's own settings: a project's, which may name
 * another registry, come before these.
 */
export const settings = `
[ -e ~user/.npmrc ] || echo 'registry=http://${registry}/' > ~user/.npmrc
[ -e ~user/.yarnrc.yml ] || printf '%s\\n' 'npmRegistryServer: "http://${registry}"' 'unsafeHttpWhitelist: ["${registry}"]' > ~user/.yarnrc.yml
chown user: ~user/.npmrc ~user/.yarnrc.yml`
