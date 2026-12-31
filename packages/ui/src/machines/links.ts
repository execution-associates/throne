// The sealed links of this page, one for each machine that lets this browser in. The one in front
// covers the page while it is closed, as ever; one beside it only says so in the rail, since the
// rest of the page is another machine's and goes on.
import type { PasskeyProof, SessionProve } from "@throne/link/talk"
import {
  cover,
  letAnotherIn,
  managePeople,
  signingOut,
  stillSignedIn,
  tapToOpen,
  uncover,
} from "../linked/gate.ts"
import type { Chosen, Host, Machine as Known } from "../linked/host.ts"
import { setLinkControls } from "../linked/marker.ts"
import { Link, type LinkState } from "../linked/wire.ts"
import type { Machines, Reach, Way } from "./machines.ts"

const reachOf = (
  state: LinkState,
  heard: number | null,
  pressed: boolean,
  why: string | undefined,
): Reach => {
  switch (state.at) {
    case "open":
      return { at: "open" }
    case "opening":
      return { at: "opening" }
    case "lost":
      return { at: "offline", since: heard }
    case "locked":
      return why === undefined ? { at: "locked" } : { at: "locked", why }
    case "passkey":
      // The person is at it, or nobody asked for it.
      return { at: pressed ? "opening" : "locked" }
    case "revoked":
      return { at: "refused", why: "No longer lets this browser in" }
    case "apps-only":
      return { at: "refused", why: "Takes the desktop app only" }
  }
}

const wayOf = (link: Link): Way => ({
  request: (request) => link.request(request),
  open: (path, hear) => link.listen(path, hear),
})

