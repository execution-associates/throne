// The window that asks for a site which an agent wants and the list has not.
import { grant } from "./kept.ts"

const of = new URLSearchParams(location.search)
const site = of.get("site") ?? ""
document.querySelector("#site")!.textContent = site
document.querySelector("#agent")!.textContent = `"${of.get("agent") ?? "An agent"}" in Throne`
const request = of.get("request") ?? ""
let said = false
const say = async (answer: string) => {
  if (said) return
  said = true
  // Chrome asks as well, and its own no is one.
  const yes =
    (answer === "read" || answer === "act") &&
    (await grant({ site, reach: answer, request }).catch(() => false))
  await chrome.runtime.sendMessage({ answered: site, request, no: !yes })
  close()
}
for (const button of document.querySelectorAll("button")) {
  // It may open under a click that was meant for something else.
  button.disabled = true
  setTimeout(() => (button.disabled = false), 800)
  button.addEventListener("click", (event) => event.isTrusted && void say(button.id))
}
// The service worker may go to sleep before its timer fires.
setTimeout(() => close(), 90_000)
addEventListener("pagehide", () => void say("no"))
