// The linked page's own screens, in the app and in a browser, for machines behind a site: signing in to it, letting a machine in, and
// what stands over a machine's page while it cannot be reached. Plain elements: they are there
// before the UI is, and when nothing of the machine's can be asked for. They wear throne's default
// look, as the site's own pages do, so that nothing changes on the way from there into throne.
import type { InviteTold, PasskeyProof, SessionProve } from "@throne/link/talk"
import { inFours } from "@throne/link"
import {
  type Asking,
  type Chosen,
  type Host,
  type Machine,
  passkeyKey,
  type Seen,
  type Told,
  type Why,
} from "./host.ts"
import { whyFrom } from "./why.ts"
import type { Link, LinkState } from "./wire.ts"
import { FIELD_GRAIN } from "../domain/character.ts"
import { defaultThemes, dress } from "../domain/dress.ts"
import { attachField } from "../spindrift/paint.ts"
import { buttonClass } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"

const gate = () => document.getElementById("gate")!

const element = <K extends keyof HTMLElementTagNameMap>(
  name: K,
  given: Partial<Omit<HTMLElementTagNameMap[K], "children" | "dataset">> & {
    data?: Record<string, string>
  } = {},
  ...children: Array<Node | string>
): HTMLElementTagNameMap[K] => {
  const { data, ...rest } = given
  const node = Object.assign(document.createElement(name), rest)
  Object.assign(node.dataset, data)
  node.append(...children)
  return node
}

const button = (label: string, press: () => void, act = false) =>
  element("button", {
    type: "button",
    textContent: label,
    className: buttonClass(act ? "primary" : "secondary"),
    onclick: press,
  })

/** The system's scheme, worn at once and whenever it changes. */
const light = matchMedia("(prefers-color-scheme: light)")
const wear = () => {
  const at = gate()
  const theme = defaultThemes[light.matches ? "light" : "dark"]
  Object.assign(at.dataset, { theme: theme.id, scheme: theme.scheme, backdrop: "whole", field: "" })
  for (const [name, value] of Object.entries(dress(theme))) at.style.setProperty(name, value)
}

/** The field under a page, one for as long as pages follow each other. */
let ground: { node: HTMLElement; remove: () => void } | undefined
const underPage = () => {
  if (ground) return ground.node
  const canvas = element("canvas", { className: "field-canvas" })
  const node = element(
    "div",
    { className: "field-ground", ariaHidden: "true" },
    canvas,
    element("div", { className: "gate-scrim" }),
  )
  wear()
  light.addEventListener("change", wear)
  gate().prepend(node)
  const field = attachField(canvas, {
    fps: 12,
    grain: FIELD_GRAIN[defaultThemes.dark.texture],
    pointer: false,
    settled: true,
  })
  ground = {
    node,
    remove: () => {
      light.removeEventListener("change", wear)
      field.remove()
      node.remove()
    },
  }
  return node
}

/** What a page asks or lists is on a panel, under its title and first words; a row of buttons alone is not. */
const page = (children: ReadonlyArray<Node | string>) => {
  const [title, first, ...rest] = children
  const led = first instanceof HTMLParagraphElement && first.className === ""
  const head = led ? [title!, first] : [title!]
  const body = led ? rest : children.slice(1)
  const asks = body.some(
    (one) => one instanceof Element && one.matches("form, code, ol, ul, .check"),
  )
  return element(
    "main",
    {},
    element("div", { className: "gate-head" }, ...head),
    ...(asks ? [element("section", { data: { panel: "" } }, ...body)] : body),
  )
}

const show = (as: "page" | "bar" | "none", ...children: Array<Node | string>) => {
  const at = gate()
  at.dataset.as = as
  at.classList.toggle("app", as !== "none")
  if (as === "page")
    at.replaceChildren(
      underPage(),
      element(
        "header",
        { className: "bar" },
        element("span", {
          className: "font-display text-18 font-bold uppercase tracking-label text-strong",
          textContent: "Throne",
        }),
      ),
      page(children),
    )
  else {
    ground?.remove()
    ground = undefined
    wear()
    at.replaceChildren(...children)
  }
  // A page over the machine's own keeps the keyboard out of what is under it.
  document.getElementById("app")!.inert = as === "page"
  if (as === "page")
    at.querySelector<HTMLElement>("input, button.control-primary")?.focus({ preventScroll: true })
}

const title = (text: string) => element("h1", { textContent: text })
const words = (text: string) => element("p", { textContent: text })
const problem = () => element("p", { className: "bad", role: "alert" })

