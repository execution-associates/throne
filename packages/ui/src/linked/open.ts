// The same page in an ordinary browser, served by the site (web.html).
import { start } from "./page.ts"
import { acceptGuest } from "./gate.ts"
import { joinGuest, web } from "./web.ts"

const fragment = location.hash.startsWith("#join=")
  ? location.hash.slice(6)
  : sessionStorage.getItem("throne-join")
if (fragment) {
  history.replaceState(null, "", location.pathname)
  sessionStorage.removeItem("throne-join")
  void acceptGuest(fragment, web, joinGuest)
} else void start(web)
