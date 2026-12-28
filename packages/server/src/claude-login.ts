// Whether throne leaves Claude Code's own login file unread. It does for a login made from its
// setup page, and on a machine somebody opens from elsewhere (managed/): what would read that file
// asks here first, the usage windows (usage.ts) and the claude.ai sessions (claude-sessions.ts). A
// person who signed in at their own machine's shell keeps those as they are. The tap reads no
// file: the login passes through it, on its way to Anthropic and nowhere else (tap.ts).
let alone: () => boolean = () => false

export const leaveClaudeLogin = (when: () => boolean): void => {
  alone = when
}
export const claudeLoginLeftAlone = (): boolean => alone()
