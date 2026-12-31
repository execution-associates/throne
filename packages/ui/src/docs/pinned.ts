// What is pinned in the Library, for the sidebar's Pinned: the docs and pages of every machine, in
// the order they were pinned, as the Library lists them. The Library's pin is the only one there is.
import type { Chat, Group } from "../claude/client.ts"
import { Command, Subscription } from "effect/ui"
import { Effect, Stream } from "effect"
import { type Pinned, pinnedOf } from "../domain/fleet.ts"
import { AppMessage } from "../messages.ts"
import type { AppModel } from "../model.ts"
import { docRoute, libraryPageRoute, type AppRoute, type Place } from "../routes.ts"
import {
  docsChanged,
  docsChanges,
  listAllPages,
  listDocs,
  pinDoc,
  pinLibraryPage,
  type DocSummary,
  type StoredPage,
  LibraryPin,
  libraryPinKey,
  withLibrary,
} from "./client.ts"

/** What the sidebar's Pinned lists: a bot, an agent or terminal, or a doc or page of the Library's. */
export type PinnedRow =
  | Pinned
  | { readonly key: string; readonly kind: "library"; readonly pin: LibraryPin }
  | { readonly key: string; readonly kind: "chat"; readonly chat: Chat }
  /** A group of Duet channels, with those of it that are not pinned by themselves. */
  | {
      readonly key: string
      readonly kind: "chatgroup"
      readonly group: Group
      readonly chats: ReadonlyArray<Chat>
    }

/** All of them, in the person's one order. */
export const pinnedRows = ({
  world,
  pins,
  libraryPins,
  claudeChats,
  claudeGroups,
}: Pick<
  AppModel,
  "world" | "pins" | "libraryPins" | "claudeChats" | "claudeGroups"
>): ReadonlyArray<PinnedRow> => {
  const work = new Map(pinnedOf(world, pins).map((one) => [one.key, one]))
  const library = new Map(libraryPins.map((pin) => [libraryPinKey(pin), pin]))
  return withLibrary(pins, libraryPins).flatMap((key): ReadonlyArray<PinnedRow> => {
    const pin = library.get(key)
    if (pin) return [{ key, kind: "library", pin }]
    const chat = claudeChats.find((one) => chatPin(one.id) === key)
    if (chat) return [{ key, kind: "chat", chat }]
    const group = claudeGroups.find((one) => groupPin(one.id) === key)
    if (group) {
      const of = claudeChats.filter(
        (one) =>
          group.channels.includes(one.id) && !one.archived && !pins.includes(chatPin(one.id)),
      )
      return [{ key, kind: "chatgroup", group, chats: of }]
    }
    const one = work.get(key)
    return one ? [one] : []
  })
}

/** A chat's pin key. */
export const chatPin = (id: string): string => `chat:${id}`

/** A group of channels' pin key. */
export const groupPin = (id: string): string => `chat:group_${id}`

export const libraryPinRoute = ({ page, id }: LibraryPin): AppRoute =>
  page === undefined ? docRoute(id) : libraryPageRoute(page, id)

export const libraryPinHere = ({ page, id }: LibraryPin, place: Place): boolean =>
  page === undefined
    ? place.kind === "doc" && place.id === id
    : place.kind === "page" && place.owner === page && place.id === id

/** The pinned ones, first pinned first. An archived doc is in no list of docs, and so not here. */
export const libraryPinsOf = (
  docs: ReadonlyArray<DocSummary>,
  pages: ReadonlyArray<StoredPage>,
): ReadonlyArray<LibraryPin> =>
  [
    ...docs.map(({ id, title, pinnedAt }) => ({ at: pinnedAt, pin: { id, title } })),
    ...pages.map(({ page, id, title, pinnedAt }) => ({ at: pinnedAt, pin: { page, id, title } })),
  ]
    .flatMap(({ at, pin }) => (typeof at === "number" ? [{ at, pin }] : []))
    .toSorted((a, b) => a.at - b.at)
    .map(({ pin }) => pin)

/** The pins now, as each changes here, and now and then for a change from elsewhere. */
export const watchLibraryPins = Subscription.make("library-pins", "30 seconds", (every) =>
  Stream.merge(Stream.tick(every), docsChanges).pipe(
    Stream.mapEffect(() => Effect.promise(() => Promise.all([listDocs(), listAllPages()]))),
    // One that could not be read says nothing: what is on screen stays.
    Stream.flatMap(([docs, pages]) =>
      docs.ok && pages.ok
        ? Stream.succeed(
            AppMessage.ReadLibraryPins({ pins: libraryPinsOf(docs.value, pages.value) }),
          )
        : Stream.empty,
    ),
  ),
)

export const UnpinLibrary = Command.make(
  "app/UnpinLibrary",
  { args: { pin: LibraryPin } },
  ({ pin: { page, id, title } }) =>
    Effect.promise(async () => {
      const got =
        page === undefined ? await pinDoc(id, false) : await pinLibraryPage(page, id, false)
      // Either way the lists are read again: a refused one comes back.
      docsChanged()
      return AppMessage.Noticed({
        text: got.ok ? `Unpinned ${title}.` : `Could not unpin ${title}: ${got.reason}`,
      })
    }),
)
