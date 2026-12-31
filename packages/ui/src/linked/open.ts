// The same page in an ordinary browser, served by the site (web.html).
import { hostedRoute } from "./address.ts"
import { start } from "./page.ts"
import { acceptGuest, setupMachine } from "./gate.ts"
import { joinGuest, setupOrder, web } from "./web.ts"

const query = new URL(location.href).searchParams
const route = hostedRoute(location.pathname)
const open = route !== null && route.slug === undefined
const setup = open && (query.has("prepare") || query.has("enrol"))
const adding = open && query.get("add") === "1"
const fragment = location.hash.startsWith("#join=")
  ? location.hash.slice(6)
  : setup || adding
    ? null
    : sessionStorage.getItem("throne-join")
if (fragment && open) {
  history.replaceState(null, "", location.pathname)
  sessionStorage.removeItem("throne-join")
  void acceptGuest(fragment, web, joinGuest)
} else if (setup) {
  void setupMachine(query, setupOrder).then((machine) => {
    if (!machine) return
    history.replaceState(null, "", location.pathname)
    return start(web, machine)
  })
} else void start(web)
