import { mergeOrder, type SectionKey, sectionDragKey, sectionOrderOf } from "./domain/pinOrder.ts"
import { claudeUrl } from "./claude/mark.ts"
import { chatInput, isSessionCommand } from "./agent/Chat.ts"
import {
  comboOf,
  holdShortcuts,
  keysFor,
  mac,
  rowsFor,
  withShortcut,
  type ShortcutId,
} from "./domain/shortcuts.ts"
import { Command, Component, Mount, Router, Subscription } from "effect/ui"
import { addFiles, AnswerPastes, dropFile, resolveFiles } from "./now/answerFiles.ts"
import { ChatFont, chatSpec, chatVars, ownFace, TerminalFont, terminalSpec } from "./domain/text.ts"
import { PaintChrome, screenId } from "./shell/chrome.ts"
import { pageMotion } from "./shell/navigation.ts"
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html"
import type { View } from "effect/ui"
import {
  browserLabel,
  type Bot,
  askGroupId,
  groupArrived,
  groupMembers,
  inboxTag,
  isOmpAgent,
  throneThemeFonts,
  type Parked,
  type Terminal,
  themeJsonSchema,
  themeSchemaPath,
} from "@throne/protocol"
import { changed, same } from "@throne/protocol/since-read"
import { Effect, Equal, type Option, Queue, Schedule, Schema, Stream } from "effect"
import { heardNews, readNow } from "./domain/news.ts"
import { closeGoneNotifications } from "./domain/notify.ts"
import { keepHeld } from "./shell/held.ts"
import { keepSendKey } from "./domain/sendKey.ts"
import { keepAsksViewed } from "./domain/asksViewed.ts"
import { isDesktop, keepDesktopNotices, noticeKey, noticesOf } from "./desktop.ts"
import { doneItems } from "./domain/done.ts"
import { AgentView } from "./agent/Agent.ts"
import {
  askPage,
  asksOnScreen,
  paneAsks,
  paneShown,
  paneTabs,
  PaneWork,
  splitBox,
} from "./agent/Pane.ts"
import { Screen } from "./agent/Screen.ts"
import { BotChat, BotPage } from "./bot/Bot.ts"
import {
  AnswerAsk,
  AnswerAsks,
  OpenOptionLink,
  DropAskNow,
  ReopenAskNow,
  AnswerPermission,
  PressDialogKey,
  AnswerQuestion,
  AnswerQuestions,
  AnswerQuestionText,
  BotAction,
  DismissBotAlert,
  CloseTerminal,
  DeleteBot,
  fleetChanges,
  ForgetParked,
  Hold,
  LoadAppearance,
  LoadAsks,
  LoadBots,
  SavePinOrder,
  SavePin,
  LoadChanges,
  LoadMachines,
  LoadMentionModels,
  LoadModels,
  LoadParked,
  LoadProjects,
  LoadProviders,
  LoadSetupNeed,
  LoadSeen,
  LoadOlderTranscript,
  LoadTranscript,
  ScrollChatToLatest,
  ScrollChatToPrompt,
  FocusLanding,
  LoadUsage,
  SaveAppearanceThenUsage,
  LoadMeeting,
  InterruptTerminal,
  QueueToTerminal,
  AwaitSaid,
  SendSaid,
  SendToTerminal,
  UnqueueFromTerminal,
  MarkSeen,
  NameParked,
  NameTerminal,
  RenameParked,
  RenameTerminal,
  ParkTerminal,
  ReadThemeFile,
  RenderTexture,
  ResumeAgent,
  ResumeParked,
  SaveAppearance,
  DeleteThemeFile,
  FocusThemeField,
  StartThemeAgent,
  ThemeMenuChoice,
  PickThemeColour,
  StartAgent,
  ForkAgent,
  RestartAgent,
  StartTerminal,
  TrustFolder,
  agentOrderKey,
  SaveRail,
  LoadRemote,
  LoadRemotes,
  LoadSdkStream,
  LoadUiState,
  SaveUiState,
  SaveAgentDefaults,
  RememberOwnChrome,
  SaveAgentView,
  SaveAskMinimized,
  ExchangeDraft,
  SavePane,
  openFileAsks,
  DeliverPageMessage,
  AccessPageState,
  DeliverPageChange,
  PostPageEvent,
  themeChanges,
  CopyText,
  shellTroubles,
  TryShellAgain,
} from "./commands.ts"
import { remembered } from "./storage.ts"
import { FIELD_GRAIN, FIELD_SURFACE, PLATE, STRENGTH, SURFACE } from "./domain/character.ts"
import {
  agentById,
  botPin,
  endedById,
  attention,
  rowTitleOf,
  shells,
  asksTrust,
  botState,
  childrenOf,
  ownAgents,
  finished,
  idOf,
  parentOf,
  workingFor,
  endLabel,
  parkable,
  forkable,
  archivable,
  restartable,
  permissionOf,
  projectOf,
  questionOf,
  questionsOf,
  quiet,
  statusLine,
  botOf,
  terminalOfBot,
  machineOf,
  titleOf,
  unseen,
  waiting,
  type Waiting,
  whereOf,
  reachOf,
  isTerminal,
  markOf,
} from "./domain/fleet.ts"
import {
  addressOf,
  botPage,
  clampShare,
  hostOf,
  horizontalOf,
  movedTab,
  pageIdOf,
  pageTab,
  type Pane,
  type PaneKept,
  pageOf,
  paneShare,
  shownTab,
  isView,
  sideOpen,
  terminalTab,
  withoutTab,
  withTab,
} from "./domain/pane.ts"
import { ago } from "./domain/time.ts"
import {
  type Ask,
  askerOf,
  closedMs,
  openAsks,
  undoable,
  withAsk,
  withClosedAsk,
  withOpenAsks,
} from "./domain/chat.ts"
import { chatEvents } from "./chat/stream.ts"
import { keyOff, offMachine, shownName } from "./domain/machineId.ts"
import {
  calledOf,
  everyAsk,
  everyBot,
  everyTerminal,
  type OtherMachine,
  type PageKept,
  pinsWith,
  reachWords,
} from "./domain/others.ts"
import { missingWords } from "./machines/everywhere.ts"
import { kept, keptFold, mainOf, several, together } from "./domain/together.ts"
import { setWhose } from "./machines/whose.ts"
import {
  AddMachine,
  BringForward,
  canAdd,
  ForgetMachine,
  KeepPage,
  RenameMachine,
  SavePinOn,
  UnlockMachine,
} from "./machines/commands.ts"
import { hasTerminals, machines, offers } from "./machines/machines.ts"
import { backTo, wordsFollow } from "./domain/words.ts"
import { chromeSent, chromeSpent, letsByAnswer, letsByChat } from "./now/OwnChromeLine.ts"
import { cameForward, noteFront, takeFirst, withKnown } from "./machines/known.ts"
import { besideChanges, outcomes } from "./machines/watch.ts"
import {
  ansiFromUi,
  builtInThemes,
  changeSummary,
  editLabel,
  pickableRoles,
  themeAgentPrompt,
  themeAgentTitle,
  themeKey,
  exportTheme,
  FIELD,
  FIELD_SOAK,
  FIELD_WASH,
  PICTURE_WASH,
  fieldDim,
  fixContrast,
  paletteFrom,
  parseTheme,
  pictures,
  type ThemeDef,
  themeVars,
  TIDE,
  TIDE_STRENGTH,
  wholeDim,
  xtermTheme,
} from "./domain/themes.ts"
import { emptyWorld, type World } from "./domain/world.ts"
import { AppMessage } from "./messages.ts"
import {
  activeTheme,
  allThemes,
  AppModel,
  OpenAsk,
  themeAgentOf,
  defaultAppearance,
  draftOf,
  mentionsOf,
  draftFilesOf,
  type Held,
  prefsOf,
  seenOf,
  shownWorld,
  statusKey,
  hasClaudeSession,
  streamsLive,
  themeById,
  viewOf,
  botViewKey,
  botViewOf,
  chatOnly,
  viewKey,
  voiceOf,
  chatPrograms,
} from "./model.ts"
import { joined } from "./terminal/talk.ts"
import {
  emptyLive,
  foldSdkEvents,
  heldBlocks,
  revealEvery,
  revealStep,
  revealSteps,
  textLength,
} from "./domain/sdk.ts"
import {
  insertMention,
  mentionAt,
  modelSource,
  throneMentions,
  toDraft,
  toSent,
} from "./domain/mentions.ts"
import { RevealMention } from "./ui/Mentions.ts"
import { chatOfRecords, shouldQueueChat, withNewer } from "./domain/transcript.ts"
import { sessionSettingCommand } from "./domain/session.ts"
import { turnsOf } from "./domain/turns.ts"
import { transcriptImageSrc } from "./client.ts"
import { ChatLoading, ChatOrLoading } from "./agent/ChatLoading.ts"
import { currentQuestion, cardRefs, waitingKey } from "./now/Cards.ts"
import { Creator, SaveDraft } from "./now/Creator.ts"
import { inClaude } from "./embed/marker.ts"
import { createDoc, docsChanged, libraryPinKey } from "./docs/client.ts"
import { DocPage } from "./docs/DocPage.ts"
import { FilePage } from "./files/FilePage.ts"
import { LibraryPage } from "./docs/LibraryPage.ts"
import { DocsIndex, type LibraryOwner } from "./docs/DocsIndex.ts"
import { JobNew } from "./jobs/JobNew.ts"
import { JobPage } from "./jobs/JobPage.ts"
import { JobsIndex, JobsTabs } from "./jobs/JobsIndex.ts"
import { ClaudePage } from "./claude/ClaudePage.ts"
import { ReadClaudeGroups, SaveClaudeGroups } from "./claude/groups.ts"
import { watchClaudeChats } from "./claude/watch.ts"
import { LogPage } from "./log/LogPage.ts"
import { SetupPage } from "./setup/SetupPage.ts"
import { bodyClass, pageClass } from "./jobs/parts.ts"
import { Webhooks } from "./webhooks/Webhooks.ts"
import { Bar } from "./ui.ts"
import { LoadJobRuns } from "./jobs/live.ts"
import { RunPage } from "./jobs/RunPage.ts"
import { reopenLibraryPage } from "./docs/client.ts"
import { NowView } from "./now/NowView.ts"
import { MeetingDetails } from "./now/Meeting.ts"
import {
  agentRoute,
  AppRoute,
  botRoute,
  botsRoute,
  type BotTab,
  jobNewRoute,
  jobsRoute,
  logRoute,
  nowRoute,
  setupRoute,
  docRoute,
  parkedRoute,
  type Place,
  placeOf,
  type SettingsSection,
  type SetUnder,
  settingsRoute,
  rowRoute,
  connectionsRoute,
  askRoute,
  claudeRoute,
  chatLinkOf,
  href,
  oldLinkOf,
  docsRoute,
  onOther,
} from "./routes.ts"
import {
  hasConnections,
  sectionLabel,
  shown as shownSettings,
  shownSections,
} from "./settings/rows.ts"
import { ConnectionsView } from "./connections/Connections.ts"
import { watchApps } from "./connections/watch.ts"
import {
  chatPin,
  groupPin,
  libraryPinRoute,
  pinnedRows,
  UnpinLibrary,
  watchLibraryPins,
} from "./docs/pinned.ts"
import { SettingsView } from "./settings/Settings.ts"
import { Help } from "./shell/Help.ts"
import { endPeek, leavePeek, peekEnding, peekOpen, turnPeek } from "./domain/peek.ts"
import {
  escapedPeek,
  leftPeek,
  peekAfter,
  peekLanding,
  PeekMenuAt,
  peekSeenAfter,
  PeekView,
  type PeekViewOptions,
} from "./shell/Peek.ts"
import { ExitedView } from "./agent/Exited.ts"
import { ParkedView, parkedAddress, parkedByAgentId, parkedTerminal } from "./agent/Parked.ts"
import { AgentsList, BotsList } from "./shell/Lists.ts"
import { RowMenu, type MenuItem } from "./shell/Menu.ts"
import { Palette, type PaletteItem } from "./shell/Palette.ts"
import {
  doneAskRoute,
  pinLink,
  sectionHeadRef,
  doneSection,
  Rail,
  RailStrip,
  TabBar,
} from "./shell/Rail.ts"
import { dragThreshold, dropOf, movedBy } from "./domain/pinOrder.ts"
import { UsageFooter, UsageStrip } from "./shell/Usage.ts"
import { Inbox } from "./shell/Inbox.ts"
import { arrivalOf, freshAsks, Toasts, toastFor, unmaskedToast } from "./shell/toasts.ts"
import { agentOverflow, botOverflow } from "./shell/header.ts"
import { EdgeBack } from "./ui/EdgeBack.ts"
import { Modal } from "./ui/Modal.ts"
import { Feedback } from "./shell/Feedback.ts"
import { linkControls } from "./linked/marker.ts"
import { Field } from "./spindrift/Field.ts"
import { PaintWater } from "./spindrift/Tide.ts"
import { MovingBackdrop } from "./ui/MovingBackdrop.ts"
import { Loading } from "./ui/Loading.ts"
import { Button, buttonClass, ButtonLink } from "./ui/Button.ts"
import { NameWithAi } from "./ui/Field.ts"

/** A notice's Open or Undo: an accent text control, 28px. */
const noticeActionClass =
  "text-button notice-undo inline-flex h-control cursor-pointer items-center px-1 text-13 text-accent underline underline-offset-4 hover:text-strong"

export const MakeDoc = Command.make("app/MakeDoc", {}, () =>
  Effect.promise(async () => {
    const got = await createDoc("Untitled doc")
    if (!got.ok) return AppMessage.Noticed({ text: `Could not create doc: ${got.reason}` })
    docsChanged()
    return AppMessage.ClickedGo({ route: docRoute(got.value.id) })
  }),
)

/** Puts a Library page's closed tab back in its pane, as throne kept it, then goes to it (`to`, an href). */
export const ReopenLibraryPage = Command.make(
  "app/ReopenLibraryPage",
  { args: { page: Schema.String, id: Schema.String, to: Schema.String } },
  ({ page, id, to }) =>
    Effect.promise(async () => {
      const got = await reopenLibraryPage(page, id)
      if (!got.ok) return AppMessage.Noticed({ text: `Could not open it: ${got.reason}` })
      const route = AppRoute.parse(to)
      return route._tag === "Some"
        ? AppMessage.ClickedGo({ route: route.value })
        : AppMessage.Noticed({ text: "Could not open it." })
    }),
)

/** The Library reads its pages again: an agent opened one. */
export const NoteLibrary = Command.make("app/NoteLibrary", {}, () =>
  Effect.sync(() => {
    docsChanged()
  }),
)

const go = (route: AppRoute) => Router.push(AppRoute, route).pipe(Command.asNoop)
const replace = (route: AppRoute) => Router.replace(AppRoute, route).pipe(Command.asNoop)

/** What resumes the agent that asked: its archived or deleted record, or its finished terminal. */
const resumeOfAsk = (world: World, ask: Ask): Parked | Terminal | undefined => {
  if (ask.agent === undefined) return undefined
  const id = ask.agent.address.replaceAll("/", "~")
  if (agentById(world, id)) return undefined
  const ended = endedById(world, id)
  // Addresses are reused: one started after the question did not ask it.
  if (ended?.labels["throne.kind"] === "agent" && ended.createdMs <= Date.parse(ask.created_at))
    return ended
  // Its session decides when known; it also finds one that was resumed since, in another terminal.
  const session = ask.agent.session
  return session === undefined
    ? parkedByAgentId(world.parked, id)
    : world.parked.find((one) => one.session === session)
}

/**
 * The done agent an old link on screen meant: its agent was archived, so its
 * page is Done's, where it can be resumed. Only once a connected fleet is
 * read, so a live terminal that answers to the link always wins.
 */
const archivedOnScreen = (model: AppModel): Parked | undefined => {
  const place = placeOf(model.route)
  const world = model.world
  // An empty fleet from a server still reaching herdr-core says nothing about what is live.
  if (place.kind !== "agent" || !world.fleetLoaded || !world.connected) return undefined
  if (agentById(world, place.id) || endedById(world, place.id)) return undefined
  if (model.awaiting !== null && model.awaiting.replaceAll("/", "~") === place.id) return undefined
  return parkedByAgentId(world.parked, place.id)
}

/** How long a notice stays at the foot of the screen, and how long a held action's Undo lasts. */
const noticeFor = "5 seconds"
export const holdMs = 5000

/** How often the lists that have no stream of their own are read again while the page is in view. */
export const readsEvery = "15 seconds"

/** What the texture images are drawn for: a change in any of it draws them again. */
const textureKey = (model: AppModel): string => {
  const theme = activeTheme(model)
  return JSON.stringify([theme.id, theme.scheme, prefsOf(model, theme).texture])
}

/** The command that draws the texture for the model, when what is on screen is not already it. */
const retexture = (model: AppModel) => {
  const key = textureKey(model)
  if (key === model.fx.key) return null
  const theme = activeTheme(model)
  const k = STRENGTH[prefsOf(model, theme).texture]
  if (k === 0) return null
  return RenderTexture.make({
    key,
    light: theme.scheme === "light",
    k,
  })
}

/** The agent on screen, when the route names one the fleet has. */
/** A terminal the chat can talk to: an agent's, or a bot's own session. */
const chatTerminal = (world: AppModel["world"], id: string): Terminal | undefined =>
  agentById(world, id) ??
  world.terminals.find((one) => one.live && botOf(one) !== null && idOf(one) === id)

/** What a send says of the person's own Chrome, or nothing. */
const ofLets = (lets: boolean | undefined) => (lets === undefined ? {} : { lets })

/** Only a send that relies on the last transcript read needs to recheck its cursor. */
const chatCommand = (
  world: AppModel["world"],
  terminal: Terminal,
  text: string,
  chat: string | null,
  restore: string,
  owner?: string,
  lets?: boolean,
) => {
  const args = {
    ...ofLets(lets),
    terminal: terminal.address,
    text,
    chat,
    ...(owner === undefined ? {} : { owner }),
    restore,
  }
  if (!shouldQueueChat(terminal)) return SendToTerminal.make(args)
  const transcript = world.transcripts[terminal.address]
  return transcript && !shouldQueueChat(terminal, transcript.records)
    ? SendToTerminal.make({ ...args, after: transcript.cursor })
    : QueueToTerminal.make(args)
}

/** A sent message as this terminal's draft again, its tokens the names the person picked. */
const draftAgain = (model: AppModel, terminal: Terminal | undefined, key: string, text: string) => {
  const omp = terminal !== undefined && isOmpAgent(terminal)
  const known = model.mentionModels[modelSource(omp, machineOf(terminal?.address ?? ""))] ?? []
  return toDraft(text, omp, known, mentionsOf(model, key))
}

/** The bot whose session is on screen: its Chat tab. */
const botSessionOnScreen = (model: AppModel): Terminal | undefined => {
  const place = placeOf(model.route)
  return place.kind === "bot" && place.tab === "chat"
    ? terminalOfBot(model.world.terminals, place.name)
    : undefined
}

/** The bot whose page is on screen, any tab: its terminal. */
const botTerminalOnScreen = (model: AppModel): Terminal | undefined => {
  const place = placeOf(model.route)
  return place.kind === "bot" ? terminalOfBot(model.world.terminals, place.name) : undefined
}

/** A bot's own Claude Code session as a chat, the same view an agent's Chat is. */
const BotSession = (
  h: Html.H<AppMessage>,
  model: AppModel,
  name: string,
  /** Drawn inside its page's pane, where its asks can be left to the Asks tab. */
  inPane = false,
): View.Content<AppMessage, never> => {
  const terminal = terminalOfBot(everyTerminal(model.world), name)
  const bot = model.world.bots.find((one) => one.name === name)
  const starting = bot !== undefined && botState(model.world, bot) === "starting"
  // Starting with no terminal yet: the chat's own shape, waiting, not a blank box.
  // Once it has a terminal the composer works, even before its session is read.
  if (starting && terminal === undefined)
    return ChatLoading(h, {
      title: name,
      status: `Starting ${name}…`,
      placeholder: `Starting ${name}…`,
    })
  // A bot is a Claude Code session whatever its terminal reports running (fnox wraps it).
  return terminal !== undefined
    ? ChatOrLoading(
        h,
        model,
        terminal,
        name,
        botRoute(name, "terminal"),
        starting ? `Starting ${name}…` : undefined,
        inPane,
      )
    : h.p
        .class("empty px-4 py-6 text-13 text-muted")
        .children(
          `${name} is not running, so it has no session to show. ${inPane ? "Start it from the bar." : "Start it from its page, or its row's right-click menu."}`,
        )
}

const agentOnScreen = (model: AppModel): Terminal | undefined => {
  const place = placeOf(model.route)
  return place.kind === "agent" ? agentById(model.world, place.id) : undefined
}

/** The terminal a peek shows, while it is on screen and has one (a stopped bot has none). */
const peekTerminal = (model: AppModel): Terminal | undefined => {
  if (!peekOpen(model.peek) && !peekEnding(model.peek)) return undefined
  const { target } = model.peek
  return target.startsWith("bot:")
    ? terminalOfBot(everyTerminal(model.world), target.slice("bot:".length))
    : agentById(model.world, target.slice("agent:".length))
}

/** Whether a terminal shows as its chat: a bot by its own pick, whatever its terminal reports running. */
const showsChat = (model: AppModel, terminal: Terminal): boolean => {
  const bot = botOf(terminal)
  return bot !== null
    ? botViewOf(model, bot) === "chat"
    : hasClaudeSession(terminal) && viewOf(model, terminal) === "chat"
}

/** The peek's chat, when a chat is what it shows. */
const peekChat = (model: AppModel): Terminal | undefined => {
  const terminal = peekOpen(model.peek) ? peekTerminal(model) : undefined
  return terminal !== undefined && showsChat(model, terminal) ? terminal : undefined
}

/** The agent whose page has this terminal as a tab: a split's, unless a bot started it. */
const splitHost = (model: AppModel, terminal: Terminal): Terminal | undefined => {
  const parent = isTerminal(terminal) ? parentOf(terminal) : undefined
  const host =
    parent === undefined
      ? undefined
      : model.world.terminals.find((one) => one.live && one.address === parent)
  return host !== undefined && botOf(host) === null ? host : undefined
}

/** The peeked agent, while its row has the mark of a finished turn (a bot's row never does). */
const peekUnread = (model: AppModel): Terminal | undefined => {
  const terminal =
    peekOpen(model.peek) && model.peek.target.startsWith("agent:") ? peekTerminal(model) : undefined
  return terminal !== undefined && markOf(terminal, seenOf(model)) === "done" ? terminal : undefined
}

/** What a peek draws: the chat or the terminal its page would show, and the way to that page. */
const peekShown = (h: Html.H<AppMessage>, model: AppModel): PeekViewOptions | undefined => {
  if (!peekOpen(model.peek) && !peekEnding(model.peek)) return undefined
  const { target } = model.peek
  const terminal = peekTerminal(model)
  if (target.startsWith("bot:")) {
    const name = target.slice("bot:".length)
    if (!model.world.bots.some((one) => one.name === name)) return undefined
    const view = botViewOf(model, name)
    return {
      title: name,
      href: AppRoute.print(botRoute(name, view)),
      ...(terminal === undefined || chatOnly()
        ? {}
        : {
            views: {
              on: view,
              pick: (to) => AppMessage.ToggledAgentView({ id: botViewKey(name), view: to }),
            },
          }),
      body:
        view === "terminal" && terminal !== undefined
          ? Screen(h, model, terminal)
          : BotSession(h, model, name),
    }
  }
  if (terminal === undefined) return undefined
  const page = splitHost(model, terminal)
  return {
    title: titleOf(terminal),
    href: AppRoute.print(agentRoute(idOf(page ?? terminal))),
    // A split is a tab of its agent's page.
    ...(page === undefined
      ? {}
      : { press: AppMessage.OpenedChild({ id: idOf(page), address: terminal.address }) }),
    ...(hasClaudeSession(terminal) && !chatOnly()
      ? {
          views: {
            on: viewOf(model, terminal),
            pick: (view) => AppMessage.ToggledAgentView({ id: idOf(terminal), view }),
          },
        }
      : {}),
    body:
      viewOf(model, terminal) === "chat"
        ? ChatOrLoading(h, model, terminal, terminal.title)
        : Screen(h, model, terminal),
  }
}

/** The page on screen that has a pane: an agent's id, a bot's `bot:<name>`. */
const panePage = (model: AppModel): string | undefined => {
  const place = placeOf(model.route)
  return place.kind === "agent" ? place.id : place.kind === "bot" ? botPage(place.name) : undefined
}

/** A change to a page's pane: a field set to undefined goes back to its default. */
type PaneChange = { readonly [K in keyof Pane]?: Pane[K] | undefined }

/** A page's pane with a change made to it; no other page's moves. */
const withPane = (model: AppModel, page: string, change: PaneChange): AppModel => {
  const merged: Record<string, unknown> = { ...model.panes[page], ...change }
  for (const key of Object.keys(merged)) if (merged[key] === undefined) delete merged[key]
  return { ...model, panes: { ...model.panes, [page]: merged as Pane } }
}

/** What of that change throne keeps for the page (not what is this page's only). */
const savePane = (page: string, change: PaneChange) =>
  SavePane.make({
    page,
    change: {
      ...("orientation" in change ? { orientation: change.orientation ?? null } : {}),
      ...("size" in change ? { size: change.size ?? null } : {}),
      ...(change.tabs === undefined ? {} : { tabs: change.tabs }),
      ...("selected" in change ? { selected: change.selected ?? null } : {}),
      ...("hidden" in change ? { hidden: change.hidden ?? null } : {}),
      ...("filesView" in change ? { filesView: change.filesView ?? null } : {}),
      ...("filesClosed" in change ? { filesClosed: change.filesClosed ?? null } : {}),
      ...("file" in change
        ? {
            file:
              change.file === null || change.file === undefined
                ? null
                : { path: change.file.path, line: change.file.line },
          }
        : {}),
    },
  })

/**
 * The page's pane with `tab` open and shown: brought back when it was put
 * away, and on a phone the side area shown. `extra` rides along (a file for Files).
 */
const showTab = (
  model: AppModel,
  page: string,
  tab: string,
  extra: PaneChange = {},
): { readonly next: AppModel; readonly kept: PaneChange } => {
  const pane = model.panes[page]
  const tabs = withTab(paneTabs(model, page), tab)
  const kept: PaneChange = {
    tabs,
    selected: tab,
    ...extra,
    // Said outright before throne's state is read, which may hold them closed.
    ...(tab === "files" && (pane?.filesClosed || !model.uiStateRead) ? { filesClosed: false } : {}),
    // Shown from here on, until the person puts it away: closing a tab never does.
    ...(pane?.hidden === false ? {} : { hidden: false }),
  }
  const next = withPane(model, page, {
    ...kept,
    ...(model.narrow ? { phone: "side" as const } : {}),
  })
  return { next, kept }
}

/**
 * The page's pane without `tab` (a view's only when it is the Files): its
 * neighbour shown, and nothing left expanded once no more than its Files are left.
 */
const closeTab = (
  model: AppModel,
  page: string,
  tab: string,
): { readonly next: AppModel; readonly kept: PaneChange } => {
  const tabs = paneTabs(model, page)
  if ((isView(tab) && tab !== "files") || !tabs.includes(tab)) return { next: model, kept: {} }
  const pane = model.panes[page]
  const after = withoutTab(tabs, tab, shownTab(tabs, pane))
  const bare = after.tabs.every((one) => one === "files")
  const kept: PaneChange = {
    tabs: after.tabs,
    selected: after.selected,
    ...(tab === "files" ? { filesClosed: true } : {}),
    // Shown, it stays shown, and its + with it: only the person puts it away.
    ...(sideOpen(pane, tabs) && !sideOpen(pane, after.tabs) ? { hidden: false } : {}),
  }
  const next = withPane(model, page, {
    ...kept,
    ...(bare ? { expanded: undefined } : {}),
  })
  return { next, kept }
}

/** Whether the keys were last in one of a page's terminals beside its agent. */
const typingBeside = (model: AppModel, page: string): boolean => {
  const host = hostOf(model.world, page)
  const focused = model.focusedPane
  return (
    host !== undefined &&
    focused !== null &&
    childrenOf(model.world, host.address).some((kid) => kid.address === focused)
  )
}

/** A file for a page's Files to show: a sequence number newer than the page's last. */
const fileFor = (model: AppModel, page: string, path: string, line: number | null) => ({
  seq: Math.max(Date.now(), (model.panes[page]?.file?.seq ?? 0) + 1),
  path,
  line,
})

/** Where a waiting thing is answered: its agent, its bot's chat, or the bot that is down. */
const waitingRoute = (one: Waiting): AppRoute =>
  one.kind === "agent"
    ? agentRoute(idOf(one.terminal))
    : one.kind === "bot"
      ? botRoute(one.bot.name)
      : askRoute(one.ask)

/** The pages of one thing, which is on one machine. The lists hold every machine's. */
const ofOneThing: ReadonlySet<Place["kind"]> = new Set(["doc", "page", "job", "run"])
/** The pages that every machine has one of: these lead to another machine's. */
const ofEachMachine: ReadonlySet<Place["kind"]> = new Set([
  "jobNew",
  "log",
  "settings",
  "connections",
])
/** The same page of another machine. */
const sameOn = (route: AppRoute): AppRoute => {
  const { kind } = placeOf(route)
  if (kind === "log") return logRoute
  return ofEachMachine.has(kind) ? route : nowRoute
}

/** Every machine of the page, the main one first and then in their order. */
const machinesOf = (model: AppModel) => {
  const { front, others = [], machineOrder = [] } = model.world
  const main = mainOf(model.world)
  return [
    ...(front ? [{ ...front, open: true, says: "" }] : []),
    ...others.map((one) => ({
      id: one.id,
      name: one.name,
      kind: one.kind,
      open: one.at === "open",
      says: reachWords(one, model.now).toLowerCase(),
    })),
  ].toSorted(
    (a, b) =>
      Number(b.id === main) - Number(a.id === main) ||
      machineOrder.indexOf(a.id) - machineOrder.indexOf(b.id),
  )
}

/** Every agent, bot and section the palette can reach, and its actions. */
export const paletteItems = (model: AppModel): ReadonlyArray<PaletteItem> => {
  const world = together({ ...model, world: shownWorld(model) }).world
  const items: Array<PaletteItem> = []
  for (const one of waiting(world)) {
    if (one.kind === "agent") {
      items.push({
        id: `agent:${idOf(one.terminal)}`,
        label: rowTitleOf(one.terminal),
        hint: statusLine(one.terminal),
        meta: projectOf(one.terminal),
        mark: "needs-you",
        group: "Needs you",
      })
    } else if (one.kind === "bot") {
      items.push({
        id: `bot:${one.bot.name}`,
        label: one.bot.name,
        hint: one.bot.health?.reason ?? "Down",
        meta: one.bot.machine ?? "this machine",
        mark: "needs-you",
        group: "Needs you",
      })
    } else {
      items.push({
        id: `ask:${one.ask.id}`,
        label: one.ask.question,
        hint: `${askerOf(one.ask)} asks`,
        meta: askerOf(one.ask),
        mark: "needs-you",
        group: "Needs you",
      })
    }
  }
  // Then the agents, then the bots.
  const asking = new Set(
    waiting(world).flatMap((one) => (one.kind === "agent" ? [one.terminal.address] : [])),
  )
  for (const terminal of ownAgents(world).filter((one) => !isTerminal(one))) {
    if (asking.has(terminal.address)) continue
    items.push({
      id: `agent:${idOf(terminal)}`,
      label: rowTitleOf(terminal),
      hint: statusLine(terminal),
      meta: projectOf(terminal),
      mark: attention(terminal),
      group: "Agents",
    })
  }
  for (const bot of world.bots) {
    items.push({
      id: `bot:${bot.name}`,
      label: bot.name,
      hint: whereOf(bot, world.core),
      mark: botState(world, bot),
      group: "Bots",
    })
  }
  for (const terminal of shells(world)) {
    items.push({
      id: `agent:${idOf(terminal)}`,
      label: rowTitleOf(terminal),
      hint: terminal.cwd ?? "",
      meta: projectOf(terminal),
      mark: "terminal",
      group: "Terminals",
    })
  }
  // Done, newest first: the agents marked done and the settled asks.
  for (const item of doneItems(world)) {
    if (item.kind === "agent") {
      items.push({
        id: `parked:${item.parked.id}`,
        label: item.parked.title,
        hint: item.parked.summary ?? "",
        meta: `done ${ago(model.now, item.ms)}`,
        mark: "quiet",
        group: "Done",
      })
    } else {
      items.push({
        id: `done-ask:${item.ask.id}`,
        label: item.ask.question,
        hint: `${askerOf(item.ask)} asked`,
        meta: `done ${ago(model.now, item.ms)}`,
        mark: "ask",
        group: "Done",
      })
    }
  }
  for (const section of shownSections()) {
    items.push({
      id: `settings:${section.id}`,
      label: section.label,
      hint: "Settings",
      group: "Settings",
    })
  }
  if (hasConnections())
    items.push({
      id: "connections",
      label: "Connections",
      hint: "Apps, secrets, access and skills",
      group: "Settings",
    })
  for (const row of shownSettings()) {
    items.push({
      id: `settings:${row.section}/${row.id}`,
      label: row.id === "advanced" ? `Advanced: ${row.words.join(", ")}` : row.title,
      hint: row.section === "connections" ? "Connections" : `${sectionLabel(row.section)} settings`,
      group: "Settings",
    })
  }
  items.push({
    id: "now",
    label: "Go to Now",
    hint: "What needs you, what is working",
    group: "Actions",
  })
  items.push({
    id: "log",
    label: "Go to the Log",
    hint: "What passed through throne: pushes, messages, tool calls",
    group: "Actions",
  })
  items.push({
    id: "log:webhooks",
    label: "Go to Webhooks",
    hint: "What comes in, which bot, agent, Duet channel or Claude project it goes to, and its log",
    group: "Actions",
  })
  for (const project of world.projects) {
    items.push({
      id: `new:${project.path}`,
      label: `New agent in ${project.name}`,
      hint: project.path,
      group: "Actions",
    })
    if (hasTerminals())
      items.push({
        id: `term:${project.path}`,
        label: `New terminal in ${project.name}`,
        hint: project.path,
        group: "Actions",
      })
  }
  const seen = seenOf(model)
  items.push({
    id: "park-quiet",
    label: "Archive all quiet agents",
    hint: `${quiet(world, seen).filter(parkable).length} agents`,
    group: "Actions",
  })
  items.push({
    id: "park-done",
    label: "Archive all finished agents",
    hint: `${finished(world, seen).filter(parkable).length} agents`,
    group: "Actions",
  })
  return items
}

