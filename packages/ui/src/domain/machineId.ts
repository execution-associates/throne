// Which Throne a thing belongs to. Every machine is a whole Throne that numbers its own agents and
// asks, so `t7` is on each of them. What the page shows of a machine other than the one in front
// carries that machine's ID, which never changes; its name is for the eye alone. `laptop/t7` is
// something else: a computer that one Throne reaches by ssh.
import type { Terminal } from "@throne/protocol"
import type { Ask } from "./chat.ts"

/** `m_…` is a machine of the person's (managed/identity.ts), `c_…` one in our cloud. */
const qualified = /^([mc]_[\w-]{8,64})!([\s\S]+)$/
const id = /^[mc]_[\w-]{8,64}$/

export const isMachineId = (text: string): boolean => id.test(text)

export const onMachine = (machine: string, local: string): string => {
  if (!isMachineId(machine)) throw new Error(`${machine} is no machine's ID`)
  // Said twice it would go to the wrong one.
  if (qualified.test(local)) throw new Error(`${local} has its machine already`)
  return `${machine}!${local}`
}

/** The machine and what it calls the thing; no machine for one of the machine in front. */
export const offMachine = (
  text: string,
): { readonly machine: string | undefined; readonly local: string } => {
  const [, machine, local] = qualified.exec(text) ?? []
  return machine === undefined || local === undefined
    ? { machine: undefined, local: text }
    : { machine, local }
}

/** A terminal of another machine's. It loses its short name, which two machines may both use. */
export const terminalOn = (machine: string, terminal: Terminal): Terminal => ({
  ...terminal,
  title: terminal.title || (terminal.name ?? ""),
  name: null,
  address: onMachine(machine, terminal.address),
  ...(terminal.parent ? { parent: onMachine(machine, terminal.parent) } : {}),
  labels: Object.fromEntries(
    Object.entries(terminal.labels).map(([name, value]) => [
      name,
      value === ""
        ? value
        : name === "throne.parent"
          ? value.startsWith("bot:")
            ? `bot:${onMachine(machine, value.slice(4))}`
            : onMachine(machine, value)
          : name === "throne.bot"
            ? onMachine(machine, value)
            : value,
    ]),
  ),
})

export const askOn = (machine: string, ask: Ask): Ask => {
  const { agent } = ask
  if (!agent) return { ...ask, id: onMachine(machine, ask.id), bot: onMachine(machine, ask.bot) }
  // Its page is one of its own machine's: the way there brings that machine to the front.
  const { page, for: whom, ...rest } = agent
  const [, kind, at] = /^\/(agent|bot)\/([^/]+)$/.exec(page ?? "") ?? []
  return {
    ...ask,
    id: onMachine(machine, ask.id),
    agent: {
      ...rest,
      address: onMachine(machine, agent.address),
      ...(kind && at
        ? { page: `/${kind}/${encodeURIComponent(onMachine(machine, decodeURIComponent(at)))}` }
        : {}),
      ...(whom ? { for: onMachine(machine, whom) } : {}),
    },
  }
}

/** A thing's own name, for the eye: its machine is said beside it. */
export const shownName = (name: string): string => offMachine(name).local

/**
 * How another machine's fold, pin or mark is known here, and back: some hold an address or a bot's
 * name after a word of their own (`kids:t1`, `bot:clem`).
 */
export const keyOn = (machine: string, key: string): string => {
  const [, word, rest] = /^(kids|bot|agent|doc|page):([\s\S]+)$/.exec(key) ?? []
  return word && rest ? `${word}:${onMachine(machine, rest)}` : onMachine(machine, key)
}
export const keyOff = (
  key: string,
): { readonly machine: string | undefined; readonly key: string } => {
  const [, word = "", rest = key] = /^((?:kids|bot|agent|doc|page):)([\s\S]+)$/.exec(key) ?? []
  const { machine, local } = offMachine(rest)
  return { machine, key: `${word}${local}` }
}
export const keysOn = <A>(
  machine: string,
  record: Readonly<Record<string, A>>,
): Readonly<Record<string, A>> =>
  Object.fromEntries(Object.entries(record).map(([key, value]) => [keyOn(machine, key), value]))

/**
 * What is typed for a machine's thing (`ask:aask_1`, `answer:t7:0`, `chat:a1`), known as another
 * machine's, and back.
 */
export const draftOn = (machine: string, key: string): string =>
  key.replace(
    /^(\w+:)([\s\S]+)$/,
    (_, word: string, rest: string) => word + onMachine(machine, rest),
  )
export const draftOff = (
  key: string,
): { readonly machine: string | undefined; readonly key: string } => {
  const [, word = "", rest = key] = /^(\w+:)([\s\S]+)$/.exec(key) ?? []
  const { machine, local } = offMachine(rest)
  return { machine, key: word + local }
}

/** The fields of a request's body that name a terminal or an ask. Nothing a person typed is looked at. */
const naming: ReadonlySet<string> = new Set(["terminal", "ask", "id", "address"])
/** Those that name one in some requests and something else in others: looked at where they say a machine. */
const sometimes: ReadonlySet<string> = new Set(["agent", "parent"])

/**
 * Where a request goes: the machine that what it names belongs to, with that machine's own names in
 * it. One that names things of two machines goes nowhere.
 */
export const aimed = (
  path: string,
  body: unknown,
): { readonly machine: string | undefined; readonly path: string; readonly body: unknown } => {
  const machines = new Set<string | undefined>()
  const local = (text: string) => {
    const off = offMachine(text)
    machines.add(off.machine)
    return off.local
  }
  const [route = "", query] = path.split(/\?(.*)/s)
  const plain = route
    .split("/")
    .map((part) => {
      const { machine, key: own } = keyOff(decodeURIComponent(part))
      if (machine === undefined) return part
      machines.add(machine)
      return encodeURIComponent(own)
    })
    .join("/")
  let asked = ""
  if (query !== undefined) {
    const all = new URLSearchParams(query)
    let changed = false
    for (const name of ["t", "terminal", "address", "job"]) {
      const value = all.get(name)
      if (value === null || offMachine(value).machine === undefined) continue
      all.set(name, local(value))
      changed = true
    }
    asked = `?${changed ? all.toString() : query}`
  }
  const inside = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(inside)
    if (value === null || typeof value !== "object") return value
    return Object.fromEntries(
      Object.entries(value).map(([name, one]) => [
        name,
        typeof one === "string" &&
        (naming.has(name) || (sometimes.has(name) && offMachine(one).machine !== undefined))
          ? local(one)
          : inside(one),
      ]),
    )
  }
  const sent = inside(body)
  if (machines.size > 1) throw new Error("This names things on two machines.")
  return { machine: [...machines][0], path: plain + asked, body: sent }
}

/**
 * A place of the page as the machine in front has it. An address may name its machine, as a link in the
 * sidebar does while another is in front: once that one is in front it is only the place on it. What is
 * another's has none here, and never its namesake's: Now.
 */
export const placeOn = (front: string, place: string): string => {
  try {
    const { machine, path } = aimed(place, undefined)
    return machine === undefined ? place : machine === front ? path : "/now"
  } catch {
    return "/now"
  }
}