const reasons: Record<string, string> = {
  "wrong-code":
    "No machine is waiting with that code. Check the code and make sure the machine is online. If the code expired or was used, run throne join again.",
  unreachable: "The site can't be reached. Check this computer's connection and try again.",
  "no-window":
    "Your browser held back the window that asks for your passkey. Allow it, and try again.",
  bad: "Those times can't be used here.",
  "browsers-only": "Longer times are set at the machine: throne devices times.",
  owner: "How long this machine stays open is its owner's to choose.",
  offline:
    "That machine is offline. Start Throne on it, check its internet connection and try again.",
  revoked: "That machine no longer lets this browser in. Run throne join there first.",
  "no-passkey":
    "That passkey isn't one of your account's. Try again with the one you sign in with.",
  passkey: "The machine did not take the passkey, so nothing was connected. Run throne join again.",
  "apps-only":
    "That machine takes the throne app only. At its terminal, throne devices apps-only off changes it.",
  "not-a-machine": "What answered is no machine of throne's. Nothing was connected.",
  "old-browser":
    "This browser can't keep a key that stays unreadable, which opening a machine needs. A current Chrome, Edge, Safari or Firefox can.",
  "signed-out": "You are signed out of the site. Sign in again to go on.",
  machine_address: "This address isn't a machine you own. Copy the current one from Machines.",
  expired: "This request has expired. Start connecting again from the assistant.",
  "other-account": "That machine is in somebody else's account at the site.",
  differ:
    "The words don’t match. Nothing was connected. Run throne join again. If the words still differ, stop and check that you’re on the right site.",
}
const said = (error: unknown) => {
  if (error instanceof DOMException && error.name === "NotAllowedError")
    return "The passkey window was closed or ran out of time. Try again when you are ready."
  const text = error instanceof Error ? error.message : String(error)
  return reasons[text] ?? text
}

export const since = (at: number, now = Date.now()): string => {
  const then = new Date(at)
  const time = then.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
  return new Date(now).toDateString() === then.toDateString()
    ? time
    : `${then.toLocaleDateString([], { month: "short", day: "numeric" })}, ${time}`
}
export const offline = (one: Seen | undefined, name: string): string =>
  one === undefined
    ? `${name} was taken off your account at the site, so it can't be reached. throne join there brings it back.`
    : one.online
      ? `${name} is connected to the site.`
      : one.since === null
        ? `${name} has not been online yet.`
        : `${name} has been offline since ${since(one.since)}.`

/** The way on the site that a reason names. */
const wayOut = (why: Why, app: Host) =>
  why.path && why.label ? [button(why.label, () => void app.visit(why.path!), true)] : []

/** What the site said last of each machine, so that it stays while the page tries again. */
const held = new Map<string, Why>()
/** What a reason is drawn in, while it is on the screen. */
let drawn: Node | undefined

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const askPasskey = (
  name: string,
  wait: HTMLElement,
  go: () => Promise<void>,
  back: HTMLElement[] = [],
) => {
  const wrong = problem()
  const press = button(
    "Show your passkey",
    () => {
      press.disabled = true
      wrong.textContent = ""
      void go().then(
        () => (wait.textContent = "The machine is checking it…"),
        (error: unknown) => {
          press.disabled = false
          wrong.textContent = said(error)
        },
      )
    },
    true,
  )
  show(
    "page",
    title(`${name} asks for your passkey`),
    words(
      "It keeps the passkey's public half, and asks for it each time this browser opens it. So nobody opens your machine with a copy of this browser.",
    ),
    element(
      "section",
      { data: { panel: "" } },
      wrong,
      element("div", { className: "row" }, press, ...back),
      wait,
    ),
  )
}

export const setupMachine = async (
  query: URLSearchParams,
  setup: (query: URLSearchParams, tap: Parameters<Host["paired"]>[0]) => Promise<Chosen | void>,
) => {
  const wait = element("p", { role: "status" })
  show("page", title(query.has("prepare") ? "Preparing this browser…" : "Connecting…"), wait)
  try {
    return await setup(query, (go) => askPasskey("Your new machine", wait, go))
  } catch (error) {
    const reason = error instanceof Error ? error.message : ""
    const message =
      reason === "missing-order"
        ? "Open this link in the browser and account you used to order your machine."
        : reason === "invalid-order"
          ? "This setup link is invalid. Open the order from your account."
          : ["no-passkey", "old-browser", "signed-out", "unreachable"].includes(reason)
            ? said(error)
            : "We couldn't finish setup. Check your connection and try again."
    show(
      "page",
      title("Setup paused"),
      element("p", { className: "bad", role: "alert", textContent: message }),
      element(
        "div",
        { className: "row" },
        button("Try again", () => location.reload(), true),
        button("Your machines", () => location.replace("/open")),
      ),
    )
  }
}

export const missingMachine = () =>
  show(
    "page",
    title("This machine is unavailable"),
    words("Check the address or open another machine."),
    element(
      "div",
      { className: "row" },
      button("Try again", () => location.reload(), true),
      button("Your machines", () => location.replace("/open/")),
    ),
  )

