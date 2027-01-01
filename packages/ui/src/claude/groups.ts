// Saving a change to the person's channel groups, which are claude.ai's own.
import { Command } from "effect/ui"
import { Effect, Schema } from "effect"
import { AppMessage } from "../messages.ts"
import { moveToGroup, readChats, saveGroup } from "./client.ts"

export const SaveClaudeGroups = Command.make(
  "claude/SaveGroups",
  {
    args: {
      /** The channels to move into the group of this name, or out of any with "". */
      chats: Schema.Array(Schema.String),
      /** Else the group to rename, or to undo with "". */
      id: Schema.String,
      name: Schema.String,
    },
  },
  ({ chats, id, name }) =>
    Effect.promise(async () => {
      if (id !== "") {
        const got = await saveGroup(id, name)
        return AppMessage.SavedClaudeGroups({ error: got.ok ? "" : got.reason })
      }
      // One at a time: each save reads the groups as the last one left them.
      for (const chat of chats) {
        const got = await moveToGroup(chat, name)
        if (!got.ok) return AppMessage.SavedClaudeGroups({ error: got.reason })
      }
      return AppMessage.SavedClaudeGroups({ error: "" })
    }),
)

/** The list as it is now, after a change. */
export const ReadClaudeGroups = Command.make("claude/ReadGroups", {}, () =>
  Effect.promise(async () => {
    const got = await readChats()
    return got.ok
      ? AppMessage.ListedClaudeChats({ chats: got.value.chats, groups: got.value.groups })
      : AppMessage.Noticed({ text: got.reason })
  }),
)
