// Some sites turn a browser away that says it is one of Cloudflare's: with a check that a person is to
// press, or for good. The agent hears that in throne's words, so that it neither takes the wall for the
// page nor tries its way around it.

/** Longer pages have more to say than that nobody comes in. */
const mostOfWall = 2500
const checks =
  /(verify|confirm|check\w*) (that )?(you are|you're|if you are|you’re) (a |not a )?(human|robot|person)|are you (a )?(human|robot)|i'?m not a robot|just a moment\.\.\.|unusual traffic|press (&|and) hold|complete the (security )?check|checking your browser|security verification|enable javascript and cookies to continue/i
const refusals =
  /you'?ve been blocked|you have been blocked|access (to this page )?(has been |is )?(denied|blocked)|blocked by network security|automated (access|requests|queries)|request (was )?blocked|bot (traffic )?detected|error 1020/i
const frames =
  /\(a frame of https:\/\/(challenges\.cloudflare\.com|www\.google\.com\/recaptcha|[\w.-]*hcaptcha\.com|[\w.-]*captcha-delivery\.com|[\w.-]*arkoselabs\.com)/i
const places = [/^https:\/\/www\.google\.[a-z.]+\/sorry\//]

/** Something to fill in, as hands.ts writes it: then the page is of use, whatever check stands beside. */
const fields = /^\[\d+\] (secret field|field|list|tick box|option|file field) /m

/**
 * What the agent is told of a page that is only a wall; undefined for any other. `own` is whether the
 * person's own Chrome can be had here, by the extension (own.ts).
 */
export function wall(at: string, text: string, own = false): string | undefined {
  const known = places.some((one) => one.test(at))
  if (!known && (text.length > mostOfWall || fields.test(text))) return undefined
  const asks = known || checks.test(text) || frames.test(text)
  if (!asks && !refusals.test(text)) return undefined
  const way = asks
    ? "They can press its check themselves with Take over in the tab Browser of this chat, or open the site in their own browser."
    : "They can open it in their own browser."
  return `This site turns this browser away. Tell the person so in one sentence, and don't try to get around it. ${way}${own ? " If it has to be you, their own Chrome may do: with Throne's extension in it, browser_open with own true opens the site there, and they are asked first where they haven't listed it." : ""}`
}