/** Resolves with the machine the person opens. */
export const choose = (
  app: Host,
  /** The one this tab had open, which is opened again. */
  again: string | null = null,
  /** A way out, on a page that has something of its own to go back to: then none is chosen. */
  out?: { readonly words: string; readonly press: () => void; readonly adding?: boolean },
): Promise<Chosen> =>
  new Promise((open, none) => {
    const wayBack = () =>
      out
        ? [
            button(out.words, () => {
              screen++
              out.press()
              none(new Error("none chosen"))
            }),
          ]
        : []
    let screen = 0

    const signIn = (told: Told) => {
      if (app.signIn.at === "here") return void signInHere(app.signIn)
      const { start, done } = app.signIn
      screen++
      const at = screen
      const wrong = problem()
      const address = element("input", {
        id: "site",
        className: fieldClass(),
        type: "text",
        inputMode: "url",
        autocapitalize: "off",
        spellcheck: false,
        value: told.site ?? "",
        placeholder: "https://",
        required: true,
      })
      const go = element("button", {
        type: "submit",
        className: buttonClass("primary"),
        textContent: "Sign in",
      })
      const form = element(
        "form",
        {},
        element("label", { htmlFor: "site", textContent: "The site's address" }),
        address,
        go,
      )
      form.addEventListener("submit", (event) => {
        event.preventDefault()
        wrong.textContent = ""
        void start(address.value).then(
          (code) => waitForSite(code, at, done),
          (error: unknown) => (wrong.textContent = said(error)),
        )
      })
      show(
        "page",
        title("Sign in to your site"),
        words(
          "The site passes messages between this app and your machine. It can't read them, and it can't open the machine.",
        ),
        form,
        wrong,
        ...(out ? [element("div", { className: "row" }, ...wayBack())] : []),
      )
    }

    /** A browser at the site: whoever is signed in there says that this one may reach machines. */
    const signInHere = async ({ who, start }: Extract<Host["signIn"], { at: "here" }>) => {
      const at = ++screen
      const wrong = problem()
      const email = await who().catch((error: unknown) => {
        wrong.textContent = said(error)
        return null
      })
      if (screen !== at) return
      const go = button(
        email === null ? "Sign in" : "Use throne in this browser",
        () => {
          go.disabled = true
          wrong.textContent = ""
          void start().then(home, (error: unknown) => {
            go.disabled = false
            wrong.textContent = said(error)
          })
        },
        true,
      )
      show(
        "page",
        title("Your machines, in this browser"),
        words(
          email === null
            ? "Sign in to this site first. Then connect a machine, once, with a code that it shows."
            : `Signed in as ${email}. The site passes messages between this browser and your machine and can't read them. Each machine decides for itself who it lets in.`,
        ),
        wrong,
        element("div", { className: "row" }, go, ...wayBack()),
      )
    }

    const waitForSite = async (code: string, from: number, done: () => Promise<boolean>) => {
      if (screen !== from) return
      const at = ++screen
      const wrong = problem()
      show(
        "page",
        title("Approve this app in your browser"),
        words("Your browser opened the site. Approve only if it shows this:"),
        element("code", { textContent: code, data: { testid: "site-code" } }),
        wrong,
        element(
          "div",
          { className: "row" },
          button("Back", () => void home()),
        ),
      )
      while (screen === at) {
        await pause(1500)
        try {
          if (await done()) return void (screen === at && home())
          wrong.textContent = ""
        } catch (error) {
          wrong.textContent = said(error)
        }
      }
    }

    const signOut = async (): Promise<void> => {
      screen++
      signingOut()
      try {
        await app.signOut()
      } catch {
        return stillSignedIn(
          () => void signOut(),
          () => void home(),
        )
      }
      void home()
    }

    const connect = (told: Told) => {
      screen++
      const wrong = problem()
      const code = element("input", {
        id: "code",
        className: fieldClass("code"),
        type: "text",
        autocapitalize: "characters",
        autocomplete: "off",
        spellcheck: false,
        placeholder: "XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XX",
        required: true,
      })
      const go = element("button", {
        type: "submit",
        className: buttonClass("primary"),
        textContent: "Connect",
      })
      const form = element(
        "form",
        {},
        element("label", { htmlFor: "code", textContent: "The code it shows" }),
        code,
        go,
      )
      form.addEventListener("submit", (event) => {
        event.preventDefault()
        wrong.textContent = ""
        go.disabled = true
        void app.pair(code.value).then(compare, (error: unknown) => {
          go.disabled = false
          wrong.textContent = said(error)
        })
      })
      show(
        "page",
        title("Connect a machine"),
        words(
          "Enter the code from your terminal within 10 minutes. If you need a new code, run this command on the machine and leave the terminal open.",
        ),
        element("code", { textContent: `throne join ${told.site}` }),
        form,
        wrong,
        element(
          "div",
          { className: "row" },
          ...(out && (out.adding || told.machines.length === 0)
            ? wayBack()
            : [button("Back", () => void home())]),
        ),
      )
    }

    const compare = (met: { name: string; words: ReadonlyArray<string> }) => {
      const at = ++screen
      const wait = element("p", { role: "status" })
      const list = element(
        "ol",
        { className: "words", data: { testid: "words" } },
        ...met.words.map((word) => element("li", { textContent: word })),
      )
      const row = element(
        "div",
        { className: "row" },
        button(
          "They match",
          () => {
            void app.answer(true)
            if (out?.adding) {
              const instruction = title("Now confirm in the terminal")
              instruction.tabIndex = -1
              show(
                "page",
                instruction,
                words("Type y and press Enter. Then come back here for your passkey."),
                list,
                element("div", { className: "row" }, ...wayBack()),
              )
              instruction.focus({ preventScroll: true })
              return
            }
            row.replaceChildren()
            wait.textContent = "Confirm the words on the other screen. Then return here."
          },
          true,
        ),
        button("They don't match", () => void app.answer(false)),
        ...(out?.adding ? wayBack() : []),
      )
      show(
        "page",
        title(`Does ${met.name} show the same six words?`),
        list,
        words(
          `If they match, only this ${app.name} and that machine can read what passes between them. Stay on this page until it is done: on a phone, going to another app ends it.`,
        ),
        row,
        wait,
      )
      const tap = (go: () => Promise<void>) => {
        wait.textContent = ""
        if (screen === at) askPasskey(met.name, wait, go, out?.adding ? wayBack() : [])
      }
      void app.paired(tap).then(
        (machine) => screen === at && open(machine),
        (error: unknown) => {
          if (screen !== at) return
          screen++
          show(
            "page",
            title("Nothing was connected"),
            element("p", { className: "bad", role: "alert", textContent: said(error) }),
            element(
              "div",
              { className: "row" },
              button("Start over", () => void home(), true),
              ...(out?.adding ? wayBack() : []),
            ),
          )
        },
      )
    }

    const updates = (told: Told, hold: (hold: boolean) => Promise<unknown>) => {
      const box = element("input", { type: "checkbox", checked: told.holds_updates === true })
      box.addEventListener("change", () => {
        void hold(box.checked).catch(() => (box.checked = !box.checked))
      })
      return element("label", { className: "check" }, box, "Hold the app's updates until I say")
    }

    const home = async () => {
      const at = ++screen
      const told = await app.state()
      if (screen !== at) return
      if (out?.adding && app.signIn.at === "here") {
        try {
          // The site may have signed out while the browser still knows the relay.
          if (!(await app.signIn.who()) || !told.signed_in) await app.signIn.start()
          if (screen === at) connect(told)
        } catch (error) {
          if (screen === at)
            show(
              "page",
              title("Connect a machine"),
              element("p", { className: "bad", role: "alert", textContent: said(error) }),
              element(
                "div",
                { className: "row" },
                button("Try again", () => void home(), true),
                ...wayBack(),
              ),
            )
        }
        return
      }
      if (!told.signed_in) return signIn(told)
      const last = told.machines.find((one) => one.id === again)
      again = null
      if (last) return open(last)
      if (told.machines.length === 0) return connect(told)
      const wrong = problem()
      const note = element("p", { role: "status" })
      const way = element("div", { className: "row" })
      let noted = ""
      const rows = told.machines.map((machine) => {
        const status = element("span", { textContent: "Looking…" })
        const row = element(
          "li",
          { data: { machine: machine.id } },
          element("div", {}, element("strong", { textContent: machine.name }), status),
          button("Open", () => {
            screen++
            open(machine)
          }),
        )
        return { machine, status, row }
      })
      show(
        "page",
        title("Your machines"),
        element("ul", { className: "machines" }, ...rows.map((one) => one.row)),
        note,
        way,
        wrong,
        element(
          "div",
          { className: "row" },
          button("Connect a machine", () => connect(told)),
          ...(out ? wayBack() : [button("Sign out", () => void signOut())]),
        ),
        ...(told.keys === null ? [] : [words(told.keys)]),
        ...(app.holdUpdates ? [updates(told, app.holdUpdates)] : []),
      )
      while (screen === at) {
        try {
          const all = await app.seen()
          if (screen !== at) return
          wrong.textContent = ""
          for (const { machine, status } of rows) {
            const one = all.find((seen) => seen.id === machine.id)
            const why = one?.online ? undefined : whyFrom(one?.why)
            status.textContent = one?.online ? "Online" : (why?.title ?? offline(one, "It"))
            status.dataset.on = String(one?.online ?? false)
          }
          const why = all.map((one) => (one.online ? undefined : whyFrom(one.why))).find(Boolean)
          // Drawn again only when it changes: a person may be about to press it.
          if (JSON.stringify(why ?? "") !== noted) {
            noted = JSON.stringify(why ?? "")
            note.textContent = why?.text ?? ""
            way.replaceChildren(...(why ? wayOut(why, app) : []))
          }
        } catch (error) {
          if (screen !== at) return
          if (String(error) === "signed-out") return signIn({ ...told, signed_in: false })
          wrong.textContent = said(error)
        }
        await pause(5000)
      }
    }
    void home()
  })

