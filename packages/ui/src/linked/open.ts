// The same page in an ordinary browser, served by the site (web.html).
import { start } from "./page.ts"
import { setupMachine } from "./gate.ts"
import { setupOrder, web } from "./web.ts"

const query = new URL(location.href).searchParams
if (query.has("prepare") || query.has("enrol")) {
  void setupMachine(query, setupOrder).then((machine) => {
    if (!machine) return
    history.replaceState(null, "", location.pathname)
    return start(web, machine)
  })
} else void start(web)
