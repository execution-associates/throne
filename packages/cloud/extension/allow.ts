// The window that asks for a site which an agent wants and the list has not.
import { change, settings } from "./kept.ts"

const of = new URLSearchParams(location.search)
const site = of.get("site") ?? ""
document.querySelector("#site")!.textContent = site
document.querySelector("#agent")!.textContent = `"${of.get("agent") ?? "An agent"}" in Throne`
let said = false
const say = async (answer: string) => {
  if (said) return
  said = true
  if (answer === "read" || answer === "act")
    await change({ sites: { ...(await settings()).sites, [site]: answer } })
  await chrome.runtime.sendMessage({ answered: site, no: answer === "no" })
  close()
}
for (const button of document.querySelectorAll("button")) {
  // It may open under a click that was meant for something else.
  button.disabled = true
  setTimeout(() => (button.disabled = false), 800)
  button.addEventListener("click", (event) => event.isTrusted && void say(button.id))
}
addEventListener("pagehide", () => void say("no"))