/** While the site is asked: nothing here is to be pressed. */
export const signingOut = () =>
  show("page", title("Signing out…"), words("Your machines are locked in this browser."))

/** Signing out didn't reach the site: it is said, with a way to try it again. */
export const stillSignedIn = (again: () => void, leave: () => void) =>
  show(
    "page",
    title("You are still signed in"),
    words("The site didn't answer. Your machines are locked in this browser."),
    element(
      "div",
      { className: "row" },
      button("Sign out", again, true),
      button("Your machines", leave),
    ),
  )

/** Takes the gate's own page away again, over a machine that is open. */
export const uncover = () => show("none")

/** What the person calls a machine that has just been let in: its own name, unless they say another. */
export const nameIt = (given: string): Promise<string> =>
  new Promise((called) => {
    const name = element("input", {
      id: "machine-name",
      className: fieldClass(),
      type: "text",
      autocomplete: "off",
      spellcheck: false,
      maxLength: 60,
      value: given,
    })
    const go = element("button", {
      type: "submit",
      className: buttonClass("primary"),
      textContent: "Done",
    })
    const form = element(
      "form",
      {},
      element("label", { htmlFor: "machine-name", textContent: "Its name" }),
      name,
      go,
    )
    form.addEventListener("submit", (event) => {
      event.preventDefault()
      called(name.value.trim() || given)
    })
    show(
      "page",
      title("What do you call this machine?"),
      words("It is connected. The name is for you alone, and you can change it in Settings."),
      form,
    )
    name.select()
  })

