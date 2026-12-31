// The desktop app's own page for machines behind a site (linked.html): the same App as throne's
// page (main.ts), bundled in the app, over the link instead of a connection of its own. Neither
// the site nor a machine serves any of its code.
import { startAnew } from "../machines/anew.ts"
import "@xterm/xterm/css/xterm.css"
import "../app.css"
import "../fonts.css"
import "./linked.css"
import { linksToBrowser } from "../desktop.ts"
import { followMedia } from "../embed/media.ts"
import { atmosphere } from "../spindrift/atmosphere.ts"
import { followKeyboard } from "../ui/keyboard.ts"
import { longPressMenus } from "../ui/longPress.ts"
import { focusUnderOutsidePress } from "../ui/pressThrough.ts"
import { runFront } from "../machines/front.ts"
import { openCloud } from "../machines/cloud.ts"
import { openLinks } from "../machines/links.ts"
import { Machines, steady } from "../machines/machines.ts"
import { setAdd } from "../machines/commands.ts"
import { choose, letAssistantIn, nameIt, uncover } from "./gate.ts"
import type { Chosen, Host } from "./host.ts"

/** The machine this tab has open, for when it is loaded anew. */
const openKey = "throne-open-machine"
/** What the person calls their machines, and their order. */
const keptKey = "throne-machines"

/** What the page does once, whichever machine is in front. */
const once = () => {
  focusUnderOutsidePress()
  followKeyboard()
  longPressMenus()
  linksToBrowser()
}

/** A file of the machine's, saved: its address is nothing a browser could go to. */
const followDownloads = () =>
  document.addEventListener(
    "click",
    (event) => {
      const anchor = (event.target as Element | null)?.closest?.("a[href]")
      if (!(anchor instanceof HTMLAnchorElement)) return
      const url = new URL(anchor.href)
      if (url.host !== location.host || !url.pathname.startsWith("/api/")) return
      event.preventDefault()
      event.stopPropagation()
      void steady()
        .fetch(url)
        .then(async (answer) => {
          if (!answer.ok) return
          const save = document.createElement("a")
          save.href = URL.createObjectURL(await answer.blob())
          save.download =
            anchor.download || url.searchParams.get("path")?.split("/").at(-1) || "file"
          save.click()
          setTimeout(() => URL.revokeObjectURL(save.href), 60_000)
        })
    },
    true,
  )

/** Shows a machine's throne in this page, once the person has chosen and opened one. */
export const start = async (host: Host, enrolled?: Chosen) => {
  ;(globalThis as { __throneLinked?: boolean }).__throneLinked = true
  Reflect.deleteProperty(window, "PushManager")
  atmosphere()
  // Where an assistant's sign-in sends the browser, to be let into a machine from here.
  const request = host.assistants && new URL(location.href).searchParams.get("request")
  if (request) return void (await letAssistantIn(host, request))
  // Until a machine is open, there is only the list to leave (machines/links.ts has the rest).
  host.onSignedOut?.(() => location.assign("/"))
  host.onAnother?.(startAnew)
  // For the browser's other tabs, which hear of it.
  if (host.signIn.at === "here") void host.signIn.who().catch(() => undefined)
  // An explicit add link takes precedence over both a remembered machine and the cloud.
  if (
    !enrolled &&
    host.name === "browser" &&
    new URL(location.href).searchParams.get("add") === "1"
  ) {
    enrolled = await choose(host, null, {
      adding: true,
      words: "Back to Machines",
      press: () => location.replace("/machines"),
    }).catch(() => undefined)
    if (!enrolled) return
    history.replaceState(null, "", location.pathname)
  }
  const last = sessionStorage.getItem(openKey)
  const given = await host.cloud?.about().catch(() => null)
  const machine =
    enrolled ??
    (given && (last === null || last === given.id)
      ? undefined
      : await choose(
          host,
          last || null,
          given ? { words: `Open ${given.name}`, press: () => undefined } : undefined,
        ).catch(() => undefined))
  sessionStorage.setItem(openKey, machine?.id ?? given!.id)
  const leave = () => {
    // Empty: this tab has none open, and shows the list.
    sessionStorage.setItem(openKey, "")
    history.replaceState(null, "", location.pathname)
    location.reload()
  }
  // This browser's own: the site has no place for it yet.
  const all = new Machines({
    load: async () =>
      JSON.parse(localStorage.getItem(keptKey) ?? "null") ?? { order: [], names: {} },
    save: async (kept) => localStorage.setItem(keptKey, JSON.stringify(kept)),
  })
  await all.load()
  let front: ReturnType<typeof runFront> | undefined
  // The first word from the machine in front starts the app.
  const opened = () => {
    if (front) return
    if (!location.hash.startsWith("#/")) history.replaceState(null, "", "#/now")
    once()
    front = runFront(all, {
      came: (id) => {
        sessionStorage.setItem(openKey, id)
        links.inFront(id)
        cloud?.inFront(id)
      },
    })
  }
  const links = await openLinks(host, all, {
    first: machine,
    leave,
    signedOut: () => {
      sessionStorage.removeItem(openKey)
      // The site's front page, where somebody signs in again; the app asks for its site itself.
      if (host.name === "browser") location.assign("/")
      else leave()
    },
    opened,
    lockToo: () => cloud?.lock(),
  })
  const cloud =
    host.cloud && given
      ? openCloud(host.cloud, given, host, all, {
          opened,
          leave,
          signOut: links.signOut,
          lock: links.lock,
        })
      : undefined
  if (cloud && !machine) {
    all.bringForward(cloud.id)
    cloud.inFront(cloud.id)
  }
  followMedia(() => "", "This page runs on the machine's own throne only.")
  followDownloads()
  for (const kind of ["pointerdown", "keydown", "wheel"] as const)
    window.addEventListener(
      kind,
      (event) => {
        if (!event.isTrusted) return
        links.touch()
        cloud?.touch()
      },
      {
        capture: true,
        passive: true,
      },
    )
  setAdd(() => {
    if (host.name === "browser") return location.assign("/open/?add=1")
    void (async () => {
      // The machines' own covers wait until this is done with.
      links.aside(true)
      cloud?.aside(true)
      const chosen = await choose(host, null, {
        words: `Back to ${all.front()?.name ?? "Throne"}`,
        press: () => undefined,
      }).catch(() => undefined)
      if (chosen && !all.get(chosen.id)) {
        const called = await nameIt(chosen.name)
        if (called !== chosen.name) all.rename(chosen.id, called)
      }
      uncover()
      links.aside(false)
      cloud?.aside(false)
      if (chosen) await links.add(chosen)
    })()
  })
  void cloud?.begin()
  links.begin()
}
