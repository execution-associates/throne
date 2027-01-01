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
import { keepInStep } from "../ui/inStep.ts"
import { followKeyboard } from "../ui/keyboard.ts"
import { longPressMenus } from "../ui/longPress.ts"
import { focusUnderOutsidePress } from "../ui/pressThrough.ts"
import { runFront } from "../machines/front.ts"
import { openCloud } from "../machines/cloud.ts"
import { openLinks } from "../machines/links.ts"
import { Machines, steady } from "../machines/machines.ts"
import { setAdd } from "../machines/commands.ts"
import { hostedRoute, machinePath } from "./address.ts"
import { choose, letAssistantIn, missingMachine, nameIt, uncover } from "./gate.ts"
import type { Address, Chosen, Host } from "./host.ts"

/** The machine this tab has open, for when it is loaded anew. */
const openKey = "throne-open-machine"
/** What the person calls their machines, and their order. */
const keptKey = "throne-machines"

/** What the page does once, whichever machine is in front. */
const once = () => {
  focusUnderOutsidePress()
  followKeyboard()
  keepInStep()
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
  const route = host.addresses ? hostedRoute(location.pathname) : undefined
  if (route === null) return missingMachine()
  // Where an assistant's sign-in sends the browser, to be let into a machine from here.
  const request =
    host.assistants &&
    route?.slug === undefined &&
    new URL(location.href).searchParams.get("request")
  if (request) return void (await letAssistantIn(host, request))
  // Until a machine is open, there is only the list to leave (machines/links.ts has the rest).
  host.onSignedOut?.(() => location.assign("/"))
  host.onAnother?.(startAnew)
  // For the browser's other tabs, which hear of it.
  if (host.signIn.at === "here") void host.signIn.who().catch(() => undefined)
  // An explicit add link takes precedence over both a remembered machine and the cloud.
  if (
    !enrolled &&
    route?.slug === undefined &&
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
  // Resolve a site's address to an id. Only a locally paired machine or the site's own
  // cloud machine can open. Never take a deep link to the tab's last machine by default.
  let addresses: ReadonlyArray<Address> = []
  const refresh = async () => {
    addresses = (await host.addresses?.()) ?? []
  }
  if (route?.slug) {
    try {
      await refresh()
    } catch (error) {
      if (error instanceof Error && error.message === "signed-out") {
        const to = location.pathname + location.search + location.hash
        return location.assign(`/api/signin/start?to=${encodeURIComponent(to)}`)
      }
      return missingMachine()
    }
  }
  const target = addresses.find((one) => one.slug === route?.slug)
  const last = target?.machineId ?? sessionStorage.getItem(openKey)
  const given = await host.cloud?.about().catch(() => null)
  if (given && !machinePath(given.slug)) return missingMachine()
  if (route?.slug && !target) return missingMachine()
  if (target?.cloud && (!given || target.machineId !== given.id || target.slug !== given.slug))
    return missingMachine()
  const machine =
    enrolled ??
    (given && (last === null || last === given.id)
      ? undefined
      : await choose(
          host,
          last || null,
          given ? { words: `Open ${given.name}`, press: () => undefined } : undefined,
        ).catch(() => undefined))
  const first = machine?.id ?? given!.id
  sessionStorage.setItem(openKey, first)
  const path = (id: string) => {
    if (given && id === given.id) return machinePath(given.slug)!
    const address = addresses.find((one) => !one.cloud && one.machineId === id)
    return (address && machinePath(address.slug)) ?? "/open/"
  }
  if (host.addresses) {
    // Pairing can have given this machine an address while the chooser was up.
    if (target?.machineId !== first) await refresh().catch(() => undefined)
    const deep = route?.deep
    const place =
      deep && deep !== "/" ? `#${deep}${location.search}` : location.search + location.hash
    const same = !target || target.machineId === first
    history.replaceState(same ? history.state : null, "", path(first) + (same ? place : ""))
  }
  const leave = () => {
    // Empty: this tab has none open, and shows the list.
    sessionStorage.setItem(openKey, "")
    history.replaceState(null, "", host.addresses ? "/open/" : location.pathname)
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
      ...(host.addresses ? { path } : {}),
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
        await refresh().catch(() => undefined)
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