/** What stands over the machine's page for a state of the link. */
export const cover = (
  /** The site can also close a cloud machine or end the browser session. */
  state: LinkState | { readonly at: "signed_out" | "switched_off" },
  machine: Machine,
  app: Host,
  { opened, unlock, leave }: { opened: boolean; unlock: () => void; leave: () => void },
) => {
  const back = element("div", { className: "row" }, button("Your machines", leave))
  /** The site's own reason in place of ours, for as long as it gives one. */
  const because = (why: Why) => {
    if (opened) {
      const text = element("span", { role: "status", textContent: why.title })
      show("bar", text, ...wayOut(why, app))
      drawn = text
      return
    }
    const text = words(why.text)
    show(
      "page",
      title(why.title),
      text,
      element("div", { className: "row" }, ...wayOut(why, app), button("Your machines", leave)),
    )
    drawn = text
  }
  const before = held.get(machine.id)
  switch (state.at) {
    case "open":
      held.delete(machine.id)
      return show("none")
    case "opening":
      // A reason stays on the screen while it is tried again, unless the machine opens.
      if (before) return void (drawn?.isConnected || because(before))
      return opened
        ? show("bar", "Connecting…")
        : show("page", title(`Opening ${machine.name}…`), back)
    case "lost": {
      const why = words(said(state.why === "offline" ? "" : state.why))
      const text = element("span", {
        role: "status",
        textContent: "Connection lost. Trying again…",
      })
      const ours = () =>
        opened
          ? show("bar", text)
          : show(
              "page",
              title(`${machine.name} can't be opened now`),
              why,
              words("Trying again…"),
              back,
            )
      if (!before) ours()
      else if (!drawn?.isConnected) because(before)
      if (state.why === "offline")
        void app.seen().then(
          (all) => {
            const one = all.find((seen) => seen.id === machine.id)
            const given = one?.online ? undefined : whyFrom(one?.why)
            // The machine opened, or was left, while the site was asked.
            if (!(before ? drawn : opened ? text : why)?.isConnected) return
            if (given) {
              held.set(machine.id, given)
              if (JSON.stringify(given) !== JSON.stringify(before)) because(given)
              return
            }
            if (before) {
              held.delete(machine.id)
              ours()
            }
            const words_ = offline(one, machine.name)
            why.textContent =
              one && !one.online
                ? `${words_} Start Throne on the machine and check its internet connection.`
                : words_
            text.textContent = `${words_} Trying again…`
          },
          () => undefined,
        )
      return
    }
    case "locked":
      return show(
        "page",
        title("Locked"),
        words(`${machine.name} was closed here. Your agents went on.`),
        element(
          "div",
          { className: "row" },
          button("Unlock", unlock, true),
          button("Your machines", leave),
        ),
      )
    case "switched_off":
      return show(
        "page",
        title(`${machine.name} is switched off`),
        words("This page will reopen when the machine is back on."),
        back,
      )
    case "signed_out":
      return show(
        "page",
        title("Signed out"),
        words(`You are no longer signed in, so ${machine.name} is closed here.`),
        element("div", { className: "row" }, button("Sign in", unlock, true)),
      )
    case "passkey":
      // Drawn by `tapToOpen`, which has what a press does.
      return
    case "apps-only":
      return show(
        "page",
        title(`${machine.name} takes the throne app only`),
        words("At its terminal, throne devices apps-only off lets browsers in again."),
        back,
      )
    case "revoked":
      return show(
        "page",
        title(`${machine.name} no longer lets this ${app.name} in`),
        words(
          `Somebody took this ${app.name} off its list, at the machine. Run throne join there to let it in again.`,
        ),
        element(
          "div",
          { className: "row" },
          button("Forget this machine", () => void app.forget(machine.id).then(leave), true),
          button("Your machines", leave),
        ),
      )
  }
}

