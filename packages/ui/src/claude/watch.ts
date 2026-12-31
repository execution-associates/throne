// The sidebar's list of chats, read now and every half minute.
import { Subscription } from "effect/ui"
import { Effect, Stream } from "effect"
import { type Chat, readChats } from "./client.ts"

export const watchClaudeChats = <M>(listed: (chats: ReadonlyArray<Chat>) => M) =>
  Subscription.make("claude-sidebar", "30 seconds", (every) =>
    Stream.tick(every).pipe(
      Stream.mapEffect(() => Effect.promise(readChats)),
      Stream.filter((answer) => answer.ok),
      Stream.map((answer) => listed(answer.value.chats)),
    ),
  )
