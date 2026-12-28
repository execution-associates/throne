// Runs in throne's own page (scripts/scenes.ts): what is drawn under `root`, as HTML that needs no
// script, and each rule of the page's stylesheets as one of its own, with which of them it uses.
export const grab = (root: string): { html: string; css: string[]; used: number[] } => {
  const at = document.querySelector<HTMLElement>(root)!
  const app = document.querySelector<HTMLElement>(".app")!

  // ---- the stylesheet, one string for each rule, inside whatever holds it ----
  const css: string[] = []
  const used: number[] = []
  /** What depends on whoever looks stays a question; what depends on the size is answered here. */
  const asks = /prefers-|hover|pointer|resolution|print|forced-colors|display-mode/
  const matches = (selector: string) => {
    const bare = selector
      .replace(/\[data-scheme="(?:light|dark)"\]/g, "")
      .replace(/::[\w-]+(?:\([^)]*\))?/g, "")
      .replace(
        /:(?:hover|active|focus-visible|focus-within|focus|visited|disabled|enabled|checked|indeterminate|placeholder-shown|target|autofill|-webkit-autofill)\b/g,
        "",
      )
      .replace(/:not\(\s*\)/g, "")
      .replace(/:(?:is|where)\(\s*\)/g, "")
      .trim()
    if (bare === "" || bare === "*") return true
    try {
      return document.querySelector(bare) !== null
    } catch {
      return true
    }
  }
  const walk = (rules: CSSRuleList, wrap: (body: string) => string) => {
    for (const rule of rules) {
      if (rule instanceof CSSMediaRule) {
        const parts = rule.conditionText
        if (asks.test(parts)) walk(rule.cssRules, (body) => wrap(`@media ${parts}{${body}}`))
        else if (matchMedia(parts).matches) walk(rule.cssRules, wrap)
      } else if (rule instanceof CSSSupportsRule) {
        if (CSS.supports(rule.conditionText)) walk(rule.cssRules, wrap)
      } else if (rule instanceof CSSContainerRule) {
        walk(rule.cssRules, (body) => wrap(`@container ${rule.conditionText}{${body}}`))
      } else if (rule instanceof CSSLayerBlockRule) {
        walk(rule.cssRules, (body) => wrap(`@layer ${rule.name}{${body}}`))
      } else if (rule instanceof CSSLayerStatementRule) {
        used.push(css.push(rule.cssText) - 1)
      } else if (rule instanceof CSSStyleRule) {
        let text = rule.cssText
        let around = wrap
        // The page's own element is the scene's host here.
        const own = rule.selectorText
        const named = own
          .split(",")
          .map((one) => (/^(:root|html|body)$/.test(one.trim()) ? ":host" : one.trim()))
          .join(",")
        if (named.includes(":host")) text = text.replace(own, named)
        const scheme = /\[data-scheme="(light|dark)"\]/.exec(own)?.[1]
        if (scheme) {
          text = text.replaceAll(`[data-scheme="${scheme}"]`, "")
          around = (body) => wrap(`@media (prefers-color-scheme:${scheme}){${body}}`)
        }
        const n = css.push(around(text)) - 1
        if (own.split(",").some((one) => matches(one)) || matches(own)) used.push(n)
      } else if (rule instanceof CSSPropertyRule) {
        // A tree of its own registers no properties: what they start from is said to every element.
        if (!rule.inherits && rule.initialValue !== null)
          used.push(
            css.push(`*,::before,::after,::backdrop{${rule.name}:${rule.initialValue}}`) - 1,
          )
      } else if (rule instanceof CSSKeyframesRule) {
        const n = css.push(rule.cssText) - 1
        if (/^(mark-turn|spin|fx-in|pop-in)$/.test(rule.name)) used.push(n)
      }
    }
  }
  for (const sheet of document.styleSheets) {
    try {
      walk(sheet.cssRules, (body) => body)
    } catch {
      // Another origin's.
    }
  }

  // ---- what is drawn ----
  const copy = at.cloneNode(true) as HTMLElement
  const gone = "canvas, script, [class=hidden], [data-floating], .focus-trace, .toasts, [popover]"
  for (const one of copy.querySelectorAll(gone)) one.remove()
  for (const [at_, one] of [...copy.querySelectorAll(".card-choices button")].entries())
    one.setAttribute("data-answer", String(at_ + 1))
  for (const one of [copy, ...copy.querySelectorAll<HTMLElement>("*")]) {
    const key = one.getAttribute("href") ?? one.getAttribute("data-key")
    if (key && one.closest("li, .row, .line")) one.setAttribute("data-k", key)
    for (const { name } of Array.from(one.attributes))
      if (
        /^(href|id|for|on.*|draggable|tabindex|title|aria-controls|aria-describedby|aria-labelledby|aria-keyshortcuts|data-eui.*|data-place-key|target|rel)$/.test(
          name,
        )
      )
        one.removeAttribute(name)
  }
  // It is a part of somebody else's page: its headings and landmarks are none of that page's.
  for (const one of copy.querySelectorAll(
    "h1, h2, h3, h4, nav, main, header, footer, aside, [role=heading]",
  )) {
    one.setAttribute("role", "none")
    for (const said of ["aria-level", "aria-label"]) one.removeAttribute(said)
  }
  // Only an answer can be pressed: everything else is there to be seen.
  for (const one of copy.querySelectorAll(
    "a, button, input, textarea, select, [role=button], [role=radio], [role=tab]",
  ))
    if (!one.hasAttribute("data-answer")) one.setAttribute("inert", "")
  if (copy.matches(".app")) copy.removeAttribute("style")
  copy.removeAttribute("data-scheme")
  // A part of the page keeps the page's own element around it, for its rules.
  let html = copy.outerHTML
  if (at !== app) {
    const shell = app.cloneNode(false) as HTMLElement
    shell.removeAttribute("style")
    shell.removeAttribute("data-scheme")
    shell.innerHTML = html
    html = shell.outerHTML
  }
  return { html: html.replace(/<!--.*?-->/gs, ""), css, used }
}