/** The passkey a machine asks for before it opens. Asked for at once where the press for it is fresh. */
export const tapToOpen = (
  machine: Machine,
  prove: () => Promise<PasskeyProof>,
  leave: () => void,
  leaveWords = "Your machines",
): Promise<PasskeyProof> =>
  new Promise((resolve) => {
    const wrong = problem()
    const go = button(
      "Open with your passkey",
      () => {
        go.disabled = true
        wrong.textContent = ""
        void prove().then(resolve, (error: unknown) => {
          go.disabled = false
          wrong.textContent = said(error)
        })
      },
      true,
    )
    show(
      "page",
      title(`Open ${machine.name}`),
      words(
        "The machine checks your passkey itself. The site can't open it for you, or for anybody.",
      ),
      wrong,
      element("div", { className: "row" }, go, button(leaveWords, leave)),
    )
    if (navigator.userActivation?.isActive) go.click()
  })

/** Another browser or phone, let in from this one while it is open. */
export const letAnotherIn = (link: Link, prove: (asked: SessionProve) => Promise<PasskeyProof>) => {
  const done = (label: string) =>
    element(
      "div",
      { className: "row" },
      button(label, () => {
        link.turnAway()
        show("none")
      }),
    )
  const whys: Record<string, string> = {
    busy: "Another one is being let in already. Finish or cancel that first.",
    "browsers-only": "Only a browser can let another in. At the machine, run throne join.",
    owner: "Only this machine's owner lets anybody in.",
  }
  const heard = (told: InviteTold) => {
    switch (told.t) {
      case "invited":
        return show(
          "page",
          title("Connect another browser or phone"),
          words(
            `On it, open ${location.host}/open, sign in and choose Connect a machine. Then type this:`,
          ),
          element("code", { textContent: inFours(told.code), data: { testid: "invite-code" } }),
          words("It works once, for 10 minutes."),
          done("Cancel"),
        )
      case "meeting": {
        const wrong = problem()
        const go = button(
          "They match, let it in",
          () => {
            go.disabled = true
            wrong.textContent = ""
            void prove({ t: "prove", challenge: told.challenge, passkey: told.passkey }).then(
              (proof) => link.letIn(proof),
              (error: unknown) => {
                go.disabled = false
                wrong.textContent = said(error)
              },
            )
          },
          true,
        )
        return show(
          "page",
          title(`Does ${told.name} show the same six words?`),
          element(
            "ol",
            { className: "words", data: { testid: "words" } },
            ...told.words.map((word) => element("li", { textContent: word })),
          ),
          words(
            "It will be able to do everything here that this browser can. Your passkey confirms it.",
          ),
          wrong,
          element(
            "div",
            { className: "row" },
            go,
            button("They don't match", () => link.turnAway()),
          ),
        )
      }
      case "invite-over":
        return show(
          "page",
          title(told.name === undefined ? "Nothing was connected" : `${told.name} is connected`),
          words(
            told.name === undefined
              ? (whys[told.why ?? ""] ?? told.why ?? "")
              : "It opens this machine with your passkey, from anywhere. throne devices remove, at the machine's terminal, takes it away.",
          ),
          done("Done"),
        )
    }
  }
  link.invite(heard)
}

/** A host, "this computer", or the scheme of a link that an app of the person's opens. */
export const goesTo = (host: string) =>
  /^[a-z][a-z0-9+.-]*:$/i.test(host) ? `the app here that opens ${host} links` : host