/** A group menu's target, as `groupMenuTarget` wrote it: the group's name and its terminals' ids. */
const groupOf = (json: string): { name: string; ids: ReadonlyArray<string> } => {
  try {
    const parsed = JSON.parse(json) as { name?: unknown; ids?: unknown }
    return {
      name: typeof parsed.name === "string" ? parsed.name : "",
      ids: Array.isArray(parsed.ids)
        ? parsed.ids.filter((one): one is string => typeof one === "string")
        : [],
    }
  } catch {
    return { name: "", ids: [] }
  }
}

/** "Open in claude.ai" as a link item, only for a claude.ai address, and not where Claude is around it already. */
const claudeLink = (url: string | null | undefined) =>
  !inClaude() && typeof url === "string" && url.startsWith("https://claude.ai/")
    ? [
        {
          id: "remote",
          label: "Open in claude.ai",
          danger: false,
          href: url,
          icon: "external" as const,
        },
      ]
    : []

const menuItemsOf = (
  model: AppModel,
  target: string,
): { label: string; items: ReadonlyArray<MenuItem> } => {
  const [raw = "", id = ""] = target.split(/:(.*)/s)
  // "agentf"/"botf": the ⋯ of a header too narrow for its toggles, which it then carries.
  const folded = raw === "agentf" || raw === "botf"
  const kind = folded ? raw.slice(0, -1) : raw
  const here = placeOf(model.route)
  if (kind === "pane-add") {
    const host = hostOf(model.world, id)
    return {
      label: "New tab",
      items: [
        ...(host !== undefined && hasTerminals()
          ? [{ id: "terminal", label: "New terminal", danger: false }]
          : []),
        { id: "files", label: "Files", danger: false },
      ],
    }
  }
  if (kind === "new")
    return {
      label: "New",
      items: [
        ...(several(model)
          ? // On which machine is said, not guessed: the main one first.
            [
              ...machinesOf(model)
                .filter((one) => one.open)
                .map((one) => ({
                  id: one.id === model.world.front?.id ? "agent" : `agent@${one.id}`,
                  label: `New agent on ${one.name}`,
                  danger: false,
                })),
              ...machinesOf(model)
                .filter((one) => one.open && one.kind === "own")
                .map((one, at) => ({
                  id: one.id === model.world.front?.id ? "terminal" : `terminal@${one.id}`,
                  label: `New terminal on ${one.name}`,
                  danger: false,
                  apart: at === 0,
                })),
            ]
          : [
              ...(offers("POST agents")
                ? [{ id: "agent", label: "New agent", danger: false }]
                : []),
              ...(offers("POST terminals")
                ? [{ id: "terminal", label: "New terminal", danger: false }]
                : []),
            ]),
        { id: "doc", label: "New doc", danger: false, apart: true },
        { id: "job", label: "New job", danger: false },
        ...(canAdd()
          ? [{ id: "machine", label: "Add a machine", danger: false, apart: true }]
          : []),
      ],
    }
  if (kind === "whose")
    return {
      label: "Machines",
      items: machinesOf(model)
        .filter((one) => one.kind === "own" || placeOf(model.route).kind !== "log")
        .map((one) => ({
          id: one.id,
          label: one.open ? one.name : `${one.name} (${one.says})`,
          danger: false,
          checked: one.id === model.world.front?.id,
        })),
    }
  if (kind === "group") {
    const group = groupOf(id)
    const n = group.ids.length
    return {
      label: group.name,
      items: [
        {
          id: "close-all",
          label: n === 1 ? "Close its terminal" : `Close all ${n} terminals`,
          danger: true,
        },
      ],
    }
  }
  if (kind === "chat") {
    const chat = model.claudeChats.find((one) => one.id === id)
    if (!chat) return { label: id, items: [] }
    return {
      label: chat.name,
      items: [
        { id: "open", label: "Open", danger: false },
        {
          id: "claude",
          label: "Open in claude.ai",
          danger: false,
          href: claudeUrl(chat.id, chat.kind),
        },
        model.pins.includes(chatPin(chat.id))
          ? { id: "unpin", label: "Unpin", danger: false }
          : { id: "pin", label: "Pin", danger: false },
        ...(chat.kind === "duet"
          ? [
              ...model.claudeGroups
                .filter((group) => !group.channels.includes(chat.id))
                .map((group) => group.name)
                .map((group) => ({
                  id: `group:${group}`,
                  label: `Move to ${group}`,
                  danger: false,
                })),
              { id: "newgroup", label: "New group…", danger: false },
              ...(model.claudeGroups.some((group) => group.channels.includes(chat.id))
                ? [{ id: "ungroup", label: "Remove from group", danger: false }]
                : []),
            ]
          : []),
      ],
    }
  }
  if (kind === "chatgroup")
    return {
      label: id,
      items: [
        model.claudeGroups.some(
          (group) => group.name === id && model.pins.includes(groupPin(group.id)),
        )
          ? { id: "unpin", label: "Unpin", danger: false }
          : { id: "pin", label: "Pin", danger: false },
        { id: "rename", label: "Rename…", danger: false },
        { id: "dissolve", label: "Ungroup its channels", danger: false },
      ],
    }
  if (kind === "section")
    return {
      label: "Section",
      items: [
        { id: "up", label: "Move up", danger: false },
        { id: "down", label: "Move down", danger: false },
      ],
    }
  if (kind === "theme") {
    const theme = allThemes(model).find((one) => one.id === id)
    if (!theme) return { label: "Theme", items: [] }
    const used = model.appearance[theme.scheme] === theme.id
    return {
      label: theme.name,
      items: [
        ...(used
          ? []
          : [
              {
                id: "use",
                label: `Use for ${theme.scheme}`,
                danger: false,
                icon: theme.scheme === "light" ? ("sun" as const) : ("moon" as const),
              },
            ]),
        {
          id: "edit",
          label: theme.builtIn ? "Backdrop and texture" : "Edit",
          danger: false,
          icon: "settings" as const,
        },
        { id: "duplicate", label: "Duplicate and edit", danger: false },
        { id: "copy", label: "Copy as JSON", danger: false },
        ...(theme.builtIn ? [] : [{ id: "delete", label: "Delete", danger: true, apart: true }]),
      ],
    }
  }
  if (kind === "agent") {
    const terminal = agentById(model.world, id)
    if (!terminal) return { label: id, items: [] }
    // The header's ⋯ (agentf) holds what its group could not fit; a row's right click
    // (agent) always gets the row's menu, even for the agent on screen.
    const onPage = folded
    return {
      label: titleOf(terminal),
      items: [
        // A row's menu opens it; the header's holds the buttons its group could not fit
        // (never its views: those are the dropdown's), then what ends it.
        ...(onPage ? [] : [{ id: "open", label: "Open", danger: false }]),
        // A row's menu pins it to the sidebar, above Agents; a child goes with its parent.
        ...(onPage || parentOf(terminal) !== undefined
          ? []
          : pinsWith(model.pins, model.world.others, terminal.address).includes(terminal.address)
            ? [{ id: "unpin", label: "Unpin", danger: false }]
            : [{ id: "pin", label: "Pin", danger: false }]),
        ...(onPage
          ? agentOverflow(model, terminal).flatMap((one): ReadonlyArray<MenuItem> =>
              one === "remote"
                ? claudeLink(model.remote[terminal.address])
                : one === "restart"
                  ? [{ id: "restart", label: "Restart", danger: false, icon: "restart" }]
                  : one === "park"
                    ? [
                        {
                          id: "park",
                          label: "Archive",
                          danger: false,
                          apart: true,
                          icon: "park",
                        },
                      ]
                    : one === "close"
                      ? [
                          {
                            id: "close",
                            label: endLabel(terminal),
                            danger: true,
                            apart: !archivable(terminal),
                            icon: "close-agent",
                          },
                        ]
                      : [],
            )
          : []),
        // A row's right click renames, parks and closes; the header has these as
        // its title and icons, and its ⋯ only what folded.
        ...(onPage
          ? []
          : [
              { id: "rename", label: "Rename…", danger: false },
              // A new agent that goes on from its conversation so far, nested under it.
              ...(forkable(terminal) ? [{ id: "fork", label: "Fork", danger: false }] : []),
              ...(restartable(terminal)
                ? [{ id: "restart", label: "Restart", danger: false }]
                : []),
              ...(parkable(terminal)
                ? [{ id: "park", label: "Archive", danger: false, apart: true }]
                : []),
              { id: "close", label: endLabel(terminal), danger: true, apart: !parkable(terminal) },
            ]),
      ],
    }
  }
  if (kind === "park") {
    // The header's Archive button's right click: the one way there to delete instead.
    const terminal = agentById(model.world, id)
    return {
      label: terminal ? titleOf(terminal) : id,
      items: terminal ? [{ id: "close", label: endLabel(terminal), danger: true }] : [],
    }
  }
  if (kind === "pane-tab") {
    // A child's tab, right-clicked: its address after the colon.
    const child = model.world.terminals.find((one) => one.address === id)
    return {
      label: child ? titleOf(child) : id,
      items: child
        ? [
            { id: "rename", label: "Rename…", danger: false },
            { id: "close", label: `Close ${titleOf(child)}`, danger: true, apart: true },
          ]
        : [],
    }
  }
  if (kind === "library") {
    const pin = model.libraryPins.find((one) => libraryPinKey(one) === id)
    return {
      label: pin?.title ?? "Pinned",
      items: pin
        ? [
            { id: "open", label: "Open", danger: false },
            { id: "unpin", label: "Unpin", danger: false },
          ]
        : [],
    }
  }
  // A settled ask under Done: the way to who asked, back to life when it has ended.
  if (kind === "ask") {
    const item = doneItems(together(model).world).find(
      (one) => one.kind === "ask" && one.ask.id === id,
    )
    if (item?.kind !== "ask") return { label: id, items: [] }
    const ask = item.ask
    return {
      label: ask.question,
      items: [
        {
          id: "open",
          label: ask.agent === undefined ? "Open chat" : "Open agent",
          danger: false,
        },
        ...(resumeOfAsk(model.world, ask) === undefined
          ? []
          : [{ id: "resume", label: "Resume agent", danger: false }]),
        ...(undoable(ask, model.now) ? [{ id: "undo", label: "Undo", danger: false }] : []),
      ],
    }
  }
  if (kind === "parked") {
    const parked = model.world.parked.find((one) => String(one.id) === id)
    if (!parked) return { label: id, items: [] }
    return {
      label: parked.title,
      items: [
        ...(here.kind === "parked" && here.id === parked.id
          ? []
          : [{ id: "open", label: "Open", danger: false }]),
        { id: "resume", label: "Resume", danger: false },
        { id: "rename", label: "Rename…", danger: false },
        { id: "forget", label: "Forget", danger: true, apart: true },
      ],
    }
  }
  const bot = [...model.world.bots, ...(model.world.others ?? []).flatMap((one) => one.bots)].find(
    (one) => one.name === id,
  )
  if (!bot) return { label: id, items: [] }
  const botTerminal = terminalOfBot(model.world.terminals, bot.name)
  const running = !bot.held && (bot.terminal !== null || botTerminal !== undefined)
  // The header's ⋯ (botf) holds what its group could not fit; a row's right click
  // (bot) always gets the row's menu, even for the bot on screen.
  const onPage = folded
  // A row's menu opens it and acts on it; the header's holds only the buttons its group
  // could not fit. Views are the header's dropdown and gear, never here.
  const actions = [
    running
      ? { id: "stop", label: "Stop", danger: false }
      : { id: "start", label: "Start", danger: false },
    ...(running ? [{ id: "restart", label: "Restart", danger: false }] : []),
  ]
  const held = onPage ? botOverflow(model, bot.name) : []
  return {
    label: bot.name,
    items: onPage
      ? held.flatMap((one): ReadonlyArray<MenuItem> => {
          const terminal = terminalOfBot(model.world.terminals, bot.name)
          if (one === "remote")
            return claudeLink(terminal ? model.remote[terminal.address] : undefined)
          if (one === "settings")
            return [{ id: "nav:setup", label: "Settings", danger: false, icon: "gear" }]
          if (one === "fork") return [{ id: "fork", label: "Fork", danger: false, icon: "fork" }]
          const action = actions.find((item) => (item.id === "restart" ? "restart" : "run") === one)
          return action
            ? [
                {
                  ...action,
                  icon: action.id as "start" | "stop" | "restart",
                  apart: action.id !== "restart",
                },
              ]
            : []
        })
      : [
          { id: "nav:chat", label: "Open", danger: false },
          // A new agent that goes on from its conversation so far, nested under it.
          ...(botTerminal !== undefined && forkable(botTerminal)
            ? [{ id: "fork", label: "Fork", danger: false }]
            : []),
          pinsWith(model.pins, model.world.others, botPin(bot.name)).includes(botPin(bot.name))
            ? { id: "unpin", label: "Unpin", danger: false }
            : { id: "pin", label: "Pin", danger: false },
          ...actions.map((one, at) => ({ ...one, apart: at === 0 })),
          // Set apart at the foot: it asks first, in the dialog Settings' Delete bot… opens.
          { id: "delete", label: "Delete…", danger: true, apart: true },
        ],
  }
}

/**
 * `next` with the focused card still the one it was in `model`: the Inbox is
 * newest first, so an arrival goes in ahead of it, and a key meant for one ask
 * must not answer another. With that card gone, the one after it. The first
 * card is let go while no carousel is in view, so the Inbox opens on the
 * newest; so is any until the fleet and the asks have both been read.
 */
export const holdCard = (model: AppModel, next: AppModel): AppModel => {
  const world = model.world
  if (!world.fleetLoaded || world.chat === "unknown") return next
  const inView = model.visible && (model.inbox || placeOf(model.route).kind === "now")
  if (model.focusCard === 0 && !inView) return next
  const before = waiting(shownWorld(model))
  const after = waiting(shownWorld(next)).map(waitingKey)
  const kept = before
    .slice(Math.min(model.focusCard, Math.max(0, before.length - 1)))
    .map((one) => after.indexOf(waitingKey(one)))
    .find((at) => at >= 0)
  return kept === undefined || kept === next.focusCard ? next : { ...next, focusCard: kept }
}

/**
 * The ask a notification opened the page at, once both the fleet and the
 * asks have been read (agents' dialogs and asks share one order): its card
 * focused, in Now's carousel or the Inbox's. One answered meanwhile opens nothing.
 */
export const openedAsk = (model: AppModel): AppModel => {
  const open = model.openAsk
  if (open === null) return model
  const world = model.world
  if (world.chat === "absent") return { ...model, openAsk: null }
  if (!world.fleetLoaded || world.chat !== "present") return model
  const at = waiting(shownWorld(model)).findIndex(
    (one) => one.kind === "ask" && one.ask.id === open.id,
  )
  if (at < 0) return { ...model, openAsk: null }
  return {
    ...model,
    openAsk: null,
    focusCard: at,
    inbox: open.in === "inbox" || model.inbox,
  }
}

export const AppProps = Schema.Struct({
  route: AppRoute,
  now: Schema.Number,
  /** The ask a notification opened the page at, read from the URL's `ask` (main.ts). */
  openAsk: Schema.optionalKey(OpenAsk),
})

/** The model the app opens with, before the server has said anything. */
export const initialModel = (route: AppRoute, now: number): AppModel => ({
  world: emptyWorld,
  route,
  now,
  narrow: false,
  railOpen: true,
  railSaving: 0,
  beforeSettings: null,
  beforeLibrary: null,
  jobTabs: {},
  atLeast1440: false,
  atLeast1248: false,
  atLeast1024: true,
  visible: true,
  palette: false,
  menu: null,
  peek: null,
  peekSaw: {},
  menus: 0,
  confirm: null,
  deletingBot: null,
  renaming: null,
  seen: {},
  marking: {},
  marks: 0,
  pins: [],
  pinRev: 0,
  drafts: {},
  wordsOf: {},
  answersOf: {},
  chromeOff: {},
  draftMentions: {},
  mention: null,
  mentionModels: {},
  draftTransfers: {},
  draftFiles: {},
  agentView: {},
  newAgentView: "chat",
  chatOpen: {},
  chatFiles: {},
  sessionCommands: {},
  chatSending: {},
  agentViewSaving: {},
  chatAway: {},
  promptOutOfView: {},
  chatImage: null,
  feedback: false,
  diffsOpen: {},
  picks: {},
  answered: {},
  answeredAsks: {},
  lastDrop: null,
  quietOpen: true,
  doneAll: false,
  notice: null,
  toasts: [],
  unmaskedSeen: {},
  shellTrouble: null,
  held: {},
  awaiting: null,
  creator: {
    open: false,
    kind: "git",
    preset: "",
    n: 0,
    asked: 0,
    opened: now,
    problem: null,
    busy: false,
    last: false,
    picks: null,
    stay: false,
    made: 0,
  },
  lastKind: null,
  focusCard: 0,
  openAsk: null,
  expanded: {},
  minimizedAsks: {},
  minimizedAsksSaving: {},
  folded: {},
  help: false,
  helpQuery: "",
  recordingShortcut: null,
  agentOrder: "priority",
  sectionOrder: [],
  claudeGroups: [],
  uiStateRead: false,
  remote: {},
  sdkLive: {},
  chatVoice: null,
  pictureRev: {},
  tip: null,
  inbox: false,
  meetingOpen: false,
  panes: {},
  focusedPane: null,
  pinDrag: null,
  drag: null,
  tabDrop: null,
  appearance: defaultAppearance,
  appearanceStored: "unknown",
  appearanceBefore: defaultAppearance,
  systemDark: true,
  customThemes: [],
  themesDir: "~/.config/throne/themes",
  themeProblems: [],
  fx: { key: "", grain: "" },
  themeCard: "outro",
  editingTheme: null,
  themeEditorTab: "interface",
  themeEditorMode: "hand",
  themeOriginal: null,
  themeHistory: [],
  themeEchoes: [],
  themePreview: { screen: "home", device: "desktop", compare: false, side: "preview" },
  themeAgents: {},
  importProblems: [],
  jobRuns: null,
  libraryPins: [],
  appsWaiting: 0,
  claudeChats: [],
  made: 0,
})

/** The shortcut awaiting its new keys, while its row is on screen. */
const recordingKeys = (model: AppModel): string | null =>
  AppRoute.print(model.route).startsWith("/settings/appearance/shortcuts")
    ? model.recordingShortcut
    : null

/** The next key press, taken before the page or the browser acts on it. */
const recordShortcut = (id: string) =>
  Stream.callback<AppMessage>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const take = (event: KeyboardEvent) => {
          const bare = !event.ctrlKey && !event.metaKey && !event.altKey
          const keys =
            bare && (event.key === "Backspace" || event.key === "Delete") ? "" : comboOf(event)
          const cancel = bare && event.key === "Escape"
          if (keys === null && !cancel) return
          event.preventDefault()
          event.stopPropagation()
          Queue.offerUnsafe(
            queue,
            keys === null
              ? AppMessage.ClickedRecordShortcut({ id: null })
              : AppMessage.ChangedShortcut({ id, keys }),
          )
        }
        window.addEventListener("keydown", take, true)
        return take
      }),
      (take) => Effect.sync(() => window.removeEventListener("keydown", take, true)),
    ),
  )

const shortcutRows = (model: AppModel) => {
  const on = (
    id: ShortcutId,
    row: { readonly message: AppMessage; readonly whileModal?: boolean },
  ) =>
    rowsFor(keysFor(id, model.appearance.keys ?? {})).map((keys) => ({
      ...keys,
      whileTyping: true,
      ...row,
    }))
  const help = model.help ? AppMessage.ClosedHelp() : AppMessage.OpenedHelp()
  return [
    ...on("palette", {
      whileModal: true,
      message: model.palette ? AppMessage.DismissedPalette() : AppMessage.OpenedPalette(),
    }),
    ...on("sidebar", { message: AppMessage.ToggledRail() }),
    ...on("help", { whileModal: true, message: help }),
    ...on("git-agent", {
      whileModal: true,
      message: AppMessage.OpenedCreator({ kind: "git", path: "" }),
    }),
    ...on("scratch-agent", {
      whileModal: true,
      message: AppMessage.OpenedCreator({ kind: "scratch", path: "" }),
    }),
    ...(hasTerminals()
      ? [
          ...on("terminal", {
            whileModal: true,
            message: AppMessage.OpenedCreator({ kind: "terminal", path: "" }),
          }),
          ...on("pane-terminal", { message: AppMessage.PressedNewTerminal() }),
        ]
      : []),
    ...on("turn-tabs", { message: AppMessage.PressedTurnPane() }),
    ...on("mode", { message: AppMessage.CycledMode() }),
    ...on("expand", { message: AppMessage.PressedExpand() }),
    ...on("agent-view", { message: AppMessage.PressedAgentView() }),
    ...on("inbox", {
      whileModal: true,
      message: model.inbox ? AppMessage.ClosedInbox() : AppMessage.OpenedInbox(),
    }),
    ...on("now", { whileModal: true, message: AppMessage.PressedNowKey() }),
    ...on("pane", { message: AppMessage.PressedTogglePane() }),
  ]
}

/** A press on a header's "on titan" (HeaderBar), whichever part of the app drew that header. */
const whosePresses = Stream.callback<ReturnType<typeof AppMessage.OpenedMenu>>(
  Effect.fnUntraced(function* (pressed) {
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const hear = (event: MouseEvent) => {
          const at = (event.target as Element | null)?.closest?.("[data-whose]")
          if (!at) return
          const box = at.getBoundingClientRect()
          Queue.offerUnsafe(
            pressed,
            AppMessage.OpenedMenu({ target: "whose", x: box.left, y: box.bottom }),
          )
        }
        document.addEventListener("click", hear)
        return () => document.removeEventListener("click", hear)
      }),
      (stop) => Effect.sync(stop),
    )
  }),
)

/**
 * The cockpit's root: it holds what the server has said (the world) and the
 * person's place in it, and picks the screen the route names. Child
 * components keep only what is theirs alone: the launcher's fields, the
 * palette's query, a menu's focus, a bot's chat, a settings section.
 */
