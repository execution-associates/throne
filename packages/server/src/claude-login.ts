// Whether throne leaves Claude Code's own login file unread. It does for a login made from its
// setup page: what would read that file asks here first, the usage windows (usage.ts) and the
// claude.ai sessions (claude-sessions.ts). A person who signed in at their own machine's shell
// keeps those, on the link (managed/) too, where the claude.ai chats answer the owner alone
// (main.ts, people-routes.ts). The tap reads no file: the login passes through it, on its way to
// Anthropic and nowhere else (tap.ts).
let alone: () => boolean = () => false

export const leaveClaudeLogin = (when: () => boolean): void => {
  alone = when
}
export const claudeLoginLeftAlone = (): boolean => alone()
