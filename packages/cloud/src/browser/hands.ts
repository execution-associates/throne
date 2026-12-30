// What an agent sees of a page and may do in it. This one function runs inside the page, in a world
// of its own beside the page's scripts, so it has to stand alone: nothing outside it is there. The
// page's elements are the page's all the same: a form answers to the names of its fields before its
// own (`form.childNodes` may be an input), so what is asked of an element goes by the prototypes.
export interface What {
  readonly label: string
  /** Only the person does it: a password, a code, a card number, or a file. */
  readonly theirs: "secret" | "file" | null
  /** How text is put there: typed, chosen from a list, or not at all. */
  readonly takes: "text" | "choice" | null
  readonly x: number
  readonly y: number
  /** Where the page is that it is on. */
  readonly at: string
}
export interface Hands {
  /**
   * `theirs`: the person wrote on this page. What stands in a field now and wasn't known before is not told.
   * What is new gets numbers from `from` on, and `next` is the first that nothing has yet: no two pages have
   * the same, or a number from one that is gone would press something else on the next.
   */
  read(theirs: boolean, from: number): { at: string; text: string; next: number }
  /** What stands in this field, or in all of them, is the agent's or the site's. */
  know(ref?: number): void
  ready(): boolean
  what(ref: number): What | null
  /** Puts the cursor in a field with all of it selected, so what is typed takes its place. */
  focus(ref: number): boolean
  /** Picks what a list offers by these words. */
  choose(ref: number, words: string): boolean
  /** Where a plain link leads, for who may only read. */
  leads(ref: number): string | null
  // For where there is no real mouse and keyboard: a person's own Chrome (extension/).
  press(ref: number): boolean
  write(ref: number, text: string): boolean
  enter(ref: number): boolean
  /** Where a person can type, for a phone to know when to show its keyboard. */
  fields(): Array<{ x: number; y: number; w: number; h: number; kind: string }>
  /** What the site keeps in the browser beside its cookies, and which site that is. */
  kept(): { origin: string; items: Array<[string, string]> }
  /** Puts it there again, if this is still that site. */
  keep(origin: string, items: Array<[string, string]>): boolean
}
export function hands(): Hands {
  const held = globalThis as unknown as { __throneHands?: Hands }
  if (held.__throneHands) return held.__throneHands
  const getter = <A>(of: object, name: string) =>
    Object.getOwnPropertyDescriptor(of, name)!.get as (this: unknown) => A
  const getTag = getter<string>(Element.prototype, "tagName")
  const getKids = getter<NodeListOf<ChildNode>>(Node.prototype, "childNodes")
  const getRoot = getter<ShadowRoot | null>(Element.prototype, "shadowRoot")
  const getHere = getter<boolean>(Node.prototype, "isConnected")
  const { getAttribute, matches, checkVisibility, getBoundingClientRect } = Element.prototype
  const tag = (el: Element) => getTag.call(el).toUpperCase()
  const attribute = (el: Element, name: string) => getAttribute.call(el, name)
  const is = (el: Element, selector: string) => matches.call(el, selector)

  const refs = new Map<number, Element>()
  const numbers = new WeakMap<Element, number>()
  let next = 1
  const tidy = (text: string | null | undefined, most = 120) => {
    const one = String(text ?? "")
      .replace(/\s+/g, " ")
      .trim()
    return one.length > most ? `${one.slice(0, most)}…` : one
  }
  const seen = (el: Element) =>
    checkVisibility.call(el, {
      opacityProperty: true,
      visibilityProperty: true,
      contentVisibilityAuto: true,
    })
  /** Text that is written in the page itself, also where it takes no styles. */
  const rich = "[contenteditable]:not([contenteditable=false i])"
  const editables = `input,textarea,select,${rich}`
  const { querySelector } = Element.prototype
  const holds = (el: Element) => querySelector.call(el, editables) !== null
  const label = (el: Element): string => {
    const by = attribute(el, "aria-labelledby")
    const named = by
      ? by
          .split(/\s+/)
          .slice(0, 5)
          .map((id) => document.getElementById(id)?.textContent ?? "")
          .join(" ")
      : ""
    const input = el as HTMLInputElement
    const kind = tag(el)
    return tidy(
      attribute(el, "aria-label") ||
        named ||
        (/^(INPUT|TEXTAREA|SELECT)$/.test(kind) && input.labels?.length
          ? input.labels[0]!.textContent
          : "") ||
        (kind === "INPUT" && /^(submit|button|reset)$/.test(input.type) ? input.value : "") ||
        // What stands in a field is no name of it: a person may have written it.
        (/^(INPUT|TEXTAREA|SELECT|FORM)$/.test(kind) || editable(el) || holds(el)
          ? ""
          : (el as HTMLElement).innerText) ||
        attribute(el, "placeholder") ||
        attribute(el, "title") ||
        attribute(el, "name"),
    )
  }
  /** Of codes only those that nobody else is to have: a postcode is none. */
  const codes =
    /passw|passcode|passphrase|\bpwd|\bpin\b|\botp|otp\b|totp|\bmfa|\b2fa|one.?time|(auth|login|sms|verif\w*|security|access|confirm\w*|backup|recovery|digit).{0,3}code|^code\b|\bcode$|card.?(num|no\b)|cvc|cvv|\bcsc\b|\bssn\b|social.?security|\biban\b|(credit|debit|bank).?card|kennwort|passwort|kreditkarte|karten.?(num|nr)|prüf(ziffer|nummer)|sicherheits.?(code|nummer)|mot de passe|carte (bancaire|bleue|de crédit|de paiement)|(num[ée]ro|n°) de (la )?carte|cryptogramme|code (de|du) (sécurité|vérification)|contraseña|\bclave\b|tarjeta|c[oó]digo (de|do) (seguridad|verificación|segurança|verificação)|senha\b|cart[aã]o (de|do) (crédito|débito)|número do cartão|(carta di (credito|debito))|numero (della )?carta|codice (di sicurezza|cvv)|wachtwoord|kaart.?nummer|credit.?kaart|beveiligings.?code|kort.?nummer|lösenord|adgangskode|numer karty|hasło|пароль|номер карты|код безопасности|カード番号|暗証番号|パスワード|卡号|信用卡|密码|安全码|카드 ?번호|비밀번호/i
  const others =
    /(post|zip|postal|area|country|promo\w*|coupon|discount|voucher|gift|dial\w*|region|state|product|item|source|colou?r|language|currency|qr|bar).{0,3}code/i
  const secret = (el: Element) => {
    if (!/^(INPUT|TEXTAREA|SELECT)$/.test(tag(el))) return false
    const input = el as HTMLInputElement
    if (input.type === "password") return true
    if (/password|one-time-code|(^| )cc-/i.test(attribute(el, "autocomplete") ?? "")) return true
    const names = [
      attribute(el, "name"),
      attribute(el, "id"),
      attribute(el, "placeholder"),
      label(el),
    ].map((one) => (one ?? "").replaceAll(/([a-z])([A-Z])/g, "$1 $2").replaceAll(/[_-]+/g, " "))
    if (names.some((one) => codes.test(one) && !others.test(one))) return true
    // A few digits and nothing else, or one digit to a box, is how codes are asked for.
    const most = Number(attribute(el, "maxlength") ?? 0)
    const digits =
      attribute(el, "inputmode") === "numeric" ||
      /^(tel|number)$/.test(input.type) ||
      /^\W*(\\d|\[0-9\])/.test(attribute(el, "pattern") ?? "")
    const plain =
      /zip|post|year|month|day|date|quantity|amount|number of|^(your )?(phone|mobile|telephone)|age\b/i
    return (
      digits && (most === 1 || (most >= 4 && most <= 8)) && !names.some((one) => plain.test(one))
    )
  }
  const editable = (el: Element) =>
    (tag(el) !== "FORM" && (el as HTMLElement).isContentEditable === true) ||
    tag(el) === "TEXTAREA" ||
    (tag(el) === "INPUT" &&
      !/^(button|submit|reset|checkbox|radio|file|image|range|color|hidden)$/.test(
        (el as HTMLInputElement).type,
      ))
  const roles =
    "button,link,checkbox,radio,switch,tab,menuitem,menuitemcheckbox,menuitemradio,option,combobox,textbox,searchbox,slider".split(
      ",",
    )
  const acts = (el: Element) =>
    is(
      el,
      `a[href],button,summary,[onclick]:not(form),input:not([type=hidden]),textarea,select,${rich}`,
    ) || roles.includes(attribute(el, "role") ?? "")
  const number = (el: Element) => {
    let ref = numbers.get(el)
    if (ref === undefined) {
      ref = next++
      numbers.set(el, ref)
      refs.set(ref, el)
    }
    return ref
  }
  const valueOf = (el: Element): string =>
    /^(INPUT|TEXTAREA|SELECT)$/.test(tag(el))
      ? (el as HTMLInputElement).value
      : (el.textContent ?? "")
  /** What stood in each field when it was last known not to be the person's. */
  const known = new WeakMap<Element, string>()
  const know = (ref?: number) => {
    const all = ref === undefined ? [...document.querySelectorAll(editables)] : [refs.get(ref)]
    for (const el of all) if (el) known.set(el, valueOf(el))
  }
  let hides = false
  const line = (el: Element): string => {
    const ref = number(el)
    const input = el as HTMLInputElement
    const kind = tag(el)
    const name = label(el)
    const role = attribute(el, "role") ?? ""
    if (secret(el))
      return `[${ref}] secret field "${name}"${input.value ? " (filled in)" : ""}: only the person types here`
    const now = editable(el) || kind === "SELECT" ? valueOf(el) : ""
    if (hides && now !== "" && known.get(el) !== now)
      return `[${ref}] ${kind === "SELECT" ? "list" : "field"} "${name}" (filled in by the person)`
    if (kind === "SELECT")
      return `[${ref}] list "${name}" = "${tidy((el as HTMLSelectElement).selectedOptions[0]?.textContent)}" of ${[
        ...(el as HTMLSelectElement).options,
      ]
        .slice(0, 30)
        .map((one) => `"${tidy(one.textContent, 40)}"`)
        .join(", ")}`
    if (kind === "INPUT" && input.type === "file")
      return `[${ref}] file field "${name}": only the person gives files`
    if (
      (kind === "INPUT" && /^(checkbox|radio)$/.test(input.type)) ||
      /^(checkbox|radio|switch)$/.test(role)
    )
      return `[${ref}] ${input.type === "radio" || role === "radio" ? "option" : "tick box"} "${name}" ${(kind === "INPUT" && input.checked) || attribute(el, "aria-checked") === "true" ? "on" : "off"}`
    if (editable(el))
      return `[${ref}] field "${name}" = "${tidy(kind === "INPUT" || kind === "TEXTAREA" ? input.value : el.textContent, 200)}"`
    if (kind === "A") {
      const to = URL.parse((el as HTMLAnchorElement).href, location.href)
      const where = !to ? "" : to.origin === location.origin ? to.pathname : to.host + to.pathname
      return `[${ref}] link "${name}" ${where}`.slice(0, 260)
    }
    return `[${ref}] button "${name}"${(kind === "BUTTON" || kind === "INPUT") && input.disabled ? " (off)" : ""}`
  }
  const most = 24_000
  const read = (theirs: boolean, from: number) => {
    hides = theirs
    next = Math.max(next, from)
    const out: string[] = []
    let row = ""
    let size = 0
    let nodes = 0
    const flush = () => {
      const text = row.replace(/\s+/g, " ").trim()
      if (text !== "") {
        out.push(text)
        size += text.length + 1
      }
      row = ""
    }
    const over = () => size > most || nodes > 60_000
    const walk = (node: Node, deep: number) => {
      nodes++
      if (over() || deep > 1000) return
      if (node instanceof Text) {
        row += node.data
        return
      }
      if (!(node instanceof Element)) return
      const kind = tag(node)
      if (
        /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|SVG|HEAD)$/.test(kind) ||
        attribute(node, "aria-hidden") === "true" ||
        !seen(node)
      )
        return
      // What is pressed and has fields in it is read as the fields.
      if (acts(node) && (editable(node) || !holds(node))) {
        flush()
        row = line(node)
        flush()
        return
      }
      if (kind === "IFRAME") {
        flush()
        row = `(a frame of ${tidy((node as HTMLIFrameElement).src, 100)}: what is in it can't be read)`
        flush()
        return
      }
      const block = !/^(inline|contents)/.test(getComputedStyle(node).display)
      if (block) flush()
      if (/^H[1-6]$/.test(kind)) row += `${"#".repeat(Number(kind[1]))} `
      const alt = kind === "IMG" ? attribute(node, "alt") : null
      if (alt) row += ` (picture: ${tidy(alt)}) `
      for (const child of getKids.call(getRoot.call(node) ?? node)) walk(child, deep + 1)
      if (block) flush()
      else row += " "
    }
    for (const [ref, el] of refs) if (!getHere.call(el)) refs.delete(ref)
    const { body } = document
    if (body instanceof HTMLElement) walk(body, 0)
    flush()
    const more = over() ? "\n(There is more. This is the first part of it.)" : ""
    return {
      at: location.href,
      next,
      text: `${tidy(document.title)}\n${location.origin}${location.pathname}\n\n${out.join("\n").slice(0, most * 2)}${more}`,
    }
  }
  const at = (ref: number) => {
    const el = refs.get(ref)
    return el && getHere.call(el) ? el : undefined
  }
  const what = (ref: number): What | null => {
    const el = at(ref)
    if (!el) return null
    Element.prototype.scrollIntoView.call(el, {
      block: "center",
      inline: "center",
      behavior: "instant" as ScrollBehavior,
    })
    const box = getBoundingClientRect.call(el)
    return {
      label: label(el) || tag(el).toLowerCase(),
      theirs: secret(el)
        ? "secret"
        : tag(el) === "INPUT" && (el as HTMLInputElement).type === "file"
          ? "file"
          : null,
      takes: editable(el) ? "text" : tag(el) === "SELECT" ? "choice" : null,
      x: box.x + box.width / 2,
      y: box.y + box.height / 2,
      at: location.href,
    }
  }
  const focus = (ref: number) => {
    const el = at(ref) as HTMLInputElement | undefined
    if (!el || !editable(el) || secret(el)) return false
    el.focus()
    if (el.isContentEditable) getSelection()?.selectAllChildren(el)
    else el.select()
    return true
  }
  const choose = (ref: number, words: string) => {
    const el = at(ref)
    if (!(el instanceof HTMLSelectElement)) return false
    const wanted = tidy(words).toLowerCase()
    const all = [...el.options]
    const found =
      all.find((one) => tidy(one.textContent).toLowerCase() === wanted) ??
      all.find((one) => tidy(one.textContent).toLowerCase().includes(wanted))
    if (!found) return false
    el.value = found.value
    known.set(el, el.value)
    for (const kind of ["input", "change"]) el.dispatchEvent(new Event(kind, { bubbles: true }))
    return true
  }
  const fields = () =>
    [...document.querySelectorAll(editables)]
      .filter((el) => editable(el) && seen(el))
      .slice(0, 60)
      .map((el) => {
        const box = getBoundingClientRect.call(el)
        const { type, inputMode } = el as HTMLInputElement
        return {
          x: box.x,
          y: box.y,
          w: box.width,
          h: box.height,
          kind:
            type === "password"
              ? "password"
              : /^(email|tel|url|number)$/.test(type)
                ? type
                : inputMode === "numeric"
                  ? "number"
                  : "text",
        }
      })
  const kept = () => {
    const out: Array<[string, string]> = []
    let size = 0
    try {
      for (let n = 0; n < localStorage.length; n++) {
        const name = localStorage.key(n)!
        const value = localStorage.getItem(name) ?? ""
        size += name.length + value.length
        // A site that keeps more keeps more than a sign-in there.
        if (size > 100_000) break
        out.push([name, value])
      }
    } catch {
      // A page that may keep nothing.
    }
    return { origin: self.origin, items: out }
  }
  const keep = (origin: string, items: Array<[string, string]>) => {
    if (self.origin !== origin) return false
    try {
      for (const [name, value] of items) localStorage.setItem(name, value)
    } catch {
      // The same.
    }
    return true
  }
  const ready = () => document.readyState === "complete"
  const leads = (ref: number) => {
    const el = at(ref)
    return el instanceof HTMLAnchorElement && !el.hasAttribute("download") ? el.href : null
  }
  const press = (ref: number) => {
    const el = at(ref)
    if (!(el instanceof HTMLElement)) return false
    // A window that no person's press opened is stopped by Chrome: the link stays in this one.
    if (el instanceof HTMLAnchorElement && el.target) el.target = "_self"
    HTMLElement.prototype.click.call(el)
    return true
  }
  const write = (ref: number, text: string) => {
    if (!focus(ref)) return false
    // As typed: pages that watch their fields hear of it.
    const done = document.execCommand("insertText", false, text)
    know(ref)
    return done
  }
  const enter = (ref: number) => {
    const el = at(ref) as HTMLInputElement | undefined
    if (!el) return false
    el.focus()
    const of = {
      key: "Enter",
      code: "Enter",
      keyCode: 13,
      which: 13,
      bubbles: true,
      cancelable: true,
    }
    const go = el.dispatchEvent(new KeyboardEvent("keydown", of))
    el.dispatchEvent(new KeyboardEvent("keyup", of))
    if (go && tag(el) === "INPUT") el.form?.requestSubmit()
    return true
  }
  held.__throneHands = {
    leads,
    press,
    write,
    enter,
    read,
    know,
    ready,
    what,
    focus,
    choose,
    fields,
    kept,
    keep,
  }
  return held.__throneHands
}