export const openLinks = async (
  host: Host,
  all: Machines,
  on: {
    /** The machine to begin with in front; none when that is not a linked one. */
    readonly first: Chosen | undefined
    /** Back to the list of machines. */
    readonly leave: () => void
    /** Out of the site: there is nothing here to go on with. */
    readonly signedOut: () => void
    /** Told each time the one in front opens. */
    readonly opened: (id: string) => void
    /** Locks what the page has beside these. */
    readonly lockToo?: () => void
  },
) => {
  const { prove } = host
  const links = new Map<string, { readonly link: Link; readonly machine: Known }>()
  /** Those that were open in front once: what covers them then is a bar, not a page. */
  const shown = new Set<string>()
  let ahead = on.first?.id
  /** The page is asking for something of its own. */
  let aside = false

  const draw = (id: string) => {
    if (aside) return
    const { link, machine } = links.get(id)!
    cover(link.state, machine, host, {
      opened: shown.has(id),
      unlock: () => link.unlock(),
      leave: on.leave,
    })
  }
  const controls = (id: string) => {
    const { link } = links.get(id)!
    setLinkControls({
      name: host.name,
      ...(host.feedback ? { feedback: host.feedback } : {}),
      get people() {
        return prove && link.sharing
          ? () => managePeople((action, args) => link.owner(action, args, prove))
          : undefined
      },
      get owner() {
        return prove && link.sharing
          ? (action: string, args: Record<string, unknown>) => link.owner(action, args, prove)
          : undefined
      },
      ...(prove
        ? {
            throneUpdates: (args: Record<string, unknown>) =>
              link.owner("throne_updates", args, prove),
          }
        : {}),
      invite: () => prove && letAnotherIn(link, prove),
      // Whoever locks this page means all that it shows.
      lock: lockAll,
      times: () => link.times,
      setTimes: (times) => link.setTimes(times, prove),
      leave: on.leave,
      signOut: () => void signOut(),
    })
  }
  const lockAll = () => {
    for (const { link } of links.values()) link.lock()
    on.lockToo?.()
  }
  const signOut = async (): Promise<void> => {
    // Each machine hears it from here, so before the site lets this browser go.
    aside = true
    lockAll()
    signingOut()
    try {
      await host.signOut()
    } catch {
      // The machines stay locked. That the site still knows this browser is said, not hidden.
      return stillSignedIn(() => void signOut(), on.leave)
    }
    on.signedOut()
  }

  /** The press may be too long ago for this browser, once the machine has asked: it takes a new one, on a button. */
  const askAgain = (machine: Known, asked: SessionProve) => (error: unknown) => {
    if (navigator.userActivation?.isActive !== false) throw error
    return new Promise<PasskeyProof>((done, none) => {
      aside = true
      const end = () => {
        uncover()
        aside = false
        if (ahead !== undefined) draw(ahead)
      }
      const leave = { words: "Not now", press: () => (end(), none(error as Error)) }
      void tapToOpen(machine, () => prove!(asked), leave.press, leave.words).then((proof) => {
        end()
        done(proof)
      })
    })
  }

  const add = async (machine: Chosen) => {
    let heard: number | null = null
    /** Whether the person pressed to open it, so that a passkey may be asked for. */
    let pressed = machine.id === on.first?.id
    /** Why the person's last try to open it came to nothing. */
    let why: string | undefined
    const link: Link = new Link(
      host.sessions(machine.id),
      (state) => {
        if (state.at === "open") {
          heard = Date.now()
          why = undefined
        }
        // A press is for now: a machine that comes back later asks for nothing by itself.
        if (state.at === "open" || state.at === "lost") pressed = false
        if (links.has(machine.id) && links.get(machine.id)!.link !== link) return
        all.reached(machine.id, reachOf(state, heard, pressed, why))
        if (machine.id !== ahead) return
        if (state.at === "open") {
          on.opened(machine.id)
          shown.add(machine.id)
        }
        draw(machine.id)
      },
      Date.now,
      prove &&
        ((asked) => {
          if (machine.id === ahead) return tapToOpen(machine, () => prove(asked), on.leave)
          // Nobody asked for a passkey here: it waits for a press in the rail.
          if (!pressed) return Promise.reject(new Error("not asked for"))
          return prove(asked)
            .catch(askAgain(machine, asked))
            .catch((error: unknown) => {
              pressed = false
              why = "Your passkey didn't open it"
              throw error
            })
        }),
      host.tickets && {
        // Taken once the machine asks for it: one that is off now is come back to later.
        first: async () =>
          machine.ticket ?? (await host.tickets!.take(machine.id).catch(() => undefined)),
        keep: (ticket) => void host.tickets!.keep(machine.id, ticket).catch(() => undefined),
        drop: () => void host.tickets!.drop(machine.id).catch(() => undefined),
      },
    )
    links.set(machine.id, { link, machine })
    all.put({
      id: machine.id,
      name: machine.name,
      kind: "own",
      way: wayOf(link),
      reach: { at: "opening" },
      unlock: () => {
        pressed = true
        why = undefined
        link.unlock()
      },
      touch: () => link.touch(),
      forget: () => {
        link.lock()
        links.delete(machine.id)
        all.remove(machine.id)
        void host.forget(machine.id).catch(() => undefined)
      },
    })
  }

  host.onSignedOut?.(() => {
    aside = true
    lockAll()
    on.signedOut()
  })

  if (on.first) {
    await add(on.first)
    all.bringForward(on.first.id)
    controls(on.first.id)
  }
  for (const machine of (await host.state()).machines)
    if (!links.has(machine.id)) await add(machine)

  return {
    lock: lockAll,
    signOut: () => void signOut(),
    /** One that has just let this browser in, or that was chosen: it opens beside the rest. */
    add: async (machine: Chosen) => {
      if (!links.has(machine.id)) await add(machine)
      all.get(machine.id)!.unlock!()
    },
    aside: (now: boolean) => {
      aside = now
      if (!now && ahead !== undefined) draw(ahead)
    },
    begin: () => {
      for (const { link } of links.values()) link.unlock()
    },
    /** The person touched the page: that is the machine in front, and no other's time starts anew. */
    touch: () => {
      if (ahead !== undefined) links.get(ahead)?.link.touch()
    },
    /** Another machine is in front, a linked one or not. */
    inFront: (id: string) => {
      ahead = links.has(id) ? id : undefined
      if (ahead === undefined) return
      shown.add(ahead)
      controls(ahead)
      draw(ahead)
    },
  }
}