export const App = Html.component({
  name: "App",
  props: AppProps,
  model: AppModel,
  message: AppMessage,
  // The world is the server's and the route is the URL's: neither comes from history.
  restore: false,
}).make({
  init: ($) => {
    // An old link to an agent's Changes view: the agent, its Changes tab shown.
    const first = placeOf($.props.route)
    const fromChanges = first.kind === "agent" && first.tab === "changes"
    const plain: { -readonly [K in keyof AppModel]: AppModel[K] } = {
      // On a page of several machines, what it knows already of the one that has come forward.
      ...wordsFollow(withKnown(initialModel($.props.route, $.props.now))),
      openAsk: $.props.openAsk ?? null,
      // A reload onto a job's tab is that tab opened, too.
      ...(first.kind === "job" ? { jobTabs: { [first.name]: first.tab } } : {}),
    }
    // What another machine was brought to the front for (New agent on derp).
    const come = takeFirst()
    if (come !== undefined)
      plain.creator = {
        ...plain.creator,
        open: true,
        kind: come === "new-terminal" ? "terminal" : "git",
        n: 1,
        last: come === "new-agent",
      }
    const onChanges = fromChanges
      ? showTab(plain, first.id, "files", { filesView: "changes" })
      : null
    const initial = onChanges?.next ?? plain
    const start = $.set(initial)
      .run(LoadSeen.make({ marks: 0 }))
      .run(LoadAsks.make({ rev: initial.world.askRev }))
      .run(LoadBots.make())
      .run(LoadParked.make())
      .run(LoadProjects.make())
      .run(LoadUiState.make())
      .run(LoadModels.make())
      .run(LoadProviders.make())
      .run(LoadMachines.make())
      .run(LoadUsage.make())
      .run(LoadMeeting.make())
      .run(LoadAppearance.make())
      .run(LoadJobRuns.make())
      .run(LoadSetupNeed.make())
    const tag = $.props.route._tag
    if (fromChanges && onChanges) {
      return start.run(savePane(first.id, onChanges.kept)).run(replace(agentRoute(first.id)))
    }
    // A page opened on a done agent reads its kept session at once.
    if (first.kind === "parked") {
      return start.run(LoadTranscript.make({ address: parkedAddress(first.id), after: "" }))
    }
    const chatLink = chatLinkOf($.props.route) ?? oldLinkOf($.props.route)
    if (chatLink) return start.run(replace(chatLink))
    // A notification's ask: Now, without the `ask` a reload would open again.
    if ($.props.openAsk) return start.run(replace(nowRoute))
    return tag === "Home" || tag === "NotFound" ? start.run(replace(nowRoute)) : start
  },
  update: ($, message) => {
    // A menu's choice acts on the model with the menu already gone.
    const chosen = message._tag === "ChoseMenu" ? { ...$.model, menu: null } : $.model
    // An answer that is being written has no news of its own: it is read as it comes.
    const writes = [agentOnScreen(chosen), peekTerminal(chosen)].some(
      (one) => one?.status?.state === "working",
    )
    const known = chosen.readAt ?? {}
    const readAt =
      writes && /^Ticked(Sdk|Peek)Stream$/.test(message._tag)
        ? known
        : readNow(
            message._tag,
            chosen.world.news,
            known,
            `${AppRoute.print(chosen.route)} ${chosen.peek?.target ?? ""} ${JSON.stringify(chosen.agentView)}`,
          )
    if (readAt === undefined) return $.model
    const model = readAt === known ? chosen : { ...chosen, readAt }
    const world = model.world
    const now = model.now

    /** The model with a notice at the foot; `undo` names held actions its Undo takes back. */
    const notice = (
      next: AppModel,
      text: string,
      options: {
        undo?: ReadonlyArray<number>
        open?: string | null
        error?: boolean
        reopen?: string
        restoreTheme?: { theme: ThemeDef; light: string; dark: string }
      } = {},
    ): AppModel => ({
      ...next,
      notice: {
        text,
        n: next.made + 1,
        undo: options.undo ?? [],
        open: options.open ?? null,
        error: options.error ?? false,
        ...(options.reopen === undefined ? {} : { reopen: options.reopen }),
        ...(options.restoreTheme === undefined ? {} : { restoreTheme: options.restoreTheme }),
      },
      made: next.made + 1,
    })
    /** An answer whose pasted file is still on its way: held until it lands. */
    const stillSending = (next: AppModel): AppModel =>
      notice(next, "A pasted file is still uploading. Send again once it lands.")

    const withWorld = (change: Partial<World>): AppModel => ({
      ...model,
      world: { ...world, ...change },
    })
    const withOther = (machine: string, change: Partial<OtherMachine>): AppModel =>
      withWorld({
        others: (world.others ?? []).map((one) =>
          one.id === machine ? { ...one, ...change } : one,
        ),
      })
    /** The bots of the machine that a bot of this name is on. */
    const botsWith = (name: string): ReadonlyArray<Bot> => {
      const { machine } = offMachine(name)
      return machine === undefined
        ? world.bots
        : ((world.others ?? []).find((one) => one.id === machine)?.bots ?? [])
    }
    const withBots = (
      name: string,
      change: (bots: ReadonlyArray<Bot>) => ReadonlyArray<Bot>,
    ): AppModel => {
      const { machine } = offMachine(name)
      const bots = change(botsWith(name))
      return machine === undefined ? withWorld({ bots }) : withOther(machine, { bots })
    }
    /** Keeps something for the page as a whole, on screen at once. */
    const keepPage = (base: AppModel, change: PageKept) =>
      $.set({ ...base, world: { ...base.world, page: { ...base.world.page, ...change } } }).run(
        KeepPage.make({ change }),
      )
    /** Why a machine can't be gone to now, for the person who tried. */
    const awayNotice = (base: AppModel, one: OtherMachine | undefined) =>
      notice(
        base,
        one === undefined
          ? "That machine is no longer in this page."
          : one.at === "refused"
            ? `${one.name}: ${one.why}.`
            : `${one.name} is ${reachWords(one, now).toLowerCase().replace(/…$/, "")}. Try again when it is back.`,
      )
    /** Puts another machine in front, at a page of its own. */
    const bringTo = (
      base: AppModel,
      id: string,
      to: AppRoute,
      first?: "new-agent" | "new-terminal",
    ) => {
      const one = (world.others ?? []).find((other) => other.id === id)
      return one?.at === "open" || one?.at === "locked"
        ? $.set(base).run(
            BringForward.make({
              machine: id,
              to: href(to),
              step: true,
              ...(first ? { first } : {}),
              ...(one.at === "locked" ? { unlock: true } : {}),
            }),
          )
        : $.set(awayNotice(base, one))
    }
    /** Something made on the main machine, wherever the page is: one list holds all of them. */
    const mainElsewhere = () => {
      const main = several(model) ? mainOf(world) : undefined
      return main !== undefined && main !== world.front?.id ? main : undefined
    }
    const renameMachine = (base: AppModel, id: string) => {
      const name = calledOf(world, id)
      return name === undefined
        ? $.set(base)
        : $.set({ ...base, renaming: { id: `machine:${id}`, draft: name } })
    }
    /** Channels into the group of a name, or ("") out of theirs; or a group renamed or undone. */
    const groupChats = (base: AppModel, chats: ReadonlyArray<string>, name: string) =>
      $.set(base).run(SaveClaudeGroups.make({ chats, id: "", name }))
    const editGroup = (base: AppModel, group: string, name: string) => {
      const id = model.claudeGroups.find((one) => one.name === group)?.id
      return id === undefined
        ? $.set(base)
        : $.set(base).run(SaveClaudeGroups.make({ chats: [], id, name }))
    }
    /** The sidebar's sections in a new order, on screen at once and kept for every device. */
    const orderSections = (base: AppModel, shown: ReadonlyArray<string>) => {
      const order = mergeOrder(sectionOrderOf(model.sectionOrder), shown)
      return $.set({ ...base, sectionOrder: order }).run(SaveUiState.make({ sectionOrder: order }))
    }
    /** The movable sections that are on screen, in order: a move is among these. */
    const sectionsShown = () => {
      const seen = together(model)
      return sectionOrderOf(model.sectionOrder).filter((one) =>
        one === "duet" || one === "projects"
          ? seen.claudeChats.some(
              (chat) =>
                chat.kind === (one === "duet" ? "duet" : "project") &&
                !seen.pins.includes(chatPin(chat.id)),
            )
          : one === "bots"
            ? seen.world.bots.length > 0 || offers("POST bots")
            : one === "terminals"
              ? shells(seen.world).length > 0
              : true,
      )
    }
    /** What a drag moves among: the pins on screen, or the sections. */
    const draggedAmong = (name: string) =>
      name.startsWith("section:") ? sectionsShown().map(sectionDragKey) : shownPins()
    /** The pins on screen, and how a new order of them is kept: the page's, where there are several machines. */
    const shownPins = () => {
      return pinnedRows(together(model)).map((one) => one.key)
    }
    const orderPins = (base: AppModel, order: ReadonlyArray<string>) =>
      several(base)
        ? keepPage(base, {
            // One of a machine that is away for now keeps its place after these.
            pins: [
              ...new Set([
                ...order.map((key) => kept(base, key)),
                ...(base.world.page?.pins ?? []).filter((key) =>
                  base.world.others?.some(
                    (one) => one.at !== "open" && one.id === keyOff(key).machine,
                  ),
                ),
              ]),
            ],
          })
        : reorderPins(base, mergeOrder(base.pins, order))
    /** The world's asks once throne learns of `ask`: held while open, kept for Done once settled. */
    const asksWith = (ask: Ask, now: number): Partial<World> => {
      const { machine } = offMachine(ask.id)
      return machine === undefined
        ? {
            askRev: world.askRev + 1,
            asks: withAsk(world.asks, ask, now),
            closedAsks: withClosedAsk(world.closedAsks, ask),
          }
        : {
            others: (world.others ?? []).map((one) =>
              one.id === machine ? { ...one, asks: withAsk(one.asks, ask, now) } : one,
            ),
          }
    }
    /**
     * The model once `fresh` asks arrived: each brings its asker's Asks tab
     * forward, and is a toast unless its asker's page draws it already. The
     * header's count says the rest are waiting.
     */
    const arrive = (next: AppModel, fresh: ReadonlyArray<Ask>) => {
      let out: AppModel = next
      for (const ask of fresh) {
        const page = askPage(out, ask)
        // This device's only, and given back once none are open: throne keeps the tab
        // the person picked. Not while they type in a terminal beside the agent.
        if (page !== undefined && !typingBeside(out, page)) {
          const pane = out.panes[page]
          if (pane?.selected !== "asks")
            out = withPane(out, page, { selected: "asks", back: pane?.selected ?? null })
        }
        if (arrivalOf(out, ask) === "shown") continue
        out = {
          ...out,
          toasts: [...out.toasts, { ask: ask.id, n: out.made + 1 }],
          made: out.made + 1,
        }
      }
      return $.set(out)
    }

    /**
     * A terminal (its address) or a bot (bot:<name>) pinned to the sidebar, or
     * unpinned: on screen at once, kept by throne for every device.
     */
    const pin = (key: string, pinned: boolean) => {
      const { machine, key: own } = keyOff(key)
      if (machine !== undefined) {
        const had = pinsWith(model.pins, world.others, key).filter((one) => one !== key)
        return $.set({
          ...withOther(machine, { pins: pinned ? [key, ...had] : had }),
          menu: null,
        }).run(SavePinOn.make({ machine, key: own, pinned }))
      }
      const rev = model.pinRev + 1
      const pins = pinned
        ? model.pins.includes(key)
          ? model.pins
          : [key, ...model.pins]
        : model.pins.filter((one) => one !== key)
      return $.set({ ...model, menu: null, pins, pinRev: rev }).run(
        SavePin.make({ key, pinned, rev }),
      )
    }

    /** The pins in the person's new order, on screen at once and saved for every device. */
    const reorderPins = (next: AppModel, order: ReadonlyArray<string>) => {
      const rev = next.pinRev + 1
      return $.set({ ...next, pins: order, pinRev: rev }).run(
        SavePinOrder.make({ pins: order, rev }),
      )
    }

    const leaveIfOn = (ids: ReadonlyArray<string>) => {
      const place = placeOf(model.route)
      return place.kind === "agent" && ids.includes(place.id)
    }

    /** Marks a terminal's turn seen, as opening it does. */
    const look = (base: AppModel, address: string) => {
      const mark = unseen(base.world.terminals, seenOf(base), address)
      return mark
        ? $.set({
            ...base,
            marking: { ...base.marking, [mark.terminal]: mark.turn },
            peekSaw:
              base.peek === null ? base.peekSaw : { ...base.peekSaw, [mark.terminal]: mark.turn },
          }).run(MarkSeen.make(mark))
        : $.set(base)
    }

    /** Shows a split as its tab on its agent's page, with the keys in it. */
    const openChild = (base: AppModel, host: Terminal, address: string) => {
      const page = pageOf(host)
      const { next, kept } = showTab(base, page, terminalTab(address))
      const run = $.set(next).run(savePane(page, kept))
      return base.narrow ? run : run.run(FocusLanding.make({ key: page, pane: address }))
    }

    /** Reads what is new in a terminal's session, unless throne has said it has none. */
    const readChat = (step: ReturnType<typeof $.set>, terminal: Terminal) => {
      const transcript = world.transcripts[terminal.address]
      return transcript?.state === "absent"
        ? step
        : step.run(
            LoadTranscript.make({ address: terminal.address, after: transcript?.cursor ?? "" }),
          )
    }

    /** Puts a peek on screen. One that is kept counts at once as having looked at its agent. */
    const showPeek = (stage: "shown" | "kept", target: string, from = model.peek?.from) => {
      const next: AppModel = {
        ...model,
        peek: { target, stage, ...(from === undefined ? {} : { from }) },
        peekSaw: model.peek === null ? {} : model.peekSaw,
        menu: null,
      }
      const terminal = peekTerminal(next)
      return terminal !== undefined && stage === "kept" ? look(next, terminal.address) : $.set(next)
    }

    /** Holds actions for their Undo: what they act on is hidden at once, and each is sent when its Undo runs out. */
    const hold = (base: AppModel, actions: ReadonlyArray<Held>, text: string) => {
      let made = base.made
      const held = { ...base.held }
      const ids: Array<number> = []
      for (const action of actions) {
        made += 1
        held[String(made)] = action
        ids.push(made)
      }
      const leaving = actions.map((action) => {
        const terminal = base.world.terminals.find((one) => one.address === action.terminal)
        return terminal ? idOf(terminal) : ""
      })
      // A peek at one of them goes with it.
      const peek = leaving.some((id) => base.peek?.target === `agent:${id}`)
        ? leavePeek(base.peek)
        : base.peek
      const next = notice({ ...base, held, made, confirm: null, menu: null, peek }, text, {
        undo: ids,
      })
      const run = ids.reduce(
        (step, id) => step.run(Hold.make({ id, ms: holdMs })),
        leaveIfOn(leaving) ? $.set(next).run(go(nowRoute)) : $.set(next),
      )
      return run
    }

    // An agent's Chat or Terminal, shown at once and kept by throne for every reload and device.
    const saveView = (base: AppModel, id: string, view: "chat" | "terminal") => {
      const key = viewKey(base, id)
      const saved = $.set({
        ...base,
        agentView: { ...base.agentView, [key]: view },
        agentViewSaving: { ...base.agentViewSaving, [key]: true },
      }).run(SaveAgentView.make({ id: key, view }))
      // On a phone the composer would bring up the keyboard over what was asked for.
      return view === "chat" && !base.narrow
        ? saved.run(FocusLanding.make({ key: id, pane: null, composer: true }))
        : saved
    }
    /** The @ word at the caret as a chat is typed in; the first one of a kind of session reads its models. */
    const typedMention = (next: AppModel, key: string, draft: string, caret: number | null) => {
      const id = key.replace(/^chat:/, "")
      const terminal = chatTerminal(world, id)
      const at = caret === null ? undefined : mentionAt(draft, caret)
      if (!at || !terminal)
        return next.mention === null ? $.set(next) : $.set({ ...next, mention: null })
      const was = next.mention?.key === key && next.mention.start === at.start ? next.mention : null
      if (was?.query === at.query) return $.set(next)
      const set = $.set({
        ...next,
        tip: null,
        mention: { key, ...at, index: 0, closed: was?.closed ?? false },
      })
      const source = modelSource(isOmpAgent(terminal), machineOf(terminal.address))
      // Read at each new @, so a model or a machine just added is there; what was read shows meanwhile.
      return was ? set : set.run(LoadMentionModels.make({ source })).run(LoadMachines.make())
    }
    /** Sent, with its last words still to come: they are at the prompt, and go from there. */
    const speaking = (id: string) =>
      model.chatVoice?.id === id && model.chatVoice.busy && model.chatVoice.sending
    const keepView = (id: string, view: "chat" | "terminal") => {
      if (chatOnly() || model.draftTransfers[id] === "pending") return $.set(model)
      // A phone's terminal has a field of its own under it, with the chat's own draft in it.
      if (model.narrow || model.chatSending[id] || speaking(id)) return saveView(model, id, view)
      const terminal = agentById(world, id)
      const original = toSent(draftOf(model, `chat:${id}`), mentionsOf(model, `chat:${id}`))
      if (
        !terminal ||
        !terminal.live ||
        // A dialog owns the terminal, so /api/draft won't touch its prompt.
        terminal.status?.state === "blocked" ||
        terminal.address.includes("/") ||
        terminal.labels["throne.sdk"] ||
        !(terminal.program === "claude" || isOmpAgent(terminal)) ||
        viewOf(model, terminal) === view ||
        (view === "terminal" && (!original || model.draftTransfers[id] === "conflict"))
      )
        return saveView(model, id, view)
      const pending = {
        ...model,
        draftTransfers: { ...model.draftTransfers, [id]: "pending" as const },
      }
      // Keep the textarea mounted until its selection and text have been copied.
      const step = view === "chat" ? saveView(pending, id, view) : $.set(pending)
      return step.run(
        ExchangeDraft.make({
          id,
          terminal: terminal.address,
          original,
          action: view === "chat" ? "read" : "write",
        }),
      )
    }
    /** A phone's Chat has what is at its terminal's prompt, as what was said there. */
    const withPrompt = (base: AppModel, terminal: Terminal | undefined) => {
      const id = terminal && idOf(terminal)
      if (
        !terminal ||
        !id ||
        !terminal.live ||
        terminal.status?.state === "blocked" ||
        voiceOf(terminal) === null ||
        base.draftTransfers[id] === "pending" ||
        base.chatSending[id] ||
        speaking(id)
      )
        return undefined
      return {
        model: { ...base, draftTransfers: { ...base.draftTransfers, [id]: "pending" as const } },
        read: ExchangeDraft.make({ id, terminal: terminal.address, original: "", action: "read" }),
      }
    }
    /** `midTurn`: the header's Archive, which interrupts a working agent's turn first. */
    const park = (ids: ReadonlyArray<string>, midTurn = false) => {
      const terminals = ids
        .map((id) => agentById(world, id))
        .filter(
          (terminal): terminal is Terminal =>
            terminal !== undefined && (midTurn ? archivable(terminal) : parkable(terminal)),
        )
      if (terminals.length === 0) return $.set(model)
      const text =
        terminals.length === 1
          ? `Archived ${titleOf(terminals[0]!)}. Resume it from Done.`
          : `Archived ${terminals.length} agents. Resume them from Done.`
      return hold(
        model,
        terminals.map((terminal) => ({
          kind: "park",
          terminal: terminal.address,
          title: titleOf(terminal),
        })),
        text,
      )
    }

    /** Closes an agent; `children` says what happens to its child terminals: closed with it, or kept on their own. */
    const close = (id: string, confirmed: boolean, children: "close" | "keep" = "close") => {
      const terminal = agentById(world, id)
      if (!terminal) return $.set({ ...model, confirm: null })
      const kids = childrenOf(world, terminal.address)
      // Closing always asks first, whatever the agent has beside it.
      if (!confirmed) return $.set({ ...model, confirm: id, menu: null })
      const closing = children === "close" ? [terminal, ...kids] : [terminal]
      const also =
        kids.length === 0 || children === "keep"
          ? ""
          : ` and its ${kids.length === 1 ? "terminal" : `${kids.length} terminals`}`
      return hold(
        model,
        closing.map((one) => ({ kind: "close", terminal: one.address, title: titleOf(one) })),
        `Closed ${titleOf(terminal)}${also}.`,
      )
    }

    /** An answer sent to a blocked terminal: its card goes at once and comes back if the server refuses. */
    const answer = (
      id: string,
      command: (
        terminal: Terminal,
        expect: string,
      ) =>
        | ReturnType<typeof AnswerQuestion.make>
        | ReturnType<typeof AnswerPermission.make>
        | ReturnType<typeof PressDialogKey.make>
        | ReturnType<typeof TrustFolder.make>,
      said: (title: string) => string,
    ) => {
      const terminal = agentById(world, id)
      if (!terminal || terminal.status?.state !== "blocked") return $.set(model)
      const next = notice(
        { ...model, answered: { ...model.answered, [terminal.address]: statusKey(terminal) } },
        said(titleOf(terminal)),
      )
      return $.set(next).run(command(terminal, terminal.status.msg ?? ""))
    }

    const answerAsk = (askId: string, choice: string | null, other: string | null) => {
      const ask = everyAsk(world).find((one) => one.id === askId)
      if (!ask) return $.set(model)
      const label =
        choice === null
          ? (other ?? "")
          : (ask.options.find((one) => one.id === choice)?.label ?? choice)
      return $.set(
        notice(
          {
            ...model,
            answeredAsks: { ...model.answeredAsks, [askId]: true },
            drafts: { ...model.drafts, [`ask:${askId}`]: "" },
            draftFiles: { ...model.draftFiles, [`ask:${askId}`]: [] },
          },
          `Answered ${askerOf(ask)}: ${label}`,
        ),
      ).run(
        AnswerAsk.make({
          id: askId,
          choice,
          other,
          ...ofLets(letsByAnswer(model, everyAsk(world), ask, choice)),
        }),
      )
    }

    /**
     * Dismisses an ask without answering: its card goes at once, and the
     * notice's Undo (or ⌘Z) brings it back until chat tells the bot.
     */
    const dropAsk = (askId: string) => {
      const ask = everyAsk(world).find((one) => one.id === askId)
      if (!ask || ask.state !== "open") return $.set(model)
      // A dialog's questions go together: throne dismisses the rest with this one.
      const gone = Object.fromEntries(
        groupMembers(everyAsk(world), ask).map((one) => [one.id, true]),
      )
      return $.set(
        notice(
          { ...model, answeredAsks: { ...model.answeredAsks, ...gone } },
          `Dismissed ${askerOf(ask)}'s question.`,
          // A relayed approval has nothing to undo: chat tells nobody of it.
          ask.category === "permission" ? {} : { reopen: askId },
        ),
      ).run(DropAskNow.make({ id: askId }))
    }

    /** The ids of every ask of the dialog `ask` is part of, whatever their state; just its own alone. */
    const dialogIds = (ask: Ask): ReadonlySet<string> => {
      const group = askGroupId(ask)
      return new Set(
        group === undefined
          ? [ask.id]
          : [...everyAsk(world), ...world.closedAsks]
              .filter((one) => askGroupId(one) === group)
              .map((one) => one.id),
      )
    }

    /**
     * Submit on a dialog of several questions: every question's answer, its
     * words where the person typed some, else the choice they picked. Nothing
     * goes until each has one, and then all go at once.
     */
    const answerGroup = (leadId: string) => {
      const lead = everyAsk(world).find((one) => one.id === leadId)
      if (!lead) return $.set(model)
      const members = groupMembers(everyAsk(world), lead)
      // Not before every question has arrived: throne would refuse a part of the dialog.
      if (groupArrived([...everyAsk(world), ...world.closedAsks], lead) < (lead.group?.size ?? 1))
        return $.set(model)
      const answers: Array<{ ask: string; choice: string | null; other: string | null }> = []
      for (const one of members) {
        const key = `ask:${one.id}`
        const draft = resolveFiles(draftOf(model, key).trim(), draftFilesOf(model, key))
        if (draft.waiting) return $.set(stillSending(model))
        const pick = model.picks[key]?.[0]
        if (draft.text !== "") answers.push({ ask: one.id, choice: null, other: draft.text })
        else if (pick !== undefined && one.options.some((option) => option.id === pick))
          answers.push({ ask: one.id, choice: pick, other: null })
        else return $.set(model)
      }
      // The answers stay held until throne has them: a refused Submit loses nothing.
      return $.set(
        notice(
          {
            ...model,
            answeredAsks: {
              ...model.answeredAsks,
              ...Object.fromEntries(members.map((one) => [one.id, true])),
            },
          },
          `Answered ${askerOf(lead)}'s ${members.length} questions.`,
        ),
      ).run(
        AnswerAsks.make({
          answers,
          ...ofLets(letsByAnswer(model, everyAsk(world), lead)),
        }),
      )
    }

    /** Brings back a dropped ask; chat refuses once the bot has been told. */
    const reopenAsk = (base: AppModel, askId: string) =>
      $.set({ ...base, notice: null, lastDrop: null }).run(ReopenAskNow.make({ id: askId }))

    /** Opens the creator, or, open already, asks it for a kind as ⌘⇧O and ⌘⇧P do. */
    const openCreator = (
      base: AppModel,
      kind: "git" | "scratch" | "terminal" | "last",
      path: string,
    ) => {
      const chosen = kind === "last" ? (base.lastKind ?? "git") : kind
      if (base.creator.open && path === "") {
        if (base.creator.busy || (kind === "last" && base.creator.kind !== "terminal"))
          return $.set(base)
        return $.set({
          ...base,
          creator: {
            ...base.creator,
            kind: chosen,
            last: kind === "last",
            problem: null,
            asked: base.creator.asked + 1,
          },
        })
      }
      return $.set({
        ...base,
        palette: false,
        help: false,
        inbox: false,
        menu: null,
        creator: {
          open: true,
          kind: path !== "" && kind !== "terminal" ? "git" : chosen,
          preset: path,
          n: base.creator.n + 1,
          asked: 0,
          opened: now,
          problem: null,
          busy: false,
          last: kind === "last" && path === "",
          picks: null,
          stay: false,
          made: 0,
        },
      })
        .run(LoadProjects.make())
        .run(LoadMachines.make())
    }

    /**
     * A shell under the page's agent, in its folder: the server starts it as
     * the agent's child, and it is shown as a tab once throne names it (Started).
     */
    const newTerminal = (page: string) => {
      const parent = hostOf(world, page)
      if (!parent || (parentOf(parent) !== undefined && !workingFor(parent)))
        return $.set({ ...model, menu: null })
      return $.set({ ...model, menu: null }).run(
        StartTerminal.make({
          cwd: parent.cwd ?? "",
          command: "",
          title: "shell",
          machine: parent.address.includes("/")
            ? parent.address.slice(0, parent.address.lastIndexOf("/"))
            : null,
          parent: parent.address,
        }),
      )
    }

    /** A child terminal closed from its tab (its ×, or its right click), held for its Undo. */
    const closeChild = (address: string) => {
      const child = world.terminals.find((t) => t.address === address)
      if (!child) return $.set({ ...model, menu: null })
      const parent = world.terminals.find((t) => t.address === parentOf(child))
      if (!parent) {
        return hold(
          model,
          [{ kind: "close", terminal: child.address, title: titleOf(child) }],
          `Closed ${titleOf(child)}.`,
        )
      }
      const page = pageOf(parent)
      const { next, kept } = closeTab(model, page, terminalTab(child.address))
      return hold(
        next,
        [{ kind: "close", terminal: child.address, title: titleOf(child) }],
        `Closed ${titleOf(child)}.`,
      ).run(savePane(page, kept))
    }

    /** A view's tab or a terminal's opened on a page, shown, and kept. */
    const openTab = (page: string, tab: string, extra: PaneChange = {}) => {
      const { next, kept } = showTab(model, page, tab, extra)
      return $.set({ ...next, menu: null }).run(savePane(page, kept))
    }

    /**
     * The page's side area put away, its tabs kept and its terminals running,
     * or shown again. A phone switches to the agent or back, and keeps nothing.
     */
    const togglePane = (page: string) => {
      const base = { ...model, menu: null }
      if (model.narrow)
        return $.set(withPane(base, page, { phone: paneShown(model, page) ? "agent" : "side" }))
      const hidden = paneShown(model, page)
      // Brought back with no tab left, it shows its Files again.
      if (!hidden && paneTabs(model, page).length === 0) return openTab(page, "files")
      return $.set(withPane(base, page, { hidden, expanded: undefined })).run(
        savePane(page, { hidden }),
      )
    }

    /** The page's side area put beside the agent or below it. */
    const turn = (page: string, orientation: "beside" | "below") =>
      $.set(withPane({ ...model, menu: null, drag: null }, page, { orientation })).run(
        savePane(page, { orientation }),
      )

    // The system scheme and theme folder can both report before LoadAppearance.
    // Don't compile a shader for a temporary theme while preferences are in flight.
    const refreshTheme = (next: AppModel) => {
      if (next.appearanceStored === "unknown" && !next.fx.key) return $.set(next)
      const draw = retexture(next)
      return draw ? $.set(next).run(draw) : $.set(next)
    }

    /** The appearance changed: redraw the texture, and keep it where the server can. */
    const restyle = (next: AppModel) => {
      const draw = retexture(next)
      const drawn = draw ? $.set(next).run(draw) : $.set(next)
      return next.appearanceStored === "present"
        ? drawn.run(
            SaveAppearance.make({
              appearance: next.appearance,
              from: model.appearance,
              themes: next.customThemes,
            }),
          )
        : drawn
    }

    const preferred = (screen: string) =>
      screen === "terminal" ? "ansi" : screen === "claude" ? "claude" : "ui"

    /**
     * One of the person's own themes changed (and anything else with it), kept
     * as restyle keeps it. The theme in the editor gets a History step (a run
     * of one control's changes is one step) and its file an expected echo.
     */
    const editTheme = (
      id: string,
      change: (theme: ThemeDef) => ThemeDef,
      also: Partial<AppModel> = {},
    ) => {
      const before = model.customThemes.find((theme) => theme.id === id)
      const after = before ? change(before) : undefined
      const base: AppModel = {
        ...model,
        ...also,
        customThemes: model.customThemes.map((theme) => (theme.id === id && after ? after : theme)),
      }
      if (!after) return restyle(base)
      const label = editLabel(message)
      const now = Date.now()
      const last = model.themeHistory.at(-1)
      const history =
        model.editingTheme !== id
          ? model.themeHistory
          : last && last.who === "you" && last.label === label && now - last.at < 2000
            ? [...model.themeHistory.slice(0, -1), { ...last, at: now, theme: after }]
            : [...model.themeHistory, { who: "you" as const, label, at: now, theme: after }].slice(
                -60,
              )
      return restyle({
        ...base,
        themeHistory: history,
        themeEchoes: [...model.themeEchoes, themeKey(after)].slice(-40),
      })
    }

    // A start or restart reads starting at once, as the server reports it
    // (bots.ts), so the bot's card leaves the Inbox when it is pressed.
    const bot = (name: string, action: "start" | "stop" | "restart") =>
      $.set(
        action === "stop"
          ? model
          : withWorld({
              bots: world.bots.map((one) =>
                one.name === name && one.health && one.health.state !== "ok"
                  ? { ...one, health: { ...one.health, state: "starting", reason: null } }
                  : one,
              ),
            }),
      ).run(BotAction.make({ name, action }))

    /** Takes a bot's outage out of the Inbox now; throne's next list agrees. */
    const dismissBot = (name: string) =>
      $.set(
        notice(
          withBots(name, (bots) =>
            bots.map((one) =>
              one.name === name && one.health
                ? { ...one, health: { ...one.health, dismissed: true } }
                : one,
            ),
          ),
          `Dismissed ${shownName(name)}'s outage. A new one will show again.`,
        ),
      ).run(DismissBotAlert.make({ name }))

    /** Forks a running bot's session into a new agent nested under the bot. */
    const forkBot = (from: AppModel, name: string) => {
      const terminal = terminalOfBot(world.terminals, name)
      return terminal && forkable(terminal)
        ? $.set(from).run(ForkAgent.make({ address: terminal.address, title: name }))
        : $.set(from)
    }

    /** The delete dialog, for a bot that is there; one already deleting keeps its dialog. */
    const askDelete = (name: string) =>
      model.deletingBot?.busy === true || !botsWith(name).some((one) => one.name === name)
        ? $.set(model)
        : $.set({ ...model, deletingBot: { name, busy: false, error: null } })

    const answerChoice = (id: string, choice: number) => {
      const terminal = agentById(world, id)
      const option = terminal ? questionOf(terminal)?.options[choice - 1] : undefined
      return answer(
        id,
        (t, expect) => AnswerQuestion.make({ terminal: t.address, choice, expect }),
        (title) => `Answered ${title}: ${option ?? choice}`,
      )
    }

    const pickOption = (id: string, q: number, option: string) => {
      const terminal = agentById(world, id)
      const question = terminal ? questionsOf(terminal)[q] : undefined
      if (!question) return $.set(model)
      const key = `${id}:${q}`
      const held = model.picks[key] ?? []
      const picked = question.multi
        ? held.includes(option)
          ? held.filter((one) => one !== option)
          : question.options.filter((one) => one === option || held.includes(one))
        : held.includes(option)
          ? []
          : [option]
      return $.set({ ...model, picks: { ...model.picks, [key]: picked } })
    }

    const permit = (id: string, allow: boolean) =>
      answer(
        id,
        (t, expect) => AnswerPermission.make({ terminal: t.address, allow, expect }),
        (title) => (allow ? `Allowed ${title} once.` : `Denied ${title}.`),
      )

    const trust = (id: string) =>
      answer(
        id,
        (t) => TrustFolder.make({ terminal: t.address }),
        (title) => `Trusted the folder of ${title}.`,
      )

    switch (message._tag) {
      case "ChangedRoute": {
        const route = message.route
        // Another machine's: it comes to the front, and opens there.
        const there = onOther(route)
        if (there && there.machine === world.front?.id)
          // The one in front, named all the same: it is a place here.
          return $.set(model).run(replace(there.route))
        if (there) {
          const one = (world.others ?? []).find((other) => other.id === there.machine)
          const { machine, to } = there
          if (one?.at === "open") return $.run(BringForward.make({ machine, to }))
          // Back where it was: the way there opens first, or there is none.
          const back = $.set(one?.at === "locked" ? model : awayNotice(model, one)).run(
            replace(model.route),
          )
          return one?.at === "locked"
            ? back.run(BringForward.make({ machine, to, unlock: true, step: true }))
            : back
        }
        // Leaving the page stops waiting for a shortcut's keys.
        const left = { ...model, recordingShortcut: null }
        if (route._tag === "Home" || route._tag === "NotFound") {
          return $.set({ ...left, route }).run(replace(nowRoute))
        }
        const chatLink = chatLinkOf(route) ?? oldLinkOf(route)
        if (chatLink) return $.set({ ...left, route }).run(replace(chatLink))
        // A bot with no tab opens on the view last picked for it, once throne's kept state is read.
        if (route._tag === "Bot" && model.uiStateRead) {
          return $.set({ ...left, route }).run(
            replace(botRoute(route.params.name, botViewOf(model, route.params.name))),
          )
        }
        const place = placeOf(route)
        const moved: AppModel = {
          ...left,
          route,
          beforeSettings:
            place.kind !== "settings"
              ? null
              : placeOf(model.route).kind === "settings"
                ? model.beforeSettings
                : model.route,
          beforeLibrary: !isLibrary(place)
            ? null
            : isLibrary(placeOf(model.route))
              ? model.beforeLibrary
              : model.route,
          jobTabs:
            place.kind === "job" ? { ...model.jobTabs, [place.name]: place.tab } : model.jobTabs,
          menu: null,
          peek: turnPeek(model.peek),
          palette: false,
          help: false,
          inbox: false,
        }
        // An old link to an agent's Changes view: its Files, on what changed.
        if (place.kind === "agent" && place.tab === "changes") {
          const { next, kept } = showTab(model, place.id, "files", { filesView: "changes" })
          return $.set(next)
            .run(savePane(place.id, kept))
            .run(replace(agentRoute(place.id)))
        }
        if (place.kind === "agent") {
          const terminal = agentById(world, place.id)
          if (terminal) {
            const opened = look(moved, terminal.address).run(
              LoadChanges.make({ address: terminal.address }),
            )
            const transcript = world.transcripts[terminal.address]
            return hasClaudeSession(terminal) && transcript?.state !== "absent"
              ? opened.run(
                  LoadTranscript.make({
                    address: terminal.address,
                    after: transcript?.cursor ?? "",
                  }),
                )
              : opened
          }
        }
        const archived = archivedOnScreen(moved)
        if (archived) return $.set(moved).run(replace(parkedRoute(archived.id)))
        // A done agent has no terminal: its kept session is read by its id.
        if (place.kind === "parked") {
          const address = parkedAddress(place.id)
          const transcript = world.transcripts[address]
          return transcript?.state === "absent"
            ? $.set(moved)
            : $.set(moved).run(LoadTranscript.make({ address, after: transcript?.cursor ?? "" }))
        }
        // A bot's session is read as it is opened, not at the next tick.
        const session = botSessionOnScreen(moved)
        const held = session && world.transcripts[session.address]
        const read = (next: ReturnType<typeof $.set>) =>
          session && held?.state !== "absent"
            ? next.run(LoadTranscript.make({ address: session.address, after: held?.cursor ?? "" }))
            : next
        // A bot's Chat or Terminal, once picked, is kept by throne for every visit, reload and device.
        if (
          route._tag === "BotTab" &&
          (route.params.tab === "chat" || route.params.tab === "terminal") &&
          !chatOnly()
        ) {
          const id = viewKey(model, botViewKey(route.params.name))
          const view = route.params.tab === "terminal" ? "terminal" : "chat"
          if ((model.agentView[id] ?? "chat") !== view) {
            return read(
              $.set({
                ...moved,
                agentView: { ...moved.agentView, [id]: view },
                agentViewSaving: { ...moved.agentViewSaving, [id]: true },
              }).run(SaveAgentView.make({ id, view })),
            )
          }
        }
        return read($.set(moved))
      }
      case "ClickedGo":
        return $.run(go(message.route))
      case "Ticked":
        return $.set({ ...model, now: message.now })
      case "ChangedNarrow":
        return $.set({ ...model, narrow: message.narrow })
      case "ChangedWide":
        return $.set(
          message.at === "1440"
            ? { ...model, atLeast1440: message.on }
            : message.at === "1248"
              ? { ...model, atLeast1248: message.on }
              : { ...model, atLeast1024: message.on },
        )
      case "ChangedVisibility": {
        if (!message.visible || model.visible) return $.set({ ...model, visible: message.visible })
        const rev = world.askRev + 1
        const seen = $.set({ ...withWorld({ askRev: rev }), visible: true })
          .run(LoadSeen.make({ marks: model.marks, pinRev: model.pinRev }))
          .run(LoadBots.make())
          .run(LoadParked.make())
        // Nothing was read while hidden, so the footer's figures would call themselves old.
        const back = world.usageAvailable === "absent" ? seen : seen.run(LoadUsage.make())
        return world.chat === "absent" ? back : back.run(LoadAsks.make({ rev }))
      }
      case "SavedRail": {
        const saved = { ...model, railSaving: model.railSaving - 1 }
        return message.error === undefined
          ? $.set(saved)
          : notice(saved, `The sidebar's state was not kept: ${message.error}`)
      }
      case "ToggledRail": {
        // An open menu or tip goes with the sidebar it was on.
        const step = $.set({
          ...model,
          railOpen: !model.railOpen,
          railSaving: model.railSaving + 1,
          tip: null,
          peek: leavePeek(model.peek),
        }).run(SaveRail.make({ folded: model.railOpen }))
        return model.narrow
          ? step
          : step.viewTransition([model.railOpen ? "rail-close" : "rail-open"])
      }
      case "OpenedPalette":
        return $.set({ ...model, palette: true, menu: null })
      case "DismissedPalette":
        return $.set({ ...model, palette: false })
      case "ChosePalette": {
        const closed = { ...model, palette: false }
        const [kind, rest = ""] = message.id.split(/:(.*)/s)
        // Landing on an agent or a bot, the keys go to its chat or terminal
        // (not on a phone, where that would raise the keyboard over the page).
        const land = (route: AppRoute) => {
          const landed = $.set(closed).run(go(route))
          const place = placeOf(route)
          const key =
            place.kind === "agent" ? place.id : place.kind === "bot" ? `bot:${place.name}` : null
          return key === null || model.narrow
            ? landed
            : landed.run(FocusLanding.make({ key, pane: null }))
        }
        switch (kind) {
          case "agent":
            return land(agentRoute(rest))
          case "bot":
            return land(botRoute(rest))
          case "parked":
            return $.set(closed).run(go(parkedRoute(Number(rest))))
          case "done-ask": {
            const ask = doneItems(together(model).world).find(
              (one) => one.kind === "ask" && one.ask.id === rest,
            )
            return ask?.kind === "ask"
              ? $.set(closed).run(go(doneAskRoute(ask.ask)))
              : $.set(closed)
          }
          case "connections":
            return $.set(closed).run(go(connectionsRoute()))
          case "settings": {
            const [under, row] = rest.split("/") as [SetUnder, string?]
            return $.set(closed).run(
              go(
                row === undefined ? settingsRoute(under as SettingsSection) : rowRoute(under, row),
              ),
            )
          }
          case "ask": {
            const ask = everyAsk(world).find((one) => one.id === rest)
            return ask ? land(askRoute(ask)) : $.set(closed)
          }
          case "new":
            return openCreator(closed, "git", rest)
          case "term":
            return openCreator(closed, "terminal", rest)
          case "log":
            return $.set(closed).run(go(rest === "webhooks" ? jobsRoute("webhooks") : logRoute))
          case "park-quiet":
            return park(quiet(shownWorld(model), seenOf(model)).map(idOf))
          case "park-done":
            return park(finished(shownWorld(model), seenOf(model)).map(idOf))
          default:
            return $.set(closed).run(go(nowRoute))
        }
      }
      case "PressedNext": {
        const all = waiting(shownWorld(model))
        if (all.length === 0) return $.run(go(nowRoute))
        const place = placeOf(model.route)
        // The last one this page answers, so the next is somewhere else: a bot's asks share its page.
        const at = all.findLastIndex((one) =>
          one.kind === "agent"
            ? place.kind === "agent" && place.id === idOf(one.terminal)
            : one.kind === "bot"
              ? place.kind === "bot" && place.name === one.bot.name
              : one.ask.agent === undefined && place.kind === "bot" && place.name === one.ask.bot,
        )
        const next = all[(at + 1) % all.length]!
        return $.run(go(waitingRoute(next)))
      }
      case "OpenedMenu":
        return $.set({
          ...model,
          menu: { target: message.target, x: message.x, y: message.y, n: model.menus + 1 },
          menus: model.menus + 1,
          // A row's menu opens beside its own peek; any other takes the place of one only looked at.
          peek:
            model.peek?.stage === "kept" ||
            (peekOpen(model.peek) && model.peek.target === message.target)
              ? model.peek
              : null,
        })
      case "EnteredPeek":
        // Back under the pointer as a kept one closes, or already on its way; and one on
        // screen is not lost to a button crossed on the way to it (LeftPeek's `onto`).
        return peekOpen(model.peek) ||
          (model.peek?.target === message.target && model.peek.stage !== "leaving")
          ? model
          : $.set({
              ...model,
              ...(message.from === undefined ? {} : { tip: `strip:${message.from}` }),
              peek: {
                target: message.target,
                stage: "waiting",
                ...(message.from === undefined ? {} : { from: message.from }),
              },
              peekSaw: model.peek === null ? {} : model.peekSaw,
            })
      case "RestedOnPeek":
        return model.peek?.target === message.target && model.peek.stage === "waiting"
          ? showPeek("shown", message.target)
          : model
      case "LeftPeek":
        return model.peek?.target === message.target && model.peek.stage !== "kept"
          ? $.set({
              ...model,
              ...(message.from === undefined ? {} : { tip: `strip:${message.from}` }),
              peek:
                message.onto !== null
                  ? {
                      target: message.onto,
                      stage: "waiting",
                      ...(message.from === undefined ? {} : { from: message.from }),
                    }
                  : leavePeek(model.peek),
            })
          : model
      case "UsedPeek":
        return model.peek?.target === message.target && model.peek.stage === "shown"
          ? showPeek("kept", message.target)
          : model
      case "OpenedPeekMenu": {
        const { target, x, y } = message
        if (!peekOpen(model.peek) || model.peek.target !== target) return model
        // A pressed button has no focus in Safari, so the press itself keeps the peek.
        if (model.peek.stage !== "kept")
          return showPeek("kept", target).run(PeekMenuAt.make({ target, x, y }))
        if (x === 0 && y === 0) return $.run(PeekMenuAt.make({ target, x, y }))
        const n = model.menus + 1
        const keys = message.keys === true
        return $.set({ ...model, menu: { target, x, y, n, keys }, menus: n })
      }
      case "KeptPeek": {
        const kept = showPeek("kept", message.target, message.from)
        return kept.run(FocusLanding.make({ key: peekLanding(message.target), pane: null }))
      }
      case "LeftForPeeked": {
        const { target } = message
        const tip = model.tip?.startsWith("strip:") === true ? null : model.tip
        // Put away until the pointer has left the button, which it is still on: neither this
        // peek nor another row's shows under it before that. One not on screen has no way out.
        const peek: AppModel["peek"] =
          peekOpen(model.peek) || peekEnding(model.peek)
            ? endPeek(model.peek, "closed")
            : { target, stage: "away" }
        const open = (step: ReturnType<typeof $.set>, route: AppRoute) =>
          AppRoute.print(route) === AppRoute.print(model.route) ? step : step.run(go(route))
        if (target.startsWith("bot:"))
          return open($.set({ ...model, peek, tip }), botRoute(target.slice("bot:".length)))
        const terminal = agentById(world, target.slice("agent:".length))
        if (terminal === undefined) return $.set({ ...model, peek, tip })
        const host = splitHost(model, terminal)
        return host === undefined
          ? open($.set({ ...model, peek, tip }), agentRoute(idOf(terminal)))
          : open(openChild({ ...model, peek, tip }, host, terminal.address), agentRoute(idOf(host)))
      }
      case "SawPeeked": {
        const terminal = model.peek?.target === message.target ? peekUnread(model) : undefined
        return terminal === undefined ? model : look(model, terminal.address)
      }
      case "ClosedPeek":
        return model.peek === null
          ? model
          : $.set({ ...model, peek: endPeek(model.peek, "closed") })
      case "GonePeek":
        // One still open has lost what it was of (a bot deleted): it is over too.
        return peekOpen(model.peek) || peekEnding(model.peek)
          ? $.set({
              ...model,
              peek:
                model.peek.stage === "closed" ? { target: model.peek.target, stage: "away" } : null,
            })
          : model
      case "TickedPeekTranscript": {
        const terminal = peekChat(model)
        return terminal === undefined ? model : readChat($.set(model), terminal)
      }
      case "TickedPeekStream": {
        const terminal = peekChat(model)
        return terminal === undefined
          ? model
          : $.set(model).run(
              LoadSdkStream.make({
                address: terminal.address,
                after: model.sdkLive[terminal.address]?.next ?? 0,
              }),
            )
      }
      case "DismissedMenu":
        return model.menu?.n === message.n ? $.set({ ...model, menu: null }) : model
      case "ChoseMenu": {
        const [raw = "", id = ""] = message.target.split(/:(.*)/s)
        const kind = raw === "agentf" || raw === "botf" ? raw.slice(0, -1) : raw
        if (kind === "pane-add")
          return message.id === "files" ? openTab(id, "files") : newTerminal(id)
        if (kind === "new") {
          const closed = { ...model, menu: null }
          const [what = "", on] = message.id.split("@")
          if (on !== undefined)
            return bringTo(closed, on, nowRoute, what === "terminal" ? "new-terminal" : "new-agent")
          if (message.id === "doc") return $.set(closed).run(MakeDoc.make())
          if (message.id === "job") {
            const main = mainElsewhere()
            return main === undefined
              ? $.set(closed).run(go(jobNewRoute()))
              : bringTo(closed, main, jobNewRoute())
          }
          if (message.id === "machine") return $.set(closed).run(AddMachine.make())
          return openCreator(closed, message.id === "terminal" ? "terminal" : "last", "")
        }
        if (kind === "whose") {
          const closed = { ...model, menu: null }
          // The same page there: a list, since a thing on this one is not on that.
          return message.id === world.front?.id
            ? $.set(closed)
            : bringTo(closed, message.id, sameOn(model.route))
        }
        if (kind === "group") {
          if (message.id !== "close-all") return $.set(model)
          const group = groupOf(id)
          const closing = group.ids.flatMap((one) => {
            const terminal = agentById(world, one)
            return terminal ? [terminal] : []
          })
          if (closing.length === 0) return $.set({ ...model, menu: null })
          return hold(
            { ...model, menu: null },
            closing.map((one) => ({ kind: "close", terminal: one.address, title: titleOf(one) })),
            closing.length === 1
              ? `Closed ${titleOf(closing[0]!)}.`
              : `Closed ${closing.length} terminals in ${group.name}.`,
          )
        }
        if (kind === "theme")
          return $.set({ ...model, menu: null }).run(
            ThemeMenuChoice.make({ id, choice: message.id }),
          )
        if (kind === "agent") {
          switch (message.id) {
            case "open":
              return $.set(model).run(go(agentRoute(id)))
            case "park":
              return park([id], raw === "agentf")
            case "rename": {
              const terminal = agentById(world, id)
              return terminal
                ? $.set({ ...model, renaming: { id, draft: renameDraft(terminal) } })
                : $.set(model)
            }
            case "fork": {
              const terminal = agentById(world, id)
              return terminal
                ? $.set({ ...model, menu: null }).run(
                    ForkAgent.make({ address: terminal.address, title: titleOf(terminal) }),
                  )
                : $.set(model)
            }
            case "restart": {
              const terminal = agentById(world, id)
              // The one on screen goes on there; a row's stays where the person is.
              const place = placeOf(model.route)
              const open = place.kind === "agent" && terminal === agentById(world, place.id)
              return terminal
                ? $.set({ ...model, menu: null }).run(
                    RestartAgent.make({
                      address: terminal.address,
                      title: titleOf(terminal),
                      open,
                    }),
                  )
                : $.set(model)
            }
            case "pin":
            case "unpin": {
              const terminal = agentById(world, id)
              return terminal ? pin(terminal.address, message.id === "pin") : $.set(model)
            }
            // A link item: its anchor opened the page; the menu only closes.
            case "remote":
              return $.set(model)
            case "view:chat":
            case "view:terminal": {
              const terminal = agentById(world, id)
              const key = terminal ? idOf(terminal) : id
              return keepView(key, message.id === "view:chat" ? "chat" : "terminal").run(
                go(agentRoute(id)),
              )
            }
            default:
              return close(id, false)
          }
        }
        if (kind === "park") return message.id === "close" ? close(id, false) : $.set(model)
        if (kind === "pane-tab") {
          const child = world.terminals.find((one) => one.address === id)
          if (message.id === "close") return closeChild(id)
          if (message.id === "rename" && child)
            return $.set({
              ...model,
              menu: null,
              renaming: { id: `child:${id}`, draft: renameDraft(child) },
            })
          return $.set({ ...model, menu: null })
        }
        if (kind === "section") {
          const order = [...sectionsShown()]
          const at = order.indexOf(id as SectionKey)
          const to = at + (message.id === "up" ? -1 : 1)
          if (at < 0 || to < 0 || to >= order.length) return $.set({ ...model, menu: null })
          order.splice(to, 0, ...order.splice(at, 1))
          return orderSections({ ...model, menu: null }, order)
        }
        if (kind === "chat" && message.id.startsWith("group:"))
          return groupChats({ ...model, menu: null }, [id], message.id.slice("group:".length))
        if (kind === "chat" && message.id === "ungroup")
          return groupChats({ ...model, menu: null }, [id], "")
        if (kind === "chat" && message.id === "newgroup")
          return $.set({ ...model, menu: null, renaming: { id: `chatgroup-new:${id}`, draft: "" } })
        if (kind === "chatgroup" && (message.id === "pin" || message.id === "unpin")) {
          const group = model.claudeGroups.find((one) => one.name === id)
          return group === undefined
            ? $.set({ ...model, menu: null })
            : pin(groupPin(group.id), message.id === "pin")
        }
        if (kind === "chatgroup")
          return message.id === "rename"
            ? $.set({ ...model, menu: null, renaming: { id: `chatgroup:${id}`, draft: id } })
            : editGroup({ ...model, menu: null }, id, "")
        // Its link has opened it.
        if (kind === "chat" && message.id === "claude") return $.set({ ...model, menu: null })
        if (kind === "chat")
          return message.id === "open"
            ? $.set({ ...model, menu: null }).run(go(claudeRoute(id)))
            : pin(chatPin(id), message.id === "pin")
        if (kind === "library") {
          const chosen = model.libraryPins.find((one) => libraryPinKey(one) === id)
          if (chosen === undefined) return $.set(model)
          return message.id === "unpin"
            ? $.set({
                ...model,
                libraryPins: model.libraryPins.filter((one) => one !== chosen),
              }).run(UnpinLibrary.make({ pin: chosen }))
            : $.set(model).run(go(libraryPinRoute(chosen)))
        }
        if (kind === "ask") {
          const item = doneItems(together(model).world).find(
            (one) => one.kind === "ask" && one.ask.id === id,
          )
          const closed = { ...model, menu: null }
          if (item?.kind !== "ask") return $.set(closed)
          if (message.id === "undo") return reopenAsk(closed, id)
          if (message.id !== "resume") return $.set(closed).run(go(doneAskRoute(item.ask)))
          const from = resumeOfAsk(world, item.ask)
          if (from === undefined) return $.set(closed)
          return "id" in from
            ? $.set(closed).run(ResumeParked.make({ id: from.id, title: from.title, message: "" }))
            : $.set(closed).run(ResumeAgent.make({ address: from.address, title: titleOf(from) }))
        }
        if (kind === "parked") {
          const parked = world.parked.find((one) => String(one.id) === id)
          if (!parked) return $.set(model)
          if (message.id === "open") return $.set(model).run(go(parkedRoute(parked.id)))
          if (message.id === "rename") {
            return $.set({
              ...model,
              renaming: { id: parkedAddress(parked.id), draft: parked.title },
            })
          }
          return message.id === "resume"
            ? $.set(model).run(
                ResumeParked.make({ id: parked.id, title: parked.title, message: "" }),
              )
            : $.set(withWorld({ parked: world.parked.filter((one) => one.id !== parked.id) })).run(
                ForgetParked.make({ id: parked.id, title: parked.title }),
              )
        }
        if (message.id.startsWith("nav:")) {
          return $.set(model).run(go(botRoute(id, message.id.slice(4) as BotTab)))
        }
        // A link item: its anchor opened the page; the menu only closes.
        if (message.id === "remote") return $.set(model)
        switch (message.id) {
          case "open":
            return $.set(model).run(go(botRoute(id)))
          case "pin":
          case "unpin":
            return pin(botPin(id), message.id === "pin")
          case "start":
            return bot(id, "start")
          case "restart":
            return bot(id, "restart")
          case "fork":
            return forkBot(model, id)
          case "delete":
            return askDelete(id)
          default:
            return bot(id, "stop")
        }
      }
      case "ConfirmedClose":
        return close(message.id, true)
      case "ConfirmedCloseOnly":
        return close(message.id, true, "keep")
      case "CancelledConfirm":
        return $.set({ ...model, confirm: null })
      case "StartedRename": {
        const terminal = agentById(world, message.id)
        return terminal
          ? $.set({
              ...model,
              renaming: { id: message.id, draft: renameDraft(terminal), inline: true },
            })
          : model
      }
      case "TypedRename":
        return model.renaming
          ? $.set({ ...model, renaming: { ...model.renaming, draft: message.text } })
          : model
      case "RenamedParked":
        return $.run(LoadParked.make())
      case "CancelledRename":
        return $.set({ ...model, renaming: null })
      case "NamedWithAi": {
        const renaming = model.renaming
        if (!renaming) return model
        const closed = $.set({ ...model, renaming: null })
        if (renaming.id.startsWith("parked:"))
          return closed.run(NameParked.make({ id: Number(renaming.id.slice("parked:".length)) }))
        const terminal = renameTarget(world, renaming.id)
        return terminal ? closed.run(NameTerminal.make({ terminal: terminal.address })) : closed
      }
      case "SubmittedRename": {
        const renaming = model.renaming
        if (renaming?.id.startsWith("chatgroup")) {
          const name = renaming.draft.trim().slice(0, 60)
          const closed = { ...model, renaming: null }
          if (name === "") return $.set(closed)
          const [what, of = ""] = renaming.id.split(/:(.*)/s)
          return what === "chatgroup-new"
            ? groupChats(closed, [of], name)
            : editGroup(closed, of, name)
        }
        if (renaming?.id.startsWith("machine:"))
          return $.set({ ...model, renaming: null }).run(
            RenameMachine.make({
              machine: renaming.id.slice("machine:".length),
              name: renaming.draft,
            }),
          )
        if (renaming?.id.startsWith("parked:")) {
          const title = renaming.draft.trim()
          if (title === "") return $.set({ ...model, renaming: null })
          return $.set({ ...model, renaming: null }).run(
            RenameParked.make({ id: Number(renaming.id.slice("parked:".length)), title }),
          )
        }
        const terminal = renaming ? renameTarget(world, renaming.id) : undefined
        if (!renaming || !terminal) return $.set({ ...model, renaming: null })
        return $.set({ ...model, renaming: null }).run(
          RenameTerminal.make({ terminal: terminal.address, title: renaming.draft.trim() }),
        )
      }
      case "TickedNotice":
        return model.notice?.n === message.n ? $.set({ ...model, notice: null }) : model
      case "TickedToast":
      case "ClosedToast":
        return $.set({ ...model, toasts: model.toasts.filter((one) => one.n !== message.n) })
      case "HeardShellTrouble":
        return $.set({ ...model, shellTrouble: message.trouble })
      case "TriedShellAgain":
        return $.set({ ...model, shellTrouble: null }).run(TryShellAgain.make())
      case "ClosedUnmasked":
        return $.set({
          ...model,
          unmaskedSeen: { ...model.unmaskedSeen, [message.address]: message.text },
        })
      // A toast's Open: the Inbox's carousel at that ask.
      case "OpenedToast": {
        const toasts = model.toasts.filter((one) => one.n !== message.n)
        const at = waiting(shownWorld(model)).findIndex(
          (one) => one.kind === "ask" && one.ask.id === message.ask,
        )
        return $.set({
          ...model,
          toasts,
          inbox: true,
          focusCard: Math.max(0, at),
          help: false,
          palette: false,
          menu: null,
        })
      }
      case "ClickedUndo": {
        const reopen = model.notice?.reopen
        if (reopen !== undefined) return reopenAsk(model, reopen)
        // A deleted theme: written back as the appearance saves, with the schemes it was used for.
        const restore = model.notice?.restoreTheme
        if (restore !== undefined) {
          if (model.customThemes.some((one) => one.id === restore.theme.id))
            return $.set({ ...model, notice: null })
          return restyle(
            notice(
              {
                ...model,
                customThemes: [...model.customThemes, restore.theme],
                appearance: { ...model.appearance, light: restore.light, dark: restore.dark },
              },
              `${restore.theme.name} is back.`,
            ),
          )
        }
        const undo = model.notice?.undo ?? []
        if (undo.length === 0) return model
        const held = Object.fromEntries(
          Object.entries(model.held).filter(([id]) => !undo.includes(Number(id))),
        )
        return $.set({ ...model, held, notice: null })
      }
      case "LoadedJobRuns":
        return $.set({ ...model, jobRuns: { live: message.live, failed: message.failed } })
      case "TickedJobRuns":
        return $.set(model).run(LoadJobRuns.make())
      case "Noticed":
        return $.set(notice(model, message.text))
      case "Answered":
        return $.set(notice(model, message.text, { error: message.error }))
      case "SettingsChanged":
        switch (message.what) {
          case "models":
            return $.run(LoadModels.make())
          case "providers":
            return $.run(LoadProviders.make())
          case "machines":
            return $.run(LoadMachines.make())
          case "projects":
            return $.run(LoadProjects.make())
          case "calendar":
            return $.run(LoadMeeting.make())
          default:
            return $.run(LoadUsage.make())
        }

      // The server, read.
      case "ChangedFleet": {
        const fleet = message.fleet
        heardNews(fleet.news)
        // A child that came while the page was open (one its agent started) is shown at once.
        const arrivals = world.fleetLoaded
          ? fleet.terminals.filter(
              (one) =>
                one.live &&
                parentOf(one) !== undefined &&
                !workingFor(one) &&
                !world.terminals.some((was) => was.live && was.address === one.address),
            )
          : []
        const shownKids = arrivals.reduce((base, kid) => {
          const parent = fleet.terminals.find((one) => one.address === parentOf(kid))
          if (!parent) return base
          const page = pageOf(parent)
          // The side area shows for it here; what throne keeps stays as it was.
          return withPane(base, page, { selected: terminalTab(kid.address), hidden: false })
        }, model)
        // So is its browser, as its agent opens the first page in it.
        const browsing = world.fleetLoaded
          ? fleet.terminals.filter(
              (one) =>
                one.live &&
                one.labels[browserLabel] !== undefined &&
                world.terminals.some(
                  (was) => was.address === one.address && was.labels[browserLabel] === undefined,
                ),
            )
          : []
        const shownSides = browsing.reduce(
          (base, one) => withPane(base, pageOf(one), { selected: "browser", hidden: false }),
          shownKids,
        )
        const next: AppModel = wordsFollow({
          ...shownSides,
          world: {
            ...world,
            connected: fleet.connected,
            core: fleet.core,
            fleetLoaded: true,
            terminals: fleet.terminals,
            ...(fleet.news === undefined ? {} : { news: fleet.news }),
          },
          // An answer is done once its terminal has moved on from the dialog it answered.
          answered: Object.fromEntries(
            Object.entries(model.answered).filter(([address, said]) => {
              const terminal = fleet.terminals.find((one) => one.address === address)
              return (
                terminal?.live === true &&
                terminal.status?.state === "blocked" &&
                statusKey(terminal) === said
              )
            }),
          ),
        })
        const awaiting = model.awaiting
        const arrived =
          awaiting === null
            ? undefined
            : fleet.terminals.find((one) => one.live && one.address === awaiting)
        const ended =
          awaiting !== null && fleet.terminals.some((one) => !one.live && one.address === awaiting)
        const held = openedAsk(
          holdCard(model, arrived || ended ? { ...next, awaiting: null } : next),
        )
        // What was peeked at has ended: its peek goes with it, and does not open again by
        // itself should another terminal take its id.
        const peeked = held.peek?.target.startsWith("agent:")
          ? held.peek.target.slice("agent:".length)
          : undefined
        const settled =
          peeked !== undefined && fleet.connected && agentById(held.world, peeked) === undefined
            ? { ...held, peek: null }
            : held
        // The agent on screen ended a turn: its folder may have changed.
        const onScreen = agentOnScreen(settled)
        const before = onScreen
          ? world.terminals.find((one) => one.address === onScreen.address)
          : undefined
        const reread =
          onScreen !== undefined && (before === undefined || before.turn !== onScreen.turn)
        // The plain terminal on screen is gone from the fleet: its shell was left
        // (exit, ctrl+d) and it removed itself. The page goes where Close takes it.
        const shown = agentOnScreen(model)
        const exited =
          shown !== undefined &&
          fleet.connected &&
          shown.labels["throne.kind"] === "terminal" &&
          !fleet.terminals.some((one) => one.address === shown.address)
        if (exited) {
          return $.set(notice(settled, `Closed ${titleOf(shown)}.`)).run(go(nowRoute))
        }
        // The agent on screen left its program (ctrl+c, /exit) for the shell it was
        // started from: its Chat has nothing to type to, so the page shows the prompt.
        const left =
          onScreen !== undefined &&
          before !== undefined &&
          onScreen.live &&
          chatPrograms.has(before.program ?? "") &&
          !chatPrograms.has(onScreen.program ?? "") &&
          viewOf(settled, onScreen) === "chat" &&
          !chatOnly()
        const leftKey = left ? viewKey(settled, idOf(onScreen)) : ""
        const viewed = left
          ? {
              ...settled,
              agentView: { ...settled.agentView, [leftKey]: "terminal" as const },
              agentViewSaving: { ...settled.agentViewSaving, [leftKey]: true },
            }
          : settled
        const set = left
          ? $.set(viewed).run(SaveAgentView.make({ id: leftKey, view: "terminal" }))
          : $.set(viewed)
        const step = arrived ? set.run(go(agentRoute(idOf(arrived)))) : set
        const archived = world.fleetLoaded && world.connected ? undefined : archivedOnScreen(viewed)
        const moved = archived ? step.run(replace(parkedRoute(archived.id))) : step
        return reread ? moved.run(LoadChanges.make({ address: onScreen!.address })) : moved
      }
      // The terminals stay as they were last known; only the link is down.
      case "ChangedMachines": {
        const next = holdCard(
          model,
          wordsFollow(
            withWorld({
              others: message.others,
              machineOrder: message.order,
              machineNames: message.names,
              page: message.page,
              ...(message.front ? { front: message.front } : {}),
            }),
          ),
        )
        // The first word of a machine is what it had already, not what just came.
        const known = new Set((world.others ?? []).filter((one) => one.loaded).map((one) => one.id))
        const was = new Set(everyAsk(world).map((one) => one.id))
        const fresh = message.others
          .filter((one) => known.has(one.id))
          .flatMap((one) => one.asks)
          .filter((one) => !was.has(one.id))
        return fresh.length === 0 ? $.set(next) : arrive(next, fresh)
      }
      case "PickedMainMachine":
        return keepPage(model, { main: message.machine })
      case "ForgotMachine": {
        const name = calledOf(world, message.machine) ?? "The machine"
        return $.set(
          notice(model, `Removed ${name} from this browser. A new code adds it again.`),
        ).run(ForgetMachine.make({ machine: message.machine }))
      }
      case "AskedRenameMachine":
        return renameMachine(model, message.machine)
      case "AskedToAddMachine":
        return $.run(AddMachine.make())
      case "UnlockedMachine":
        return $.run(UnlockMachine.make({ machine: message.machine }))
      case "LostFleet":
        // What failed meanwhile is read again once it is back. A machine without agents has no fleet
        // to be heard of, and nothing is missing.
        return $.set({
          ...withWorld(
            offers("GET fleet") ? { connected: false } : { connected: true, fleetLoaded: true },
          ),
          readAt: {},
        })
      case "ReadLibraryPins":
        return Equal.equals(message.pins, model.libraryPins)
          ? model
          : $.set({ ...model, libraryPins: message.pins })
      case "CountedApps":
        return message.waiting === model.appsWaiting
          ? model
          : $.set({ ...model, appsWaiting: message.waiting })
      case "ListedClaudeChats":
        // The same list again changes nothing, so nothing is drawn again.
        return JSON.stringify([message.chats, message.groups]) ===
          JSON.stringify([model.claudeChats, model.claudeGroups])
          ? model
          : $.set({ ...model, claudeChats: message.chats, claudeGroups: message.groups })
      case "SavedClaudeGroups":
        // Read what Claude has now, whether or not it took the change.
        return $.set(
          message.error === "" ? model : notice(model, message.error, { error: true }),
        ).run(ReadClaudeGroups.make())
      case "TickedReads": {
        const rev = world.askRev + 1
        const next = withWorld({ askRev: rev })
        const reads = $.set(
          model.appearanceStored === "lost" ? { ...next, appearanceStored: "unknown" } : next,
        )
          .run(LoadSeen.make({ marks: model.marks, pinRev: model.pinRev }))
          .run(LoadBots.make())
          .run(LoadParked.make())
        const asks = world.chat === "absent" ? reads : reads.run(LoadAsks.make({ rev }))
        const usage = world.usageAvailable === "absent" ? asks : asks.run(LoadUsage.make())
        // Asked even with none set up, so one set up on another device shows here too; the
        // server reads the calendar at most once a minute, and answers none at once.
        const all = usage.run(LoadMeeting.make())
        return model.appearanceStored === "lost" ? all.run(LoadAppearance.make()) : all
      }
      // An answer asked for before a mark landed may not hold it; the next one will.
      case "LoadedSeen": {
        // Pins read before this page's last pin change would undo it; the next read has it.
        const pins =
          message.pins !== undefined && message.pinRev === model.pinRev ? message.pins : model.pins
        return message.marks === model.marks
          ? $.set({ ...model, seen: message.seen, pins })
          : pins === model.pins
            ? model
            : $.set({ ...model, pins })
      }
      case "SavedPins":
        return message.rev === model.pinRev ? $.set({ ...model, pins: message.pins }) : model
      // The pin never landed: the next read puts back what throne holds.
      case "FailedPin":
        return message.rev === model.pinRev
          ? $.set(
              notice(
                { ...model, pinRev: model.pinRev + 1 },
                `Could not keep the pin: ${message.reason}`,
                {
                  error: true,
                },
              ),
            )
          : model
      case "MarkedSeen":
        return $.set({
          ...model,
          seen: message.seen,
          marking: without(model.marking, message.terminal, message.turn),
          marks: model.marks + 1,
        })
      // The mark never landed, so whatever it hid is back.
      case "FailedMarkSeen":
        return $.set({ ...model, marking: without(model.marking, message.terminal, message.turn) })
      case "LoadedBots":
        return $.set(holdCard(model, withWorld({ bots: message.bots, botsLoaded: true })))
      case "LoadedParked": {
        const next = withWorld({ parked: message.parked })
        const archived = archivedOnScreen(next)
        return archived ? $.set(next).run(replace(parkedRoute(archived.id))) : $.set(next)
      }
      case "LoadedProjects":
        return $.set(withWorld({ projects: message.projects, projectsLoaded: true }))
      case "LoadedModels":
        return $.set(withWorld({ models: message.models }))
      case "LoadedProviders":
        return $.set(withWorld({ providers: message.providers, providersLoaded: true }))
      case "LoadedMachines":
        return $.set(withWorld({ machines: message.machines }))
      case "LoadedChanges":
        return $.set(
          withWorld({ changes: { ...world.changes, [message.address]: message.changes } }),
        )
      case "LoadedMeeting":
        return $.set(withWorld({ meeting: message.meeting, calendar: "present" }))
      // A calendar that could not be read keeps the meeting last read; none set up has none.
      case "LostMeeting":
        return message.absent
          ? $.set({ ...withWorld({ calendar: "absent", meeting: null }), meetingOpen: false })
          : model
      case "OpenedMeeting":
        return $.set({ ...model, meetingOpen: true })
      case "ClosedMeeting":
        return $.set({ ...model, meetingOpen: false })
      case "LoadedUsage":
        return $.set(
          withWorld({
            usage: message.usage,
            usageAvailable: "present",
            host: message.host ?? null,
          }),
        )
      case "LostUsage":
        return message.absent
          ? $.set(withWorld({ usageAvailable: "absent", usage: [], host: null }))
          : model
      case "LoadedAsks": {
        if (message.rev !== world.askRev) return model
        const loaded = withWorld({
          chat: "present",
          asks: withOpenAsks(world.asks, message.asks, message.now),
          ...(message.closed === undefined
            ? {}
            : {
                closedAsks: message.closed
                  .filter((ask) => ask.state !== "open")
                  .toSorted((a, b) => closedMs(b) - closedMs(a)),
              }),
        })
        const read = openedAsk(holdCard(model, loaded))
        // A read after the first (a stream that opened again) may bring asks missed meanwhile.
        return world.chat === "present"
          ? arrive(read, freshAsks(world.asks, read.world.asks))
          : $.set(read)
      }
      // No chat, no asks, and nothing to say about it.
      case "LostAsks":
        return message.absent && world.chat === "unknown"
          ? $.set(openedAsk(withWorld({ chat: "absent", asks: [] })))
          : model
      // A stream that opened again may have missed an ask.
      case "OpenedChatStream": {
        const rev = world.askRev + 1
        return $.set(withWorld({ askRev: rev })).run(LoadAsks.make({ rev }))
      }
      case "ChangedAsk": {
        const next = holdCard(model, withWorld(asksWith(message.ask, message.now)))
        return arrive(next, freshAsks(world.asks, next.world.asks))
      }
      case "LoadedAppearance": {
        const themes = message.themes.filter(
          (theme) => !builtInThemes.some((one) => one.id === theme.id),
        )
        // What was pressed before this came holds, and is kept now that there is something to change.
        const made = model.customThemes.filter((one) => !themes.some(({ id }) => id === one.id))
        const appearance = changed(
          model.appearanceBefore,
          model.appearance,
          message.appearance,
        ) as AppModel["appearance"]
        const next: AppModel = {
          ...model,
          appearance,
          appearanceBefore: appearance,
          customThemes: model.appearanceStored === "present" ? themes : [...themes, ...made],
          themesDir: message.themesDir,
          themeProblems: message.themeProblems,
          appearanceStored: "present",
        }
        const drawn = refreshTheme(next)
        if (same(appearance, message.appearance) && next.customThemes.length === themes.length)
          return drawn
        const save = { appearance, from: message.appearance, themes: next.customThemes }
        return drawn.run(
          appearance.codexUsage === message.appearance.codexUsage
            ? SaveAppearance.make(save)
            : SaveAppearanceThenUsage.make(save),
        )
      }
      // With what another screen chose since this page read it. Not while there is a newer change
      // here: that one's answer has both.
      case "SavedAppearance":
        return Equal.equals(message.sent, model.appearance) &&
          !Equal.equals(message.appearance, model.appearance)
          ? refreshTheme({ ...model, appearance: message.appearance })
          : model
      case "LostAppearance": {
        const next: AppModel = { ...model, appearanceStored: message.absent ? "absent" : "lost" }
        const draw = retexture(next)
        return draw ? $.set(next).run(draw) : $.set(next)
      }

      // Keys on Now.
      case "MovedCardFocus": {
        const count = waiting(shownWorld(model)).length
        if (count === 0) return model
        const at = Math.max(
          0,
          Math.min(count - 1, Math.min(model.focusCard, count - 1) + message.by),
        )
        const ref = cardRefs[at]
        return ref
          ? $.set({ ...model, focusCard: at }).run(HtmlCommand.focus(ref, () => Component.noop))
          : model
      }
      case "PickedFocused":
      case "PressedYes":
      case "PressedNo": {
        const all = waiting(shownWorld(model))
        const one = all[Math.min(model.focusCard, all.length - 1)]
        if (!one) return model
        const yes = message._tag === "PressedYes"
        // A bot that is down: y restarts it.
        if (one.kind === "bot") {
          return message._tag === "PressedYes" ? bot(one.bot.name, "restart") : model
        }
        if (one.kind === "ask" && one.ask.group !== undefined) {
          // A dialog of several: a number picks for its first question still without an answer.
          if (message._tag !== "PickedFocused") return model
          const members = groupMembers(everyAsk(world), one.ask)
          const next =
            members.find(
              (ask) =>
                (model.picks[`ask:${ask.id}`]?.length ?? 0) === 0 &&
                draftOf(model, `ask:${ask.id}`).trim() === "",
            ) ?? members.at(-1)
          const option = next?.options[message.n - 1]
          if (!next || !option) return model
          return $.set({
            ...model,
            picks: { ...model.picks, [`ask:${next.id}`]: [option.id] },
            drafts: { ...model.drafts, [`ask:${next.id}`]: "" },
          })
        }
        if (one.kind === "ask") {
          const ask = one.ask
          const index =
            message._tag === "PickedFocused"
              ? message.n - 1
              : ask.options.length === 2
                ? yes
                  ? 0
                  : 1
                : -1
          const option = ask.options[index]
          if (!option) return model
          // A link option's key opens its link as well: a tap follows the card's own <a>.
          const answered = answerAsk(ask.id, option.id, null)
          return option.url ? answered.run(OpenOptionLink.make({ url: option.url })) : answered
        }
        const t = one.terminal
        const id = idOf(t)
        if (message._tag === "PickedFocused") {
          const questions = questionsOf(t)
          if (questions.length === 0) return model
          if (questions.length === 1 && !questions[0]!.multi) {
            return message.n <= questions[0]!.options.length ? answerChoice(id, message.n) : model
          }
          const q = currentQuestion(model, id, questions.length)
          const option = questions[q]?.options[message.n - 1]
          return option ? pickOption(id, q, option) : model
        }
        if (asksTrust(t)) return yes ? trust(id) : close(id, true)
        if (permissionOf(t)) return permit(id, yes)
        return model
      }
      case "PressedOpenFocused": {
        const one = waiting(shownWorld(model))[model.focusCard]
        if (!one) return model
        return $.run(go(waitingRoute(one)))
      }
      case "OpenedHelp":
        return $.set({
          ...model,
          help: true,
          helpQuery: "",
          inbox: false,
          palette: false,
          menu: null,
        })
      case "ChangedHelpQuery":
        return $.set({ ...model, helpQuery: message.value })
      // At the newest, whatever page is behind it: an agent's or a bot's own asks are in its pane.
      case "OpenedInbox":
        return $.set({
          ...model,
          inbox: true,
          focusCard: 0,
          help: false,
          palette: false,
          menu: null,
        })
      case "OpenedInboxAt": {
        const at = waiting(shownWorld(model)).findIndex(
          (one) => one.kind === "ask" && one.ask.id === message.ask,
        )
        return $.set({
          ...model,
          inbox: true,
          focusCard: Math.max(0, at),
          help: false,
          palette: false,
          menu: null,
        })
      }
      case "ClosedInbox":
        return $.set({ ...model, inbox: false })
      case "PressedNowKey":
        return $.set({ ...model, inbox: false }).run(go(nowRoute))
      case "MovedInbox":
      case "WentInbox": {
        const count = waiting(shownWorld(model)).length
        const from = Math.min(model.focusCard, Math.max(0, count - 1))
        // A step past either end wraps, as the looping carousel's drag does:
        // back from the first card is the last one.
        const to =
          message._tag === "WentInbox"
            ? message.to
            : count > 0
              ? (((from + message.by) % count) + count) % count
              : 0
        return $.set({ ...model, focusCard: Math.max(0, Math.min(count - 1, to)) })
      }
      case "ToggledAgentOrder": {
        if (several(model))
          return keepPage(model, {
            agentOrder: world.page?.agentOrder === "grouped" ? "priority" : "grouped",
          })
        const order = model.agentOrder === "priority" ? "grouped" : "priority"
        return $.set({ ...model, agentOrder: order }).run(SaveUiState.make({ agentOrder: order }))
      }
      case "OpenedTip": {
        const opened = $.set({ ...model, tip: message.id })
        // What uses the machine is read as its tip opens, over what the last read said.
        return message.id.startsWith("host:") ? opened.run(LoadUsage.make()) : opened
      }
      case "ClosedTip":
        return model.tip === message.id ? $.set({ ...model, tip: null }) : $.model
      case "ClosedHelp":
        return $.set({ ...model, help: false })
      case "ToggledExpand":
        return $.set({
          ...model,
          expanded: { ...model.expanded, [message.key]: !model.expanded[message.key] },
        })
      case "ToggledAskMinimized": {
        const minimized = model.minimizedAsks[message.ask] !== true
        return $.set({
          ...model,
          minimizedAsks: { ...model.minimizedAsks, [message.ask]: minimized },
          minimizedAsksSaving: { ...model.minimizedAsksSaving, [message.ask]: true },
        }).run(SaveAskMinimized.make({ ask: message.ask, minimized }))
      }
      case "SavedAskMinimized": {
        const { [message.ask]: _, ...rest } = model.minimizedAsksSaving
        return $.set({ ...model, minimizedAsksSaving: rest })
      }
      case "ToggledRailSection": {
        if (several(model)) {
          const key = keptFold(model, message.section)
          const had = world.page?.folded ?? {}
          return keepPage(model, { folded: { ...had, [key]: had[key] !== true } })
        }
        const folded = !model.folded[message.section]
        const next = $.set({
          ...model,
          folded: { ...model.folded, [message.section]: folded },
        }).run(SaveUiState.make({ folded: { [message.section]: folded } }))
        // Done sits at the rail's foot: opened below a long list it would stay
        // out of sight, so the rail scrolls up to show it.
        return message.section === "done" && !folded
          ? next.run(
              HtmlCommand.scrollIntoView(doneSection, () => Component.noop, {
                block: "nearest",
                behavior: "smooth",
              }),
            )
          : next
      }
      case "TickedUiState":
        return $.set(model).run(LoadUiState.make())
      // The session on screen: its claude.ai page, while its remote control is on.
      case "TickedSdkStream": {
        const terminal = agentOnScreen(model)
        if (!terminal || !streamsLive(terminal)) return model
        return $.set(model).run(
          LoadSdkStream.make({
            address: terminal.address,
            after: model.sdkLive[terminal.address]?.next ?? 0,
          }),
        )
      }
      case "LoadedSdkStream": {
        const kept = model.sdkLive[message.address] ?? emptyLive
        // A read from an offset that has moved on since is a repeat.
        if (kept.next !== message.from) return model
        // Another session (/clear, a resume): the last one's reply is not this one's.
        const moved =
          message.session != null && kept.session != null && message.session !== kept.session
        // The stream began again (a tap's buffer swept, or its throne restarted): its offset went back.
        // Only omp's own stream is started over: a Claude Code read that misses once keeps its reply.
        const reset =
          message.next < message.from &&
          (kept.message?.startsWith("omp:") === true || kept.prompt != null)
        const held = moved || reset ? emptyLive : kept
        const folded = foldSdkEvents(held, message.events)
        // A turn that ended with no message (Escape) keeps neither its reply nor what it asked.
        const cut =
          folded.message === null &&
          message.events.some(
            (one) =>
              typeof one === "object" && one !== null && "type" in one && one.type === "result",
          )
        // Another message started: the last turn's prompt is not this one's.
        const started =
          held.message !== null && folded.message !== null && folded.message !== held.message
        // The prompt stays for the turn it was asked in; another turn's, or an ended one's, does not.
        const prompt =
          cut || started ? (message.prompt ?? null) : (message.prompt ?? held.prompt ?? null)
        const next = {
          ...folded,
          next: message.next,
          busy: message.busy,
          error: message.error,
          // A new message is revealed from its start.
          shown: folded.message === held.message ? held.shown : 0,
          session: message.session ?? held.session ?? null,
          prompt,
          meta: message.meta ?? (moved ? null : (held.meta ?? null)),
          efforts: message.efforts ?? held.efforts ?? null,
        }
        return $.set({ ...model, sdkLive: { ...model.sdkLive, [message.address]: next } })
      }
      // The live reply's next words, a step at a time (domain/sdk.ts).
      case "TickedLiveReveal": {
        const live = model.sdkLive[message.address]
        const terminal = world.terminals.find((one) => one.address === message.address)
        if (!live || !terminal) return model
        const shown = revealStep(
          live,
          heldBlocks(live, model.world.transcripts[terminal.address]?.events ?? []),
          revealSteps,
        )
        return shown === live.shown
          ? model
          : $.set({
              ...model,
              sdkLive: { ...model.sdkLive, [message.address]: { ...live, shown } },
            })
      }
      case "TickedChanges": {
        const terminal = agentOnScreen(model)
        return terminal
          ? $.set(model).run(LoadChanges.make({ address: terminal.address }))
          : $.model
      }
      case "TickedRemote": {
        const terminal =
          botSessionOnScreen(model) ?? agentOnScreen(model) ?? botTerminalOnScreen(model)
        return terminal ? $.set(model).run(LoadRemote.make({ address: terminal.address })) : $.model
      }
      case "ClickedResumeExited": {
        const ended = world.terminals.find((one) => one.address === message.address && !one.live)
        return ended
          ? $.set(model).run(ResumeAgent.make({ address: ended.address, title: titleOf(ended) }))
          : model
      }
      case "ClickedShellHere": {
        const ended = world.terminals.find((one) => one.address === message.address)
        return ended?.cwd
          ? $.set(model).run(
              StartTerminal.make({
                cwd: ended.cwd,
                command: "",
                title: "",
                machine: machineOf(ended.address),
                parent: null,
              }),
            )
          : model
      }
      case "ChangedPicture":
        return $.set({
          ...model,
          pictureRev: {
            ...model.pictureRev,
            [message.bot]: (model.pictureRev[message.bot] ?? 0) + 1,
          },
        })
      case "TickedRemotes":
        return $.set(model).run(LoadRemotes.make())
      case "LoadedRemotes": {
        const changed = Object.entries(message.remote).some(
          ([address, url]) => model.remote[address] !== url,
        )
        return changed
          ? $.set({ ...model, remote: { ...model.remote, ...message.remote } })
          : $.model
      }
      case "LoadedRemote":
        return model.remote[message.address] === message.url
          ? $.model
          : $.set({ ...model, remote: { ...model.remote, [message.address]: message.url } })
      // Throne's is the one state; the first read seeds an empty one from what this browser kept.
      case "LoadedUiState": {
        const panes = model.uiStateRead
          ? catchUpPages(model, message.panes)
          : keptPanes(message.panes ?? {}, model.panes)
        const empty = Object.keys(message.folded).length === 0 && message.agentOrder === null
        const kept = remembered(agentOrderKey)
        // What was pressed before the first of these came, and is being kept: nothing is folded until then,
        // and the order is the first one.
        const pressed = !model.uiStateRead && {
          folded: model.folded,
          order: model.agentOrder === "priority" ? null : model.agentOrder,
        }
        if (
          pressed &&
          pressed.order === null &&
          empty &&
          (kept === "grouped" || kept === "priority")
        ) {
          return $.set({
            ...model,
            panes,
            uiStateRead: true,
            sectionOrder: message.sectionOrder ?? model.sectionOrder,
            agentOrder: kept,
          }).run(SaveUiState.make({ agentOrder: kept }))
        }
        // throne's views, but a switch made here and not yet kept stays as it was made.
        const saving = Object.fromEntries(
          Object.keys(model.agentViewSaving).flatMap((id) => {
            const view = model.agentView[id]
            return view === undefined ? [] : [[id, view] as const]
          }),
        )
        const minimizing = Object.fromEntries(
          Object.keys(model.minimizedAsksSaving).map((id) => [
            id,
            model.minimizedAsks[id] === true,
          ]),
        )
        const read: AppModel = {
          ...model,
          uiStateRead: true,
          sectionOrder: message.sectionOrder ?? model.sectionOrder,
          minimizedAsks: { ...message.minimizedAsks, ...minimizing },
          folded: pressed ? { ...message.folded, ...pressed.folded } : message.folded,
          agentOrder: (pressed && pressed.order) || (message.agentOrder ?? "priority"),
          // A fold made here and not yet kept stays as it was made.
          railOpen:
            model.railSaving > 0 || several(model) ? model.railOpen : message.railFolded !== true,
          agentView: { ...message.agentView, ...saving },
          newAgentView: message.newAgentView ?? "chat",
          panes,
        }
        // A bot opened with no tab before the kept state came: now it moves to its kept view.
        return model.route._tag === "Bot"
          ? $.set(read).run(
              replace(botRoute(model.route.params.name, botViewOf(read, model.route.params.name))),
            )
          : $.set(read)
      }
      case "CommittedAnswerText": {
        const key = `answer:${message.id}:${message.q}`
        const draft = resolveFiles(draftOf(model, key).trim(), draftFilesOf(model, key))
        if (draft.waiting) return $.set(stillSending(model))
        const text = draft.text
        const terminal = chatTerminal(world, message.id)
        const question = terminal ? questionsOf(terminal)[message.q] : undefined
        if (text === "" || !question) return model
        const held = model.picks[`${message.id}:${message.q}`] ?? []
        return $.set({
          ...model,
          drafts: { ...model.drafts, [key]: "" },
          draftFiles: { ...model.draftFiles, [key]: [] },
          picks: {
            ...model.picks,
            [`${message.id}:${message.q}`]: question.multi ? [...held, text] : [text],
          },
        })
      }
      case "ClearedPick":
        return $.set({ ...model, picks: { ...model.picks, [`${message.id}:${message.q}`]: [] } })
      case "PickedOption":
        return pickOption(message.id, message.q, message.option)

      // Agents.
      case "AnsweredQuestion":
        return answerChoice(message.id, message.choice)
      case "SentQuestionText": {
        const key = `answer:${message.id}:0`
        const draft = resolveFiles(draftOf(model, key).trim(), draftFilesOf(model, key))
        if (draft.waiting) return $.set(stillSending(model))
        const text = draft.text
        if (text === "") return model
        const cleared = {
          ...model,
          drafts: { ...model.drafts, [key]: "" },
          draftFiles: { ...model.draftFiles, [key]: [] },
        }
        const terminal = chatTerminal(world, message.id)
        if (!terminal || terminal.status?.state !== "blocked") return $.set(cleared)
        return $.set(
          notice(
            {
              ...cleared,
              answered: { ...cleared.answered, [terminal.address]: statusKey(terminal) },
            },
            `Answered ${titleOf(terminal)}.`,
          ),
        ).run(
          AnswerQuestionText.make({
            terminal: terminal.address,
            text,
            expect: terminal.status.msg ?? "",
          }),
        )
      }
      case "SubmittedAnswers": {
        const terminal = chatTerminal(world, message.id)
        if (!terminal) return model
        const questions = questionsOf(terminal)
        const answers = questions.map((_, q) => {
          const words = draftOf(model, `answer:${message.id}:${q}`).trim()
          const picked = model.picks[`${message.id}:${q}`] ?? []
          return [...picked, ...(words === "" ? [] : [words])]
        })
        if (answers.some((one) => one.length === 0)) return model
        const clear = <A>(record: Readonly<Record<string, A>>, prefix: string) =>
          Object.fromEntries(Object.entries(record).filter(([key]) => !key.startsWith(prefix)))
        const cleared: AppModel = {
          ...model,
          picks: clear(model.picks, `${message.id}:`),
          drafts: clear(model.drafts, `answer:${message.id}:`),
          draftFiles: clear(model.draftFiles, `answer:${message.id}:`),
        }
        return $.set(
          notice(
            {
              ...cleared,
              answered: { ...cleared.answered, [terminal.address]: statusKey(terminal) },
            },
            `Answered ${titleOf(terminal)}.`,
          ),
        ).run(
          AnswerQuestions.make({
            terminal: terminal.address,
            answers,
            expect: terminal.status?.msg ?? "",
          }),
        )
      }
      case "AllowedPermission":
        return permit(message.id, true)
      case "DeniedPermission":
        return permit(message.id, false)
      case "PressedDialogKey":
        return answer(
          message.id,
          (t, expect) => PressDialogKey.make({ terminal: t.address, key: message.key, expect }),
          (title) =>
            message.key === "enter" ? `Pressed Enter in ${title}.` : `Pressed Esc in ${title}.`,
        )
      case "TrustedFolder":
        return trust(message.id)
      // Not trusting the folder ends the agent: Claude Code exits on No.
      case "DeclinedTrust":
        return close(message.id, true)
      case "FailedAnswer": {
        const answered = Object.fromEntries(
          Object.entries(model.answered).filter(([address]) => address !== message.terminal),
        )
        const text =
          message.reason === "not available yet"
            ? "Answering this from here is not available yet. Open the agent and answer in its terminal."
            : `Not answered: ${message.reason}`
        return $.set(notice({ ...model, answered }, text, { error: true }))
      }
      case "ClickedPark":
        return park([message.id])
      case "ClickedClose":
        return close(message.id, false)
      case "ClickedParkAllDone":
        return park(finished(shownWorld(model), seenOf(model)).map(idOf))
      case "ClickedParkAllQuiet":
        return park(quiet(shownWorld(model), seenOf(model)).map(idOf))
      case "ElapsedHold": {
        const action = model.held[String(message.id)]
        // Undone, or sent already.
        if (!action) return model
        const command =
          action.kind === "close"
            ? CloseTerminal.make({ id: message.id, terminal: action.terminal, title: action.title })
            : ParkTerminal.make({ id: message.id, terminal: action.terminal, title: action.title })
        return $.set(model).run(command)
      }
      case "ClosedTerminal": {
        const held = Object.fromEntries(
          Object.entries(model.held).filter(
            ([, action]) => action.title !== message.title || action.kind !== "close",
          ),
        )
        const next = { ...model, held }
        // Its record, which its old link and its asks resume it by.
        return $.set(
          message.kept === null ? next : notice(next, `Worktree kept: ${message.kept}`),
        ).run(LoadParked.make())
      }
      case "ParkedTerminal": {
        const live = new Set(world.terminals.filter((one) => one.live).map((one) => one.address))
        // A park is done once its terminal is gone; until then it stays hidden.
        const held = Object.fromEntries(
          Object.entries(model.held).filter(
            ([, action]) => action.kind !== "park" || live.has(action.terminal),
          ),
        )
        return $.set({ ...model, held }).run(LoadParked.make())
      }
      case "FailedHeld": {
        const held = Object.fromEntries(
          Object.entries(model.held).filter(([id]) => id !== String(message.id)),
        )
        return $.set(notice({ ...model, held }, message.reason, { error: true }))
      }
      case "ClickedResume": {
        const parked = world.parked.find((one) => one.id === message.id)
        return parked
          ? $.set(model).run(ResumeParked.make({ id: parked.id, title: parked.title, message: "" }))
          : model
      }
      case "ClickedForget": {
        const parked = world.parked.find((one) => one.id === message.id)
        return parked
          ? $.set(withWorld({ parked: world.parked.filter((one) => one.id !== parked.id) })).run(
              ForgetParked.make({ id: parked.id, title: parked.title }),
            )
          : model
      }
      case "Resumed": {
        // The fleet may have listed it before the resume answered: it is opened
        // now, as no later change need say so again.
        const there = world.terminals.find((one) => one.live && one.address === message.address)
        const next = $.set(
          notice(
            { ...model, awaiting: there ? null : message.address },
            `Resumed ${message.title}.`,
          ),
        )
          .run(LoadParked.make())
          // Its pin moved with it.
          .run(LoadSeen.make({ marks: model.marks, pinRev: model.pinRev }))
        return there ? next.run(go(agentRoute(idOf(there)))) : next
      }
      case "ClickedNewAgent":
        return openCreator(model, "last", message.path)
      case "OpenedCreator":
        if (message.kind === "terminal" ? !offers("POST terminals") : !offers("POST agents"))
          return $.set(
            notice(
              model,
              message.kind === "terminal"
                ? `${world.front?.name ?? "This machine"} has no terminals. A machine of your own has them.`
                : `${world.front?.name ?? "This machine"} runs no agents yet. A machine of your own does.`,
            ),
          )
        return openCreator(model, message.kind, message.path)
      case "ChangedCreatorPicks":
        return $.set({
          ...model,
          lastKind: message.change.kind ?? model.lastKind,
        }).run(SaveAgentDefaults.make({ change: message.change }))
      case "ClosedCreator":
        return $.set({ ...model, creator: { ...model.creator, open: false, busy: false } })
      case "CreatedAgent": {
        const machine =
          message.machine === "" || message.machine === world.core ? null : message.machine
        // Saved as throne's defaults once the agent starts: the next dialog, anywhere, starts here.
        const git = message.kind === "git"
        const picks = {
          ...(message.kind === "terminal"
            ? {}
            : {
                kind: message.kind,
                profile: message.pickedProfile === "" ? null : message.pickedProfile,
                ...(message.keepArgs
                  ? { extraArgs: message.extraArgs === "" ? null : message.extraArgs }
                  : {}),
              }),
          ...(git
            ? {
                project: message.cwd,
                for_project: message.cwd,
                base: message.base === "" ? null : message.base,
                prefix: message.prefix === "" ? null : message.prefix,
              }
            : {}),
        }
        const creator = {
          ...model.creator,
          busy: true,
          problem: null,
          picks,
          stay: !message.openAfter,
        }
        if (message.kind === "terminal") {
          return $.set({ ...model, creator }).run(
            StartTerminal.make({
              cwd: message.cwd,
              command: message.command,
              title: message.title,
              machine,
              parent: null,
            }),
          )
        }
        return $.set({ ...model, creator }).run(
          StartAgent.make({
            cwd: message.cwd,
            prompt: message.prompt,
            worktree: message.worktree,
            title: message.title,
            machine,
            profile: message.profile === "" ? null : message.profile,
            branch: message.branch,
            base: message.base === "" ? null : message.base,
            updateBase: message.updateBase,
            scratch: message.kind === "scratch",
            repos: message.repos,
            harness: message.harness,
            model: message.model,
            effort: message.effort,
            preset: message.preset,
            planMode: message.planMode,
            archiveWhenFinished: message.archiveWhenFinished,
            autoTitle: message.autoTitle,
            named: message.named,
            scheme: activeTheme(model).scheme,
            screen: screenId,
            extraArgs: message.extraArgs,
            attachments: message.attachments,
          }),
        )
      }
      // Stays on the current view; the notice has Open once the fleet lists it.
      case "Started": {
        const picks = model.creator.picks
        // The dialog's "Go to" off: it stays open, a new prompt and a new name
        // suffix ready, and the notice offers to open this one.
        const stay = picks !== null && model.creator.stay
        // What was made opens at once, as a history entry; a notice over it
        // would only repeat what is on screen. One that does not open says so.
        const going = !stay && message.address !== null && (picks !== null || message.open)
        // A shell started under an agent: its tab, shown.
        const host =
          message.parent === undefined || message.address === null
            ? undefined
            : world.terminals.find((one) => one.address === message.parent)
        const placed =
          host !== undefined && message.address !== null
            ? showTab(model, pageOf(host), terminalTab(message.address))
            : null
        const known = placed?.next ?? model
        const settled = {
          ...known,
          creator: stay
            ? {
                ...model.creator,
                busy: false,
                picks: null,
                stay: false,
                made: model.creator.made + 1,
                opened: model.creator.opened + 1,
              }
            : { ...model.creator, open: false, busy: false, picks: null, stay: false },
          lastKind: picks?.kind ?? model.lastKind,
          awaiting: going ? message.address : model.awaiting,
        }
        const next = going
          ? settled
          : notice(settled, `Started ${message.title}`, { open: message.address })
        const shown =
          placed && host ? $.set(next).run(savePane(pageOf(host), placed.kept)) : $.set(next)
        const kept = picks?.kind ? shown.run(SaveAgentDefaults.make({ change: picks })) : shown
        // The dialog's prompt went with this agent: its draft is done.
        const saved = picks?.kind !== undefined ? kept.run(SaveDraft.make({ draft: "" })) : kept
        return going ? saved.run(go(agentRoute(message.address!.replaceAll("/", "~")))) : saved
      }
      case "FailedStart":
        return $.set({
          ...model,
          creator: {
            ...model.creator,
            busy: false,
            picks: null,
            problem:
              message.reason === "not available yet"
                ? "The server cannot start this yet."
                : message.reason,
          },
        })

      // An agent as a chat.
      case "ToggledAgentView": {
        const kept = keepView(message.id, message.view)
        // Picked in a peek, the keys go on in it.
        return model.peek?.stage === "kept"
          ? kept.run(FocusLanding.make({ key: peekLanding(model.peek.target), pane: null }))
          : kept
      }
      case "PressedAgentView": {
        const place = placeOf(model.route)
        // On a bot's page it switches between the bot's Chat and its Terminal.
        if (place.kind === "bot") {
          return $.set(model).run(
            go(botRoute(place.name, place.tab === "terminal" ? "chat" : "terminal")),
          )
        }
        const terminal = agentOnScreen(model)
        if (!terminal || !hasClaudeSession(terminal)) return model
        return keepView(idOf(terminal), viewOf(model, terminal) === "chat" ? "terminal" : "chat")
      }
      // A page's pane shown or put away, its Files opened or switched; each change kept by throne.
      case "ToggledPane":
        return togglePane(message.page)
      case "PressedTogglePane": {
        const page = panePage(model)
        return page === undefined ? model : togglePane(page)
      }
      case "OpenedPaneView":
        return openTab(message.page, "files", {
          filesView: message.view === "changes" ? "changes" : "tree",
        })
      case "PickedFilesView": {
        const change = { filesView: message.view }
        return $.set(withPane(model, message.page, change)).run(savePane(message.page, change))
      }
      // A changed file's diff's "Open in Files": the file itself, in Files beside it.
      case "OpenedChangeInFiles": {
        const page = panePage(model)
        if (page === undefined) return model
        return openTab(page, "files", {
          file: fileFor(model, page, message.path, null),
          filesView: "tree",
        })
      }
      // A file the person opened in a page's Files, or its tree again: that page's to keep.
      case "ShowedPaneFile": {
        const had = model.panes[message.page]?.file ?? null
        if ((had?.path ?? null) === message.path) return model
        // The sequence number stays: the Files that told of it have it open already.
        const change = {
          file:
            message.path === null ? null : { seq: had?.seq ?? 1, path: message.path, line: null },
        }
        return $.set(withPane(model, message.page, change)).run(savePane(message.page, change))
      }
      case "RequestedPageState":
        return $.set(model).run(AccessPageState.make(message))
      case "ReceivedPageChange":
        return $.set(model).run(DeliverPageChange.make(message))
      case "EmittedPageEvent":
        return $.set(model).run(PostPageEvent.make(message))
      case "ReceivedPageMessage":
        return $.set(model).run(DeliverPageMessage.make(message))
      // An agent's or a bot's open_file: its own pane shows Files with the file,
      // whatever page is on screen; no other page's pane moves. Away from its
      // page a notice offers to go there (the page is never taken away). When
      // throne cannot tell which agent asked, only a notice says so.
      case "AskedOpenFile": {
        const place = placeOf(model.route)
        const here =
          place.kind === "agent"
            ? agentById(world, place.id)
            : place.kind === "bot"
              ? terminalOfBot(world.terminals, place.name)
              : undefined
        const from =
          message.terminal === null
            ? undefined
            : world.terminals.find((one) => one.address === message.terminal)
        // Its agent: the terminal itself, or the agent a split's pane belongs to.
        const parent = from === undefined || workingFor(from) ? undefined : parentOf(from)
        // One whose caller is unknown is nobody's: it never takes over the page on
        // screen, which may be another agent's.
        const owner =
          message.terminal === null
            ? undefined
            : parent === undefined
              ? from
              : (world.terminals.find((one) => one.address === parent) ?? from)
        const name = message.page?.title ?? message.path.slice(message.path.lastIndexOf("/") + 1)
        if (owner === undefined) {
          return $.set(notice(model, `An agent opened ${name}`, { open: null }))
        }
        // A bot's page is its name's (`bot:<name>`), and it is reached by its route.
        const bot = botOf(owner)
        const page = pageOf(owner)
        // A page (open_page) is a tab of its own; a file shows in the Files, on the tree.
        const asked = message.page
        const openedAt = asked?.openedAt ?? model.now
        if (
          asked?.openedAt !== undefined &&
          openedAt <= (model.panes[page]?.pages?.[asked.id]?.openedAt ?? -1)
        )
          return model
        const { next: opened, kept } =
          asked === undefined
            ? showTab(model, page, "files", {
                file: fileFor(model, page, message.path, message.line),
                filesView: "tree",
              })
            : showTab(model, page, pageTab(asked.id), {
                pages: {
                  ...model.panes[page]?.pages,
                  [asked.id]:
                    asked.url !== undefined
                      ? { url: asked.url, title: asked.title, openedAt }
                      : {
                          path: message.path,
                          ...(message.host === null ? {} : { host: message.host }),
                          title: asked.title,
                          openedAt,
                        },
                },
              })
        const shown = $.set(
          here !== undefined && here.address === owner.address
            ? opened
            : notice(opened, `${bot ?? titleOf(from ?? owner)} opened ${name}`, {
                open: owner.address,
              }),
        )
        // open_page already saved the tab. Writing this client's tab list back
        // could erase another open that has not arrived here yet.
        return asked === undefined
          ? shown.run(savePane(page, kept))
          : shown.run(NoteLibrary.make().pipe(Command.asNoop))
      }
      case "ChangedChatVoice": {
        const { id, on, busy, status, words } = message
        // Another Chat opened over this one, which goes on.
        if (message.fresh === true && model.chatVoice !== null && model.chatVoice.id !== id)
          return model
        const was = model.chatVoice?.id === id && message.fresh !== true ? model.chatVoice : null
        const sending = was?.sending === true
        const next = $.set({
          ...model,
          chatVoice:
            busy || status !== ""
              ? { id, on, busy, status, words, sending: sending && busy }
              : null,
        })
        return sending && !busy && message.failed !== true ? next.run(SendSaid.make({ id })) : next
      }
      case "HeardChatVoice": {
        const { id, text } = message
        const key = `chat:${id}`
        const was = model.chatVoice?.id === id ? model.chatVoice : null
        const next = $.set({
          ...model,
          drafts: { ...model.drafts, [key]: joined(draftOf(model, key), text) },
          chatVoice: was
            ? { ...was, words: "", sending: false, busy: was.busy && !was.sending }
            : model.chatVoice,
        })
        return was?.sending === true || message.send === true
          ? next.run(SendSaid.make({ id }))
          : next
      }
      case "LostChatVoice":
        return $.set(
          notice(
            {
              ...model,
              chatVoice: model.chatVoice?.id === message.id ? null : model.chatVoice,
            },
            "Not sent. What you said is still at Claude Code's prompt: look in its Terminal.",
          ),
        )
      case "ExchangedDraft": {
        const { id, terminal, action, original, text, cursor, status } = message
        const key = `chat:${id}`
        const current = toSent(draftOf(model, key), mentionsOf(model, key))
        const { [id]: _, ...draftTransfers } = model.draftTransfers
        const done = { ...model, draftTransfers }
        const conflict = () =>
          notice(
            {
              ...done,
              draftTransfers: { ...draftTransfers, [id]: "conflict" as const },
            },
            "Both views have drafts. Clear the terminal prompt and switch back to Chat to send.",
            { error: true },
          )
        // The dialog can also open between the switch and the server's readiness check.
        if (
          action !== "clear" &&
          status === "unavailable" &&
          agentById(world, id)?.status?.state === "blocked"
        )
          return action === "write" ? saveView(done, id, "terminal") : $.set(done)
        if (action === "write") {
          const copied = status === "ok" && text === original
          const next =
            copied && current === original
              ? { ...done, drafts: { ...model.drafts, [key]: "" } }
              : status === "unavailable"
                ? notice(done, "Draft kept in Chat. This terminal couldn't take it.", {
                    error: true,
                  })
                : conflict()
          return saveView(next, id, "terminal")
        }
        if (action === "clear") return $.set(status === "ok" && !text ? done : conflict())
        if (status === "unavailable")
          return $.set(
            notice(
              done,
              "Chat couldn't read the terminal prompt. Check Terminal for unsent text.",
              {
                error: true,
              },
            ),
          )
        // A phone's field is under its terminal too, so what is in both was written one after the other.
        const both = model.narrow && text !== "" && current !== "" && text !== current
        if (status !== "ok" || (text && current && text !== current && !both))
          return $.set(conflict())
        if (!text) return $.set(done)
        // Copy first. Only release the terminal's copy if it still matches exactly.
        const again = draftAgain(model, agentById(world, id), key, text)
        return $.set({
          ...model,
          drafts: {
            ...model.drafts,
            [key]: both ? joined(draftOf(model, key), again.draft) : again.draft,
          },
          draftMentions: { ...model.draftMentions, [key]: again.mentions },
        }).run(ExchangeDraft.make({ id, terminal, action: "clear", original: text, cursor }))
      }
      case "SavedAgentView": {
        const { [message.id]: _, ...rest } = model.agentViewSaving
        return $.set({ ...model, agentViewSaving: rest })
      }
      case "OpenedChatImage":
        return $.set({ ...model, chatImage: message.src })
      case "ClosedChatImage":
        return $.set({ ...model, chatImage: null })
      case "OpenedFeedback":
        return $.set({ ...model, feedback: true })
      case "ClosedFeedback":
        return $.set({ ...model, feedback: false })
      case "ToggledChatItem":
        return $.set({
          ...model,
          chatOpen: { ...model.chatOpen, [message.key]: !model.chatOpen[message.key] },
        })
      case "ChangedChatFile": {
        const held = model.chatFiles[message.id] ?? []
        const at = held.findIndex((one) => one.key === message.file.key)
        // A file removed while it was still going stays removed as its upload goes on and ends.
        if (at === -1 && (message.file.state !== "sending" || message.file.sent > 0)) return model
        const files =
          at === -1
            ? [...held, message.file]
            : held.map((one, i) => (i === at ? message.file : one))
        return $.set({ ...model, chatFiles: { ...model.chatFiles, [message.id]: files } })
      }
      case "LoadedSessionCommands":
        return $.set({
          ...model,
          sessionCommands: { ...model.sessionCommands, [message.address]: message.commands },
        })
      case "RemovedChatFile": {
        const files = (model.chatFiles[message.id] ?? []).filter((one) => one.key !== message.key)
        return $.set({ ...model, chatFiles: { ...model.chatFiles, [message.id]: files } })
      }
      // Typed into the session's terminal: a bracketed paste, then Enter. The chat shows it once the transcript does.
      // Attached files go with it as their paths on the agent's machine, space-separated
      // after the words as today's throne sends them: Claude Code reads each, and loads an image.
      case "SentChat": {
        if (model.draftTransfers[message.id] || model.chatSending[message.id]) return model
        // Said into this Chat until now: it goes whole, once it is all there.
        const voice = model.chatVoice
        const spoken = chatTerminal(world, message.id)
        if (
          voice?.id === message.id &&
          voice.busy &&
          message.typed !== true &&
          spoken !== undefined &&
          voiceOf(spoken) !== null
        )
          return voice.sending
            ? model
            : $.set({ ...model, chatVoice: { ...voice, sending: true } }).run(
                AwaitSaid.make({ id: message.id, address: spoken.address }),
              )
        const key = `chat:${message.id}`
        const files = model.chatFiles[message.id] ?? []
        if (files.some((one) => one.state === "sending")) return model
        const typed = draftOf(model, key)
        const words = toSent(typed, mentionsOf(model, key)).trim()
        const paths = files.flatMap((one) => (one.state === "landed" && one.path ? [one.path] : []))
        // A file with no words gets some: Claude Code takes a paste that is one
        // image's path alone as an [Image #1] and drops the Enter that follows,
        // so the photo sat in the prompt unsent.
        const text = [words === "" && paths.length > 0 ? "Attached:" : words, ...paths]
          .filter((part) => part !== "")
          .join(" ")
        const sent = {
          ...model,
          drafts: { ...model.drafts, [key]: "" },
          // The next message's names are its own: one typed there is not this one's.
          draftMentions: { ...model.draftMentions, [key]: {} },
          chatFiles: { ...model.chatFiles, [message.id]: [] },
          mention: null,
        }
        if (message.id.startsWith("parked:")) {
          const parked = world.parked.find((one) => parkedAddress(one.id) === message.id)
          if (!parked || text === "") return model
          return $.set(sent).run(
            ResumeParked.make({ id: parked.id, title: parked.title, message: text }),
          )
        }
        const terminal = chatTerminal(world, message.id)
        if (!terminal || text === "") return model
        const owner = model.wordsOf[message.id]
        const lets = letsByChat(model, terminal)
        return $.set({
          ...sent,
          chromeOff: chromeSent(model, terminal),
          chatSending: {
            ...model.chatSending,
            [message.id]: { text, files, mentions: mentionsOf(model, key) },
          },
        }).run(
          // A slash command is the session's own to run, even mid-turn: queued, the
          // mod would hand its words to the model instead.
          message.typed === true || isSessionCommand(model, terminal, text)
            ? SendToTerminal.make({
                terminal: terminal.address,
                text,
                chat: message.id,
                ...(owner === undefined ? {} : { owner }),
                ...ofLets(lets),
                restore: typed,
                // A slash command goes alone, or it is none.
                ...(voiceOf(terminal) !== null && !isSessionCommand(model, terminal, text)
                  ? { withPrompt: true }
                  : {}),
              })
            : chatCommand(world, terminal, text, message.id, typed, owner, lets),
        )
      }
      case "LoadedOmpCatalog":
        // The stream hands the same catalog on every mount: only news redraws.
        return model.ompCatalogs?.[message.machine] === message.catalog
          ? model
          : $.set({
              ...model,
              ompCatalogs: { ...model.ompCatalogs, [message.machine]: message.catalog },
            })
      case "PickedSessionSetting": {
        const terminal = chatTerminal(world, message.id)
        if (!terminal) return model
        const omp = isOmpAgent(terminal)
        const text = sessionSettingCommand(omp, message.setting, message.value)
        if (text === undefined) return model
        // A slash command switches the session, not a message to the model: it
        // goes straight to its prompt, never through the chat queue and the mod.
        return $.run(
          omp
            ? SendToTerminal.make({ terminal: terminal.address, text, chat: null, restore: "" })
            : chatCommand(world, terminal, text, null, ""),
        )
      }
      case "ClickedUnqueue": {
        const terminal = chatTerminal(world, message.id)
        if (!terminal) return model
        const owner = model.wordsOf[message.id]
        return $.run(
          UnqueueFromTerminal.make({
            id: message.id,
            ...(owner === undefined ? {} : { owner }),
            terminal: terminal.address,
            queued: message.queued,
            edit: message.edit,
          }),
        )
      }
      case "TurnedOwnChrome": {
        const { key, on, keep } = message
        const was = keep ? chromeSpent(model.chromeOff, key) : model.chromeOff
        const turned = $.set({ ...model, chromeOff: { ...was, [key]: !on } })
        return keep ? turned.run(RememberOwnChrome.make({ key, on })) : turned
      }
      case "UnqueuedChat": {
        // Back in the box, before whatever is being written there now.
        const { model: held, id } = backTo(model, message.id, message.owner)
        const key = `chat:${id}`
        const draft = draftOf(held, key)
        const again = draftAgain(held, chatTerminal(world, id), key, message.text)
        const value = draft.trim() === "" ? again.draft : `${again.draft}\n\n${draft}`
        return $.set(
          wordsFollow({
            ...held,
            drafts: { ...held.drafts, [key]: value },
            draftMentions: { ...held.draftMentions, [key]: again.mentions },
          }),
        )
      }
      case "AcceptedChat": {
        const { id } = backTo(model, message.id, message.owner)
        const { [id]: _, ...chatSending } = model.chatSending
        return $.set({ ...model, chatSending })
      }
      case "NotSentChat": {
        const { model: held, id } = backTo(model, message.id, message.owner)
        const { [id]: pending, ...chatSending } = held.chatSending
        // Refused (a dialog open, the agent gone): the words go back in the box,
        // before anything typed since, so they can be sent once it is clear.
        const key = `chat:${id}`
        const draft = draftOf(held, key)
        const value =
          message.text.trim() === ""
            ? draft
            : draft.trim() === ""
              ? message.text
              : `${message.text}\n\n${draft}`
        return $.set(
          notice(
            wordsFollow({
              ...held,
              chatSending,
              drafts: { ...held.drafts, [key]: value },
              draftMentions: {
                ...held.draftMentions,
                [key]: { ...pending?.mentions, ...mentionsOf(held, key) },
              },
              chatFiles: {
                ...held.chatFiles,
                [id]: [...(pending?.files ?? []), ...(held.chatFiles[id] ?? [])],
              },
            }),
            message.reason,
            { error: true },
          ),
        )
      }
      case "InterruptedAgent": {
        const terminal = chatTerminal(world, message.id)
        // Whether it works is herdr-core's word; an SDK agent's runner reports it there too.
        if (!terminal || terminal.status?.state !== "working") return model
        return $.run(InterruptTerminal.make({ terminal: terminal.address }))
      }
      case "TickedTranscript": {
        const here = placeOf(model.route)
        if (here.kind === "parked") {
          const address = parkedAddress(here.id)
          const transcript = world.transcripts[address]
          if (transcript?.state === "absent") return model
          return $.set(model).run(LoadTranscript.make({ address, after: transcript?.cursor ?? "" }))
        }
        // The agent beside the theme editor, whose chat shows there.
        const beside = agentOnScreen(model) === undefined ? themeAgentOf(model) : undefined
        if (beside) {
          const transcript = world.transcripts[beside.address]
          if (transcript?.state === "absent") return model
          return $.set(model).run(
            LoadTranscript.make({ address: beside.address, after: transcript?.cursor ?? "" }),
          )
        }
        const session = botSessionOnScreen(model)
        const terminal = session ?? agentOnScreen(model)
        if (
          !terminal ||
          (session === undefined &&
            (!hasClaudeSession(terminal) || viewOf(model, terminal) !== "chat"))
        )
          return model
        const transcript = world.transcripts[terminal.address]
        if (transcript?.state === "absent") return model
        return $.set(model).run(
          LoadTranscript.make({ address: terminal.address, after: transcript?.cursor ?? "" }),
        )
      }
      case "LoadedTranscript": {
        const held = world.transcripts[message.address]
        // A page read from a cursor that has moved on since is a repeat.
        if (held !== undefined && held.cursor !== message.from) return model
        if (held !== undefined && message.records.length === 0 && held.cursor === message.cursor)
          return model
        // A cursor is `<session>:<line>`. Another session (a new conversation in
        // the terminal, or the first read of the right one) starts the chat over.
        const sessionOf = (cursor: string) =>
          cursor.includes(":") ? cursor.slice(0, cursor.indexOf(":")) : null
        const was = held === undefined ? null : sessionOf(held.cursor)
        const now = sessionOf(message.cursor)
        const same = held !== undefined && (was === null || now === null || was === now)
        const cwd = world.terminals.find((one) => one.address === message.address)?.cwd ?? null
        // The same session keeps what was read above (base, a page on its way),
        // so a reply arriving redraws nothing the reader is looking at.
        const { records, events, base } = withNewer(
          same ? held : undefined,
          message.records,
          cwd,
          (ref) => transcriptImageSrc(message.address, ref),
        )
        // A first read (or a new session) is the newest page: it says where earlier ones are.
        const older = same ? (held.older ?? null) : (message.older ?? null)
        return $.set(
          withWorld({
            transcripts: {
              ...world.transcripts,
              [message.address]: {
                ...(same && held.loadingOlder !== undefined
                  ? { loadingOlder: held.loadingOlder }
                  : {}),
                ...(same && held.chained !== undefined ? { chained: held.chained } : {}),
                state: "present",
                records,
                events,
                cursor: message.cursor,
                older,
                ...(base !== 0 ? { base } : {}),
              },
            },
          }),
        )
      }
      case "ScrolledChat": {
        const { [message.address]: _, ...rest } = model.chatAway
        if (!message.away)
          return message.address in model.chatAway ? $.set({ ...model, chatAway: rest }) : model
        if (message.address in model.chatAway) return model
        const events = world.transcripts[message.address]?.events.length ?? 0
        return $.set({ ...model, chatAway: { ...model.chatAway, [message.address]: events } })
      }
      case "SawLastPrompt": {
        const out = model.promptOutOfView[message.address] === true
        if (out === !message.seen) return model
        const { [message.address]: _, ...rest } = model.promptOutOfView
        return $.set({
          ...model,
          promptOutOfView: message.seen
            ? rest
            : { ...model.promptOutOfView, [message.address]: true },
        })
      }
      case "ClickedPinnedPrompt":
        return $.set(model).run(ScrollChatToPrompt.make({ address: message.address }))
      case "ClickedLatest": {
        const { [message.address]: _, ...rest } = model.chatAway
        return $.set({ ...model, chatAway: rest }).run(
          ScrollChatToLatest.make({ address: message.address }),
        )
      }
      case "ReachedChatTop": {
        const held = world.transcripts[message.address]
        if (!held?.older || held.loadingOlder) return model
        return $.set(
          withWorld({
            transcripts: {
              ...world.transcripts,
              [message.address]: { ...held, loadingOlder: true, chained: 0 },
            },
          }),
        ).run(LoadOlderTranscript.make({ address: message.address, before: held.older }))
      }
      case "LoadedOlderTranscript": {
        const held = world.transcripts[message.address]
        // Only the page for where the chat begins now: another read (a new session) moved on.
        if (!held || held.older !== message.before) return model
        const records = [...message.records, ...held.records]
        const cwd = world.terminals.find((one) => one.address === message.address)?.cwd ?? null
        const events = chatOfRecords(records, cwd, (ref) =>
          transcriptImageSrc(message.address, ref),
        )
        // A page that only lengthened the oldest turn's folded work shows nothing new:
        // read on until that turn's start is here (or the file's), at most a dozen pages.
        const chained = (held.chained ?? 0) + 1
        const before = message.older
        const more =
          !message.failed &&
          before !== null &&
          turnsOf(events, true)[0]?.prompt === undefined &&
          chained < 12
        const next = $.set(
          withWorld({
            transcripts: {
              ...world.transcripts,
              [message.address]: {
                ...held,
                records,
                events,
                older: before,
                loadingOlder: more,
                chained,
                base: (held.base ?? 0) + (events.length - held.events.length),
              },
            },
          }),
        )
        return more && before !== null
          ? next.run(LoadOlderTranscript.make({ address: message.address, before }))
          : next
      }
      // The read failed or found no session (none yet, or none at all): said so, never
      // "Nothing said yet", and read again on the next tick.
      case "LostTranscript":
        if (!message.absent && world.transcripts[message.address] === undefined) {
          return $.set(
            withWorld({
              transcripts: {
                ...world.transcripts,
                [message.address]: { state: "unknown", records: [], events: [], cursor: "" },
              },
            }),
          )
        }
        return message.absent
          ? $.set(
              withWorld({
                transcripts: {
                  ...world.transcripts,
                  [message.address]: { state: "absent", records: [], events: [], cursor: "" },
                },
              }),
            )
          : model

      // A page's pane: its tabs, the way they sit, the divider.
      case "ClickedNewTerminal":
        return newTerminal(message.page)
      case "PressedNewTerminal": {
        // A phone has no terminal to start one beside.
        const page = model.narrow ? undefined : panePage(model)
        return page === undefined ? model : newTerminal(page)
      }
      case "ClosedChild":
        return closeChild(message.address)
      case "OpenedLibraryPage": {
        const { stored, open } = message
        const owner = libraryPageRoute(model, stored.page)
        if (owner === null) return model
        const tab = pageTab(stored.id)
        if (open) {
          const { next, kept } = showTab(model, stored.page, tab)
          return $.set(next).run(savePane(stored.page, kept)).run(go(owner))
        }
        // Its tab had closed: throne puts it back in the pane as it kept it, and
        // this page shows it now, as open_page's tab, at the time throne keeps.
        const { next } = showTab(model, stored.page, tab, {
          pages: {
            ...model.panes[stored.page]?.pages,
            [stored.id]:
              stored.url !== undefined
                ? { url: stored.url, title: stored.title, openedAt: stored.openedAt }
                : {
                    path: stored.path ?? "",
                    ...(stored.host === undefined ? {} : { host: stored.host }),
                    title: stored.title,
                    openedAt: stored.openedAt,
                  },
          },
        })
        return $.set(next).run(
          ReopenLibraryPage.make({ page: stored.page, id: stored.id, to: href(owner) }),
        )
      }
      case "PickedPaneTab": {
        if (message.tab === null) return $.set(withPane(model, message.page, { phone: "agent" }))
        // From the chat it may be picked while the side area is put away: then it comes back.
        const put = !model.narrow && !paneShown(model, message.page)
        const change = { selected: message.tab, ...(put ? { hidden: false } : {}) }
        const picked = $.set(
          withPane(model, message.page, {
            ...change,
            back: undefined,
            ...(model.narrow ? { phone: "side" as const } : {}),
          }),
        ).run(savePane(message.page, change))
        // A terminal's tab takes the keys, as its rail row does (OpenedChild): the
        // click leaves them on the tab's button, or in Safari wherever they were.
        const address = addressOf(message.tab)
        return address === null || model.narrow
          ? picked
          : picked.run(FocusLanding.make({ key: message.page, pane: address }))
      }
      // A phone's switch: the agent's side comes to the front, as its Chat or its Terminal.
      case "PickedPaneView": {
        const shown = withPane(model, message.page, { phone: "agent" })
        const place = placeOf(model.route)
        if (place.kind === "bot") {
          const taken =
            message.view === "chat" && place.tab === "terminal"
              ? withPrompt(shown, terminalOfBot(world.terminals, place.name))
              : undefined
          const picked = $.set(taken?.model ?? shown).run(go(botRoute(place.name, message.view)))
          return taken ? picked.run(taken.read) : picked
        }
        const terminal = agentById(world, message.page)
        if (terminal === undefined || viewOf(model, terminal) === message.view) return $.set(shown)
        const taken = message.view === "chat" ? withPrompt(shown, terminal) : undefined
        const picked = saveView(taken?.model ?? shown, message.page, message.view)
        return taken ? picked.run(taken.read) : picked
      }
      case "ClosedPaneTab": {
        const address = addressOf(message.tab)
        if (address !== null) return closeChild(address)
        const { next, kept } = closeTab(model, message.page, message.tab)
        return $.set(next).run(savePane(message.page, kept))
      }
      case "TurnedPane":
        return turn(message.page, message.orientation)
      case "PressedTurnPane": {
        const page = model.narrow ? undefined : panePage(model)
        if (page === undefined) return model
        return turn(page, horizontalOf(model.panes[page], model.atLeast1024) ? "below" : "beside")
      }
      case "ToggledPaneExpand": {
        const current = model.panes[message.page]?.expanded
        return $.set(
          withPane(model, message.page, {
            expanded: current === "side" ? undefined : "side",
          }),
        )
      }
      // A tab dragged along the bar: where it would land, then moved there.
      case "DraggedPaneTab": {
        const at = model.tabDrop
        if (at?.page === message.page && at.onto === message.onto && at.after === message.after)
          return model
        return $.set({
          ...model,
          tabDrop: { page: message.page, onto: message.onto, after: message.after },
        })
      }
      case "LeftPaneTab":
        return model.tabDrop?.page === message.page && model.tabDrop.onto === message.onto
          ? $.set({ ...model, tabDrop: null })
          : model
      case "EndedPaneTabDrag":
        return model.tabDrop === null ? model : $.set({ ...model, tabDrop: null })
      case "DroppedPaneTab": {
        const tabs = paneTabs(model, message.page)
        const moved = movedTab(tabs, message.tab, message.onto, message.after)
        const settled = { ...model, tabDrop: null }
        if (moved === tabs) return $.set(settled)
        return $.set(withPane(settled, message.page, { tabs: moved })).run(
          savePane(message.page, { tabs: moved }),
        )
      }
      case "RestoredPane":
        return $.set(withPane(model, message.page, { expanded: undefined }))
      case "FocusedPane":
        return model.focusedPane === message.address
          ? model
          : $.set({ ...model, focusedPane: message.address })
      case "PressedExpand": {
        const page = model.narrow ? undefined : panePage(model)
        if (page === undefined) return model
        if (model.panes[page]?.expanded !== undefined)
          return $.set(withPane(model, page, { expanded: undefined }))
        // The side area fills the pane when the keys are in one of its terminals;
        // from the agent, the side area is put away (or shown again).
        const host = hostOf(world, page)
        const focused = model.focusedPane
        const inSide =
          host !== undefined &&
          focused !== null &&
          childrenOf(world, host.address).some((kid) => kid.address === focused)
        return inSide && paneShown(model, page)
          ? $.set(withPane(model, page, { expanded: "side" }))
          : togglePane(page)
      }
      case "StartedDrag":
        return $.run(
          HtmlCommand.measure(splitBox(message.id), (rect) =>
            rect._tag === "Some"
              ? AppMessage.MeasuredSplit({
                  id: message.id,
                  horizontal: message.horizontal,
                  left: rect.value.left,
                  top: rect.value.top,
                  width: rect.value.width,
                  height: rect.value.height,
                })
              : AppMessage.EndedDrag(),
          ),
        )
      case "MeasuredSplit":
        return $.set({
          ...model,
          drag: {
            id: message.id,
            horizontal: message.horizontal,
            left: message.left,
            top: message.top,
            width: message.width,
            height: message.height,
          },
        })
      case "DraggedSplit": {
        const drag = model.drag
        if (!drag) return model
        const share = drag.horizontal
          ? (message.x - drag.left) / drag.width
          : (message.y - drag.top) / drag.height
        return $.set(withPane(model, drag.id, { size: clampShare(share) }))
      }
      case "EndedDrag": {
        const drag = model.drag
        if (drag === null) return model
        const size = model.panes[drag.id]?.size
        const ended = $.set({ ...model, drag: null })
        return size === undefined ? ended : ended.run(savePane(drag.id, { size }))
      }
      case "NudgedSplit": {
        const size = clampShare((model.panes[message.id]?.size ?? paneShare.initial) + message.by)
        return $.set(withPane(model, message.id, { size })).run(savePane(message.id, { size }))
      }
      case "ResetPaneSize":
        return $.set(withPane(model, message.page, { size: undefined })).run(
          savePane(message.page, { size: undefined }),
        )
      case "OpenedChild": {
        // The row's link goes to the parent's page; this shows the child there, and the keys in it.
        const host = hostOf(world, message.id)
        if (
          !host ||
          !childrenOf(world, host.address).some((kid) => kid.address === message.address)
        )
          return model
        return openChild({ ...model, peek: leavePeek(model.peek) }, host, message.address)
      }
      case "UpdatedDraft": {
        const next = { ...model, drafts: { ...model.drafts, [message.key]: message.value } }
        return message.caret === undefined
          ? $.set(next)
          : typedMention(next, message.key, message.value, message.caret)
      }
      case "MovedCaret":
        return typedMention(model, message.key, draftOf(model, message.key), message.caret)
      case "LoadedMentionModels":
        return $.set({
          ...model,
          mentionModels: { ...model.mentionModels, [message.source]: message.models },
        })
      case "HighlightedMention":
        return model.mention
          ? $.set({ ...model, mention: { ...model.mention, index: message.index } }).run(
              RevealMention.make(),
            )
          : model
      case "ClosedMentions":
        return model.mention
          ? $.set({ ...model, mention: { ...model.mention, closed: true } })
          : model
      case "PickedMention": {
        const key = `chat:${message.id}`
        const at = model.mention
        if (!at || at.key !== key) return model
        const made = insertMention(draftOf(model, key), at, message.mention, mentionsOf(model, key))
        return $.set({
          ...model,
          mention: null,
          tip: null,
          drafts: { ...model.drafts, [key]: made.draft },
          draftMentions: { ...model.draftMentions, [key]: made.mentions },
        })
          .run(HtmlCommand.focus(chatInput(message.id), () => Component.noop))
          .run(
            HtmlCommand.select(chatInput(message.id), () => Component.noop, { start: made.caret }),
          )
      }
      case "ErasedMention": {
        const key = `chat:${message.id}`
        const draft = draftOf(model, key)
        return $.set({
          ...model,
          mention: null,
          drafts: {
            ...model.drafts,
            [key]: draft.slice(0, message.start) + draft.slice(message.end),
          },
        }).run(
          HtmlCommand.select(chatInput(message.id), () => Component.noop, { start: message.start }),
        )
      }
      case "PastedAnswerFile": {
        const { key, event } = message
        const files = draftFilesOf(model, key)
        if (event.phase === "landed") {
          const landed = files.map((one) =>
            one.id === event.id ? { ...one, path: event.path } : one,
          )
          return $.set({ ...model, draftFiles: { ...model.draftFiles, [key]: landed } })
        }
        const next =
          event.phase === "sending"
            ? addFiles(draftOf(model, key), files, event)
            : dropFile(draftOf(model, key), files, event.id)
        const updated = {
          ...model,
          drafts: { ...model.drafts, [key]: next.text },
          draftFiles: { ...model.draftFiles, [key]: next.files },
        }
        return $.set(
          event.phase === "failed"
            ? notice(updated, `Not attached: ${event.reason}`, { error: true })
            : updated,
        )
      }
      case "ToggledDiff": {
        const open = model.diffsOpen[message.id] ?? []
        return $.set({
          ...model,
          diffsOpen: {
            ...model.diffsOpen,
            [message.id]: open.includes(message.path)
              ? open.filter((one) => one !== message.path)
              : [...open, message.path],
          },
        })
      }
      case "SetDiffsOpen":
        return $.set({ ...model, diffsOpen: { ...model.diffsOpen, [message.id]: message.paths } })
      case "ToggledQuiet":
        return $.set({ ...model, quietOpen: !model.quietOpen })
      case "ToggledDoneAll":
        return $.set({ ...model, doneAll: !model.doneAll })
      case "ClickedReopenAsk":
        return reopenAsk(model, message.id)

      // Bots and chat.
      case "AnsweredAsk":
        return answerAsk(message.ask, message.option, null)
      case "SentAskReply": {
        const key = `ask:${message.ask}`
        const draft = resolveFiles(draftOf(model, key).trim(), draftFilesOf(model, key))
        if (draft.waiting) return $.set(stillSending(model))
        return draft.text === "" ? model : answerAsk(message.ask, null, draft.text)
      }
      case "SettledAsk": {
        const answeredAsks = Object.fromEntries(
          Object.entries(model.answeredAsks).filter(([id]) => id !== message.ask.id),
        )
        const settled = { ...withWorld(asksWith(message.ask, 0)), answeredAsks }
        // Brought back by an Undo: it is the focused card again, whichever of this
        // and its own event on the stream comes first.
        const back =
          message.ask.state === "open"
            ? waiting(shownWorld(settled)).findIndex(
                (one) => one.kind === "ask" && one.ask.id === message.ask.id,
              )
            : -1
        return $.set(back < 0 ? settled : { ...settled, focusCard: back })
      }
      case "FailedAsk": {
        const answeredAsks = Object.fromEntries(
          Object.entries(model.answeredAsks).filter(([id]) => id !== message.ask),
        )
        return $.set(
          notice({ ...model, answeredAsks }, `Not sent: ${message.reason}`, { error: true }),
        )
      }
      case "PickedAskOption": {
        const key = `ask:${message.ask}`
        const held = model.picks[key] ?? []
        // The card sends what it shows: a pick takes the place of words typed for that question.
        return $.set({
          ...model,
          picks: { ...model.picks, [key]: held[0] === message.option ? [] : [message.option] },
          drafts: { ...model.drafts, [key]: "" },
          draftFiles: { ...model.draftFiles, [key]: [] },
        })
      }
      case "SubmittedAskGroup":
        return answerGroup(message.lead)
      case "SettledAsks": {
        const settled = new Set(message.asks.map((one) => one.id))
        const answeredAsks = Object.fromEntries(
          Object.entries(model.answeredAsks).filter(([id]) => !settled.has(id)),
        )
        const keys = message.asks.map((one) => `ask:${one.id}`)
        const none = Object.fromEntries(keys.map((key) => [key, [] as ReadonlyArray<never>]))
        let next = { ...world, askRev: world.askRev + 1 }
        for (const ask of message.asks) {
          next = {
            ...next,
            asks: withAsk(next.asks, ask, 0),
            closedAsks: withClosedAsk(next.closedAsks, ask),
          }
        }
        return $.set({
          ...model,
          world: next,
          answeredAsks,
          drafts: { ...model.drafts, ...Object.fromEntries(keys.map((key) => [key, ""])) },
          draftFiles: { ...model.draftFiles, ...none },
          picks: { ...model.picks, ...none },
        })
      }
      case "FailedAsks": {
        const failed = new Set(message.asks)
        const answeredAsks = Object.fromEntries(
          Object.entries(model.answeredAsks).filter(([id]) => !failed.has(id)),
        )
        return $.set(
          notice({ ...model, answeredAsks }, `Not sent: ${message.reason}`, { error: true }),
        )
      }
      case "DroppedAsk":
        return dropAsk(message.ask)
      case "SettledDrop": {
        // The rest of a dialog went with it: its questions are dropped too, or come back on Undo.
        const dialog = dialogIds(message.ask)
        const answeredAsks = Object.fromEntries(
          Object.entries(model.answeredAsks).filter(
            ([id]) => id !== message.ask.id && !dialog.has(id),
          ),
        )
        const until =
          message.ask.reopen_until === undefined ? Number.NaN : Date.parse(message.ask.reopen_until)
        // Its questions were dropped with it: shown so at once, not open until their own events come.
        let next: World = { ...world, ...asksWith(message.ask, 0) }
        for (const one of world.asks) {
          if (one.id === message.ask.id || !dialog.has(one.id) || one.state !== "open") continue
          const dropped: Ask = {
            ...one,
            state: "dropped",
            ...(message.ask.reopen_until ? { reopen_until: message.ask.reopen_until } : {}),
          }
          next = {
            ...next,
            asks: withAsk(next.asks, dropped, 0),
            closedAsks: withClosedAsk(next.closedAsks, dropped),
          }
        }
        return $.set({
          ...model,
          world: next,
          answeredAsks,
          lastDrop: Number.isNaN(until) ? model.lastDrop : { ask: message.ask.id, until },
        })
      }
      case "PressedUndoDrop": {
        const last = model.lastDrop
        if (last === null || last.until <= Date.now()) return $.set({ ...model, lastDrop: null })
        return reopenAsk(model, last.ask)
      }
      case "PressedDrop": {
        const all = waiting(shownWorld(model))
        const one = all[Math.min(model.focusCard, all.length - 1)]
        return one?.kind === "ask"
          ? dropAsk(one.ask.id)
          : one?.kind === "bot"
            ? dismissBot(one.bot.name)
            : model
      }
      case "ClickedStartBot":
        return bot(message.name, "start")
      case "ClickedStopBot":
        return bot(message.name, "stop")
      case "ClickedRestartBot":
        return bot(message.name, "restart")
      case "DismissedBotAlert":
        return dismissBot(message.name)
      case "NeedsSetup":
        // Only a page opened on Now, as a fresh machine's is: a link still leads where it says.
        return placeOf(model.route).kind === "now" && model.openAsk === null
          ? $.set(model).run(replace(setupRoute))
          : model
      case "ChangedSetup":
        return $.run(LoadProviders.make()).run(LoadModels.make())
      case "LeftSetup":
        return $.set(model).run(replace(nowRoute))
      case "CreatedFirstAgent":
        // Not listed yet: its page waits for the fleet rather than saying it is gone.
        return $.set({ ...model, awaiting: message.address }).run(
          replace(agentRoute(message.address.replaceAll("/", "~"))),
        )
      case "ChangedBot":
        return $.run(LoadBots.make())
      case "PressedForkBot":
        return forkBot(model, message.name)
      case "AskedDeleteBot":
        return askDelete(message.name)
      case "CancelledDeleteBot":
        // Stopping a running bot takes seconds: the dialog stays, saying so, until throne answers.
        return model.deletingBot?.busy === true ? model : $.set({ ...model, deletingBot: null })
      case "ConfirmedDeleteBot":
        return model.deletingBot === null ||
          model.deletingBot.busy ||
          model.deletingBot.name !== message.name
          ? model
          : $.set({ ...model, deletingBot: { name: message.name, busy: true, error: null } }).run(
              DeleteBot.make({ name: message.name }),
            )
      case "DeletedBot": {
        if (message.reason !== null)
          // Refused: the dialog stays open, with why, to be read and tried again.
          return $.set({
            ...model,
            deletingBot: { name: message.name, busy: false, error: message.reason },
          })
        const gone = { ...model, deletingBot: null }
        const place = placeOf(model.route)
        // Its page is gone with it: to Bots. Anywhere else stays where it is.
        const leave = place.kind === "bot" && place.name === message.name
        const next = $.set(
          notice(
            {
              ...gone,
              world: withBots(message.name, (bots) =>
                bots.filter((one) => one.name !== message.name),
              ).world,
            },
            `Deleted ${shownName(message.name)}; its folder stays`,
          ),
        ).run(LoadBots.make())
        return leave ? next.run(go(botsRoute)) : next
      }

      // The pins' order: a drag on a pinned row, or Alt+↑/↓ on it.
      case "PressedPinRow": {
        const shown = draggedAmong(message.key)
        if (!shown.includes(message.key)) return model
        return $.set({
          ...model,
          pinDrag: {
            name: message.key,
            startY: message.y,
            y: message.y,
            active: false,
            rows: [],
          },
        }).run(
          ...shown.map((key) => {
            const measured = (
              rect: Option.Option<{ readonly top: number; readonly height: number }>,
            ) =>
              rect._tag === "Some"
                ? AppMessage.MeasuredPinRow({
                    key,
                    top: rect.value.top,
                    height: rect.value.height,
                  })
                : Component.noop
            return key.startsWith("section:") || key.startsWith("chat:group_")
              ? HtmlCommand.measure(sectionHeadRef.at(key), measured)
              : HtmlCommand.measure(pinLink.at(key), measured)
          }),
        )
      }
      case "MeasuredPinRow": {
        const drag = model.pinDrag
        if (drag === null) return model
        const rows = [
          ...drag.rows.filter((row) => row.name !== message.key),
          { name: message.key, top: message.top, height: message.height },
        ]
        return $.set({ ...model, pinDrag: { ...drag, rows } })
      }
      case "MovedPinDrag": {
        const drag = model.pinDrag
        if (drag === null) return model
        const active = drag.active || Math.abs(message.y - drag.startY) >= dragThreshold
        return $.set({ ...model, pinDrag: { ...drag, y: message.y, active } })
      }
      case "ReleasedPinDrag": {
        const drag = model.pinDrag
        if (drag === null) return model
        // The order of the pins on screen; any pin of something not there keeps its place after.
        const drop = drag.active ? dropOf(draggedAmong(drag.name), drag) : null
        return drop === null
          ? $.set({ ...model, pinDrag: null })
          : drag.name.startsWith("section:")
            ? orderSections(
                { ...model, pinDrag: null },
                drop.order.map((one) => one.replace("section:", "")),
              )
            : orderPins({ ...model, pinDrag: null }, drop.order)
      }
      case "CancelledPinDrag":
        return model.pinDrag === null ? model : $.set({ ...model, pinDrag: null })
      case "MovedPin": {
        const shown = shownPins()
        const order = movedBy(shown, message.key, message.by)
        return order === shown
          ? model
          : orderPins(model, order).run(
              HtmlCommand.focus(pinLink.at(message.key), () => Component.noop),
            )
      }

      // Appearance and themes.
      case "PickedMode":
        return restyle({ ...model, appearance: { ...model.appearance, mode: message.mode } })
      case "CycledMode": {
        // From System, first to the opposite of what System shows now, so a
        // click always changes the screen; then the other; then System again.
        const shown = model.systemDark ? "dark" : "light"
        const opposite = shown === "dark" ? "light" : "dark"
        const current = model.appearance.mode
        const mode =
          current === "system" ? opposite : current === opposite ? shown : ("system" as const)
        return restyle(
          notice(
            { ...model, appearance: { ...model.appearance, mode } },
            `Appearance: ${mode === "system" ? "System" : mode === "light" ? "Light" : "Dark"}`,
          ),
        )
      }
      case "PickedSchemeTheme":
        return restyle({
          ...model,
          appearance:
            message.scheme === "light"
              ? { ...model.appearance, light: message.id }
              : { ...model.appearance, dark: message.id },
        })
      case "ChangedSystemDark":
        return refreshTheme({ ...model, systemDark: message.dark })
      case "ChangedText": {
        // Kept only within the server's ranges (domain/text.ts specs), and fonts from the list.
        const spec: Record<string, { min: number; max: number }> =
          message.part === "chat" ? chatSpec : terminalSpec
        const fonts: ReadonlyArray<string> =
          message.part === "chat" ? ChatFont.literals : TerminalFont.literals
        const ok =
          message.key === "font"
            ? typeof message.value === "string" && fonts.includes(message.value)
            : typeof message.value === "number" &&
              spec[message.key] !== undefined &&
              message.value >= spec[message.key]!.min &&
              message.value <= spec[message.key]!.max
        if (!ok) return model
        const text = model.appearance.text ?? {}
        return restyle({
          ...model,
          appearance: {
            ...model.appearance,
            text: {
              ...text,
              [message.part]: { ...text[message.part], [message.key]: message.value },
            },
          },
        })
      }
      case "ResetText": {
        const { [message.part]: _dropped, ...text } = model.appearance.text ?? {}
        return restyle({ ...model, appearance: { ...model.appearance, text } })
      }
      case "ToggledWholeBackdrop":
        return restyle({
          ...model,
          appearance: { ...model.appearance, whole: model.appearance.whole === false },
        })
      case "ToggledBackdropMotion":
        return restyle({
          ...model,
          appearance: { ...model.appearance, motion: model.appearance.motion === false },
        })
      case "ToggledBackdropPointer":
        return restyle({
          ...model,
          appearance: { ...model.appearance, pointer: model.appearance.pointer !== true },
        })
      case "ToggledExaMark":
        return restyle({
          ...model,
          appearance: { ...model.appearance, exaMark: model.appearance.exaMark === false },
        })
      case "ToggledCodexUsage": {
        const { codexUsage: was, ...rest } = model.appearance
        const next = { ...model, appearance: was === true ? rest : { ...rest, codexUsage: true } }
        return next.appearanceStored === "present"
          ? $.set(next).run(
              SaveAppearanceThenUsage.make({
                appearance: next.appearance,
                from: model.appearance,
                themes: next.customThemes,
              }),
            )
          : $.set(next)
      }
      case "ClickedRecordShortcut":
        return $.set({ ...model, recordingShortcut: message.id })
      case "ChangedShortcut": {
        const { keys: chosen = {}, ...rest } = model.appearance
        const { next, taken } = withShortcut(message.id as ShortcutId, message.keys, chosen)
        const set = {
          ...model,
          recordingShortcut: null,
          appearance: Object.keys(next).length === 0 ? rest : { ...rest, keys: next },
        }
        return restyle(
          taken.length === 0
            ? set
            : notice(set, `${taken.map((one) => one.title).join(", ")} now has no key.`),
        )
      }
      case "PickedSendKey": {
        const { send: _was, ...rest } = model.appearance
        return restyle({
          ...model,
          appearance: message.send === "mod-enter" ? { ...rest, send: "mod-enter" } : rest,
        })
      }
      case "PickedClaudeTheme": {
        const { claude: _was, ...rest } = model.appearance
        return restyle({
          ...model,
          appearance: message.choice === "launch" ? { ...rest, claude: "launch" } : rest,
        })
      }
      case "PickedTexture":
      case "PickedBackdrop":
      case "ChangedSurface":
      case "ChangedCover":
      case "ChangedTide":
      case "ChangedDim": {
        const theme = themeById(model, message.id)
        const prefs = prefsOf(model, theme)
        const changed =
          message._tag === "PickedTexture"
            ? { ...prefs, texture: message.texture }
            : message._tag === "PickedBackdrop"
              ? { ...prefs, backdrop: message.backdrop }
              : message._tag === "ChangedSurface"
                ? { ...prefs, surface: Math.min(1, Math.max(0, message.surface)) }
                : message._tag === "ChangedCover"
                  ? { ...prefs, cover: Math.min(1, Math.max(0, message.cover)) }
                  : message._tag === "ChangedTide"
                    ? { ...prefs, tide: Math.min(1, Math.max(0, message.tide)) }
                    : { ...prefs, dim: Math.min(0.95, Math.max(0, message.dim)) }
        return restyle({
          ...model,
          appearance: {
            ...model.appearance,
            prefs: { ...model.appearance.prefs, [message.id]: changed },
          },
        })
      }
      case "EditedThemeColour": {
        if (!/^#[0-9a-f]{6}$/i.test(message.value)) return model
        const value = message.value.toLowerCase()
        return editTheme(message.id, (theme) =>
          message.part === "ui"
            ? { ...theme, ui: { ...theme.ui, [message.key]: value } }
            : message.part === "ansi"
              ? { ...theme, ansi: { ...theme.ansi, [message.key]: value } }
              : {
                  ...theme,
                  claude: {
                    ...theme.claude,
                    overrides: { ...theme.claude?.overrides, [message.key]: value },
                  },
                },
        )
      }
      case "ResetThemeColour":
        return editTheme(message.id, (theme) => {
          if (message.part === "ui") {
            const { [message.key as "diffAdded"]: _gone, ...ui } = theme.ui
            return { ...theme, ui: ui as ThemeDef["ui"] }
          }
          const { [message.key]: _gone, ...overrides } = theme.claude?.overrides ?? {}
          const { overrides: _was, ...claude } = theme.claude ?? {}
          const next = Object.keys(overrides).length > 0 ? { ...claude, overrides } : claude
          const { claude: _old, ...rest } = theme
          return Object.keys(next).length > 0 ? { ...rest, claude: next } : rest
        })
      case "PickedClaudeColours":
        return editTheme(message.id, (theme) => {
          const { colors: _was, ...claude } = theme.claude ?? {}
          const next = message.colors === "ansi" ? { ...claude, colors: "ansi" as const } : claude
          const { claude: _old, ...rest } = theme
          return Object.keys(next).length > 0 ? { ...rest, claude: next } : rest
        })
      case "ChangedThemeScheme": {
        const theme = model.customThemes.find((one) => one.id === message.id)
        if (!theme || theme.scheme === message.scheme) return model
        // A scheme that used it falls back to throne's own, as a deleted theme's does.
        const a = model.appearance
        return editTheme(message.id, (one) => ({ ...one, scheme: message.scheme }), {
          appearance: {
            ...a,
            light: a.light === message.id ? "intro" : a.light,
            dark: a.dark === message.id ? "outro" : a.dark,
          },
        })
      }
      case "GeneratedPalette":
        return editTheme(message.id, (theme) => ({
          ...theme,
          ...paletteFrom(theme.scheme, message.accent),
        }))
      case "FixedThemeContrast":
        return editTheme(message.id, (theme) => {
          const key = message.key as keyof ThemeDef["ui"]
          const needs = key === "text" ? 7 : key === "subtext0" ? 4.75 : 4.5
          const now = theme.ui[key]
          return now === undefined
            ? theme
            : { ...theme, ui: { ...theme.ui, [key]: fixContrast(now, theme.ui.panelBg, needs) } }
        })
      case "CopiedAnsiFromUi":
        return editTheme(message.id, (theme) => ({ ...theme, ansi: ansiFromUi(theme) }))
      case "EditedThemeFont":
        return editTheme(message.id, (theme) => ({
          ...theme,
          fonts: {
            ...theme.fonts,
            [message.key]:
              message.value.trim() === "" ? throneThemeFonts[message.key] : message.value,
          },
        }))
      case "EditedThemeTerminal":
        return editTheme(message.id, (theme) => {
          const { [message.key as "size"]: _gone, ...terminal } = theme.terminal ?? {}
          const raw = message.value.trim()
          const number = Number(raw)
          const words = ["font", "cursorStyle", "cursor", "selection"]
          const next =
            raw === ""
              ? terminal
              : words.includes(message.key)
                ? { ...terminal, [message.key]: raw }
                : message.key === "boldIsBright"
                  ? { ...terminal, boldIsBright: raw === "true" }
                  : Number.isFinite(number)
                    ? { ...terminal, [message.key]: number }
                    : (theme.terminal ?? {})
          const { terminal: _old, ...rest } = theme
          return Object.keys(next).length > 0 ? { ...rest, terminal: next } : rest
        })
      case "EditedThemeShape":
        return editTheme(message.id, (theme) => {
          const { [message.key as "controls"]: _gone, ...shape } = theme.shape ?? {}
          const raw = message.value.trim()
          const number = Number(raw)
          const words = ["chips", "shadow", "density"]
          const next =
            raw === ""
              ? shape
              : words.includes(message.key)
                ? { ...shape, [message.key]: raw }
                : Number.isFinite(number)
                  ? { ...shape, [message.key]: number }
                  : (theme.shape ?? {})
          const { shape: _old, ...rest } = theme
          return Object.keys(next).length > 0
            ? { ...rest, shape: next as ThemeDef["shape"] & object }
            : rest
        })
      case "PickedThemeTexture":
        return editTheme(message.id, (theme) => ({ ...theme, texture: message.texture }))
      case "PickedThemeWallpapers":
        return editTheme(message.id, (theme) => {
          const { wallpapersFrom: _was, ...rest } = theme
          return message.from === "none"
            ? { ...rest, wallpapers: [], backdrop: FIELD }
            : {
                ...rest,
                wallpapersFrom: message.from,
                wallpapers: pictures[message.from],
                backdrop: FIELD,
              }
        })
      case "RevertedTheme": {
        const original = model.themeOriginal
        if (!original || original.id !== message.id) return model
        return editTheme(message.id, () => original)
      }
      case "RevertedThemeTo": {
        const step = model.themeHistory[message.index]
        if (!step || model.editingTheme !== step.theme.id) return model
        return editTheme(step.theme.id, () => step.theme)
      }
      case "ThemesChanged": {
        // A theme the folder has that this page does not, or has otherwise:
        // taken, unless it is this page's own save coming back.
        let history = model.themeHistory
        const mine = new Set(model.themeEchoes)
        const changed = new Map<string, ThemeDef>()
        for (const theme of message.themes) {
          if (builtInThemes.some((one) => one.id === theme.id)) continue
          const here = model.customThemes.find((one) => one.id === theme.id)
          const key = themeKey(theme)
          if (here && themeKey(here) === key) continue
          if (mine.has(key)) continue
          // The page's own per-theme choices (backdrop, dim) stay as they are.
          changed.set(theme.id, here ? { ...theme, backdrop: here.backdrop, dim: here.dim } : theme)
          if (theme.id === model.editingTheme && here) {
            history = [
              ...history,
              {
                who: "outside" as const,
                label: changeSummary(here, theme),
                at: Date.now(),
                theme: changed.get(theme.id)!,
              },
            ].slice(-60)
          }
        }
        if (changed.size === 0 && message.themeProblems.length === model.themeProblems.length)
          return model
        const next: AppModel = {
          ...model,
          customThemes: [
            ...model.customThemes.map((one) => changed.get(one.id) ?? one),
            ...[...changed.values()].filter(
              (one) => !model.customThemes.some((here) => here.id === one.id),
            ),
          ],
          themeProblems: message.themeProblems,
          themeHistory: history,
        }
        return refreshTheme(next)
      }
      case "OpenedThemeEditor": {
        // Throne's own themes open too, on their General tab: their backdrop and texture are the person's.
        const theme = allThemes(model).find((one) => one.id === message.id)
        if (!theme) return model
        return $.set({
          ...model,
          themeCard: theme.id,
          editingTheme: theme.id,
          themeOriginal: theme,
          themeEditorTab: theme.builtIn ? "general" : "interface",
          // An agent already at this theme's side: back to working with it.
          themeEditorMode: model.world.terminals.some(
            (one) => one.live && one.title === themeAgentTitle(theme.id),
          )
            ? "agent"
            : "hand",
          themeHistory: [{ who: "you", label: "Opened", at: Date.now(), theme }],
        })
      }
      case "CreatedTheme": {
        const from = activeTheme(model)
        const taken = allThemes(model).map((theme) => theme.id)
        let n = 1
        while (taken.includes(n === 1 ? "my-theme" : `my-theme-${n}`)) n += 1
        const id = n === 1 ? "my-theme" : `my-theme-${n}`
        const made: ThemeDef = {
          id,
          name: n === 1 ? "My theme" : `My theme ${n}`,
          scheme: from.scheme,
          ...paletteFrom(from.scheme, from.ui.accent),
          fonts: { ...throneThemeFonts },
          texture: "subtle",
          // What its file reads back as (parseTheme): the backdrop is not kept in it.
          backdrop: FIELD,
          dim: 0.7,
          wallpapers: [],
          builtIn: false,
        }
        return restyle({
          ...model,
          customThemes: [...model.customThemes, made],
          themeCard: id,
          editingTheme: id,
          themeOriginal: made,
          themeEditorTab: "interface",
          themeHistory: [{ who: "you", label: "Made", at: Date.now(), theme: made }],
          themeEchoes: [...model.themeEchoes, themeKey(made)].slice(-40),
        })
      }
      case "ChangedThemePreview":
        return $.set({
          ...model,
          themePreview: {
            screen: message.screen ?? model.themePreview.screen,
            device: message.device ?? model.themePreview.device,
            compare: message.compare ?? model.themePreview.compare,
            side: message.side ?? model.themePreview.side,
          },
        })
      case "PickedInPreview": {
        const theme = model.customThemes.find((one) => one.id === message.id)
        if (!theme) return model
        return $.run(
          PickThemeColour.make({
            x: message.x,
            y: message.y,
            // On the terminal's screen its own colours win a tie, on Claude Code's Claude Code's.
            roles: JSON.stringify(
              [...pickableRoles(theme)].sort(
                (a, b) =>
                  Number(b.part === preferred(model.themePreview.screen)) -
                  Number(a.part === preferred(model.themePreview.screen)),
              ),
            ),
          }),
        )
      }
      case "PickedThemeRole":
        return $.set({
          ...model,
          themeEditorTab:
            message.part === "ui" ? "interface" : message.part === "ansi" ? "terminal" : "claude",
        }).run(FocusThemeField.make({ id: `swatch-${message.part}-${message.key}` }))
      case "StartedThemeAgent": {
        const theme = model.customThemes.find((one) => one.id === message.id)
        // One at a time: a new one only once the last is gone (archived, closed) and none is starting.
        if (
          !theme ||
          themeAgentOf(model) !== undefined ||
          model.themeAgents[theme.id] === "starting"
        )
          return model
        return $.set({
          ...model,
          themeAgents: { ...model.themeAgents, [theme.id]: "starting" },
          themePreview: { ...model.themePreview, side: "agent" },
          themeEditorMode: "agent",
        }).run(
          StartThemeAgent.make({
            id: theme.id,
            title: themeAgentTitle(theme.id),
            prompt: themeAgentPrompt(theme),
            scheme: activeTheme(model).scheme,
          }),
        )
      }
      case "ThemeAgentStarted": {
        const { [message.id]: _was, ...agents } = model.themeAgents
        return message.address === null
          ? $.set(
              notice(
                { ...model, themeAgents: agents, themeEditorMode: "hand" },
                `The agent did not start: ${message.reason ?? "no reason given"}`,
              ),
            )
          : $.set({ ...model, themeAgents: { ...agents, [message.id]: message.address } })
      }
      case "MentionedThemeField": {
        const agent = themeAgentOf(model)
        if (!agent) return model
        const key = `chat:${idOf(agent)}`
        const draft = draftOf(model, key)
        const mention = `@${message.path}`
        return $.set({
          ...model,
          drafts: {
            ...model.drafts,
            [key]: draft === "" ? `${mention} ` : `${draft.replace(/\s*$/, "")} ${mention} `,
          },
        })
      }
      case "PickedThemeEditorMode":
        return $.set({ ...model, themeEditorMode: message.mode })
      case "PickedEditorTab":
        return $.set({ ...model, themeEditorTab: message.tab })
      case "DeletedTheme": {
        // A built-in cannot go; a scheme that used the deleted one falls back to its default.
        if (builtInThemes.some((theme) => theme.id === message.id)) return model
        const a = model.appearance
        // Its file goes as the appearance saves; a save never deletes one.
        const gone = model.customThemes.find((theme) => theme.id === message.id)
        const deleted = gone !== undefined
        const base: AppModel = {
          ...model,
          customThemes: model.customThemes.filter((theme) => theme.id !== message.id),
          appearance: {
            ...a,
            light: a.light === message.id ? "intro" : a.light,
            dark: a.dark === message.id ? "outro" : a.dark,
          },
          themeCard: model.themeCard === message.id ? "outro" : model.themeCard,
          editingTheme: model.editingTheme === message.id ? null : model.editingTheme,
          themeOriginal: model.editingTheme === message.id ? null : model.themeOriginal,
        }
        // Its Undo writes the file back: a slip in a menu costs nothing.
        const step = restyle(
          gone
            ? notice(base, `Deleted ${gone.name}.`, {
                restoreTheme: { theme: gone, light: a.light, dark: a.dark },
              })
            : base,
        )
        return deleted ? step.run(DeleteThemeFile.make({ id: message.id })) : step
      }
      case "TexturesDrawn": {
        // Older images are let go; a draw that was overtaken is dropped.
        if (message.key !== textureKey(model)) {
          if (message.grain) URL.revokeObjectURL(message.grain)
          return model
        }
        if (model.fx.grain) URL.revokeObjectURL(model.fx.grain)
        return $.set({
          ...model,
          fx: { key: message.key, grain: message.grain },
        })
      }
      // A card's click puts that theme in use for its scheme. A mode fixed to the
      // other scheme follows it, so the click changes the screen; System stays
      // System, and the notice says when the theme shows.
      case "SelectedThemeCard": {
        const theme = themeById(model, message.id)
        const scheme = theme.scheme
        const a = model.appearance
        const mode = a.mode !== "system" && a.mode !== scheme ? scheme : a.mode
        const appearance =
          scheme === "light" ? { ...a, light: theme.id, mode } : { ...a, dark: theme.id, mode }
        const shown = mode === "system" ? (model.systemDark ? "dark" : "light") : mode
        const next = { ...model, themeCard: theme.id, appearance }
        return restyle(
          notice(
            next,
            shown === scheme
              ? `${theme.name} is in use.`
              : `${theme.name} is in use whenever this device is ${scheme}.`,
          ),
        )
      }
      case "DuplicatedTheme": {
        const source = themeById(model, message.id)
        const taken = allThemes(model).map((theme) => theme.id)
        let n = 1
        while (taken.includes(`${source.id}-copy${n === 1 ? "" : `-${n}`}`)) n += 1
        const id = `${source.id}-copy${n === 1 ? "" : `-${n}`}`
        const copy: ThemeDef = {
          ...source,
          id,
          name: `${source.name} copy${n === 1 ? "" : ` ${n}`}`,
          builtIn: false,
        }
        return restyle({
          ...model,
          customThemes: [...model.customThemes, copy],
          themeCard: id,
          editingTheme: id,
          themeOriginal: copy,
          themeEditorTab: "interface",
          themeHistory: [{ who: "you", label: "Copied", at: Date.now(), theme: copy }],
          themeEchoes: [...model.themeEchoes, themeKey(copy)].slice(-40),
        })
      }
      case "RenamedTheme":
        return editTheme(message.id, (theme) => ({ ...theme, name: message.name }))
      case "ClosedThemeEditor":
        return $.set({ ...model, editingTheme: null, themeOriginal: null, themeHistory: [] })
      case "CopiedTheme": {
        const origin = globalThis.location?.origin ?? ""
        if (message.what === "schema")
          return $.run(
            CopyText.make({
              text: JSON.stringify(themeJsonSchema(origin), null, 2),
              done: "Copied the theme schema. Hand it to an agent to write a theme.",
              fallback:
                "The clipboard is not available here: open Theme schema and copy it from there.",
            }),
          )
        const theme = allThemes(model).find((one) => one.id === message.id)
        if (!theme) return model
        return $.run(
          CopyText.make({
            text: exportTheme(theme, `${origin}${themeSchemaPath}`),
            done: `Copied ${theme.name} as JSON.`,
            fallback:
              "The clipboard is not available here: open Theme JSON and copy it from there.",
          }),
        )
      }
      case "ImportedTheme":
      case "LaterThemeFileRead": {
        const text = message._tag === "ImportedTheme" ? draftOf(model, "import") : message.text
        const parsed = parseTheme(
          text,
          allThemes(model).map((theme) => theme.id),
        )
        if (!parsed.ok) {
          return $.set({
            ...model,
            importProblems: parsed.problems,
            drafts: { ...model.drafts, import: text },
          })
        }
        return restyle(
          notice(
            {
              ...model,
              customThemes: [...model.customThemes, parsed.theme],
              importProblems: [],
              drafts: { ...model.drafts, import: "" },
              themeCard: parsed.theme.id,
            },
            `Imported ${parsed.theme.name}.`,
          ),
        )
      }
      case "PickedThemeFile":
        return $.run(ReadThemeFile.make({ file: message.file }))
    }
  },
  subscriptions: ({ model }) => [
    Router.subscription(AppRoute, model.route, (route) => AppMessage.ChangedRoute({ route })),
    Subscription.make("clock", "1 second", (every) =>
      Stream.tick(every).pipe(Stream.map(() => AppMessage.Ticked({ now: Date.now() }))),
    ),
    Subscription.make("fleet", "live", () =>
      fleetChanges.pipe(
        Stream.map((fleet) =>
          fleet === null ? AppMessage.LostFleet() : AppMessage.ChangedFleet({ fleet }),
        ),
      ),
    ),
    several(model) && Subscription.make("whose", "live", () => whosePresses),
    machines() !== undefined &&
      Subscription.make("machines", "live", () =>
        besideChanges.pipe(Stream.map((all) => AppMessage.ChangedMachines(all))),
      ),
    machines() !== undefined &&
      Subscription.make("outcomes", "live", () =>
        outcomes.pipe(
          Stream.map((one) =>
            one.taken
              ? AppMessage.AcceptedChat({
                  id: one.id,
                  ...(one.owner === undefined ? {} : { owner: one.owner }),
                })
              : AppMessage.NotSentChat({
                  id: one.id,
                  ...(one.owner === undefined ? {} : { owner: one.owner }),
                  text: one.text,
                  reason: one.reason,
                }),
          ),
        ),
      ),
    model.visible && watchLibraryPins,
    model.visible &&
      offers("GET claude-chats") &&
      watchClaudeChats((chats, groups) => AppMessage.ListedClaudeChats({ chats, groups })),
    // The mark on Connections: soon out after the sign-in that clears it, else now and then.
    model.visible &&
      hasConnections() &&
      watchApps(model.appsWaiting > 0 ? "3 seconds" : "30 seconds", (waiting) =>
        AppMessage.CountedApps({ waiting }),
      ),
    // So a card dismissed on another device goes away here too.
    model.visible &&
      Subscription.make("reads", readsEvery, (every) =>
        Stream.tick(every).pipe(
          Stream.drop(1),
          Stream.map(() => AppMessage.TickedReads()),
        ),
      ),
    model.world.chat === "present" &&
      offers("GET chat/asks") &&
      Subscription.make("asks", "live", () =>
        chatEvents.pipe(
          Stream.map((event) =>
            event.type === "ask"
              ? AppMessage.ChangedAsk({ ask: event.ask, now: Date.now() })
              : event.type === "hello"
                ? AppMessage.OpenedChatStream()
                : null,
          ),
          Stream.filter((one) => one !== null),
        ),
      ),
    HtmlSubscription.onVisibility((visible) => AppMessage.ChangedVisibility({ visible })),
    // Files agents ask to show (open_file).
    Subscription.make("open-file", "live", () => openFileAsks),
    Subscription.make("shell-trouble", "live", () => shellTroubles),
    // Where no folder of themes is watched, nothing would ever come: a stream less to hold open.
    offers("GET themes/stream") && Subscription.make("themes", "live", () => themeChanges),
    Subscription.make("send-key", model.appearance.send ?? "enter", (send) => keepSendKey(send)),
    // The agent whose asks the pane shows keeps its terminal's ask band to one line.
    (() => {
      const terminal = asksOnScreen(model, panePage(model))
      return terminal !== undefined
        ? Subscription.make("asks-viewed", terminal, (address) => keepAsksViewed(address))
        : false
    })(),
    // A close or park still waiting for its Undo is sent if the page goes first.
    Subscription.make("held", JSON.stringify(model.held), () => keepHeld(model.held)),
    // In the desktop app, the Inbox raises native notifications (desktop.ts).
    ...(isDesktop()
      ? ((notices) => [
          Subscription.make("desktop-notices", notices.map(noticeKey).join("\n"), () =>
            keepDesktopNotices(notices),
          ),
        ])(noticesOf(waiting(shownWorld(model))))
      : []),
    // Every agent's and bot's claude.ai link, read at once from the start and every
    // fifteen seconds after, so a header's menu has it before it is opened.
    Subscription.make("remotes", "live", () =>
      Stream.concat(
        Stream.make(0, 1).pipe(Stream.schedule(Schedule.spaced("2 seconds"))),
        Stream.tick("15 seconds"),
      ).pipe(Stream.map(() => AppMessage.TickedRemotes())),
    ),
    // Remote control is toggled in the session (/rc): its link is read again every five seconds.
    (placeOf(model.route).kind === "agent" || placeOf(model.route).kind === "bot") &&
      Subscription.make("remote", AppRoute.print(model.route), () =>
        // At once (and again in a second, for a fleet still arriving), then every five seconds.
        Stream.concat(
          Stream.make(0, 1).pipe(Stream.schedule(Schedule.spaced("1 second"))),
          Stream.tick("5 seconds"),
        ).pipe(Stream.map(() => AppMessage.TickedRemote())),
      ),
    // The agent on screen: how far it is behind or ahead, which the server fetches for.
    // Read at once, again for what that fetch brought, and every thirty seconds.
    model.visible &&
      placeOf(model.route).kind === "agent" &&
      Subscription.make("upstream", AppRoute.print(model.route), () =>
        Stream.concat(
          Stream.make(0, 1).pipe(Stream.schedule(Schedule.spaced("3 seconds"))),
          Stream.tick("30 seconds"),
        ).pipe(Stream.map(() => AppMessage.TickedChanges())),
      ),
    // An agent's reply streams in while its chat shows: read twice a second.
    (() => {
      const terminal = agentOnScreen(model)
      return terminal !== undefined &&
        streamsLive(terminal) &&
        viewOf(model, terminal) === "chat" &&
        model.visible
        ? Subscription.make("sdk-stream", terminal.address, () =>
            Stream.tick("500 millis").pipe(Stream.map(() => AppMessage.TickedSdkStream())),
          )
        : false
    })(),
    // Its words come out a step at a time while some are still to show.
    (() => {
      const terminal = agentOnScreen(model)
      const live = terminal ? model.sdkLive[terminal.address] : undefined
      return terminal !== undefined &&
        live !== undefined &&
        live.shown < textLength(live.blocks) &&
        viewOf(model, terminal) === "chat" &&
        model.visible
        ? Subscription.make("live-reveal", terminal.address, (address) =>
            Stream.tick(`${revealEvery} millis`).pipe(
              Stream.map(() => AppMessage.TickedLiveReveal({ address })),
            ),
          )
        : false
    })(),
    // A peek: shown after a moment on its button, gone as the pointer leaves it and its button.
    // The pointer is off both on its row's menu, which holds the peek until it closes.
    model.peek?.stage === "waiting" &&
      Subscription.make("peek-rest", model.peek.target, (target) =>
        Stream.tick(peekAfter).pipe(
          Stream.drop(1),
          Stream.take(1),
          Stream.map(() => AppMessage.RestedOnPeek({ target })),
        ),
      ),
    model.peek !== null &&
      model.menu === null &&
      model.peek.stage !== "kept" &&
      model.peek.stage !== "leaving" &&
      Subscription.make(
        `peek-left-${model.peek.stage === "shown" ? "shown" : "button"}`,
        model.peek.target,
        (target) => leftPeek(target, model.peek?.stage === "shown", model.peek?.from),
      ),
    peekOpen(model.peek) && Subscription.make("peek-escape", model.peek.target, () => escapedPeek),
    // A finished turn it has shown for a few seconds is seen; one that ends meanwhile has its own.
    (() => {
      const terminal = model.visible ? peekUnread(model) : undefined
      const target = model.peek?.target
      return terminal !== undefined && target !== undefined
        ? Subscription.make("peek-seen", `${target}@${terminal.turn}`, () =>
            Stream.tick(peekSeenAfter).pipe(
              Stream.drop(1),
              Stream.take(1),
              Stream.map(() => AppMessage.SawPeeked({ target })),
            ),
          )
        : false
    })(),
    // Its chat is read as a page's is: the session, the reply as it streams, and its words.
    ...(() => {
      const terminal = peekChat(model)
      if (terminal === undefined || !model.visible) return []
      const live = model.sdkLive[terminal.address]
      return [
        Subscription.make("peek-transcript", terminal.address, () =>
          Stream.tick("2 seconds").pipe(Stream.map(() => AppMessage.TickedPeekTranscript())),
        ),
        streamsLive(terminal) &&
          Subscription.make("peek-stream", terminal.address, () =>
            Stream.tick("500 millis").pipe(Stream.map(() => AppMessage.TickedPeekStream())),
          ),
        live !== undefined &&
          live.shown < textLength(live.blocks) &&
          Subscription.make("peek-reveal", terminal.address, (address) =>
            Stream.tick(`${revealEvery} millis`).pipe(
              Stream.map(() => AppMessage.TickedLiveReveal({ address })),
            ),
          ),
      ]
    })(),
    // The rail's Jobs mark and RUNNING: throne has no stream for runs yet, so it is read.
    model.visible &&
      Subscription.make("job-runs", "3 seconds", (every) =>
        Stream.tick(every).pipe(
          Stream.drop(1),
          Stream.map(() => AppMessage.TickedJobRuns()),
        ),
      ),
    // Another tab's or device's change to the sidebar's state arrives within five seconds.
    model.visible &&
      Subscription.make("ui-state", "5 seconds", (every) =>
        Stream.tick(every).pipe(
          Stream.drop(1),
          Stream.map(() => AppMessage.TickedUiState()),
        ),
      ),
    HtmlSubscription.onMediaQuery("(max-width: 859.98px)", (narrow) =>
      AppMessage.ChangedNarrow({ narrow }),
    ),
    HtmlSubscription.onMediaQuery("(prefers-color-scheme: dark)", (dark) =>
      AppMessage.ChangedSystemDark({ dark }),
    ),
    HtmlSubscription.onMediaQuery("(min-width: 1440px)", (on) =>
      AppMessage.ChangedWide({ at: "1440", on }),
    ),
    HtmlSubscription.onMediaQuery("(min-width: 1024px)", (on) =>
      AppMessage.ChangedWide({ at: "1024", on }),
    ),
    HtmlSubscription.onMediaQuery("(min-width: 1248px)", (on) =>
      AppMessage.ChangedWide({ at: "1248", on }),
    ),
    recordingKeys(model) !== null &&
      Subscription.make("record-shortcut", recordingKeys(model)!, (id) => recordShortcut(id)),
    recordingKeys(model) === null &&
      HtmlSubscription.keySequences([
        // g then a letter: the places.
        { keys: ["g", "n"], message: AppMessage.ClickedGo({ route: nowRoute }) },
        { keys: ["g", "l"], message: AppMessage.ClickedGo({ route: docsRoute }) },
        { keys: ["g", "c"], message: AppMessage.ClickedGo({ route: connectionsRoute() }) },
        { key: "?", message: model.help ? AppMessage.ClosedHelp() : AppMessage.OpenedHelp() },
        // The ⌘/Ctrl shortcuts, on the person's keys (domain/shortcuts.ts).
        ...shortcutRows(model),
        // Escape lets go of a pinned row being dragged, where it was.
        ...(model.pinDrag?.active === true
          ? [{ key: "Escape", whileModal: true, message: AppMessage.CancelledPinDrag() }]
          : []),
        // ⌘Z brings back the ask just dropped, while chat still lets it.
        ...(model.lastDrop !== null
          ? [
              {
                key: "z",
                // ⌘ on a Mac, Ctrl elsewhere: a Mac keeps Ctrl for its text fields.
                ...(mac() ? { meta: true } : { ctrl: true }),
                whileModal: true,
                message: AppMessage.PressedUndoDrop(),
              },
            ]
          : []),
        // The Inbox's keys while it is open: the arrows move, the card's own keys answer.
        ...(model.inbox
          ? [
              { key: "ArrowLeft", whileModal: true, message: AppMessage.MovedInbox({ by: -1 }) },
              { key: "ArrowRight", whileModal: true, message: AppMessage.MovedInbox({ by: 1 }) },
              { key: "y", whileModal: true, message: AppMessage.PressedYes() },
              { key: "d", whileModal: true, message: AppMessage.PressedNo() },
              { key: "x", whileModal: true, message: AppMessage.PressedDrop() },
              ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => ({
                key: String(n),
                whileModal: true,
                message: AppMessage.PickedFocused({ n }),
              })),
            ]
          : []),
        // Now's keys, while Now is on screen and nothing covers it.
        ...(placeOf(model.route).kind === "now" && !model.inbox
          ? [
              { key: "j", message: AppMessage.MovedCardFocus({ by: 1 }) },
              { key: "k", message: AppMessage.MovedCardFocus({ by: -1 }) },
              { key: "y", message: AppMessage.PressedYes() },
              { key: "d", message: AppMessage.PressedNo() },
              { key: "x", message: AppMessage.PressedDrop() },
              { key: "n", message: AppMessage.OpenedCreator({ kind: "last", path: "" }) },
              ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => ({
                key: String(n),
                message: AppMessage.PickedFocused({ n }),
              })),
            ]
          : []),
      ]),
    // A pinned row pressed for a drag ends wherever the pointer is let go.
    // A section's head is outside the pinned list, so the pointer is followed everywhere.
    model.pinDrag?.name.startsWith("section:") === true &&
      Subscription.make("section-drag", "moves", () =>
        Stream.fromEventListener<PointerEvent>(document, "pointermove").pipe(
          Stream.map(({ clientY }) => AppMessage.MovedPinDrag({ y: clientY })),
        ),
      ),
    model.pinDrag !== null &&
      HtmlSubscription.onDocument("pointerup", () => AppMessage.ReleasedPinDrag()),
    model.pinDrag !== null &&
      HtmlSubscription.onDocument("pointercancel", () => AppMessage.CancelledPinDrag()),
    // The session on screen, read as its chat first shows (a page opened on
    // it has no terminal to read until the fleet answers) and again every two
    // seconds while it does.
    // A done agent's kept session as well, so a read that failed is tried again.
    (placeOf(model.route).kind === "agent" ||
      placeOf(model.route).kind === "parked" ||
      themeAgentOf(model) !== undefined ||
      botSessionOnScreen(model) !== undefined) &&
      Subscription.make("transcript", "2 seconds", (every) =>
        Stream.tick(every).pipe(Stream.map(() => AppMessage.TickedTranscript())),
      ),
    // What has left the Inbox goes from this device's notifications too, once
    // the fleet, chat and the bots have each answered (until then, nothing is known gone).
    model.world.fleetLoaded &&
      model.world.botsLoaded &&
      model.world.chat !== "unknown" &&
      Subscription.make(
        "close-notifications",
        waiting(model.world).map(inboxTag).join("\n"),
        (tags) =>
          Stream.fromEffect(
            Effect.promise(() => closeGoneNotifications(tags === "" ? [] : tags.split("\n"))),
          ).pipe(Stream.flatMap(() => Stream.empty)),
      ),
    // Each toast goes after its time, counted only while the page is in view.
    ...(model.visible
      ? model.toasts.map((toast) =>
          Subscription.make(`toast-${toast.n}`, toast.n, (n) =>
            Stream.tick(toastFor).pipe(
              Stream.drop(1),
              Stream.take(1),
              Stream.map(() => AppMessage.TickedToast({ n })),
            ),
          ),
        )
      : []),
    ...[unmaskedToast(model)].map(
      (unmasked) =>
        model.visible &&
        unmasked?.stays === false &&
        Subscription.make(`unmasked-${unmasked.address}`, unmasked.text, (text) =>
          Stream.tick(toastFor).pipe(
            Stream.drop(1),
            Stream.take(1),
            Stream.map(() => AppMessage.ClosedUnmasked({ address: unmasked.address, text })),
          ),
        ),
    ),
    model.notice !== null &&
      Subscription.make("notice", model.notice.n, (n) =>
        Stream.tick(noticeFor).pipe(
          Stream.drop(1),
          Stream.take(1),
          Stream.map(() => AppMessage.TickedNotice({ n })),
        ),
      ),
  ],
  view: (h, held) => {
    holdShortcuts(held.appearance.keys)
    // The screen draws the world as the person's own actions left it: held closes gone, answers on their way.
    const model: AppModel = { ...held, world: shownWorld(held) }
    const place = placeOf(model.route)
    noteFront(model)
    setWhose(
      several(model) && model.world.front
        ? {
            name: model.world.front.name,
            shown: ofEachMachine.has(place.kind)
              ? "menu"
              : ofOneThing.has(place.kind) && model.world.front.id !== mainOf(model.world)
                ? "label"
                : undefined,
            main: mainOf(model.world),
          }
        : undefined,
    )
    const world = model.world
    const menu = model.menu
    const menuFor = menu === null ? null : menuItemsOf(model, menu.target)
    const confirming = model.confirm === null ? undefined : agentById(world, model.confirm)
    const renaming =
      model.renaming === null
        ? undefined
        : model.renaming.id.startsWith("parked:")
          ? (() => {
              const parked = world.parked.find(
                (one) => parkedAddress(one.id) === model.renaming?.id,
              )
              return parked ? parkedTerminal(parked) : undefined
            })()
          : renameTarget(world, model.renaming.id)
    const ofMachine = model.renaming?.id.startsWith("machine:") === true
    // A group of channels being made or renamed, in the same dialog.
    const ofGroup = model.renaming?.id.startsWith("chatgroup") === true
    const newGroup = model.renaming?.id.startsWith("chatgroup-new:") === true
    const renamingTitle = ofGroup
      ? newGroup
        ? "New group"
        : model.renaming!.id.slice("chatgroup:".length)
      : ofMachine
        ? calledOf(world, model.renaming!.id.slice("machine:".length))
        : renaming === undefined
          ? undefined
          : titleOf(renaming)
    const deleting =
      model.deletingBot === null
        ? undefined
        : everyBot(world).find((one) => one.name === model.deletingBot?.name)
    const confirmKids = confirming === undefined ? [] : childrenOf(world, confirming.address)
    const confirmChanges =
      confirming === undefined ? 0 : (world.changes[confirming.address]?.files.length ?? 0)
    // Only a worktree throne made goes with its agent; any other folder is never touched.
    const confirmCheckout = confirming?.labels["throne.checkout"] !== undefined
    const confirmPlain = confirming?.labels["throne.kind"] === "terminal"
    const gone = (what: string) => {
      const loading = !world.fleetLoaded && what === "This agent"
      if (loading)
        return h.div
          .class("view ground flex min-h-full flex-col p-6 max-md:p-3")
          .children(Loading(h, "Loading the agent…"))
      return h.div
        .class("view ground flex min-h-full flex-col p-6 max-md:p-3")
        .children(
          h.div
            .class(
              "gone flex max-w-field flex-col items-start gap-3 rounded-surface border border-line bg-plate p-6",
            )
            .children(
              h.h1.class("view-title text-22 font-medium text-strong").children(`${what} is gone`),
              h.p
                .class("muted text-13 text-muted")
                .children("It was deleted or archived, or the link is old."),
              ButtonLink(h, AppRoute.print(nowRoute), { label: "Back to Now", hook: "button" }),
            ),
        )
    }
    const theme = activeTheme(model)
    const screen = (() => {
      switch (place.kind) {
        case "docs":
          return DocsIndex(h, {
            key: "docs",
            props: { now: model.now, narrow: model.narrow, owners: libraryOwners(model) },
            onEmit: {
              Noticed: ({ text }) => AppMessage.Noticed({ text }),
              OpenedPage: ({ stored, open }) => AppMessage.OpenedLibraryPage({ stored, open }),
            },
          })
        case "doc":
          return DocPage(h, {
            key: place.id,
            props: { id: place.id, now: model.now, narrow: model.narrow },
            onEmit: { Noticed: ({ text }) => AppMessage.Noticed({ text }) },
          })
        case "page":
          return LibraryPage(h, {
            key: `${place.owner}/${place.id}`,
            props: { owner: place.owner, id: place.id },
          })
        case "file":
          return FilePage(h)
        case "claude":
          return ClaudePage(h, {
            key: `claude:${place.chat}`,
            props: {
              chat: place.chat,
              thread: place.thread,
              now: model.now,
              narrow: model.narrow,
              folded: !model.railOpen,
            },
          })
        case "log":
          return LogPage(h, { key: "log", props: { now: model.now } })
        case "webhooks":
          return h.div.class(pageClass).children(
            Bar(h, { title: "Jobs", controls: [JobsTabs(h, "webhooks")] }),
            h.div.class(bodyClass).children(
              missingWords() !== undefined &&
                h.p.class("lists-missing text-12 text-muted").children(missingWords()),
              Webhooks(h, {
                key: "webhooks",
                props: {
                  now: model.now,
                  only: null,
                  linked: true,
                  at: place.at,
                  targets: pushTargets(world),
                },
              }),
            ),
          )
        case "now":
          return NowView(h, together(model))
        case "agents":
          return AgentsList(h, model, place)
        case "bots":
          return BotsList(h, model, place)
        case "setup":
          return SetupPage(h, {
            key: "setup",
            props: {
              painting: xtermTheme(theme, model.appearance.text),
              folders: world.projects.map((one) => one.path),
            },
            onEmit: {
              Changed: () => AppMessage.ChangedSetup(),
              StartedAgent: ({ address }) => AppMessage.CreatedFirstAgent({ address }),
              Left: () => AppMessage.LeftSetup(),
            },
          })
        case "parked": {
          const parked = world.parked.find((one) => one.id === place.id)
          return parked ? ParkedView(h, model, parked) : gone("This done agent")
        }
        case "agent": {
          const terminal = agentById(world, place.id)
          // Just created: its page waits for the fleet to list it rather than saying it is gone.
          const starting =
            model.awaiting !== null && model.awaiting.replaceAll("/", "~") === place.id
          // Finished, not closed: its last screen and a way back, never "gone".
          const ended = terminal || starting ? undefined : endedById(world, place.id)
          return terminal
            ? AgentView(h, model, terminal, place.tab)
            : starting
              ? h.div
                  .class("view ground flex min-h-full flex-col p-6")
                  .children(h.p.class("starting text-13 text-muted").children("Starting…"))
              : ended
                ? ExitedView(h, ended)
                : gone("This agent")
        }
        case "bot": {
          const bot = world.bots.find((one) => one.name === place.name)
          if (!bot)
            return world.botsLoaded
              ? gone("This bot")
              : h.div
                  .class("view ground flex min-h-full flex-col p-6")
                  .children(Loading(h, "Loading the bot…"))
          const botTerminal = terminalOfBot(world.terminals, bot.name)
          const page = botPage(bot.name)
          const state = botState(world, bot)
          // A bot that is not running has no terminal to pick on a phone.
          const pick =
            !chatOnly() && botTerminal !== undefined && state !== "stopped" && state !== "starting"
          const onTerminal = place.tab === "terminal" && (!model.narrow || pick)
          // Its pane: its chat or its terminal, and its tabs beside (its shells, its Files).
          const work =
            place.tab === "chat" || place.tab === "terminal"
              ? PaneWork(h, model, {
                  page,
                  host: botTerminal,
                  mainLabel: onTerminal ? "Terminal" : "Chat",
                  ...(pick ? { view: onTerminal ? "terminal" : "chat" } : {}),
                  main:
                    onTerminal && botTerminal
                      ? Screen(h, model, botTerminal)
                      : BotChat(h, bot.name, BotSession(h, model, bot.name, true)),
                  files: { host: bot.machine ?? null, root: bot.folder },
                })
              : false
          return BotPage(h, {
            // What there is to set of a bot is known with the fleet (machines.ts, `offers`): its settings
            // are drawn anew then, and its chat, where somebody may type by now, stays.
            key:
              place.tab === "chat" || offers("GET bots/:name/env") ? bot.name : `${bot.name} cloud`,
            props: {
              bot,
              tab: place.tab,
              terminal: terminalOfBot(world.terminals, bot.name) ?? null,
              state,
              where: whereOf(bot, world.core),
              reach: reachOf(bot.machine, world.machines),
              narrow: model.narrow,
              folded: botOverflow(model, bot.name),
              pictureRev: model.pictureRev[bot.name] ?? 0,
              remote: (() => {
                const terminal = terminalOfBot(world.terminals, bot.name)
                return terminal ? (model.remote[terminal.address] ?? null) : null
              })(),
              paneShown: paneShown(model, page),
              paneAsks: paneAsks(model, page).length,
              paneBeside: horizontalOf(model.panes[page], model.atLeast1024),
              now: model.now,
              profiles: Object.keys(world.models?.profiles ?? {}),
            },
            slots: {
              work,
            },
            onEmit: {
              OpenedMenu: ({ x, y, folded }) =>
                AppMessage.OpenedMenu({ target: `${folded ? "botf" : "bot"}:${bot.name}`, x, y }),
              ToggledPane: () => AppMessage.ToggledPane({ page }),
              ChangedBot: () => AppMessage.ChangedBot(),
              Noticed: ({ text }) => AppMessage.Noticed({ text }),
              ChangedPicture: () => AppMessage.ChangedPicture({ bot: bot.name }),
              RequestedDelete: () => AppMessage.AskedDeleteBot({ name: bot.name }),
              RequestedFork: () => AppMessage.PressedForkBot({ name: bot.name }),
            },
          })
        }
        case "settings":
          return SettingsView(h, model, place.section, place.row)
        case "connections":
          return ConnectionsView(h, model, place)
        case "jobs":
          return JobsIndex(h, {
            key: "jobs",
            props: {
              tab: place.tab,
              now: model.now,
            },
          })
        case "job":
          return JobPage(h, {
            key: `job:${place.name}`,
            props: { name: place.name, tab: place.tab, now: model.now },
          })
        case "jobNew":
          return JobNew(h, { key: `job-new:${place.starter}`, props: { starter: place.starter } })
        case "run":
          return RunPage(h, {
            key: `run:${place.id}`,
            props: { id: place.id, now: model.now, jobTabs: model.jobTabs },
          })
      }
    })()
    const inside = place.kind === "agent" || place.kind === "bot"
    const prefs = prefsOf(model, theme)
    const wallpaper =
      prefs.backdrop === "none"
        ? undefined
        : theme.wallpapers.find((one) => one.id === prefs.backdrop)
    // Beside a conversation in Claude there is no field.
    const field = prefs.backdrop === FIELD && !inClaude()
    // The backdrop across the whole window: work areas see-through, the scrim raised as text needs.
    const whole = (wallpaper !== undefined || field) && model.appearance.whole !== false
    const dim = field ? fieldDim(theme, prefs.dim) : whole ? wholeDim(theme, prefs.dim) : prefs.dim
    const scrim = `color-mix(in srgb, ${theme.ui.panelBg} ${Math.round(dim * 100)}%, transparent)`
    const opened = model.notice?.open
    const openTerminal = opened
      ? world.terminals.find((one) => one.live && one.address === opened)
      : undefined
    return h.div
      .class(
        "app",
        !model.railOpen && "app-rail-closed",
        inside && "app-inside",
        "flex h-dvh overflow-hidden max-md:flex-col",
      )
      .attr("data-theme", theme.id)
      .attr("data-scheme", theme.scheme)
      .attr("data-fx", prefs.texture === "off" || model.fx.grain === "" ? undefined : prefs.texture)
      .attr("data-backdrop", wallpaper || field ? (whole ? "whole" : "on") : undefined)
      .attr("data-field", field && whole ? "" : undefined)
      .style({
        ...themeVars(theme),
        // Inside Claude the chat keeps the person's sizes, in Claude's face.
        ...chatVars(
          inClaude() ? ownFace(model.appearance.text) : model.appearance.text,
          theme.fonts.sans,
        ),
        colorScheme: theme.scheme === "light" ? "only light" : theme.scheme,
        "--fx-grain": model.fx.grain ? `url("${model.fx.grain}")` : "none",
        "--plate-a": `${Math.round((whole ? (prefs.surface ?? (field ? FIELD_SURFACE[theme.scheme] : SURFACE)) : PLATE) * 100)}%`,
        "--wash-a": `${Math.round((prefs.cover ?? (field ? FIELD_WASH : PICTURE_WASH)) * 100)}%`,
        "--tide-a": String(TIDE * (prefs.tide ?? TIDE_STRENGTH)),
        "--soak-a": `${FIELD_SOAK * 100}%`,
        "--fx-k": String(STRENGTH[prefs.texture] * (theme.scheme === "light" ? 0.6 : 1)),
        backgroundImage: wallpaper
          ? `linear-gradient(${scrim}, ${scrim}), url("${wallpaper.image}")`
          : undefined,
      })
      .children(
        wallpaper?.video !== undefined &&
          model.appearance.motion !== false &&
          // Beside a conversation in Claude the picture stays still.
          !inClaude() &&
          MovingBackdrop(h, wallpaper.video, scrim),
        field &&
          Field(
            h,
            scrim,
            {
              fps: model.appearance.motion === false ? 0 : 12,
              grain: FIELD_GRAIN[prefs.texture],
              pointer: model.appearance.pointer === true,
            },
            // It grows in as throne opens, and is there already when another machine comes forward.
            cameForward(),
          ),
        // The header's and footer's tide and the sidebar's glyphs, over the field and a picture alike.
        whole &&
          prefs.tide !== 0 &&
          h.span
            .key("water")
            .class("hidden")
            .attr("aria-hidden", "true")
            .onMount(PaintWater({ fps: model.appearance.motion === false ? 0 : 12 })),
        // The page root and the browser's bar in this theme (the iOS status bar's strip).
        h.span
          .class("hidden")
          .attr("aria-hidden", "true")
          .onMount(PaintChrome({ color: theme.ui.panelBg, scheme: theme.scheme })),
        // Files pasted or dropped on an ask's answer field (now/answerFiles.ts).
        h.span
          .class("hidden")
          .attr("aria-hidden", "true")
          .onMount(
            AnswerPastes({}).pipe(
              Mount.map(({ field, event }) => AppMessage.PastedAnswerFile({ key: field, event })),
            ),
          ),
        model.railOpen ? Rail(h, model, place) : RailStrip(h, model, place),
        h.main
          .class("main flex min-h-0 min-w-0 flex-1 flex-col")
          .attr("id", "main")
          .children(
            h.div
              .class("main-stage relative min-h-0 flex-1")
              .onMount(EdgeBack())
              .children(
                h.div
                  .class("main-body @container/main h-full overflow-auto")
                  .onMount(pageMotion(model.route))
                  .children(screen),
                Toasts(h, model),
                // Notices sit 12px above the footer (or the tab bar); inside an agent on a phone, above its composer.
                h.div
                  .class(
                    "notice-region pointer-events-none absolute bottom-3 left-4 right-4 z-20 flex flex-col items-start gap-2 max-md:left-3 max-md:right-3",
                    inside && "max-md:bottom-8 max-md:mb-8 max-md:-translate-y-3",
                  )
                  .attr("role", "status")
                  .attr("aria-live", "polite")
                  .children(
                    model.notice !== null &&
                      h.div
                        // Another notice is another element, so it comes in too.
                        .key(`notice-${model.notice.text}`)
                        .class(
                          "notice pointer-events-auto flex min-w-0 max-w-dialog items-center gap-4 rounded-surface border bg-surface-deep py-1 pl-3 pr-2 text-13 shadow-float",
                          model.notice.error
                            ? "notice-error border-bad text-bad"
                            : "border-faint text-strong",
                        )
                        .children(
                          h.span.class("notice-text min-w-0 py-1").children(model.notice.text),
                          h.span.class("flex flex-none items-center gap-2").children(
                            openTerminal !== undefined &&
                              h.a
                                .class(noticeActionClass)
                                .attr(
                                  "href",
                                  AppRoute.print(
                                    botOf(openTerminal) === null
                                      ? agentRoute(idOf(openTerminal))
                                      : botRoute(botOf(openTerminal) ?? "", "chat"),
                                  ),
                                )
                                .children("Open"),
                            (model.notice.reopen !== undefined ||
                              model.notice.restoreTheme !== undefined ||
                              model.notice.undo.some(
                                (id) => model.held[String(id)] !== undefined,
                              )) &&
                              h.button
                                .class(noticeActionClass)
                                .attr("type", "button")
                                .on("click", AppMessage.ClickedUndo())
                                .children("Undo"),
                          ),
                        ),
                  ),
              ),
            UsageFooter(h, model),
          ),
        // A phone's usage, on every page, right above its tab bar.
        model.narrow && UsageStrip(h, model),
        TabBar(h, model, place),
        menu !== null &&
          menuFor !== null &&
          menuFor.items.length > 0 &&
          RowMenu(h, {
            key: `menu-${menu.n}`,
            x: menu.x,
            y: menu.y,
            keys: menu.keys,
            label: menuFor.label,
            items: menuFor.items,
            onChose: (id) => AppMessage.ChoseMenu({ target: menu.target, id }),
            onDismissed: AppMessage.DismissedMenu({ n: menu.n }),
          }),
        PeekView(
          h,
          model.peek,
          peekShown(h, model),
          whole && field
            ? Field(
                h,
                scrim,
                {
                  fps: model.appearance.motion === false ? 0 : 12,
                  grain: FIELD_GRAIN[prefs.texture],
                  pointer: false,
                },
                true,
              )
            : whole &&
                wallpaper !== undefined &&
                h.div
                  .key("peek-picture")
                  .class("peek-picture")
                  .attr("aria-hidden", "true")
                  .style({
                    backgroundImage: `linear-gradient(${scrim}, ${scrim}), url("${wallpaper.image}")`,
                  }),
        ),
        Help(h, model.help, model.helpQuery, hasTerminals()),
        Inbox(h, model),
        MeetingDetails(h, model),
        model.creator.n > 0 &&
          Creator(h, {
            key: `creator-${model.creator.n}`,
            props: {
              open: model.creator.open,
              kind: model.creator.kind,
              preset: model.creator.preset,
              lastKind: model.creator.last,
              projects: world.projects,
              things: throneMentions(world, ""),
              asked: model.creator.asked,
              projectsLoaded: world.projectsLoaded !== false,
              machines: [
                {
                  name: world.core,
                  label: `${world.core || "this machine"} (this machine)`,
                  ready: true,
                },
                ...world.machines.map((machine) => ({
                  name: machine.name,
                  label: machine.name,
                  ready: machine.state === "connected",
                })),
              ],
              profiles: world.models?.profiles ?? {},
              providers: world.providers,
              opened: model.creator.opened,
              refused: model.creator.problem,
              busy: model.creator.busy,
              made: model.creator.made,
            },
            onEmit: {
              Changed: ({ change }) => AppMessage.ChangedCreatorPicks({ change }),
              Closed: () => AppMessage.ClosedCreator(),
              Created: (created) => AppMessage.CreatedAgent(created),
            },
          }),
        model.palette &&
          Palette(h, {
            key: "palette",
            props: {
              items: paletteItems(held),
              loading: !world.fleetLoaded,
            },
            onEmit: {
              Chose: ({ id }) => AppMessage.ChosePalette({ id }),
              Dismissed: () => AppMessage.DismissedPalette(),
            },
          }),
        linkControls()?.feedback !== undefined &&
          Feedback(h, {
            key: "feedback",
            props: { open: model.feedback, page: placeOf(model.route).kind },
            onEmit: { Closed: () => AppMessage.ClosedFeedback() },
          }),
        Modal(h, {
          key: "chat-image",
          open: model.chatImage !== null,
          onClose: AppMessage.ClosedChatImage(),
          popupClass: "chat-image-full relative w-auto max-w-[min(96vw,1600px)] p-2",
          content: (dialog) =>
            model.chatImage === null
              ? []
              : [
                  dialog.title(h.h2.class("sr-only")).children("Image"),
                  h.img
                    .class("block max-h-[88dvh] max-w-full object-contain")
                    .attr("src", model.chatImage)
                    .attr("alt", "Image from the chat"),
                  dialog
                    .close(
                      h.button.class(
                        "chat-image-close absolute top-2 right-2 rounded-input bg-surface-deep/80 px-2 py-1 text-12 text-strong",
                      ),
                    )
                    .children("Close"),
                ],
        }),
        Modal(h, {
          key: "rename",
          open: renamingTitle !== undefined && model.renaming?.inline !== true,
          onClose: AppMessage.CancelledRename(),
          popupClass: "rename w-field p-6",
          content: (dialog) =>
            h.form
              .class("flex flex-col gap-4")
              .on("submit", AppMessage.SubmittedRename(), { preventDefault: true })
              .children(
                dialog
                  .title(h.h2.class("text-18 font-medium text-strong wrap-anywhere"))
                  .children(newGroup ? "New group" : `Rename ${renamingTitle ?? ""}`),
                h.div.class("relative").children(
                  dialog
                    .initialFocus(
                      h.input.class(
                        "rename-input h-control w-full rounded-input border border-input bg-fill px-3 text-14 text-strong hover:border-input-hover",
                        "pr-9",
                      ),
                    )
                    .attr("type", "text")
                    .attr("aria-label", ofMachine || ofGroup ? "Name" : "Title")
                    .attr("maxlength", ofMachine || ofGroup ? "60" : "80")
                    .attr("value", model.renaming?.draft ?? "")
                    // A shell's starts empty: its name now, faint, as the hint.
                    .attr("placeholder", newGroup ? "Commercial" : (renamingTitle ?? ""))
                    .on("input", ({ value }) => AppMessage.TypedRename({ text: value })),
                  !ofMachine &&
                    !ofGroup &&
                    NameWithAi(h, renamingTitle ?? "it").on("click", AppMessage.NamedWithAi()),
                ),
                h.p
                  .class("text-12 text-muted")
                  .children(
                    ofGroup
                      ? "Channels in a group sit together under it in the sidebar."
                      : ofMachine
                        ? "Leave it empty for the name it gives itself."
                        : "Leave it empty to show the title its program sets.",
                  ),
                h.div.class("flex flex-wrap gap-2").children(
                  h.button
                    .class("button button-primary", buttonClass("primary"))
                    .attr("type", "submit")
                    .children(newGroup ? "Create" : "Rename"),
                  dialog
                    .close(h.button.class("button", buttonClass("secondary")))
                    .children("Cancel"),
                ),
              ),
        }),
        Modal(h, {
          key: "confirm",
          open: confirming !== undefined,
          onClose: AppMessage.CancelledConfirm(),
          popupClass: "confirm w-field p-6",
          content: (dialog) =>
            confirming === undefined
              ? []
              : [
                  dialog
                    .title(
                      h.h2.class("confirm-title text-18 font-medium text-strong wrap-anywhere"),
                    )
                    .children(`${endLabel(confirming)} ${titleOf(confirming)}?`),
                  confirmChanges > 0 &&
                    !confirmCheckout &&
                    h.p
                      .class("confirm-text mt-2 text-13 wrap-anywhere")
                      .children(
                        `Its folder has uncommitted changes in ${confirmChanges} ${confirmChanges === 1 ? "file" : "files"}. Closing only ends the terminal; the folder stays as it is.`,
                      ),
                  // Deleting a worktree agent deletes its folder: say so, and what is lost with it.
                  confirmCheckout &&
                    h.p
                      .class("confirm-text mt-2 text-13 wrap-anywhere")
                      .children(
                        "It ends and does not go to Done, and its folder ",
                        h.span
                          .class("mono font-mono text-12")
                          .children(confirming.labels["throne.checkout"] ?? confirming.cwd ?? ""),
                        " is deleted.",
                        confirmChanges > 0
                          ? h.strong
                              .class("text-bad font-medium")
                              .children(
                                ` Its ${confirmChanges} uncommitted ${confirmChanges === 1 ? "change is" : "changes are"} lost.`,
                              )
                          : "",
                        " Commits not on main stay on its branch.",
                      ),
                  !confirmCheckout &&
                    confirmChanges === 0 &&
                    confirmKids.length === 0 &&
                    h.p
                      .class("confirm-text mt-2 text-13 wrap-anywhere")
                      .children(
                        confirmPlain
                          ? "Its terminal ends."
                          : "Its terminal ends and it does not go to Done; its conversation stays on disk.",
                      ),
                  confirmKids.length > 0 &&
                    h.p
                      .class("confirm-text mt-2 text-13 wrap-anywhere")
                      .children(
                        `It has ${confirmKids.length === 1 ? "a terminal" : `${confirmKids.length} terminals`} running beside it: `,
                        h.span
                          .class("mono font-mono text-12")
                          .children(confirmKids.map(titleOf).join(", ")),
                        ". Close them too?",
                      ),
                  h.div.class("confirm-actions mt-4 flex flex-wrap gap-2").children(
                    h.button
                      .class("button button-primary", buttonClass("primary"))
                      .attr("type", "button")
                      .on("click", AppMessage.ConfirmedClose({ id: idOf(confirming) }))
                      .children(
                        confirmKids.length > 0
                          ? `${endLabel(confirming)} all`
                          : confirmCheckout
                            ? "Delete with its folder"
                            : endLabel(confirming),
                      ),
                    confirmKids.length > 0 &&
                      h.button
                        .class("button", buttonClass("secondary"))
                        .attr("type", "button")
                        .on("click", AppMessage.ConfirmedCloseOnly({ id: idOf(confirming) }))
                        .children(
                          confirmPlain ? "Close this terminal only" : "Delete the agent only",
                        ),
                    dialog
                      .initialFocus(
                        dialog.close(h.button.class("button", buttonClass("secondary"))),
                      )
                      .children("Cancel"),
                  ),
                ],
        }),
        // One dialog for every Delete of a bot: its row's menu and its Settings' Delete bot….
        // What it says is what delete_bot does: throne stops it and forgets it, nothing else.
        Modal(h, {
          key: "delete-bot",
          open: deleting !== undefined,
          onClose: AppMessage.CancelledDeleteBot(),
          popupClass: "confirm delete-bot w-field p-6",
          content: (dialog) =>
            deleting === undefined || model.deletingBot === null
              ? []
              : [
                  dialog
                    .title(
                      h.h2.class("confirm-title text-18 font-medium text-strong wrap-anywhere"),
                    )
                    .children(`Delete ${shownName(deleting.name)}?`),
                  h.p
                    .class("confirm-text mt-2 text-13 wrap-anywhere")
                    .children(
                      botState(world, deleting) !== "stopped" &&
                        h.span
                          .class("delete-running")
                          .children("It is running: deleting stops it first. "),
                      "throne forgets it. Its folder ",
                      h.span.class("mono font-mono text-12").children(deleting.folder),
                      ` on ${whereOf(deleting, world.core)} stays as it is, with its instructions, skills and fnox secrets; its chat inbox and conversation stay in throne's chat, and its sessions in Claude Code's history.`,
                    ),
                  model.deletingBot.error !== null &&
                    h.p
                      .class("confirm-error mt-2 text-13 text-bad wrap-anywhere")
                      .attr("role", "alert")
                      .children(
                        `Could not delete ${shownName(deleting.name)}: ${model.deletingBot.error}`,
                      ),
                  h.div.class("confirm-actions mt-4 flex flex-wrap gap-2").children(
                    Button(h, {
                      kind: "danger",
                      label: model.deletingBot.busy ? "Deleting…" : "Delete",
                      pending: model.deletingBot.busy,
                      hook: "delete-bot-confirm",
                    }).on("click", AppMessage.ConfirmedDeleteBot({ name: deleting.name })),
                    dialog
                      .initialFocus(
                        dialog.close(h.button.class("button", buttonClass("secondary"))),
                      )
                      .disabled(model.deletingBot.busy)
                      .children("Cancel"),
                  ),
                ],
        }),
      )
  },
})

