// The sidebar's list of chats, read now and every half minute.
import { Subscription } from "effect/ui"
import { Effect, Stream } from "effect"
import { type Chat, type Group, readChats } from "./client.ts"

export const watchClaudeChats = <M>(
  listed: (chats: ReadonlyArray<Chat>, groups: ReadonlyArray<Group>) => M,
) =>
  Subscription.make("claude-sidebar", "8 seconds", (every) =>
    Stream.tick(every).pipe(
      Stream.mapEffect(() => Effect.promise(readChats)),
      Stream.filter((answer) => answer.ok),
      Stream.map((answer) => listed(answer.value.chats, answer.value.groups)),
    ),
  )
