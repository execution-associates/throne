// Who asks a cloud machine for something, and what of it is refused before any of throne sees it.
// The address says who (address.ts); the rest is a browser's own word for where a request is from,
// which no page can say otherwise.
import { refuseCrossSite } from "../../server/src/guard.ts"
import type { Admitted } from "../../server/src/http.ts"
import { pageFilesPath } from "../../server/src/page-assets.ts"
import { askerOf, guestAsks, ownFrame } from "./address.ts"

export interface Place {
  /** This machine's id. */
  readonly machine: string
  /** The site's own origin, whose page alone is the person's. */
  readonly site: string
  /** Where its frames are loaded from; `site` itself where they have no place of their own. */
  readonly pages: string
}

const refused = () => Response.json({ error: "not found" }, { status: 404 })

/** What was asked, as throne's own routes take it, or the refusal of it. */
export function asked(request: Request, place: Place): Admitted | Response {
  const url = new URL(request.url)
  const asker = askerOf(url)
  // Of this machine a guest reaches one thing, which is theirs alone (machine.ts).
  if (asker === "guest")
    return guestAsks(url)
      ? (refuseCrossSite(request, new URL(place.site).host) ?? { request, url, caller: undefined })
      : refused()
  // A frame's address names the machine, which the page's own token and paths know nothing of.
  if (url.pathname.startsWith(pageFilesPath)) {
    const own = ownFrame(url.pathname, place.machine)
    // Nobody is signed in where the frames have an origin of their own, and the site has none.
    if (own === undefined || (asker !== "nobody" && place.pages !== place.site)) return refused()
    url.pathname = own
    return {
      request: new Request(url, request),
      url,
      caller: asker === "nobody" ? undefined : { email: "", commonName: "" },
    }
  }
  if (asker === "nobody")
    return url.pathname.startsWith("/hooks/") ? { request, url, caller: undefined } : refused()
  const cross = refuseCrossSite(request, new URL(place.site).host)
  if (cross) return cross
  return {
    request,
    url,
    caller: { email: "", commonName: "" },
    link: true,
    // Its page's own request, and no program's that holds the same cookie by chance: every browser
    // says this of each request, and no script in it can.
    ...(asker === "person" && request.headers.get("sec-fetch-site") === "same-origin"
      ? { person: true as const }
      : {}),
  }
}
