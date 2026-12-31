// The same page in an ordinary browser, served by the site (web.html).
import { start } from "./page.ts"
import { acceptGuest, setupMachine } from "./gate.ts"
import { joinGuest, setupOrder, web } from "./web.ts"

const query = new URL(location.href).searchParams
const setup = query.has("prepare") || query.has("enrol")
const adding = query.get("add") === "1"
const fragment = location.hash.startsWith("#join=")
  ? location.hash.slice(6)
  : setup || adding
    ? null
    : sessionStorage.getItem("throne-join")
if (fragment) {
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