/** An assistant that asks to be let in: which machine, what it may do, and one tap. */
export const letAssistantIn = async (host: Host, request: string) => {
  const { assistants } = host
  const stop = (why: string) =>
    show(
      "page",
      title("Nothing was connected"),
      element("p", { className: "bad", role: "alert", textContent: why }),
    )
  const go = (url: string) => location.assign(url)
  let asking: Asking
  try {
    asking = await assistants!.ask(request)
  } catch (error) {
    const text = error instanceof Error ? error.message : ""
    return stop(
      text === "signed-out"
        ? "You have been signed out. Start connecting again from the assistant."
        : said(error),
    )
  }
  if (!asking.machineId || !asking.machineName)
    return stop("Start connecting again from the machine’s address.")
  const wrong = problem()
  const refuse = button("Don't allow", () => {
    void assistants!.refuse(request).then(go, (error: unknown) => (wrong.textContent = said(error)))
  })
  const back = `${asking.name} is what it calls itself. You go back to ${goesTo(asking.host)}. Allow it only if you just started connecting it.`
  if (asking.cloud) {
    const allow = button(
      "Allow",
      () => {
        allow.disabled = refuse.disabled = true
        wrong.textContent = ""
        void assistants!.allowCloud(request).then(go, (error: unknown) => {
          allow.disabled = refuse.disabled = false
          wrong.textContent = said(error)
        })
      },
      true,
    )
    return show(
      "page",
      title(`Let ${asking.name} into ${asking.machineName}?`),
      words(back),
      words("It can use everything in this Throne, your secrets included."),
      wrong,
      // Whoever went to the passkey is back at the very same page, or gave it up there: which of the
      // two it can't tell.
      ...(sessionStorage.getItem(passkeyKey) === request
        ? [
            element("p", {
              role: "alert",
              textContent: "Press Allow once more to connect it.",
            }),
          ]
        : []),
      element("div", { className: "row" }, allow, refuse),
    )
  }
  if (asking.machines && !asking.machines.includes(asking.machineId))
    return stop("Only the owner can connect an assistant to this machine.")
  const told = await host.state()
  const machine = told.machines.find((one) => one.id === asking.machineId)
  if (!told.signed_in || !machine)
    return show(
      "page",
      title(`Connect this browser to ${asking.machineName}`),
      words(
        `Enter the code from ${asking.machineName}. Then start connecting again from your assistant.`,
      ),
      element(
        "div",
        { className: "row" },
        button("Enter the code", () => location.assign("/open/?add=1"), true),
        refuse,
      ),
      wrong,
    )
  const allow = button(
    "Allow with your passkey",
    () => {
      allow.disabled = refuse.disabled = true
      wrong.textContent = ""
      void assistants!.allow(request, machine, asking.name, "full").then(go, (error: unknown) => {
        allow.disabled = refuse.disabled = false
        wrong.textContent = said(error)
      })
    },
    true,
  )
  show(
    "page",
    title(`Let ${asking.name} into ${asking.machineName}?`),
    words(back),
    words("It can use everything in this Throne, your secrets included."),
    words(
      "Our server can read what it asks and what your machine answers as they pass through, and neither keeps nor logs them.",
    ),
    wrong,
    element("div", { className: "row" }, allow, refuse),
  )
}

export async function acceptGuest(
  fragment: string,
  host: Host,
  join: (
    fragment: string,
  ) => Promise<{ name: string; id: string; words: ReadonlyArray<string>; admitted: boolean }>,
) {
  if (host.signIn.at !== "here") return
  const email = await host.signIn.who().catch(() => null)
  const wrong = problem()
  const accept = button(
    email ? "Join with your passkey" : "Sign in",
    () => {
      if (!email) {
        sessionStorage.setItem("throne-join", fragment)
        location.assign("/api/signin/start?to=/open/")
        return
      }
      accept.disabled = true
      void join(fragment).then(
        (result) => {
          show(
            "page",
            title(result.admitted ? `Open ${result.name}` : "Compare these six words"),
            ...(result.admitted
              ? []
              : [
                  element(
                    "ol",
                    { className: "words", data: { testid: "words" } },
                    ...result.words.map((textContent) => element("li", { textContent })),
                  ),
                  words(
                    `Read them to the owner of ${result.name} by phone or in person. Wait for their approval before opening it.`,
                  ),
                ]),
            button(
              "Open shared machine",
              () => {
                sessionStorage.setItem("throne-open-machine", result.id)
                location.reload()
              },
              true,
            ),
          )
        },
        (error: unknown) => {
          accept.disabled = false
          wrong.textContent = said(error)
        },
      )
    },
    true,
  )
  show(
    "page",
    title("Join a shared machine"),
    words(email ? `Signed in as ${email}` : "Sign in with the invited address."),
    words(
      "Everyone here can read your conversations and use accounts and passwords you save. Agents also take instructions from others. The owner can record what you type, remove you or delete your work.",
    ),
    accept,
    wrong,
  )
}