/** Whom a push can go to beside Duet and Claude projects: every bot, and the person's own agents. */
const pushTargets = (world: AppModel["world"]) => [
  ...world.bots.map((one) => ({ id: `bot:${one.name}`, label: one.name })),
  ...ownAgents(world)
    .filter((one) => !isTerminal(one))
    .map((one) => ({
      id: `agent:${one.address}`,
      label: `${rowTitleOf(one)} (${one.address})`,
    })),
]

/** The Library's index or one of its documents. */
const isLibrary = (place: { readonly kind: string }) =>
  place.kind === "docs" || place.kind === "doc" || place.kind === "page"

/** Where a pane's page is: its agent's or its bot's route, while it is there. */
const libraryPageRoute = (model: AppModel, page: string): AppRoute | null => {
  if (hostOf(model.world, page) === undefined) return null
  return page.startsWith("bot:") ? botRoute(page.slice(4)) : agentRoute(page)
}

/** The agents and bots whose pages are there, each with the pages its tabs show, for the Library. */
const libraryOwners = (model: AppModel): ReadonlyArray<LibraryOwner> => {
  const pages = new Set([
    ...Object.keys(model.panes),
    ...model.world.terminals.filter((one) => one.live).map(pageOf),
  ])
  return [...pages].flatMap((page) => {
    const route = libraryPageRoute(model, page)
    const host = hostOf(model.world, page)
    if (route === null || host === undefined) return []
    const open = paneTabs(model, page).flatMap((tab) => {
      const id = pageIdOf(tab)
      return id === null ? [] : [id]
    })
    return [
      {
        page,
        owner: page.startsWith("bot:") ? page.slice(4) : titleOf(host),
        href: href(route),
        open,
      },
    ]
  })
}

