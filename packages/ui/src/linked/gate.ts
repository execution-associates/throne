// The app's own screens for machines behind a site: signing in to it, letting a machine in, and
// what stands over a machine's page while it cannot be reached. Plain elements: they are there
// before the UI is, and when nothing of the machine's can be asked for.
import * as app from "./app.ts"
import type { LinkState } from "./wire.ts"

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
    className: act ? "act" : "",
    onclick: press,
  })

const show = (as: "page" | "bar" | "none", ...children: Array<Node | string>) => {
  const at = gate()
  at.dataset.as = as
  at.replaceChildren(...(as === "page" ? [element("main", {}, ...children)] : children))
  // A page over the machine's own keeps the keyboard out of what is under it.
  document.getElementById("app")!.inert = as === "page"
  if (as === "page")
    at.querySelector<HTMLElement>("input, button.act")?.focus({ preventScroll: true })
}

const title = (text: string) => element("h1", { textContent: text })
const words = (text: string) => element("p", { textContent: text })
const problem = () => element("p", { className: "bad", role: "alert" })

const reasons: Record<string, string> = {
  "wrong-code":
    "No machine is waiting with that code. Check it against the machine's terminal. A code works once, for 10 minutes: throne join gives a new one.",
  unreachable: "The site can't be reached. Check this computer's connection and try again.",
  "signed-out": "You are signed out of the site. Sign in again to go on.",
  "other-account": "That machine is in somebody else's account at the site.",
  differ:
    "The words differ, so nothing was connected. Run throne join again. If they differ again, stop and try from another network.",
}
const said = (error: unknown) => {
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
export const offline = (one: app.Seen | undefined, name: string): string =>
  one === undefined
    ? `${name} was taken off your account at the site, so this app can't reach it. throne join there brings it back.`
    : one.online
      ? `${name} is connected to the site.`
      : one.since === null
        ? `${name} has not been online yet.`
        : `${name} has been offline since ${since(one.since)}.`

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Resolves with the machine the person opens. */
export const choose = (): Promise<app.Machine> =>
  new Promise((open) => {
    let screen = 0

    const signIn = (told: app.Told) => {
      screen++
      const at = screen
      const wrong = problem()
      const address = element("input", {
        id: "site",
        type: "text",
        inputMode: "url",
        autocapitalize: "off",
        spellcheck: false,
        value: told.site ?? "",
        placeholder: "https://",
        required: true,
      })
      const go = element("button", { type: "submit", className: "act", textContent: "Sign in" })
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
        void app.signIn(address.value).then(
          (code) => waitForSite(code, at),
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
      )
    }

    const waitForSite = async (code: string, from: number) => {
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
          if (await app.signedIn()) return void (screen === at && home())
          wrong.textContent = ""
        } catch (error) {
          wrong.textContent = said(error)
        }
      }
    }

    const connect = (told: app.Told) => {
      screen++
      const wrong = problem()
      const code = element("input", {
        id: "code",
        className: "code",
        type: "text",
        autocapitalize: "characters",
        autocomplete: "off",
        spellcheck: false,
        placeholder: "XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XX",
        required: true,
      })
      const go = element("button", { type: "submit", className: "act", textContent: "Connect" })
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
        words("On the machine, where throne is installed, run this in a terminal:"),
        element("code", { textContent: `throne join ${told.site}` }),
        form,
        wrong,
        element(
          "div",
          { className: "row" },
          button("Back", () => void home()),
        ),
      )
    }

    const compare = (met: { name: string; words: ReadonlyArray<string> }) => {
      const at = ++screen
      const wait = element("p", { role: "status" })
      const row = element(
        "div",
        { className: "row" },
        button(
          "They match",
          () => {
            void app.answer(true)
            row.replaceChildren()
            wait.textContent = "Now answer in the machine's terminal…"
          },
          true,
        ),
        button("They don't match", () => void app.answer(false)),
      )
      show(
        "page",
        title(`Does ${met.name} show the same six words?`),
        element(
          "ol",
          { className: "words", data: { testid: "words" } },
          ...met.words.map((word) => element("li", { textContent: word })),
        ),
        words("If they match, only this app and that machine can read what passes between them."),
        row,
        wait,
      )
      void app.paired().then(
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
            ),
          )
        },
      )
    }

    const home = async () => {
      const at = ++screen
      const told = await app.state()
      if (screen !== at) return
      if (!told.signed_in) return signIn(told)
      if (told.machines.length === 0) return connect(told)
      const wrong = problem()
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
        wrong,
        element(
          "div",
          { className: "row" },
          button("Connect a machine", () => connect(told)),
          button("Sign out", () => void app.signOut().then(home)),
        ),
        ...(told.in_keystore
          ? []
          : [
              words(
                "This computer has no keystore that throne can use, so this app's keys are in files only you can read.",
              ),
            ]),
      )
      while (screen === at) {
        try {
          const all = await app.seen()
          if (screen !== at) return
          wrong.textContent = ""
          for (const { machine, status } of rows) {
            const one = all.find((seen) => seen.id === machine.id)
            status.textContent = one?.online ? "Online" : offline(one, "It")
            status.dataset.on = String(one?.online ?? false)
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

/** What stands over the machine's page for a state of the link. */
export const cover = (
  state: LinkState,
  machine: app.Machine,
  { opened, unlock, leave }: { opened: boolean; unlock: () => void; leave: () => void },
) => {
  const back = element("div", { className: "row" }, button("Your machines", leave))
  switch (state.at) {
    case "open":
      return show("none")
    case "opening":
      return opened
        ? show("bar", "Connecting…")
        : show("page", title(`Opening ${machine.name}…`), back)
    case "lost": {
      const why = words(said(state.why === "offline" ? "" : state.why))
      const text = element("span", {
        role: "status",
        textContent: "Connection lost. Trying again…",
      })
      if (opened) show("bar", text)
      else
        show(
          "page",
          title(`${machine.name} can't be opened now`),
          why,
          words("Trying again…"),
          back,
        )
      if (state.why === "offline")
        void app.seen().then(
          (all) => {
            const words_ = offline(
              all.find((one) => one.id === machine.id),
              machine.name,
            )
            why.textContent = words_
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
        words(`You were away, so ${machine.name} was closed here. Your agents went on.`),
        element(
          "div",
          { className: "row" },
          button("Unlock", unlock, true),
          button("Your machines", leave),
        ),
      )
    case "revoked":
      return show(
        "page",
        title(`${machine.name} no longer lets this app in`),
        words(
          "Somebody took this app off its list, at the machine. Run throne join there to let it in again.",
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
