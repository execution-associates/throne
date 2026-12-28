// Whether throne keeps off this machine's Claude login altogether. A login made from throne's own
// setup page, or on a machine somebody opens from elsewhere (managed/), belongs to Claude Code
// alone: Anthropic lets nobody else collect, keep or pass on a Claude account's token
// (code.claude.com/docs/en/legal-and-compliance). Everything of throne's that would read that
// login or stand between Claude Code and Anthropic asks here first: the usage windows (usage.ts),
// the claude.ai sessions (claude-sessions.ts) and the tap (tap.ts). A person who signed in at
// their own machine's shell keeps those as they are.
let alone: () => boolean = () => false

export const leaveClaudeLogin = (when: () => boolean): void => {
  alone = when
}
export const claudeLoginLeftAlone = (): boolean => alone()