/**
 * The panes throne keeps, read as the page loads, each merged under what this
 * page changed before the read came: its own changes stay as made.
 */
const keptPanes = (
  kept: Readonly<Record<string, PaneKept>>,
  here: Readonly<Record<string, Pane>>,
): Record<string, Pane> => {
  const read = (one: PaneKept): Pane => {
    const { file, ...rest } = one
    return file === undefined
      ? rest
      : { ...rest, file: { seq: 1, path: file.path, line: file.line ?? null } }
  }
  const pages = new Set([...Object.keys(kept), ...Object.keys(here)])
  return Object.fromEntries(
    [...pages].map((page) => [
      page,
      { ...(kept[page] === undefined ? {} : read(kept[page])), ...here[page] },
    ]),
  )
}

/**
 * Recover opens missed while the Files stream was down, not another device's
 * layout or tab switches. Closing a tab keeps its page metadata locally, so
 * a poll in flight cannot bring it back unless the agent opened it again.
 */
const catchUpPages = (model: AppModel, kept: Readonly<Record<string, PaneKept>> | undefined) => {
  let next = model
  for (const page in kept) {
    const pane = kept[page]!
    if (!pane.pages) continue
    const known = model.panes[page]?.pages
    let latest: string | undefined
    // Oldest first, so the newest ends up at the far left.
    for (const [id, opened] of Object.entries(pane.pages).toSorted(
      ([, a], [, b]) => (a.openedAt ?? 0) - (b.openedAt ?? 0),
    )) {
      if (opened.openedAt === undefined || opened.openedAt <= (known?.[id]?.openedAt ?? -1))
        continue
      const tab = pageTab(id)
      if (latest === undefined || opened.openedAt >= pane.pages[latest]!.openedAt!) latest = id
      next = showTab(next, page, tab, {
        pages: { ...next.panes[page]?.pages, [id]: opened },
      }).next
    }
    if (latest !== undefined && next.panes[page]?.selected !== pageTab(latest))
      next = withPane(next, page, { selected: pageTab(latest) })
  }
  return next.panes
}

/** What a rename starts from: a shell's nothing (its name is the hint), an agent's its title. */
const renameDraft = (terminal: Terminal): string => (isTerminal(terminal) ? "" : titleOf(terminal))

/** What a rename names: an agent by its id, or a child terminal (`child:` and its address). */
const renameTarget = (world: AppModel["world"], id: string): Terminal | undefined =>
  id.startsWith("child:")
    ? world.terminals.find((one) => one.live && one.address === id.slice("child:".length))
    : agentById(world, id)

const without = (marks: Readonly<Record<string, number>>, terminal: string, turn: number) =>
  marks[terminal] === turn
    ? Object.fromEntries(Object.entries(marks).filter(([address]) => address !== terminal))
    : marks

/** Whether any ask the shell holds is still open: kept for tests and the palette. */
export const openAskCount = (model: AppModel): number => openAsks(shownWorld(model).asks).length