interface Entry {
  id: string
  name: string
  email?: string
  words?: string[]
  browsers?: number
  assistants?: number
  until?: number
}
interface Roster {
  notice?: string
  sharing: boolean
  people: Entry[]
  waiting: Entry[]
  invitations: Entry[]
  link?: string
}
export function managePeople(
  owner: (action: string, args: Record<string, unknown>) => Promise<unknown>,
) {
  const wrong = problem()
  const done = button("Done", uncover)
  let busy = false
  function run(action: string, args: Record<string, unknown> = {}) {
    if (busy) return
    busy = true
    wrong.textContent = ""
    done.disabled = true
    void owner(action, args)
      .then(
        (value) => {
          const list = value as Roster
          if (
            action === "list_people" &&
            lastLink &&
            list.invitations.some((one) => one.id === lastLink?.id)
          )
            list.link = lastLink.url
          else lastLink = undefined
          draw(list)
        },
        (error: unknown) => {
          wrong.textContent = said(error)
        },
      )
      .finally(() => {
        busy = false
        done.disabled = false
      })
  }
  let lastLink: { id: string; url: string } | undefined
  function draw(list: Roster) {
    const invited = list.invitations.at(-1)
    if (!lastLink && list.link && invited) lastLink = { id: invited.id, url: list.link }

    const name = element("input", { placeholder: "Name", className: fieldClass(), maxLength: 60 })
    const email = element("input", {
      placeholder: "Email address",
      type: "email",
      required: true,
      className: fieldClass(),
    })
    const rows = (all: Entry[], kind: string) =>
      all.map((one) =>
        element(
          "div",
          {},
          element("strong", { textContent: `${one.name} ${one.email ?? ""}` }),
          ...(kind === "guest"
            ? [
                words(
                  `${one.browsers} browser${one.browsers === 1 ? "" : "s"}, ${one.assistants} assistant${one.assistants === 1 ? "" : "s"}`,
                ),
                ...(list.sharing && one.email
                  ? [button("Add browser", () => run("invite_browser", { id: one.id }))]
                  : []),
                button("Remove", () => run("remove_person", { id: one.id })),
              ]
            : one.words
              ? [
                  words("Compare all six by phone or in person."),
                  element(
                    "ol",
                    { className: "words", data: { testid: "words" } },
                    ...one.words.map((textContent) => element("li", { textContent })),
                  ),
                  button(
                    "All six match. Let in",
                    () => run("answer_person", { id: one.id, yes: true }),
                    true,
                  ),
                  button("Decline", () => run("answer_person", { id: one.id, yes: false })),
                ]
              : [
                  words(`Invited until ${new Date(one.until!).toLocaleDateString()}`),
                  button("Cancel invitation", () => run("cancel_invitation", { id: one.id })),
                ]),
        ),
      )
    show(
      "page",
      title("People"),
      ...(list.notice ? [element("p", { role: "status", textContent: list.notice })] : []),
      ...(list.link
        ? [
            words(
              "Send this link yourself through a channel you trust. It appears only once. The email contains no link. The invitation expires in seven days.",
            ),
            element("input", {
              readOnly: true,
              value: list.link,
              className: fieldClass(),
              ariaLabel: "Invitation link",
              onclick(event) {
                ;(event.target as HTMLInputElement).select()
              },
            }),
          ]
        : []),
      ...rows(list.waiting, "waiting"),
      ...rows(list.people, "guest"),
      ...rows(list.invitations, "invited"),
      words(
        "Guests can read all chats, files and secrets, use connected apps as you, change jobs and run agents at your expense. Their terminal can change anything you can, including this list. Only invite someone you trust with the computer. You can invite up to four people.",
      ),
      words(
        "Removal closes their sessions. Copies and programs they left remain. If you lose trust, check the computer and rejoin it with a fresh key.",
      ),
      ...(list.sharing
        ? [name, email]
        : [words("Invitations are off. Run throne people on at the machine to invite again.")]),
      element(
        "div",
        { className: "row" },
        ...(list.sharing
          ? [
              button(
                "Invite with passkey",
                () => {
                  if (email.reportValidity())
                    run("invite_person", { email: email.value, name: name.value })
                },
                true,
              ),
            ]
          : []),
        ...(list.sharing || list.people.length
          ? [button("Refresh", () => run("list_people"))]
          : []),
        done,
      ),
      wrong,
    )
  }
  show("page", title("People"), wrong, done)
  run("list_people")
}
