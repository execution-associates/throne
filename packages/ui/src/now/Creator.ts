import { says as offered } from "../machines/machines.ts"
import { whoseName } from "../machines/whose.ts"
import { Command, Component, Mount, Subscription, UiSchema, type View } from "effect/ui"
import { Html, HtmlCommand } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { Icon } from "../icons.ts"
import { ModelProfile, Project, Provider } from "@throne/protocol"
import { request } from "../api.ts"
import { EffortSelect } from "../ui/EffortSelect.ts"
import {
  availableDefault,
  effortName,
  effortsFor,
  modelName as ownModelName,
} from "../domain/effort.ts"
import * as client from "../client.ts"
import { Switch } from "../ui.ts"
import { unopened, unreadable } from "../linux/says.ts"
import { beginAnew } from "../linux/shell.ts"
import { Button, buttonClass } from "../ui/Button.ts"
import { Loading } from "../ui/Loading.ts"
import { cx } from "../ui/cx.ts"
import { FocusAndSelect } from "../ui/HeaderBar.ts"
import { type DialogParts, Modal } from "../ui/Modal.ts"
import { Picker as PickerField } from "../ui/Picker.ts"
import { harnessName, ownName, ModelPicker, readRunner, runnerValue } from "../ui/ModelPicker.ts"
import { areaClass, fieldClass } from "../ui/Field.ts"
import { fuzzy } from "../shell/Palette.ts"
import { pastedFile, uploadPaste } from "../terminal/clipboard.ts"
import {
  addFiles,
  AnswerFileEvent,
  DraftFile,
  dropFile,
  type FileSegment,
  fileSegments,
  namePaths,
  pastedPaths,
  readFiles,
  resolveFiles,
  sendFiles,
} from "./answerFiles.ts"
import { imagePaths, isImagePath } from "../domain/images.ts"
import { effortLevels } from "../domain/session.ts"
import {
  DraftMentions,
  draftSegments,
  harnessOf,
  insertMention,
  mainModel,
  mapMentions,
  matchMentions,
  Mention,
  mentionAt,
  mentionBefore,
  type Segment,
  MentionQuery,
  modelsIn,
  modelSource,
  modelValue,
  repoMentions,
  repoPath,
  reposIn,
  toDraft,
  toSent,
  unpickedRepo,
} from "../domain/mentions.ts"
import { loadMentionModels } from "../domain/mentionModels.ts"
import {
  MentionList,
  mentionListId,
  RevealMention,
  ScrollsWithField,
  Words,
} from "../ui/Mentions.ts"
import { inCloud, linked } from "../linked/marker.ts"

// Machine overrides belong to one launch. Only Settings changes the saved machine.
// An agent's prompt says where it works: a repository named in it with "@" makes a
// Git agent, and none a Scratch one, in a new empty folder. Of several it gets a
// worktree each, linked from such a folder. A model named fixes the harness, since
// it is Claude Code's or omp's, and one the prompt opens or closes with runs the agent.

export const AgentKind = Schema.Literals(["git", "scratch", "terminal"])
export type AgentKind = typeof AgentKind.Type

const ProjectDefaults = Schema.Record(
  Schema.String,
  Schema.Struct({
    base: Schema.optionalKey(Schema.String),
    prefix: Schema.optionalKey(Schema.String),
  }),
)

const BranchesAnswer = Schema.Struct({
  current: Schema.String,
  branches: Schema.Array(Schema.String),
})

/** A project's branches, for Base branch: what it is on, then the rest, newest first. */
export const LoadBranches = Command.make(
  "creator/LoadBranches",
  { args: { project: Schema.String } },
  ({ project }) =>
    Effect.promise(async () => {
      const answer = await request(
        "GET",
        `/api/projects/branches?project=${encodeURIComponent(project)}`,
      )
      if (!answer.ok) return Component.noop
      try {
        const { current, branches } = Schema.decodeUnknownSync(BranchesAnswer)(answer.body)
        return CreatorMessage.LoadedBranches({ project, current, branches })
      } catch {
        return Component.noop
      }
    }),
)

const BranchStatus = Schema.Struct({
  branch: Schema.NullOr(Schema.String),
  upstream: Schema.NullOr(Schema.String),
  behind: Schema.Number,
  ahead: Schema.Number,
})

/**
 * Where the local branch a new agent starts from stands against its upstream
 * (the server fetches it first): `base` empty is the branch the repository is on.
 */
export const LoadBranchStatus = Command.make(
  "creator/LoadBranchStatus",
  { args: { project: Schema.String, base: Schema.String } },
  ({ project, base }) =>
    Effect.promise(async () => {
      const answer = await request(
        "GET",
        `/api/projects/branch-status?project=${encodeURIComponent(project)}${base === "" ? "" : `&base=${encodeURIComponent(base)}`}`,
      )
      if (!answer.ok) return Component.noop
      try {
        const status = Schema.decodeUnknownSync(BranchStatus)(answer.body)
        return CreatorMessage.LoadedBranchStatus({ project, base, ...status })
      } catch {
        return Component.noop
      }
    }),
)

/** omp's models (that machine's config) and thinking levels, for its Model and Thinking effort. */
export const LoadHarnesses = Command.make(
  "creator/LoadHarnesses",
  { args: { machine: Schema.String } },
  ({ machine }) =>
    Effect.promise(async () => {
      const read = await client.loadHarnesses(machine)
      const own = read.ok ? read.value.find((one) => one.id === "claude-sdk") : undefined
      if (own) return CreatorMessage.LoadedOwn({ own })
      const omp = read.ok ? read.value.find((one) => one.id === "omp") : undefined
      return omp
        ? CreatorMessage.LoadedHarnesses({
            machine,
            models: [...omp.models],
            aliases: { ...omp.aliases },
            efforts: [...omp.effortLevels],
            presets: [...(omp.presets ?? [])],
          })
        : Component.noop
    }),
)

const Readers = Schema.Struct({ decision: Schema.Boolean, endpoint: Schema.Boolean })

/** Asks throne's decision model, or its naming one, what the prompt says of how to start it; nothing when it cannot. */
export const ReadPrompt = Command.make(
  "creator/ReadPrompt",
  {
    args: {
      key: Schema.String,
      prompt: Schema.String,
      repositories: Schema.Array(Schema.String),
      helpers: Schema.Array(Schema.String),
      readers: Schema.optionalKey(
        Schema.Struct({
          decision: Schema.optionalKey(Schema.Boolean),
          endpoint: Schema.optionalKey(Schema.Boolean),
        }),
      ),
    },
    // The newest question is the one that counts.
    mode: "switch",
  },
  ({ key, ...body }) =>
    Effect.promise(async () => {
      const read = await client.readPrompt(body)
      return CreatorMessage.HeardPrompt({ key, says: read.ok ? read.value.says : null })
    }),
)

/** Ends the wait of a Create that came before the prompt was read: it goes without, whatever is wrong. */
export const StopHolding = Command.make(
  "creator/StopHolding",
  { args: { hold: Schema.Number }, mode: "switch" },
  ({ hold }) =>
    Effect.sleep(longestHold).pipe(Effect.map(() => CreatorMessage.HeldLongEnough({ hold }))),
)

/** The browser's shell begins with an empty disk, and the terminal is asked for again. */
export const BeginAnew = Command.make("creator/BeginAnew", {}, () =>
  Effect.sync(() => {
    beginAnew()
    return CreatorMessage.Submitted()
  }),
)

/** Create again, once what held it has come. */
export const Resubmit = Command.make("creator/Resubmit", {}, () =>
  Effect.succeed(CreatorMessage.Submitted()),
)

/** The models "@" offers, for the harness and machine picked. */
export const LoadModels = Command.make(
  "creator/LoadModels",
  { args: { source: Schema.String } },
  ({ source }) =>
    Effect.promise(async () =>
      CreatorMessage.LoadedModels({ source, models: [...(await loadMentionModels(source))] }),
    ),
)

/** Reads throne's defaults as the dialog opens, so one set over MCP shows here too. */
export const LoadAgentDefaults = Command.make("creator/LoadAgentDefaults", {}, () =>
  Effect.promise(async () => {
    const read = await client.loadAgentDefaults()
    return read.ok
      ? CreatorMessage.LoadedDefaults({ defaults: read.value })
      : CreatorMessage.DefaultsFailed()
  }),
)

const DraftAnswer = Schema.Struct({ draft: Schema.optionalKey(Schema.String) })

/** The prompt typed last and not yet sent, which throne keeps for every browser and device. */
export const LoadDraft = Command.make("creator/LoadDraft", {}, () =>
  Effect.promise(async () => {
    const answer = await request("GET", "/api/ui-state")
    if (!answer.ok) return Component.noop
    try {
      const { draft } = Schema.decodeUnknownSync(DraftAnswer)(answer.body)
      return CreatorMessage.LoadedDraft({ draft: draft ?? "" })
    } catch {
      return Component.noop
    }
  }),
)

/** Keeps the prompt as the draft; an empty one clears it. */
export const SaveDraft = Command.make(
  "creator/SaveDraft",
  { args: { draft: Schema.String } },
  ({ draft }) =>
    Effect.promise(async () => {
      await request("PATCH", "/api/ui-state", { draft: draft === "" ? null : draft })
      return Component.noop
    }),
)

/** How long typing pauses before the prompt is read for what it says of the settings. */
const readPause = "500 millis"
/** The longest a Create waits for that. */
const longestHold = "3 seconds"

/** How long typing pauses before the prompt is kept as the draft. */
const draftPause = "700 millis"

const slugify = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")

/**
 * ⌘Enter creates, from anywhere in the form. A press goes to the innermost element
 * that listens and no further, so a field with keys of its own asks this too.
 */
const submitKey = ({ key, meta, ctrl }: Html.KeyPayload) =>
  key === "Enter" && (meta || ctrl) ? CreatorMessage.Submitted() : undefined

/** The prompt's first line, which titles the agent: as `promptTitle` does today. */
export const promptTitle = (text: string): string =>
  text
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "") ?? ""

/**
 * A branch or folder name from a title: its first four words, and a short suffix that keeps it unique.
 * Paths (a dropped image's) are skipped and the slug is capped, since the server takes a scratch
 * folder name of at most 64 characters.
 */
export const generateName = (title: string, suffix: string): string => {
  const words = title
    .trim()
    .split(/\s+/)
    .filter((word) => !word.includes("/"))
  const slug = slugify(words.slice(0, 4).join(" ")).slice(0, 40).replace(/-+$/, "")
  return slug ? `${slug}-${suffix}` : ""
}

export const Machine = Schema.Struct({
  name: Schema.String,
  label: Schema.String,
  ready: Schema.Boolean,
})

const CreatorProps = Schema.Struct({
  /** Open while the App says so; closing hands focus back to the opener. */
  open: Schema.Boolean,
  kind: AgentKind,
  /** A project the opener asked for ("New agent in throne"); empty for the default one. */
  preset: Schema.String,
  /** The opener asked for the kind picked last: throne's default kind wins once it is read. */
  lastKind: Schema.Boolean,
  projects: Schema.Array(Project),
  /** The running agents, bots and machines "@" offers. */
  things: Schema.Array(Mention),
  /** Counts ⌘⇧O and ⌘⇧P pressed while it is open: each asks for `kind`. */
  asked: Schema.Number,
  /** Whether throne has answered for the projects yet (absent: it has). */
  projectsLoaded: Schema.optionalKey(Schema.Boolean),
  machines: Schema.Array(Machine),
  profiles: Schema.Record(Schema.String, ModelProfile),
  providers: Schema.Array(Provider),
  /** When it opened: picks the placeholder and the names' suffix. */
  opened: Schema.Number,
  /** What the server said when it refused the last Create. */
  refused: Schema.NullOr(Schema.String),
  /** A Create on its way to the server. */
  busy: Schema.Boolean,
  /** Counts what started from this opening with "Go to" off: each one clears the prompt. */
  made: Schema.Number,
})

const Harness = Schema.Literals(["claude", "omp", "claude-sdk"])

/** One of several repositories: its worktree's start, and that start against its upstream. */
const Tree = Schema.Struct({
  project: Schema.String,
  base: Schema.String,
  branches: Schema.Array(Schema.String),
  current: Schema.String,
  status: Schema.NullOr(Schema.Struct({ base: Schema.String, ...BranchStatus.fields })),
})
type Tree = typeof Tree.Type

const CreatorModel = Schema.Struct({
  prompt: Schema.String,
  /** What the prompt's @ names stand for, the one being typed, and the models offered for it. */
  mentions: DraftMentions,
  mention: Schema.NullOr(MentionQuery),
  /** The files its "[Image 1]" shorthand stands for. */
  files: Schema.Array(DraftFile),
  /** The row of the @ list whose tip shows. */
  tip: Schema.NullOr(Schema.String),
  /** Claude Code's, and omp's with the machine they were read from. */
  models: Schema.Struct({
    claude: Schema.Array(Mention),
    omp: Schema.Array(Mention),
    ompSource: Schema.String,
  }),
  /** The repository it works in: the one the prompt names, or of several the home; else empty (`placed`). */
  project: Schema.String,
  /** Of several, the one picked by hand to work in; empty for a folder that links to them all. */
  home: Schema.NullOr(Schema.String),
  /** The several it names but the home: what each one's worktree starts from, and where that stands. */
  trees: Schema.Array(Tree),
  /** What the form chose to run it on, while a model in the prompt says otherwise. */
  chosen: Schema.NullOr(
    Schema.Struct({
      harness: Harness,
      ompModel: Schema.String,
      ompEffort: Schema.String,
      ompPreset: Schema.String,
      extraArgs: Schema.String,
    }),
  ),
  /** What the prompt says of the settings, `home` as a path, and the prompt it was read from. */
  says: Schema.NullOr(client.PromptSays),
  readFor: Schema.String,
  /** Who may read it: what Settings say, until changed here for this launch. */
  readers: Readers,
  readersSetting: Readers,
  /** The settings set by hand, which what the prompt says leaves alone. */
  byHand: Schema.Array(Schema.String),
  /** Create was pressed before the prompt was read: it goes once it is. */
  holding: Schema.Boolean,
  /** Counts the holds, so the end of one is not taken for a later one's. */
  holds: Schema.Number,
  /** The answer to a branch behind, while the Create it was given for goes through. */
  update: Schema.NullOr(Schema.Boolean),
  /** Models that went back to words, since the harness picked cannot run them. */
  dropped: Schema.Array(Schema.String),
  /** @ names that are a repository's and were kept as plain words. */
  plain: Schema.Array(Schema.String),
  /** The repository the dialog put in the prompt itself: alone there, it is no draft. */
  prefilled: Schema.String,
  /** The last Git agent's repository, from throne's defaults. */
  lastProject: Schema.String,
  filter: Schema.String,
  picking: Schema.Boolean,
  highlighted: Schema.Number,
  base: Schema.String,
  worktree: Schema.Boolean,
  machine: Schema.String,
  defaultMachine: Schema.String,
  terminalMachine: Schema.String,
  defaultsState: Schema.Literals(["loading", "loaded", "failed"]),
  profile: Schema.String,
  /** What it runs, and omp's model and thinking level (empty: omp's own). */
  harness: Harness,
  /** Settings' harness, and the flags kept for it. */
  defaultHarness: Schema.Literals(["claude", "omp", "claude-sdk"]),
  defaultArgs: Schema.String,
  ompModel: Schema.String,
  ompEffort: Schema.String,
  /** omp's models on the picked machine (its role aliases first) and its thinking levels. */
  ompModels: Schema.Array(Schema.String),
  /** Set where throne runs agents of its own alone: what they can be. */
  own: Schema.optionalKey(client.Harness),
  /** What each of that machine's omp roles (@slow) resolves to. */
  ompAliases: Schema.Record(Schema.String, Schema.String),
  ompEfforts: Schema.Array(Schema.String),
  /** Launch-only selection, available presets, and any explicitly configured picker default. */
  ompPreset: Schema.String,
  ompPresets: Schema.Array(Schema.String),
  presetDefault: Schema.String,
  advanced: Schema.Boolean,
  prefix: Schema.String,
  branch: Schema.String,
  /** A terminal's command (empty: the login shell) and its name (empty: the command). */
  command: Schema.String,
  name: Schema.String,
  /** A terminal's folder (empty: the home folder). Its own: an agent's project is never carried over. */
  folder: Schema.String,
  /** Each project's saved base and prefix, by repository path, from throne's defaults. */
  projectDefaults: ProjectDefaults,
  /** The picked project's branches, newest first, and the one it is on. */
  branches: Schema.Array(Schema.String),
  current: Schema.String,
  /** The start's local branch against its upstream, for the project and base it was asked for. */
  status: Schema.NullOr(
    Schema.Struct({ project: Schema.String, base: Schema.String, ...BranchStatus.fields }),
  ),
  /** Create was pressed with that branch behind: it waits for Update first or Create anyway. */
  asking: Schema.Boolean,
  /** What the person set by hand before the defaults came: those stay. */
  touched: Schema.Array(Schema.String),
  /** What the person changed in this opening (not what a harness switch reset): saved as the defaults. */
  changed: Schema.Array(Schema.String),
  /** Why the last pasted, dropped or chosen file could not go. */
  pasteNote: Schema.NullOr(Schema.String),
  /** Files on their way to the agent's machine: shown with a spinner, and Create waits for them. */
  uploading: Schema.Number,
  /** Advanced, as today's throne: start in plan mode (claude, omp), one agent only. */
  planMode: Schema.Boolean,
  /** Tell it to archive itself once its task is done (Claude Code on this machine). Every opening starts off. */
  archiveWhenFinished: Schema.Boolean,
  /** Name it from its prompt with throne's titling model; starts at Settings' value. */
  autoTitle: Schema.Boolean,
  /** Settings' value, so only a change is sent. */
  autoTitleSetting: Schema.Boolean,
  /** Extra CLI flags, one line; remembered as the next dialog's. */
  extraArgs: Schema.String,
  /**
   * Go to what it creates once it starts. Off, the dialog stays open after each
   * Create for the next one. Every opening starts with it on.
   */
  openAfter: Schema.Boolean,
  /** Files uploaded to the agent's machine for it, by path; named to it after the prompt. */
  attachments: Schema.Array(Schema.String),
  /**
   * The draft throne keeps of the prompt: whether it has been read yet (nothing
   * is saved before, so an empty opening cannot wipe it), what throne holds now,
   * and a count of the prompt's edits, which restarts the pause before a save.
   */
  draftLoaded: Schema.Boolean,
  savedDraft: Schema.String,
  /** The draft as the form itself put it on opening: not the person's edit, so not kept as one. */
  asOpened: Schema.String,
  edits: Schema.Number,
})
type CreatorModel = typeof CreatorModel.Type

export const CreatorMessage = UiSchema.TaggedEnum({
  Cancelled: {},
  /** Typing paused on a prompt not read yet; and what it says, for the prompt `key` names. */
  PausedToRead: {},
  HeldLongEnough: { hold: Schema.Number },
  HeardPrompt: { key: Schema.String, says: Schema.NullOr(client.PromptSays) },
  /** ⌘⇧O or ⌘⇧P with the dialog open. */
  AskedKind: {},
  UpdatedPrompt: { value: Schema.String, caret: Schema.NullOr(Schema.Number) },
  MovedCaret: { caret: Schema.NullOr(Schema.Number) },
  LoadedModels: { source: Schema.String, models: Schema.Array(Mention) },
  HighlightedMention: { index: Schema.Number },
  PickedMention: { mention: Mention },
  ClosedMentions: {},
  ChangedTip: { tip: Schema.NullOr(Schema.String) },
  ErasedMention: { start: Schema.Number, end: Schema.Number },
  /** Where it works, from the form: a repository's path, or empty for a new folder. */
  PickedHome: { path: Schema.String },
  /** One of several repositories: what its worktree starts from, or taken out of the prompt. */
  PickedTreeBase: { project: Schema.String, value: Schema.String },
  RemovedTree: { project: Schema.String },
  /** The repository a typed name meant; empty keeps it as words. */
  ResolvedRepo: { path: Schema.String },
  LoadedDraft: { draft: Schema.String },
  /** Typing paused: the prompt is kept as the draft. */
  PausedTyping: {},
  /** Files pasted or dropped into the prompt: on their way, then each one landed or refused. */
  PastedFile: { event: AnswerFileEvent },
  FocusedProject: {},
  BlurredProject: {},
  UpdatedFilter: { value: Schema.String },
  PressedProjectKey: { key: Schema.String },
  PickedProject: { path: Schema.String },
  PickedBase: { value: Schema.String },
  ToggledWorktree: { on: Schema.Boolean },
  PickedMachine: { value: Schema.String },
  PickedProfile: { value: Schema.String },
  /** What runs it and on which model (`runnerValue`). */
  PickedRunner: { value: Schema.String },
  PickedOmpEffort: { value: Schema.String },
  PickedOmpPreset: { value: Schema.String },
  /** Throne runs agents of its own alone (packages/cloud): these are their models. */
  LoadedOwn: { own: client.Harness },
  LoadedHarnesses: {
    machine: Schema.String,
    models: Schema.Array(Schema.String),
    aliases: Schema.Record(Schema.String, Schema.String),
    efforts: Schema.Array(Schema.String),
    presets: Schema.Array(Schema.String),
  },
  ToggledAdvanced: {},
  UpdatedPrefix: { value: Schema.String },
  UpdatedBranch: { value: Schema.String },
  UpdatedCommand: { value: Schema.String },
  UpdatedName: { value: Schema.String },
  Submitted: {},
  /**
   * Create pressed, before its click: changes nothing, but a message is what
   * lets its handler cancel the press's default (moving focus off the prompt).
   */
  PressedCreate: {},
  /** Gives up a disk of the browser's shell that can't be read. */
  BeganAnew: {},
  LoadedDefaults: { defaults: client.AgentDefaults },
  DefaultsFailed: {},
  ToggledPlanMode: {},
  ToggledArchiveWhenFinished: {},
  ToggledAutoTitle: {},
  ToggledReader: { which: Schema.Literals(["decision", "endpoint"]) },
  ToggledOpenAfter: {},
  /** One started with "Go to" off: the dialog is ready for the next. */
  Made: {},
  UpdatedExtraArgs: { value: Schema.String },
  /** Files from the Attachments picker: on their way, landed (their paths), or refused. */
  Attached: { state: Schema.Literals(["sending", "landed", "failed"]), text: Schema.String },
  RemovedAttachment: { path: Schema.String },
  LoadedBranches: {
    project: Schema.String,
    current: Schema.String,
    branches: Schema.Array(Schema.String),
  },
  LoadedBranchStatus: { project: Schema.String, base: Schema.String, ...BranchStatus.fields },
  /** The answer to a behind branch: bring it up to its upstream first, or start from it as it is. */
  ChoseUpdate: { update: Schema.Boolean },
})

export const CreatorEvents = UiSchema.TaggedEnum({
  /** What the person changed in this opening, to keep as throne's defaults. */
  Changed: { change: client.AgentDefaultsChange },
  Closed: {},
  Created: {
    kind: AgentKind,
    title: Schema.String,
    prompt: Schema.String,
    project: Schema.String,
    cwd: Schema.String,
    branch: Schema.NullOr(Schema.String),
    /** The branch a worktree starts from; empty for the repository's own. */
    base: Schema.String,
    worktree: Schema.Boolean,
    /** Several repositories, a worktree in each; `cwd` then names its scratch folder. */
    repos: Schema.Array(
      Schema.Struct({ project: Schema.String, base: Schema.String, updateBase: Schema.Boolean }),
    ),
    machine: Schema.String,
    profile: Schema.String,
    /** A terminal's command; empty for an agent, and for a login shell. */
    command: Schema.String,
    /** The branch prefix as submitted (Advanced), for the project's defaults. */
    prefix: Schema.String,
    /** The profile picked; empty for the default one. */
    pickedProfile: Schema.String,
    /** What it runs, and omp's model and thinking level (empty for Claude Code, and for omp's own). */
    harness: Schema.Literals(["claude", "omp", "claude-sdk"]),
    /** It runs the default harness, so its flags are kept as the next one's. */
    keepArgs: Schema.Boolean,
    model: Schema.String,
    effort: Schema.String,
    /** omp's model preset; empty for none, and for every other harness. */
    preset: Schema.String,
    planMode: Schema.Boolean,
    archiveWhenFinished: Schema.Boolean,
    /** Set only when it differs from Settings'. */
    autoTitle: Schema.NullOr(Schema.Boolean),
    /**
     * Whether `title` names it on the server: only when it is not auto-titled.
     * Otherwise the title is the dialog's own placeholder and the server names it.
     */
    named: Schema.Boolean,
    extraArgs: Schema.String,
    attachments: Schema.Array(Schema.String),
    /** Go to it once it starts; off keeps the dialog open for the next one, with a notice to open this. */
    openAfter: Schema.Boolean,
    /** Fast-forward the local branch it starts from to its upstream first. */
    updateBase: Schema.Boolean,
  },
})

/** An API-credits agent's effort levels. */
const sdkEfforts: ReadonlyArray<string> = ["low", "medium", "high", "max"]

const Prompt = Html.ref("Creator.prompt", "textarea")

/**
 * Advanced's Attachments: the files chosen go to the agent's machine as a
 * pasted one does (/api/paste-file), and their paths come back to be listed
 * under the prompt and named to the agent after it.
 */
export const AttachPicker = Mount.makeStream(
  "CreatorAttachPicker",
  { args: { machine: Schema.String } },
  (node: HTMLInputElement, { machine }, changes) =>
    Stream.callback<{ readonly state: "sending" | "landed" | "failed"; readonly text: string }>(
      Effect.fnUntraced(function* (queue) {
        // The default can arrive after the input mounts, and Advanced can override it.
        let destination = machine
        yield* Stream.runForEach(changes, (next) =>
          Effect.sync(() => {
            destination = next.machine
          }),
        ).pipe(Effect.forkScoped)
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            const chose = () => {
              const files = [...(node.files ?? [])]
              node.value = ""
              if (files.length === 0) return
              Queue.offerUnsafe(queue, { state: "sending", text: "" })
              void Promise.all(files.map((file) => uploadPaste(file, destination))).then(
                (paths) => Queue.offerUnsafe(queue, { state: "landed", text: paths.join("\n") }),
                (error: unknown) =>
                  Queue.offerUnsafe(queue, {
                    state: "failed",
                    text: error instanceof Error ? error.message : "it did not upload",
                  }),
              )
            }
            node.addEventListener("change", chose)
            return () => node.removeEventListener("change", chose)
          }),
          (stop) => Effect.sync(stop),
        )
      }),
    ),
)

/**
 * The prompt takes a pasted or dropped file: it goes to the agent's machine
 * (/api/paste-file), and the prompt shows its shorthand where the paste landed.
 * A pasted path of an image or an uploaded file is one too; other text stays
 * the textarea's own.
 */
export const PromptPaste = Mount.makeStream(
  "CreatorPromptPaste",
  { args: { machine: Schema.String } },
  (node: HTMLTextAreaElement, { machine }, changes) =>
    Stream.callback<AnswerFileEvent>(
      Effect.fnUntraced(function* (queue) {
        // The default can arrive after the input mounts, and Advanced can override it.
        let destination = machine
        yield* Stream.runForEach(changes, (next) =>
          Effect.sync(() => {
            destination = next.machine
          }),
        ).pipe(Effect.forkScoped)
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            const offer = (event: AnswerFileEvent) => void Queue.offerUnsafe(queue, event)
            const send = (files: ReadonlyArray<File>) => {
              if (node.hasAttribute("data-upload-blocked")) {
                Queue.offerUnsafe(queue, {
                  phase: "failed",
                  id: "",
                  reason: "Choose an available machine before attaching files.",
                })
                return
              }
              sendFiles(node, files, destination, offer)
            }
            const onPaste = (event: ClipboardEvent) => {
              const file = pastedFile(event.clipboardData)
              // In the middle of a word it is the rest of that word: a folder's, an address's.
              const apart =
                /(?:^|\s)$/.test(node.value.slice(0, node.selectionStart)) &&
                /^(?:\s|$)/.test(node.value.slice(node.selectionEnd))
              const paths =
                file || !apart ? [] : pastedPaths(event.clipboardData?.getData("text/plain") ?? "")
              if (!file && paths.length === 0) return
              event.preventDefault()
              if (file) send([file])
              else namePaths(node, paths, offer)
            }
            const onDragOver = (event: DragEvent) => {
              if (event.dataTransfer?.types.includes("Files")) event.preventDefault()
            }
            const onDrop = (event: DragEvent) => {
              const files = Array.from(event.dataTransfer?.files ?? [])
              if (files.length === 0) return
              event.preventDefault()
              send(files)
            }
            node.addEventListener("paste", onPaste)
            node.addEventListener("dragover", onDragOver)
            node.addEventListener("drop", onDrop)
            return () => {
              node.removeEventListener("paste", onPaste)
              node.removeEventListener("dragover", onDragOver)
              node.removeEventListener("drop", onDrop)
            }
          }),
          (stop) => Effect.sync(stop),
        )
      }),
    ),
)

const CommandField = Html.ref("Creator.command", "input")
const Picker = Html.ref("Creator.project", "input")
/** "Works in" with no repository: no path is this. */
const newFolder = "new"
const UpdateButton = Html.ref("Creator.update", "button")

const choicesOf = (projects: ReadonlyArray<Project>, filter: string) =>
  projects
    .filter((project) => project.name !== "~")
    .map((project) => ({ project, score: fuzzy(filter, `${project.name} ${project.path}`) }))
    .filter((one) => one.score !== null)
    .toSorted((a, b) => (filter.trim() === "" ? 0 : (b.score ?? 0) - (a.score ?? 0)))
    .slice(0, 8)
    .map((one) => one.project)

/** What stands in the prompt for a repository, listed or not. */
const repoOf = (projects: ReadonlyArray<Project>, path: string): Mention =>
  repoMentions([...projects, { name: path, path }]).find((one) => repoPath(one.token) === path)!

/** Terminal, or what the prompt makes of an agent: Git with a repository named, else Scratch. */
const kindOf = (model: CreatorModel, props: { readonly kind: AgentKind }): AgentKind =>
  props.kind === "terminal" ? "terminal" : model.project === "" ? "scratch" : "git"

const isHome = (model: CreatorModel, token: string) =>
  model.project !== "" && repoPath(token) === model.project

/** The prompt without its repositories: a Scratch agent's. */
const withoutRepos = (model: CreatorModel) =>
  mapMentions(model.prompt, model.mentions, (one) =>
    one.kind === "repo" ? undefined : `@${one.label}`,
  )

/** The prompt with a repository put in front of it. */
const withRepo = (
  model: CreatorModel,
  projects: ReadonlyArray<Project>,
  path: string,
): CreatorModel => {
  const rest = model.prompt === "" ? "" : ` ${model.prompt}`
  const made = insertMention(
    `@${rest}`,
    { start: 0, query: "" },
    repoOf(projects, path),
    model.mentions,
  )
  return { ...model, prompt: made.draft, mentions: made.mentions, edits: model.edits + 1 }
}

/** The prompt without the model it opens or closes with: that one is who reads it. */
const unled = (model: CreatorModel): CreatorModel => {
  const main = mainModel(model.prompt, model.mentions)
  if (!main) return model
  if (main.closes) {
    // With the stop after it, and never one before it: "lint . @sonnet." is "lint .".
    const after = model.prompt.slice(main.at + main.model.label.length + 1).replace(/^[\s.!]+/, "")
    const before = model.prompt.slice(0, main.at).trimEnd()
    return { ...model, prompt: after === "" ? before : `${before} ${after}` }
  }
  const prompt = mapMentions(model.prompt, model.mentions, (one) =>
    one.at === main.at ? undefined : `@${one.label}`,
  )
  return { ...model, prompt: prompt.replace(/^((?:@\S+\s+)*)[,:]\s*/, "$1") }
}

/** The prompt's words for a title and a branch, without its files: what it says of where and who is not among them. */
const wordsOf = (given: CreatorModel) => {
  const model = unled(given)
  const words = mapMentions(model.prompt, model.mentions, (one) =>
    isHome(model, one.token) && model.prompt.slice(0, one.at).trim() === "" ? undefined : one.label,
  )
  return model.files.reduce((text, one) => dropFile(text, [one], one.id).text, words)
}

/**
 * The prompt as the agent is sent it, its files by their paths. Repositories go by name alone: a link to
 * one would lead the agent out of its own worktree, to the repository itself.
 */
const sentPrompt = (given: CreatorModel): string => {
  const model = unled(given)
  const rest = mapMentions(model.prompt, model.mentions, (one) =>
    one.kind === "repo" ? undefined : one.label,
  )
  if (rest.trim() === "") return ""
  const named = mapMentions(model.prompt, model.mentions, (one) => {
    if (one.kind !== "repo") return `@${one.label}`
    const opens = isHome(model, one.token) && model.prompt.slice(0, one.at).trim() === ""
    return opens && /^\s/.test(model.prompt.slice(one.at + one.label.length + 1))
      ? `${one.label}:`
      : one.label
  })
  return resolveFiles(toSent(named, model.mentions), model.files).text.trim()
}

/** The prompt as it is kept: with what its names and files stand for, and empty while only the dialog wrote it. */
const draftText = (model: CreatorModel): string =>
  model.prefilled !== "" &&
  model.project === model.prefilled &&
  model.prompt.trim() === `@${repoLabelIn(model)}`
    ? ""
    : resolveFiles(toSent(landedOnly(model), model.mentions), model.files).text

/** The prompt without the files still on their way: a draft read back later could not say what they were. */
const landedOnly = (model: CreatorModel): string =>
  model.files
    .filter((one) => one.path === null)
    .reduce((text, one) => dropFile(text, [one], one.id).text, model.prompt)

const repoLabelIn = (model: CreatorModel) =>
  Object.values(model.mentions).find((one) => isHome(model, one.token))?.label ?? ""

const nameOf = (projects: ReadonlyArray<Project>, path: string) =>
  projects.find((project) => project.path === path)?.name ?? ""

const suffixOf = (opened: number) => (opened % 1679616).toString(36).padStart(4, "0").slice(-4)

const isLocal = (model: CreatorModel, machines: typeof CreatorProps.Type.machines) =>
  !model.machine || model.machine === machines[0]?.name

// Keyboard shortcuts can swap forms without unmounting the creator.
const selectedMachine = (model: CreatorModel, kind: AgentKind) =>
  kind === "terminal" ? model.terminalMachine : model.machine

const machineProblem = (model: CreatorModel, props: typeof CreatorProps.Type) => {
  if (props.kind !== "terminal" && !model.touched.includes("machine")) {
    if (model.defaultsState === "loading") return "Loading machine…"
    if (model.defaultsState === "failed")
      return "Couldn't load the default machine. Choose one in Advanced."
  }
  const selected = selectedMachine(model, props.kind)
  if (!selected || selected === props.machines[0]?.name) return null
  if (!props.machines.some((one) => one.name === selected && one.ready))
    return `${selected} is unavailable. Choose another machine${props.kind === "terminal" ? "" : " in Advanced"}.`
  return null
}

const launchProblem = (model: CreatorModel, props: typeof CreatorProps.Type) => {
  const lead =
    props.kind === "terminal" ? undefined : mainModel(model.prompt, model.mentions)?.model
  // From a kept draft, by its token alone: without its list, which model that is is not known.
  const unknown =
    lead && modelValue(lead) === undefined
      ? model.models.claude.length === 0
        ? "Reading the models…"
        : `@${lead.label} is not a model throne offers now. Pick another, or take it out.`
      : null
  const issue = machineProblem(model, props) ?? unknown
  if (issue || isLocal(model, props.machines) || props.kind === "terminal") return issue
  if (model.harness === "claude-sdk")
    return "API credits require the local machine. Change the machine in Advanced or choose a different agent."
  if (model.trees.length > 0)
    return "Worktrees are local only. Choose the local machine in Advanced, or name one repository."
  if (kindOf(model, props) === "git" && model.worktree)
    return `Worktrees are local only. Choose the local machine in Advanced, or the repository itself to use the existing checkout on ${model.machine}.`
  return null
}

/** Whether it can archive itself: archive_self is the throne mod's, run by Claude Code on this machine. */
const archivable = (model: CreatorModel, machines: typeof CreatorProps.Type.machines): boolean =>
  model.harness === "claude" && isLocal(model, machines)

const branchOf = (model: CreatorModel, opened: number): string => {
  const raw = model.branch.trim() || generateName(promptTitle(wordsOf(model)), suffixOf(opened))
  const prefix = model.prefix.trim().replace(/\/+$/, "")
  return prefix && raw ? `${prefix}/${raw}` : raw
}

/** A project picked: its own saved base and branch prefix come with it. */
const withProject = (model: CreatorModel, path: string) => ({
  project: path,
  base: model.projectDefaults[path]?.base ?? "",
  prefix: model.projectDefaults[path]?.prefix ?? "",
})

const labelOf = (model: CreatorModel, path: string) =>
  Object.values(model.mentions).find((one) => repoPath(one.token) === path)?.label ?? path

/** Where it works, as the prompt says: `project` for one repository, `trees` for several. */
const placedIn = (given: CreatorModel, again: boolean): CreatorModel => {
  // What an earlier prompt said does not outlive it: one too short to read says nothing.
  const model =
    given.says !== null && askOf(given, { kind: "git" }) === undefined
      ? { ...given, says: null, readFor: "" }
      : given
  const repos = reposIn(model.prompt, model.mentions)
  // Of several, the one picked by hand, else the one the prompt says most of the work is in.
  const home = model.home ?? model.says?.home ?? ""
  const project = repos.length === 1 ? repos[0]! : repos.includes(home) ? home : ""
  const trees =
    repos.length < 2
      ? []
      : repos
          .filter((path) => path !== project)
          .map(
            (path): Tree =>
              (again ? undefined : model.trees.find((one) => one.project === path)) ?? {
                project: path,
                // The one it worked in till now keeps the start picked for it.
                base:
                  !again && path === model.project
                    ? model.base
                    : (model.projectDefaults[path]?.base ?? ""),
                branches: [],
                current: "",
                status: null,
              },
          )
  const next =
    trees.length === model.trees.length && trees.every((one, at) => one === model.trees[at])
      ? model
      : { ...model, trees, asking: false }
  // Among several till now, with a start picked for it there.
  const was = model.trees.find((one) => one.project === project)
  return project === model.project && !again
    ? next
    : {
        ...next,
        ...withProject(next, project),
        ...(was === undefined || again ? {} : { base: was.base }),
        branches: [],
        current: "",
        asking: false,
      }
}

/**
 * What runs it, as the prompt says: a model named is one harness's, and one it
 * opens or closes with is the model. With none, the form's own choice is back.
 */
const runOn = (model: CreatorModel): CreatorModel => {
  const named = modelsIn(model.prompt, model.mentions)
  const chosen = model.chosen ?? {
    harness: model.harness,
    ompModel: model.ompModel,
    ompEffort: model.ompEffort,
    ompPreset: model.ompPreset,
    extraArgs: model.extraArgs,
  }
  if (named.length === 0)
    return model.chosen === null
      ? model
      : model.harness === chosen.harness
        ? // What was set meanwhile was for this same harness: only the model was the prompt's.
          { ...model, ompModel: chosen.ompModel, chosen: null }
        : { ...model, ...chosen, chosen: null }
  const harness = harnessOf(named[0]!.token)
  const lead = mainModel(model.prompt, model.mentions)?.model
  const same = chosen.harness === harness
  const switched = model.harness !== harness
  return {
    ...model,
    chosen,
    harness,
    // One whose list has not come yet has no value: the form's own shows until it has.
    ompModel: (lead && modelValue(lead)) ?? (same ? chosen.ompModel : ""),
    ompEffort: switched ? (same ? chosen.ompEffort : "") : model.ompEffort,
    ...(switched
      ? {
          extraArgs: same ? chosen.extraArgs : argsFor(model, harness),
          ompPreset: same
            ? chosen.ompPreset
            : harness === "omp" && model.ompPresets.includes(model.presetDefault)
              ? model.presetDefault
              : "",
        }
      : {}),
  }
}

/** The flags a harness starts with: only the default one has any kept. */
const argsFor = (model: CreatorModel, harness: CreatorModel["harness"]): string =>
  harness === model.defaultHarness ? model.defaultArgs : ""

/** The model with what its prompt says of where it works and what runs it. `again` reads the projects' defaults anew. */
const placed = (model: CreatorModel, again = false): CreatorModel => runOn(placedIn(model, again))

const effortsOf = (model: CreatorModel): ReadonlyArray<string> =>
  model.harness === "claude-sdk"
    ? model.own
      ? effortsFor(model.own, model.ompModel)
      : sdkEfforts
    : model.harness === "claude"
      ? effortLevels
      : model.ompEfforts

const pickedEffort = (model: CreatorModel) =>
  model.own && !effortsOf(model).includes(model.ompEffort) ? "" : model.ompEffort

/** The level a harness has for the one the prompt asks for: that one, or the nearest above, else below. */
const effortFor = (asked: string, offered: ReadonlyArray<string>): string | undefined => {
  const near: Readonly<Record<string, ReadonlyArray<string>>> = {
    medium: ["high"],
    xhigh: ["max", "high"],
    max: ["xhigh", "high"],
  }
  return [asked, ...(near[asked] ?? [])].find((one) => offered.includes(one))
}

/** The model with what its prompt says in place of each setting the person has not set by hand. */
const heard = (model: CreatorModel): CreatorModel => {
  const { says, byHand } = model
  if (says === null) return model
  const open = (field: string) => !byHand.includes(field)
  const effort = says.effort === null ? undefined : effortFor(says.effort, effortsOf(model))
  return {
    ...model,
    ...(effort !== undefined && open("effort") ? { ompEffort: effort } : {}),
    ...(says.plan && open("plan") ? { planMode: true } : {}),
    ...(says.archive && open("archive") ? { archiveWhenFinished: true } : {}),
    ...(says.inPlace && open("worktree") ? { worktree: false } : {}),
  }
}

/** What there is to ask about the prompt, or nothing: a word or two says nothing of the settings. */
const askOf = (model: CreatorModel, props: { readonly kind: AgentKind }) => {
  const { mentions, readers } = model
  if (props.kind === "terminal" || (!readers.decision && !readers.endpoint)) return undefined
  const prompt = mapMentions(model.prompt, mentions, (one) => one.label).trim()
  const repositories = reposIn(model.prompt, mentions).map((path) => labelOf(model, path))
  if (repositories.length < 2 && prompt.split(/\s+/).length < 3) return undefined
  const lead = mainModel(model.prompt, mentions)?.model.token
  const helpers = modelsIn(model.prompt, mentions)
    .filter((one) => one.token !== lead)
    .map((one) => one.label)
  // Only what was switched here: Settings say the rest, which this may not have read.
  const switched = (["decision", "endpoint"] as const).filter((one) =>
    model.touched.includes(`readers.${one}`),
  )
  const chosen =
    switched.length === 0
      ? {}
      : { readers: Object.fromEntries(switched.map((one) => [one, readers[one]])) }
  return {
    key: JSON.stringify([prompt, repositories, helpers, chosen]),
    prompt,
    repositories,
    helpers,
    ...chosen,
  }
}

const hand = (model: CreatorModel, field: string) => [
  ...model.byHand.filter((one) => one !== field),
  field,
]

/** The base whose branch status matters: a worktree's, or empty for the branch the repository is on. */
const statusBase = (model: Pick<CreatorModel, "worktree" | "base">) =>
  model.worktree ? model.base.trim() : ""

/** Asks where the start's local branch stands, for the project and base given. */
const loadStatus = (model: Pick<CreatorModel, "worktree" | "base">, project: string) =>
  LoadBranchStatus.make({ project, base: statusBase(model) })

/** The branch status for what is picked now; null while it loads, or when it is for another pick. */
const statusNow = (model: CreatorModel) =>
  model.status !== null &&
  model.status.project === model.project &&
  model.status.base === statusBase(model) &&
  model.status.branch !== null &&
  model.status.upstream !== null
    ? model.status
    : null

const fromUpstream = (
  model: CreatorModel,
  status: { readonly project: string; readonly base: string },
) => status.base === "" && (status.project !== model.project || model.worktree)

/** Each start that is behind its upstream: the one repository's, or those of several. */
const behinds = (model: CreatorModel) => {
  const one = statusNow(model)
  const all = [
    ...(one ? [{ ...one, project: model.project }] : []),
    ...model.trees.flatMap(({ project, base, status }) =>
      status && status.base === base && status.branch !== null && status.upstream !== null
        ? [{ ...status, project }]
        : [],
    ),
  ]
  // A worktree with no base starts from the upstream by itself: nothing to ask,
  // unless commits only the local branch has would be left out.
  return all.filter(
    (status) => status.behind > 0 && !(fromUpstream(model, status) && status.ahead === 0),
  )
}
/** Behind and nothing of its own: a fast-forward would bring it up to date. */
const updatable = (status: { readonly ahead: number }) => status.ahead === 0

const touch = (model: CreatorModel, ...fields: ReadonlyArray<string>) => [
  ...model.touched,
  ...fields.filter((field) => !model.touched.includes(field)),
]

const change = (model: CreatorModel, ...fields: ReadonlyArray<string>) => [
  ...model.changed,
  ...fields.filter((field) => !model.changed.includes(field)),
]

/**
 * Whether its flags are the default harness's to keep: not before throne has said which that is,
 * and never in the linked app, which is not shown the ones there are.
 */
const keepsArgs = (model: CreatorModel): boolean =>
  !linked() && model.defaultsState === "loaded" && model.harness === model.defaultHarness

/**
 * What this opening changed, as a change to throne's defaults: only those
 * fields, so a pick made before the defaults came never clears the rest.
 * Null when nothing was.
 */
const changesOf = (model: CreatorModel, kind: AgentKind): client.AgentDefaultsChange | null => {
  const has = (field: string) => model.changed.includes(field)
  const empty = (value: string) => (value === "" ? null : value)
  const agent = kind !== "terminal"
  const git = kind === "git" && model.project !== ""
  const out: Record<string, unknown> = {
    // Flags typed for another harness than the default are for this launch.
    ...(agent && has("extraArgs") && keepsArgs(model) && model.harness !== "claude-sdk"
      ? { extraArgs: empty(model.extraArgs.trim()) }
      : {}),
    ...(git && (has("base") || has("prefix")) ? { for_project: model.project } : {}),
    ...(git && has("base") ? { base: empty(model.base.trim()) } : {}),
    ...(git && has("prefix") ? { prefix: empty(model.prefix.trim()) } : {}),
  }
  return Object.keys(out).length === 0 ? null : (out as client.AgentDefaultsChange)
}

/** A Git or scratch agent's Create, as the dialog stands: `updateBase` fast-forwards its base first. */
const agentCreated = (
  given: CreatorModel,
  props: typeof CreatorProps.Type,
  updateBase: boolean,
) => {
  const { projects, opened } = props
  const model = heard(given)
  const kind = kindOf(model, props)
  const title = promptTitle(wordsOf(model)) || "Untitled agent"
  const name = generateName(title, suffixOf(opened)) || `agent-${suffixOf(opened)}`
  const git = kind === "git"
  const branch = git && model.worktree ? branchOf(model, opened) || name : null
  const project = git ? nameOf(projects, model.project) || repoLabelIn(model) : "scratch"
  // The server makes the worktree (or the scratch folder) and says where it went.
  const cwd = git ? model.project : name
  const late = behinds(model).filter(updatable)
  return CreatorEvents.Created({
    kind,
    title,
    prompt: sentPrompt(model),
    project,
    cwd,
    branch,
    base: git ? model.base.trim() : "",
    worktree: git && model.worktree,
    repos: model.trees.map(({ project, base }) => ({
      project,
      base: base.trim(),
      updateBase: updateBase && late.some((one) => one.project === project),
    })),
    machine: model.machine,
    // A model profile is Claude Code's environment; omp brings its own providers,
    // and an API-credits agent bills the Claude API key.
    profile: model.harness === "claude" ? model.profile : "",
    command: "",
    prefix: git ? model.prefix.trim() : "",
    pickedProfile: model.profile,
    harness: model.harness,
    keepArgs: keepsArgs(model),
    model: model.ompModel.trim(),
    effort: pickedEffort(model),
    preset:
      model.harness === "omp" && model.ompPresets.includes(model.ompPreset) ? model.ompPreset : "",
    planMode: model.harness !== "claude-sdk" && model.planMode,
    archiveWhenFinished: archivable(model, props.machines) && model.archiveWhenFinished,
    autoTitle: model.autoTitle === model.autoTitleSetting ? null : model.autoTitle,
    named: !model.autoTitle,
    extraArgs: model.harness === "claude-sdk" ? "" : model.extraArgs.trim(),
    attachments: [...model.attachments],
    openAfter: model.openAfter,
    // Each repository that is behind, and no other: one started from a remote branch has none to update.
    updateBase: updateBase && late.some((one) => one.project === model.project),
  })
}

/** Whether the prompt has changed since throne last kept it as the draft. */
const draftOwed = (model: CreatorModel) =>
  model.draftLoaded && draftText(model) !== model.savedDraft && draftText(model) !== model.asOpened

/** Hands what this opening changed to the App to save, when it changed anything. */
const keep = <S extends { emit: (event: typeof CreatorEvents.Type) => S }>(
  step: S,
  model: CreatorModel,
  props: { readonly kind: AgentKind },
): S => {
  const found = changesOf(model, kindOf(model, props))
  return found === null ? step : step.emit(CreatorEvents.Changed({ change: found }))
}

/** Reads where a repository just placed stands: its branches, and its start against its upstream. */
const reads = (was: CreatorModel, now: CreatorModel) => [
  ...(now.project === "" || (was.project === now.project && was.base === now.base)
    ? []
    : [LoadBranches.make({ project: now.project }), loadStatus(now, now.project)]),
  ...now.trees.flatMap(({ project, base }) =>
    was.trees.some((one) => one.project === project && one.base === base)
      ? []
      : [LoadBranches.make({ project }), LoadBranchStatus.make({ project, base: base.trim() })],
  ),
]

const promptCaret = (start: number) => HtmlCommand.select(Prompt, () => Component.noop, { start })
const focusPrompt = () => HtmlCommand.focus(Prompt, () => Component.noop)

const ompSourceOf = (model: CreatorModel, machines: typeof CreatorProps.Type.machines) =>
  modelSource(true, isLocal(model, machines) ? null : model.machine)

/** Reads both harnesses' models for "@". */
const readModels = (model: CreatorModel, machines: typeof CreatorProps.Type.machines) => [
  LoadModels.make({ source: modelSource(false, null) }),
  LoadModels.make({ source: ompSourceOf(model, machines) }),
]

/** The harness the prompt's models settle, or none yet. */
const settledOn = (model: CreatorModel) => {
  const first = modelsIn(model.prompt, model.mentions)[0]
  return first && harnessOf(first.token)
}

/** The @ word the caret is in now, as typed. */
const queried = (model: CreatorModel, caret: number | null): CreatorModel => {
  const at = caret === null ? undefined : mentionAt(model.prompt, caret)
  if (!at) return model.mention === null ? model : { ...model, mention: null, tip: null }
  const was = model.mention?.start === at.start ? model.mention : null
  return was?.query === at.query
    ? model
    : {
        ...model,
        tip: null,
        mention: { key: "prompt", ...at, index: 0, closed: was?.closed ?? false },
      }
}

/** What the @ word being typed can become. */
const rowsOf = (model: CreatorModel, props: typeof CreatorProps.Type): ReadonlyArray<Mention> => {
  if (!model.mention || model.mention.closed) return []
  const repos = repoMentions(props.projects)
  const settled = settledOn(model)
  const last = (one: Mention) => repoPath(one.token) === model.lastProject
  return matchMentions(
    [
      ...repos.filter(last),
      ...repos.filter((one) => !last(one)),
      ...(settled === "omp" ? [] : model.models.claude),
      ...(settled === "claude" || model.models.ompSource !== ompSourceOf(model, props.machines)
        ? []
        : model.models.omp),
      ...props.things,
    ],
    model.mention.query,
  )
}

/** A repository's name in the prompt that was not picked from the list, once it is no longer being typed. */
const unpicked = (model: CreatorModel, props: typeof CreatorProps.Type) => {
  if (props.kind === "terminal" || !model.prompt.includes("@")) return undefined
  const found = unpickedRepo(
    model.prompt,
    model.mentions,
    repoMentions(props.projects),
    model.plain,
  )
  const typing = !model.asking && model.mention?.start === found?.start && !model.mention?.closed
  return found && !typing ? found : undefined
}

/**
 * The new-agent dialog. A modal: focus stays inside, Esc closes, and the
 * browser hands focus back to whatever opened it.
 */
export const Creator = Html.component({
  name: "Creator",
  props: CreatorProps,
  model: CreatorModel,
  message: CreatorMessage,
  events: CreatorEvents,
  restore: false,
}).make({
  init: ($) => {
    const project = $.props.kind === "terminal" ? "" : $.props.preset
    const machine = $.props.machines[0]?.name ?? ""
    const profile = ""
    const empty: CreatorModel = {
      prompt: "",
      mentions: {},
      mention: null,
      files: [],
      tip: null,
      models: { claude: [], omp: [], ompSource: "" },
      project: "",
      home: null,
      trees: [],
      chosen: null,
      says: null,
      readFor: "",
      readers: { decision: true, endpoint: true },
      readersSetting: { decision: true, endpoint: true },
      byHand: [],
      holding: false,
      holds: 0,
      update: null,
      dropped: [],
      plain: [],
      prefilled: project,
      lastProject: "",
      filter: "",
      picking: false,
      highlighted: 0,
      base: "",
      worktree: true,
      machine,
      defaultMachine: machine,
      terminalMachine: machine,
      defaultsState: "loading",
      profile,
      harness: "claude",
      defaultHarness: "claude",
      defaultArgs: "",
      ompModel: "",
      ompEffort: "",
      planMode: false,
      archiveWhenFinished: false,
      autoTitle: true,
      autoTitleSetting: true,
      extraArgs: "",
      openAfter: true,
      attachments: [],
      ompModels: [],
      ompAliases: {},
      ompEfforts: [],
      ompPreset: "",
      ompPresets: [],
      presetDefault: "",
      advanced: false,
      prefix: "",
      branch: "",
      command: "",
      name: "",
      // "New terminal here" names its folder; otherwise it starts in the home folder.
      folder: $.props.kind === "terminal" ? $.props.preset : "",
      projectDefaults: {},
      touched: [],
      changed: [],
      pasteNote: null,
      uploading: 0,
      branches: [],
      current: "",
      status: null,
      asking: false,
      draftLoaded: false,
      savedDraft: "",
      asOpened: "",
      edits: 0,
    }
    const start = $.set(project === "" ? empty : placed(withRepo(empty, $.props.projects, project)))
    // Focus stays on the prompt while defaults and the saved draft arrive.
    const focused = start
      .run(
        $.props.kind === "terminal"
          ? HtmlCommand.focus(CommandField, () => Component.noop)
          : HtmlCommand.focus(Prompt, () => Component.noop),
      )
      .run(LoadAgentDefaults.make())
      .run(LoadDraft.make())
      .run(
        LoadHarnesses.make({
          machine: machine === ($.props.machines[0]?.name ?? "") ? "" : machine,
        }),
      )
    return project === ""
      ? focused
      : focused
          .run(LoadBranches.make({ project }))
          .run(loadStatus({ worktree: true, base: "" }, project))
  },
  update: {
    // Closing keeps what was changed, typed fields too, as a Create would.
    // The prompt too: what was typed since the last pause is kept as the draft.
    Cancelled: ($) => {
      // A Create still waiting goes with the form it was pressed in.
      const step = keep(
        $.set({ ...$.model, savedDraft: draftText($.model), holding: false, update: null }),
        $.model,
        $.props,
      )
      const saved = draftOwed($.model)
        ? step.run(SaveDraft.make({ draft: draftText($.model) }))
        : step
      return saved.emit(CreatorEvents.Closed())
    },
    PausedToRead: ($) => {
      const ask = askOf($.model, $.props)
      return ask && ask.key !== $.model.readFor ? $.run(ReadPrompt.make(ask)) : $.model
    },
    // Whatever the prompt has become since, this Create has waited its time: it goes unread.
    HeldLongEnough: ($, { hold }) => {
      const model = $.model
      if (!model.holding || model.holds !== hold) return model
      // The form is New terminal's now: what was asked for was an agent.
      if ($.props.kind === "terminal") return $.evolve({ holding: false })
      const next = placed({
        ...model,
        says: null,
        readFor: askOf(model, $.props)?.key ?? "",
        holding: false,
      })
      return $.set(next)
        .run(...reads(model, next))
        .run(Resubmit.make())
    },
    HeardPrompt: ($, { key, says }) => {
      const model = $.model
      const ask = askOf(model, $.props)
      // An answer about words since changed: the next pause asks again.
      if (ask?.key !== key) return model
      const repos = reposIn(model.prompt, model.mentions)
      const home = says?.home ? (repos[ask.repositories.indexOf(says.home)] ?? null) : null
      const next = placed({
        ...model,
        says: says && { ...says, home },
        readFor: key,
        holding: false,
      })
      const step = $.set(next).run(...reads(model, next))
      const now = heard(next)
      const read =
        now.project !== "" &&
        now.project === model.project &&
        now.worktree !== heard(model).worktree
          ? step.run(loadStatus(now, now.project))
          : step
      return model.holding ? read.run(Resubmit.make()) : read
    },
    // ⌘⇧O puts the last repository in a prompt that names none; ⌘⇧P takes them all out.
    AskedKind: ($) => {
      // Another form was asked for: a Create still waiting was for this one as it stood.
      const model: CreatorModel = { ...$.model, holding: false, update: null }
      const named = reposIn(model.prompt, model.mentions).length > 0
      if ($.props.kind === "git" && !named && model.lastProject !== "") {
        const next = placed({
          ...withRepo(model, $.props.projects, model.lastProject),
          ...(model.prompt === "" ? { prefilled: model.lastProject } : {}),
        })
        return $.set(next)
          .run(...reads(model, next))
          .run(focusPrompt())
      }
      return $.props.kind === "scratch" && named
        ? $.set(
            placed({
              ...model,
              prompt: withoutRepos(model),
              mention: null,
              edits: model.edits + 1,
            }),
          ).run(focusPrompt())
        : model
    },
    LoadedBranches: ($, { project, current, branches }) =>
      $.evolve({
        ...(project === $.model.project ? { current, branches: [...branches] } : {}),
        trees: $.model.trees.map((one) =>
          one.project === project ? { ...one, current, branches: [...branches] } : one,
        ),
      }),
    LoadedBranchStatus: ($, status) =>
      $.evolve({
        ...(status.project === $.model.project && status.base === statusBase(heard($.model))
          ? { status: { ...status } }
          : {}),
        trees: $.model.trees.map((one) =>
          one.project === status.project && one.base.trim() === status.base
            ? { ...one, status: { ...status } }
            : one,
        ),
      }),
    DefaultsFailed: ($) => $.evolve({ defaultsState: "failed" }),
    LoadedDefaults: ($, { defaults }) => {
      // What the form itself has chosen: a model in the prompt has its say again below.
      const model: CreatorModel = { ...$.model, ...$.model.chosen, chosen: null }
      const { props } = $
      const projectDefaults = defaults.projects
      const seeded = { ...model, projectDefaults }
      const known = (path: string | undefined) =>
        path !== undefined && props.projects.some((one) => one.path === path)
      const lastProject =
        known(defaults.project) || (props.projectsLoaded === false && defaults.project)
          ? defaults.project!
          : ""
      const untouched = !draftOwed($.model)
      // The last repository goes in the prompt of a Git agent that names none. One opened as
      // "last" leaves the kept draft as it was: with a repository, or without.
      const wants =
        reposIn(model.prompt, model.mentions).length === 0 &&
        props.preset === "" &&
        !model.touched.includes("project") &&
        lastProject !== "" &&
        (props.lastKind
          ? (defaults.kind ?? "git") !== "scratch" && model.savedDraft === ""
          : props.kind === "git")
      const core = props.machines[0]?.name ?? ""
      const defaultMachine = defaults.machine || core
      const machine = model.touched.includes("machine") ? model.machine : defaultMachine
      // A model profile is never a default: the dialog opens with None every time.
      const profile = model.profile
      const harness =
        !model.touched.includes("harness") && defaults.harness !== undefined
          ? defaults.harness
          : model.harness
      // The model and effort set as defaults for the harness it starts on (by hand: picks are never kept).
      const remembered =
        harness === "claude" || (harness === "claude-sdk" && (model.own || inCloud()))
          ? { model: defaults.claudeModel, effort: defaults.claudeEffort }
          : { model: defaults.ompModel, effort: defaults.ompEffort }
      const ompModel =
        !model.touched.includes("ompModel") && remembered.model !== undefined
          ? model.own
            ? availableDefault(model.own, remembered.model)
            : remembered.model
          : model.ompModel
      const ompEffort =
        !model.touched.includes("ompEffort") && remembered.effort !== undefined
          ? remembered.effort
          : model.ompEffort
      const presetDefault = defaults.ompPreset ?? ""
      const ompPreset =
        !model.touched.includes("ompPreset") && harness === "omp" ? presetDefault : model.ompPreset
      const filled = wants
        ? {
            ...withRepo(seeded, props.projects, lastProject),
            ...(model.prompt === "" ? { prefilled: lastProject } : {}),
          }
        : seeded
      const next = runOn({
        ...placedIn(filled, true),
        lastProject,
        defaultsState: "loaded",
        defaultMachine,
        machine,
        profile,
        harness,
        defaultHarness: defaults.harness ?? "claude",
        defaultArgs: defaults.extraArgs ?? "",
        ompModel,
        ompEffort,
        ompPreset,
        presetDefault,
        extraArgs:
          !model.touched.includes("extraArgs") &&
          defaults.extraArgs !== undefined &&
          harness === (defaults.harness ?? "claude")
            ? defaults.extraArgs
            : model.extraArgs,
        // Settings decides whether agents are named from their prompt; the switch starts there.
        autoTitleSetting: defaults.autoTitle ?? true,
        autoTitle: model.touched.includes("autoTitle")
          ? model.autoTitle
          : (defaults.autoTitle ?? true),
        readersSetting: {
          decision: defaults.readWithDecision ?? true,
          endpoint: defaults.readWithEndpoint ?? true,
        },
        readers: {
          decision: model.touched.includes("readers.decision")
            ? model.readers.decision
            : (defaults.readWithDecision ?? true),
          endpoint: model.touched.includes("readers.endpoint")
            ? model.readers.endpoint
            : (defaults.readWithEndpoint ?? true),
        },
      })
      const branched = $.set(untouched ? { ...next, asOpened: draftText(next) } : next).run(
        ...reads(model, next),
      )
      // Another machine: omp's models are that machine's.
      return machine !== model.machine
        ? branched.run(
            LoadHarnesses.make({
              machine: machine === (props.machines[0]?.name ?? "") ? "" : machine,
            }),
          )
        : branched
    },
    UpdatedPrompt: ($, { value, caret }) => {
      const model = $.model
      const next = placed(
        queried(
          {
            ...model,
            prompt: value,
            asking: false,
            holding: false,
            update: null,
            dropped: [],
            edits: model.edits + 1,
          },
          caret,
        ),
      )
      const step = $.set(next).run(...reads(model, next))
      // Read at each new @, so a model just added is there; what was read shows meanwhile.
      return next.mention !== null && next.mention.start !== model.mention?.start
        ? step.run(...readModels(next, $.props.machines))
        : step
    },
    MovedCaret: ($, { caret }) => {
      const next = queried($.model, caret)
      return next.mention !== null && next.mention.start !== $.model.mention?.start
        ? $.set(next).run(...readModels(next, $.props.machines))
        : next
    },
    LoadedModels: ($, { source, models }) => {
      const omp = source.startsWith("omp")
      const now: CreatorModel = {
        ...$.model,
        models: omp
          ? { ...$.model.models, omp: [...models], ompSource: source }
          : { ...$.model.models, claude: [...models] },
      }
      // A kept draft's models are only tokens until their list says which they are, and by what name.
      const taken = new Set(Object.keys(now.mentions))
      const found = Object.entries(now.mentions).flatMap(([label, one]) => {
        const known =
          one.kind === "model" && one.detail === ""
            ? models.find((other) => other.token === one.token)
            : undefined
        if (!known) return []
        // Not under the person's hands: a prompt they have edited keeps the name it shows.
        // Nor when another has the name: two providers can offer one model.
        const free = now.edits === 0 && !taken.has(known.label)
        if (free) taken.add(known.label)
        return [{ was: label, one: { ...known, label: free ? known.label : label } }]
      })
      if (found.length === 0) return now
      const renamed = (label: string) => found.find((one) => one.was === label)?.one.label ?? label
      return placed({
        ...now,
        prompt: mapMentions(now.prompt, now.mentions, (one) => `@${renamed(one.label)}`),
        mentions: {
          ...Object.fromEntries(
            Object.entries(now.mentions).filter(
              ([label]) => !found.some((one) => one.was === label),
            ),
          ),
          ...Object.fromEntries(found.map(({ one }) => [one.label, one])),
        },
      })
    },
    HighlightedMention: ($, { index }) =>
      $.model.mention
        ? $.evolve({ mention: { ...$.model.mention, index } }).run(RevealMention.make())
        : $.model,
    ChangedTip: ($, { tip }) => $.evolve({ tip }),
    ClosedMentions: ($) =>
      $.model.mention ? $.evolve({ mention: { ...$.model.mention, closed: true } }) : $.model,
    PickedMention: ($, { mention }) => {
      const model = $.model
      if (!model.mention) return model
      const made = insertMention(model.prompt, model.mention, mention, model.mentions)
      const next = placed({
        ...model,
        prompt: made.draft,
        mentions: made.mentions,
        mention: null,
        tip: null,
        edits: model.edits + 1,
      })
      return $.set(next)
        .run(...reads(model, next))
        .run(focusPrompt())
        .run(promptCaret(made.caret))
    },
    ErasedMention: ($, { start, end }) => {
      const model = $.model
      const next = placed({
        ...model,
        prompt: model.prompt.slice(0, start) + model.prompt.slice(end),
        mention: null,
        edits: model.edits + 1,
      })
      return $.set(next)
        .run(...reads(model, next))
        .run(promptCaret(start))
    },
    // The prompt says where it works, so a choice made here is written there: the repository
    // it worked in gives way to the new one, and a new folder takes them all out.
    PickedHome: ($, { path }) => {
      const model: CreatorModel = {
        ...$.model,
        mention: null,
        touched: touch($.model, "project"),
        edits: $.model.edits + 1,
      }
      if (path !== "" && path === model.project) return $.model
      const named = reposIn(model.prompt, model.mentions)
      if (named.length > 1 && (path === "" || named.includes(path))) {
        const next = placed({ ...$.model, home: path, asking: false })
        return $.set(next).run(...reads($.model, next))
      }
      const repo = path === "" ? undefined : repoOf($.props.projects, path)
      const next = placed(
        repo === undefined
          ? { ...model, prompt: withoutRepos(model) }
          : model.project === ""
            ? withRepo(model, $.props.projects, path)
            : {
                ...model,
                mentions: { ...model.mentions, [repo.label]: repo },
                prompt: mapMentions(
                  model.prompt,
                  model.mentions,
                  (one) => `@${isHome(model, one.token) ? repo.label : one.label}`,
                ),
              },
      )
      return $.set(next)
        .run(...reads($.model, next))
        .run(focusPrompt())
    },
    PickedTreeBase: ($, { project, value }) =>
      $.evolve({
        asking: false,
        trees: $.model.trees.map((one) =>
          one.project === project ? { ...one, base: value } : one,
        ),
      }).run(LoadBranchStatus.make({ project, base: value.trim() })),
    RemovedTree: ($, { project }) => {
      const model = $.model
      const next = placed({
        ...model,
        mention: null,
        edits: model.edits + 1,
        prompt: mapMentions(model.prompt, model.mentions, (one) =>
          repoPath(one.token) === project ? undefined : `@${one.label}`,
        ),
      })
      return $.set(next)
        .run(...reads(model, next))
        .run(focusPrompt())
    },
    ResolvedRepo: ($, { path }) => {
      const model = $.model
      const found = unpicked(model, $.props)
      if (!found) return model
      if (path === "")
        return $.evolve({ plain: [...model.plain, found.word], asking: false }).run(focusPrompt())
      const made = insertMention(
        model.prompt,
        { start: found.start, query: found.word },
        repoOf($.props.projects, path),
        model.mentions,
      )
      const next = placed({
        ...model,
        prompt: made.draft,
        mentions: made.mentions,
        mention: null,
        asking: false,
        edits: model.edits + 1,
      })
      return $.set(next)
        .run(...reads(model, next))
        .run(focusPrompt())
        .run(promptCaret(made.caret))
    },
    // A prompt typed before the draft came stays; else the draft fills the empty one.
    LoadedDraft: ($, { draft }) => {
      const model: CreatorModel = {
        ...$.model,
        savedDraft: draft,
        asOpened: draft,
        draftLoaded: true,
      }
      if (draft === "" || draftText($.model) !== "") return model
      // Either harness's models: which one it runs may not be known yet.
      const claude = toDraft(draft, false, [])
      const { draft: words, mentions } = toDraft(claude.draft, true, [], claude.mentions)
      const { text: prompt, files } = readFiles(words)
      const kept = { ...model, prompt, files, mentions: { ...model.mentions, ...mentions } }
      const { preset, lastKind, kind } = $.props
      const repos = reposIn(prompt, kept.mentions)
      const first = preset === "" ? model.prefilled : preset
      const placedDraft = placed(
        kind === "scratch" && !lastKind
          ? { ...kept, prompt: withoutRepos(kept) }
          : first !== "" &&
              (preset === "" ? !lastKind && repos.length === 0 : !repos.includes(first))
            ? // Opened on a repository: the draft's words, there and not where they were for.
              withRepo({ ...kept, prompt: withoutRepos(kept) }, $.props.projects, first)
            : kept,
      )
      const next = { ...placedDraft, asOpened: draftText(placedDraft) }
      // Its models are tokens until their lists are read.
      const read = $.set(next).run(...reads($.model, next))
      return modelsIn(next.prompt, next.mentions).length > 0
        ? read.run(...readModels(next, $.props.machines))
        : read
    },
    PausedTyping: ($) =>
      draftOwed($.model)
        ? $.evolve({ savedDraft: draftText($.model), asOpened: draftText($.model) }).run(
            SaveDraft.make({ draft: draftText($.model) }),
          )
        : $.model,
    PastedFile: ($, { event }) => {
      const model = $.model
      if (event.phase === "sending") {
        const { text, files } = addFiles(model.prompt, model.files, event)
        // The words after the paste are as they were: the caret goes in front of them.
        const caret = text.length - (model.prompt.length - event.end)
        return $.set(
          placed({
            ...model,
            prompt: text,
            files: [...files],
            mention: null,
            holding: false,
            update: null,
            uploading: model.uploading + event.files.length,
            pasteNote: null,
            edits: model.edits + 1,
          }),
        ).run(promptCaret(caret))
      }
      const uploading = Math.max(0, model.uploading - (event.id === "" ? 0 : 1))
      // The draft is kept anew: with the path now, or without the file.
      const edits = model.edits + 1
      if (event.phase === "landed")
        return $.evolve({
          uploading,
          edits,
          files: model.files.map((one) =>
            one.id === event.id ? { ...one, path: event.path } : one,
          ),
        })
      const { text, files } = dropFile(model.prompt, model.files, event.id)
      return $.evolve({
        uploading,
        edits,
        prompt: text,
        files: [...files],
        pasteNote: `Could not paste it: ${event.reason}`,
      })
    },
    FocusedProject: ($) => $.evolve({ picking: true, filter: "", highlighted: 0 }),
    // A terminal's folder: a typed /path, or ~ for the home folder again.
    BlurredProject: ($) => {
      const typed = $.model.filter.trim().replace(/\/+$/, "")
      return typed.startsWith("/") || $.model.filter.trim() === "~"
        ? $.evolve({ folder: typed.startsWith("/") ? typed : "", picking: false, filter: "" })
        : $.evolve({ picking: false, filter: "" })
    },
    UpdatedFilter: ($, { value }) => $.evolve({ picking: true, filter: value, highlighted: 0 }),
    PressedProjectKey: ($, { key }) => {
      const choices = choicesOf($.props.projects, $.model.filter)
      const count = choices.length
      switch (key) {
        case "ArrowDown":
          return $.evolve({ highlighted: (i) => (count === 0 ? 0 : (i + 1) % count) })
        case "ArrowUp":
          return $.evolve({ highlighted: (i) => (count === 0 ? 0 : (i - 1 + count) % count) })
        case "Enter": {
          const folder =
            $.model.filter.trim() === "~" ? "" : (choices[$.model.highlighted]?.path ?? null)
          return folder === null
            ? $.model
            : $.evolve({ folder, picking: false, filter: "" }).run(
                HtmlCommand.focus(CommandField, () => Component.noop),
              )
        }
        default:
          return $.evolve({ picking: false, filter: "" })
      }
    },
    PickedProject: ($, { path }) =>
      $.evolve({ folder: path, picking: false, filter: "" }).run(
        HtmlCommand.focus(CommandField, () => Component.noop),
      ),
    PickedBase: ($, { value }) =>
      $.evolve({ base: value, asking: false, changed: change($.model, "base") }).run(
        loadStatus({ ...$.model, base: value }, $.model.project),
      ),
    ToggledWorktree: ($, { on }) =>
      $.evolve({ worktree: on, asking: false, byHand: hand($.model, "worktree") }).run(
        loadStatus({ ...$.model, worktree: on }, $.model.project),
      ),
    PickedMachine: ($, { value }) =>
      $.props.kind === "terminal"
        ? $.evolve({ terminalMachine: value })
        : $.evolve({
            machine: value,
            touched: touch($.model, "machine"),
            ompModels: [],
            ompAliases: {},
            ompPresets: [],
            ompEfforts: [],
          }).run(LoadHarnesses.make({ machine: value === $.props.machines[0]?.name ? "" : value })),
    // The new profile supplies its own main model until explicitly overridden.
    PickedProfile: ($, { value }) =>
      $.evolve({
        profile: value,
        ...(mainModel($.model.prompt, $.model.mentions) ? {} : { ompModel: "" }),
        chosen: $.model.chosen && { ...$.model.chosen, ompModel: "" },
        touched: touch($.model, "profile", "ompModel"),
      }),
    // Models and efforts are each harness's own (claude's "opus" means nothing to omp): a switch
    // goes back to the new one's default effort, and a model the prompt names of the other one
    // back to words. The one that runs it gives way to the one picked here. Both hold for
    // this opening only: the default harness is Settings'.
    PickedRunner: ($, { value }) => {
      const { harness, model: picked } = readRunner(value)
      const was = $.model
      const switched = harness !== was.harness
      const own = (one: Mention) =>
        one.kind !== "model" || (harness !== "claude-sdk" && harnessOf(one.token) === harness)
      const main = mainModel(was.prompt, was.mentions)
      const lead = main?.model
      const dropped = modelsIn(was.prompt, was.mentions).filter(
        (one) => !own(one) && one.token !== lead?.token,
      )
      const offered = harness === "omp" ? was.models.omp : was.models.claude
      const next =
        lead && harness !== "claude-sdk"
          ? offered.find((one) => modelValue(one) === picked)
          : undefined
      const prompt = mapMentions(was.prompt, was.mentions, (one) =>
        one.at !== main?.at ? `@${one.label}` : next && `@${next.label}`,
      )
      const mentions = Object.fromEntries(
        Object.entries({ ...was.mentions, ...(next ? { [next.label]: next } : {}) }).filter(
          ([, one]) => own(one),
        ),
      )
      const model = runOn({
        ...was,
        prompt,
        mentions,
        mention: null,
        chosen: null,
        edits: lead ? was.edits + 1 : was.edits,
        dropped: [...new Set(dropped.map((one) => one.label))],
        harness,
        ompModel: picked,
        ...(switched
          ? {
              ompEffort: "",
              ompPreset:
                harness === "omp" && was.ompPresets.includes(was.presetDefault)
                  ? was.presetDefault
                  : "",
              extraArgs: argsFor(was, harness),
              touched: touch(was, "harness", "ompModel", "ompEffort", "ompPreset").filter(
                (field) => field !== "extraArgs",
              ),
              changed: was.changed.filter((field) => field !== "extraArgs"),
            }
          : { touched: touch(was, "ompModel") }),
      })
      return model
    },
    PickedOmpEffort: ($, { value }) =>
      $.evolve({
        ompEffort: value,
        touched: touch($.model, "ompEffort"),
        byHand: hand($.model, "effort"),
      }),
    PickedOmpPreset: ($, { value }) =>
      $.evolve({ ompPreset: value, touched: touch($.model, "ompPreset") }),
    LoadedOwn: ($, { own }) =>
      $.set({
        ...$.model,
        own,
        ompModel: $.model.touched.includes("ompModel")
          ? $.model.ompModel
          : availableDefault(own, $.model.ompModel),
        harness: "claude-sdk",
        defaultHarness: "claude-sdk",
      }),
    LoadedHarnesses: ($, { machine, models, aliases, efforts, presets }) => {
      const asked = $.model.machine === ($.props.machines[0]?.name ?? "") ? "" : $.model.machine
      return machine !== asked
        ? $.model
        : $.evolve({
            ompModels: [...models],
            ompAliases: { ...aliases },
            ompEfforts: [...efforts],
            ompPresets: [...presets],
            // Only a preset this machine defines; else omp's own roles.
            ompPreset: presets.includes($.model.ompPreset) ? $.model.ompPreset : "",
          })
    },
    ToggledAdvanced: ($) => $.evolve({ advanced: (open) => !open }),
    ToggledPlanMode: ($) =>
      $.evolve({ planMode: !heard($.model).planMode, byHand: hand($.model, "plan") }),
    ToggledAutoTitle: ($) =>
      $.evolve({ autoTitle: (on) => !on, touched: touch($.model, "autoTitle") }),
    // Another reader reads it anew; with none left, what was read no longer counts.
    ToggledReader: ($, { which }) => {
      const model = $.model
      const next = placed({
        ...model,
        readers: { ...model.readers, [which]: !model.readers[which] },
        touched: touch(model, `readers.${which}`),
        says: null,
        readFor: "",
        holding: false,
      })
      return $.set(next).run(...reads(model, next))
    },
    ToggledOpenAfter: ($) => $.evolve({ openAfter: (on) => !on }),
    ToggledArchiveWhenFinished: ($) =>
      $.evolve({
        archiveWhenFinished: !heard($.model).archiveWhenFinished,
        byHand: hand($.model, "archive"),
      }),
    // The machine override belongs to one launch, even when the dialog stays open.
    // A Git one may have updated its base: where that stands is asked again.
    Made: ($) => {
      if ($.props.kind === "terminal")
        return $.evolve({}).run(HtmlCommand.focus(CommandField, () => Component.noop))
      const reset = $.model.machine !== $.model.defaultMachine
      // The next one goes to the same repository, named in the fresh prompt.
      const { project } = $.model
      const blank: CreatorModel = { ...$.model, prompt: "", mentions: {} }
      const again = placed(project === "" ? blank : withRepo(blank, $.props.projects, project))
      const cleared = $.evolve({
        machine: $.model.defaultMachine,
        // Its flags were kept as it started.
        ...(keepsArgs($.model) ? { defaultArgs: $.model.extraArgs.trim() } : {}),
        ...(reset ? { ompModels: [], ompAliases: {}, ompPresets: [], ompEfforts: [] } : {}),
        touched: $.model.touched.filter(
          (field) => field !== "machine" && !field.startsWith("readers."),
        ),
        readers: $.model.readersSetting,
        prompt: again.prompt,
        mentions: again.mentions,
        mention: null,
        files: [],
        prefilled: project,
        home: null,
        trees: [],
        says: null,
        readFor: "",
        byHand: [],
        holding: false,
        chosen: null,
        harness: again.harness,
        ompModel: again.ompModel,
        ompEffort: again.ompEffort,
        ompPreset: again.ompPreset,
        extraArgs: again.extraArgs,
        dropped: [],
        plain: [],
        attachments: [],
        branch: "",
        pasteNote: null,
        asking: false,
        edits: (n) => n + 1,
      }).run(HtmlCommand.focus(Prompt, () => Component.noop))
      const next = reset
        ? cleared.run(
            LoadHarnesses.make({
              machine:
                $.model.defaultMachine === $.props.machines[0]?.name ? "" : $.model.defaultMachine,
            }),
          )
        : cleared
      return project !== "" ? next.run(loadStatus($.model, $.model.project)) : next
    },
    UpdatedExtraArgs: ($, { value }) =>
      $.evolve({
        extraArgs: value,
        touched: touch($.model, "extraArgs"),
        changed: change($.model, "extraArgs"),
      }),
    Attached: ($, { state, text }) =>
      state === "sending"
        ? $.evolve({ uploading: (n) => n + 1, pasteNote: null })
        : state === "failed"
          ? $.evolve({
              uploading: Math.max(0, $.model.uploading - 1),
              pasteNote: `The file did not go: ${text}`,
            })
          : $.evolve({
              uploading: Math.max(0, $.model.uploading - 1),
              attachments: [
                ...$.model.attachments,
                ...text
                  .split("\n")
                  .filter((one) => one !== "" && !$.model.attachments.includes(one)),
              ],
            }),
    RemovedAttachment: ($, { path }) =>
      $.evolve({ attachments: $.model.attachments.filter((one) => one !== path) }),
    UpdatedPrefix: ($, { value }) =>
      $.evolve({ prefix: value, changed: change($.model, "prefix") }),
    UpdatedBranch: ($, { value }) => $.evolve({ branch: value.replace(/\s+/g, "-") }),
    UpdatedCommand: ($, { value }) => $.evolve({ command: value }),
    UpdatedName: ($, { value }) => $.evolve({ name: value }),
    PressedCreate: ($) => $.model,
    BeganAnew: ($) => $.evolve({}).run(BeginAnew.make()),
    Submitted: ($) => {
      // A file still uploading has no path in the prompt yet: the agent would start without it.
      if (
        !$.props.open ||
        $.props.busy ||
        $.model.uploading > 0 ||
        ($.model.holding && $.props.kind !== "terminal") ||
        launchProblem(heard($.model), $.props)
      )
        return $.model
      const { projects } = $.props
      const model = heard($.model)
      const kind = kindOf(model, $.props)
      if (kind === "terminal") {
        const command = model.command.trim()
        // No folder: the server starts it in the home folder.
        const folder = model.folder
        return $.emit(
          CreatorEvents.Created({
            kind,
            title: model.name.trim() || command || "shell",
            prompt: "",
            project: nameOf(projects, folder) || folder.split("/").at(-1) || "~",
            cwd: folder,
            branch: null,
            base: "",
            worktree: false,
            repos: [],
            machine: model.terminalMachine,
            profile: "",
            command,
            prefix: "",
            pickedProfile: "",
            harness: "claude",
            keepArgs: false,
            model: "",
            effort: "",
            preset: "",
            planMode: false,
            archiveWhenFinished: false,
            autoTitle: null,
            named: true,
            extraArgs: "",
            attachments: [],
            openAfter: model.openAfter,
            updateBase: false,
          }),
        )
      }
      // A repository's name that was never picked: which one, or none, is the person's to say.
      if (unpicked({ ...model, asking: true }, $.props) !== undefined)
        return $.evolve({ asking: true, mention: null, update: null })
      // What it says of the settings is not known yet: Create waits for that, not for long.
      const ask = askOf(model, $.props)
      if (ask && ask.key !== model.readFor)
        return $.evolve({ holding: true, holds: model.holds + 1 })
          .run(ReadPrompt.make(ask))
          .run(StopHolding.make({ hold: model.holds + 1 }))
      // Behind its upstream and able to fast-forward: Create waits for the person's answer.
      if (
        model.update === null &&
        isLocal(model, $.props.machines) &&
        behinds(model).some(updatable)
      ) {
        return $.evolve({ asking: true }).run(HtmlCommand.focus(UpdateButton, () => Component.noop))
      }
      // The draft stays until the agent starts (the App clears it then): a refused Create loses nothing.
      return $.evolve({ asking: false, update: null }).emit(
        agentCreated(model, $.props, model.update === true),
      )
    },
    // The same Create, its question answered: it is still read, and still asks what else it must.
    ChoseUpdate: ($, { update }) =>
      $.model.holding ? $.model : $.evolve({ asking: false, update }).run(Resubmit.make()),
  },
  // Each start with "Go to" off counts up `made`: a new key, so one Made for each.
  subscriptions: ({ props, model }) => [
    props.asked > 0 &&
      Subscription.make("asked", props.asked, () => Stream.make(CreatorMessage.AskedKind())),
    props.made > 0 &&
      Subscription.make("made", props.made, () => Stream.make(CreatorMessage.Made())),
    // Read as typing pauses, so what it says of the settings shows before Create.
    ...(() => {
      const ask = props.open ? askOf(model, props) : undefined
      return ask && ask.key !== model.readFor
        ? [
            Subscription.make("read", ask.key, () =>
              Stream.fromEffect(Effect.sleep(readPause)).pipe(
                Stream.map(() => CreatorMessage.PausedToRead()),
              ),
            ),
          ]
        : []
    })(),
    // Each edit restarts the pause; the prompt is saved once typing stops.
    // Not once it has closed: an agent that started within the pause took its prompt with it.
    props.open &&
      draftOwed(model) &&
      Subscription.make("draft", model.edits, () =>
        Stream.fromEffect(Effect.sleep(draftPause)).pipe(
          Stream.map(() => CreatorMessage.PausedTyping()),
        ),
      ),
  ],
  view: (h, set) => {
    // Every field shows what will be used: what the prompt says, unless set by hand.
    const model = heard(set)
    const kind = kindOf(model, h.props)
    const held = model.holding && kind !== "terminal"
    const { projects, machines, profiles, providers, opened } = h.props
    const git = kind === "git"
    const terminal = kind === "terminal"
    const unavailable = launchProblem(model, h.props)
    const uploadBlocked = machineProblem(model, h.props) !== null
    const choices = choicesOf(projects, model.filter)

    const title = promptTitle(wordsOf(model))
    const pictures = [
      ...new Set([
        ...imagePaths(resolveFiles(model.prompt, model.files).text),
        ...model.attachments.filter(isImagePath),
      ]),
    ]
    const pictureHost = model.machine === (machines[0]?.name ?? "") ? "" : model.machine
    const pictureSrc = (path: string) =>
      `/api/file/raw?path=${encodeURIComponent(path)}${pictureHost === "" ? "" : `&host=${encodeURIComponent(pictureHost)}`}`
    const preview = git
      ? model.worktree
        ? branchOf(model, opened)
        : ""
      : terminal
        ? ""
        : generateName(title || "agent", suffixOf(opened))
    // A field: its label above it, as today's dialog lays them out.
    const row = (id: string, label: string, ...control: View.Children<any, never>) =>
      h.div
        .key(id)
        .class("creator-field flex min-w-0 flex-col gap-1")
        .children(
          h.label.class("text-12 text-muted").attr("for", h.id(id)).children(label),
          ...control,
        )
    const needsChoice =
      !terminal && model.defaultsState === "failed" && !model.touched.includes("machine")
    const selected = selectedMachine(model, kind)
    const machineRow = row(
      "machine",
      "Machine",
      h.select
        .id(h.id("machine"))
        .class(fieldClass("creator-machine"))
        .value(needsChoice ? "" : selected || machines[0]?.name || "")
        .disabled(model.uploading > 0)
        .on("change", ({ value }) => CreatorMessage.PickedMachine({ value }))
        .children(
          needsChoice &&
            h.option
              .key("choose")
              .attr("value", "")
              .selected(true)
              .disabled(true)
              .children("Choose a machine…"),
          selected !== "" &&
            !machines.some((one) => one.name === selected) &&
            h.option
              .key(selected)
              .attr("value", selected)
              .selected(true)
              .disabled(true)
              .children(`${selected} (unavailable)`),
          machines.map((machine) =>
            h.option
              .key(machine.name)
              .attr("value", machine.name)
              .disabled(!machine.ready)
              .selected(!needsChoice && (selected || machines[0]?.name) === machine.name)
              .children(machine.label),
          ),
        ),
    )
    // A terminal's folder: a project's, or a typed /path.
    const picker = (label: string) =>
      row(
        "project",
        label,
        h.div.class("creator-project relative w-full").children(
          h.input
            .id(h.id("project"))
            .ref(Picker)
            .class(fieldClass())
            .attr("role", "combobox")
            .attr("aria-expanded", model.picking ? "true" : "false")
            .attr("aria-controls", h.id("projects"))
            .attr("autocomplete", "off")
            .attr("spellcheck", "false")
            .attr("placeholder", "~ (home), a project, or a /path")
            .value(model.picking ? model.filter : nameOf(projects, model.folder) || model.folder)
            .on("focus", CreatorMessage.FocusedProject())
            .on("blur", CreatorMessage.BlurredProject())
            .on("input", ({ value }) => CreatorMessage.UpdatedFilter({ value }))
            .on(
              "keydown",
              (press) =>
                submitKey(press) ??
                (model.picking && ["ArrowDown", "ArrowUp", "Enter", "Escape"].includes(press.key)
                  ? CreatorMessage.PressedProjectKey({ key: press.key })
                  : undefined),
              { preventDefault: true },
            ),
          model.picking &&
            h.ul
              .class(
                "composer-list clip-rows absolute top-full left-0 z-20 mt-1 w-full rounded-surface border border-faint bg-surface-deep py-1 shadow-float",
              )
              .id(h.id("projects"))
              .attr("role", "listbox")
              .children(
                choices.length === 0 && h.props.projectsLoaded === false
                  ? h.li
                      .class("composer-none px-3 py-2")
                      .children(Loading(h, "Loading the projects…"))
                  : choices.length === 0
                    ? h.li
                        .class("composer-none px-3 py-2 text-13 text-muted")
                        .children("No project matches; a /path works too.")
                    : choices.map((project, index) =>
                        h.li
                          .key(project.path)
                          .class(
                            "composer-option flex cursor-pointer items-baseline justify-between gap-3 px-3 py-2 text-13",
                            index === model.highlighted
                              ? "composer-option-on bg-accent-tint"
                              : "hover:bg-accent-tint",
                          )
                          .attr("role", "option")
                          .attr("aria-selected", index === model.highlighted ? "true" : "false")
                          .on("mousedown", CreatorMessage.PickedProject({ path: project.path }), {
                            preventDefault: true,
                          })
                          .children(
                            h.span
                              .class(
                                "composer-option-name flex-none",
                                index === model.highlighted ? "text-accent" : "text-strong",
                              )
                              .children(project.name),
                            // Cut from the left, where paths agree; the mark keeps the slashes in place.
                            h.span
                              .class(
                                "composer-option-path truncate-1 font-label text-11 text-muted",
                              )
                              .attr("dir", "rtl")
                              .children(`\u200e${project.path}`),
                          ),
                      ),
              ),
        ),
      )
    const local = isLocal(model, machines)
    const gatewayProfile = profiles[model.profile]?.gateway === true
    const gatewayModel =
      model.harness === "claude" &&
      (gatewayProfile ||
        (model.profile === "" &&
          providers.some(
            (provider) =>
              provider.api !== "subscription" &&
              model.ompModel.startsWith(`${provider.name}/`) &&
              provider.models.some((one) => model.ompModel === `${provider.name}/${one.id}`),
          )))
    const profileRow = row(
      "profile",
      "Model profile",
      h.select
        .id(h.id("profile"))
        .class(fieldClass())
        .on("change", ({ value }) => CreatorMessage.PickedProfile({ value }))
        .children(
          h.option
            .key("")
            .attr("value", "")
            .selected(model.profile === "")
            .children("None"),
          Object.keys(profiles).map((name) =>
            h.option
              .key(name)
              .attr("value", name)
              .selected(model.profile === name)
              .children(name),
          ),
        ),
      h.span
        .class("creator-hint text-12 text-muted")
        .children(
          model.profile !== ""
            ? "The profile sets the endpoint and default models."
            : gatewayModel
              ? "Uses throne’s gateway without a saved profile."
              : "Runs on your Claude Code subscription.",
        ),
    )
    // An API-credits agent's models and efforts are Claude's; omp's come from its machine.
    const sdk = model.harness === "claude-sdk"
    const claude = model.harness === "claude"
    const effortChoices = effortsOf(model)
    const effort = pickedEffort(model)
    const claudeScope = gatewayProfile ? "gateway" : local && !model.profile ? "local" : "claude"
    // The harness and its model are one choice, as they are in the prompt.
    const claudeSource = {
      kind: "claude" as const,
      scope: claudeScope as "gateway" | "local" | "claude",
      providers,
      empty: model.profile ? "Profile default" : "default",
      description: "",
    }
    const helpers = modelsIn(model.prompt, model.mentions).filter(
      (one) => one.token !== mainModel(model.prompt, model.mentions)?.model.token,
    )
    const runnerRow = row(
      "runner",
      "Runs on",
      ModelPicker(h, {
        key: "runner",
        props: {
          id: h.id("runner"),
          label: "Runs on",
          value: runnerValue(model.harness, model.ompModel),
          source: {
            kind: "any",
            machine: local ? "" : model.machine,
            claude: model.own ? null : claudeSource,
            omp: model.own
              ? null
              : {
                  kind: "omp",
                  machine: local ? "" : model.machine,
                  configured: model.ompModels,
                  aliases: model.ompAliases,
                },
            sdk: local
              ? {
                  ...claudeSource,
                  scope: "sdk",
                  ...(model.own ? { own: model.own } : {}),
                }
              : null,
          },
        },
        onEmit: { Chose: ({ value }) => CreatorMessage.PickedRunner({ value }) },
      }),
      sdk &&
        !model.own &&
        h.p
          .class("creator-hint text-12 text-muted")
          .children("Billed to your plan's monthly API credits, on this machine."),
      helpers.length > 0 &&
        h.p
          .class("creator-helpers text-12 text-muted")
          .children(`Helpers: ${[...new Set(helpers.map((one) => one.label))].join(", ")}`),
      model.dropped.length > 0 &&
        h.p
          .class("creator-dropped text-12 text-warn")
          .attr("role", "status")
          .children(
            `Only words now, since ${model.harness === "omp" ? "Oh My Pi" : model.harness === "claude" ? "Claude Code" : "API credits"} can't run them: ${model.dropped.map((one) => `@${one}`).join(", ")}`,
          ),
    )
    const ompEffortRow = row(
      "ompEffort",
      "Thinking effort",
      model.own
        ? EffortSelect(h, effortChoices, effort, (value) =>
            CreatorMessage.PickedOmpEffort({ value }),
          ).id(h.id("ompEffort"))
        : h.select
            .id(h.id("ompEffort"))
            .class(fieldClass())
            .value(effort)
            .on("change", ({ value }) => CreatorMessage.PickedOmpEffort({ value }))
            .children(
              h.option
                .key("")
                .attr("value", "")
                .selected(effort === "")
                .children("default"),
              effortChoices.map((one) =>
                h.option
                  .key(one)
                  .attr("value", one)
                  .selected(effort === one)
                  .children(one),
              ),
            ),
    )
    // omp's model presets on the picked machine: a whole role setup (default,
    // slow, task, …) plus its thinking level, for this agent's run only. Shown
    // for omp alone, and only where that machine's omp defines some.
    const presetRow =
      model.harness === "omp" &&
      model.ompPresets.length > 0 &&
      row(
        "ompPreset",
        "Model preset",
        h.select
          .id(h.id("ompPreset"))
          .class(fieldClass())
          .value(model.ompPreset)
          .on("change", ({ value }) => CreatorMessage.PickedOmpPreset({ value }))
          .children(
            h.option
              .key("")
              .attr("value", "")
              .selected(model.ompPreset === "")
              .children("None (omp default)"),
            model.ompPresets.map((one) =>
              h.option
                .key(one)
                .attr("value", one)
                .selected(model.ompPreset === one)
                .children(one),
            ),
          ),
        model.ompPreset !== "" &&
          (model.ompModel.trim() !== "" || model.ompEffort !== "") &&
          h.p
            .class("creator-hint mt-1 text-12 text-muted")
            .children(
              "The model and effort above still win for the main session; every other role follows the preset.",
            ),
      )
    // Where it works: a repository the prompt names, or a new folder. Chosen here, it is written there.
    const repos = repoMentions(projects)
    const named = reposIn(model.prompt, model.mentions)
    const several = model.trees.length > 0
    const homeLabel = model.project === "" ? "" : repoLabelIn(model)
    const homeRow = row(
      "home",
      "Works in",
      PickerField(h, {
        key: "home",
        props: {
          label: "Works in",
          id: h.id("home"),
          value: model.project || newFolder,
          placeholder: "New folder",
          items: [
            {
              value: newFolder,
              label: several ? "A new folder that links to each" : "New empty folder",
            },
            ...(several
              ? named.map((path) => ({ value: path, label: labelOf(model, path) }))
              : repos.map((one) => ({ value: repoPath(one.token)!, label: one.label }))),
            ...(!several && model.project !== "" && !repos.some((one) => isHome(model, one.token))
              ? [{ value: model.project, label: homeLabel }]
              : []),
          ],
          custom: false,
          disabled: false,
        },
        onEmit: {
          Chose: ({ value }) =>
            CreatorMessage.PickedHome({ path: value === newFolder ? "" : value }),
        },
      }),
    )
    const checkoutRow = row(
      "checkout",
      "Checkout",
      h.select
        .id(h.id("checkout"))
        .class(fieldClass())
        .value(model.worktree ? "worktree" : "none")
        .on("change", ({ value }) => CreatorMessage.ToggledWorktree({ on: value === "worktree" }))
        .children(
          h.option
            .key("worktree")
            .attr("value", "worktree")
            .selected(model.worktree)
            .children("New worktree"),
          h.option
            .key("none")
            .attr("value", "none")
            .selected(!model.worktree)
            .children("The repository itself"),
        ),
    )
    // Several repositories: a worktree in each, linked from a new folder it works in.
    const treeRows = model.trees.map(({ project, base, branches, current }) => {
      const label = labelOf(model, project)
      return h.div
        .key(`tree:${project}`)
        .class("creator-tree grid grid-cols-3 items-center gap-x-4 gap-y-2 text-13")
        .children(
          h.span.class("min-w-0 truncate-1 text-strong").attr("title", project).children(label),
          PickerField(h, {
            key: `base:${project}`,
            props: {
              label: `Base branch of ${label}`,
              id: h.id(`base-${project}`),
              value: base,
              placeholder: current || "HEAD",
              items: branches.map((name) => ({
                value: name,
                label: name,
                ...(name === current ? { note: "current" } : {}),
              })),
              custom: true,
              disabled: !local,
            },
            onEmit: { Chose: ({ value }) => CreatorMessage.PickedTreeBase({ project, value }) },
          }),
          Button(h, {
            kind: "quiet",
            label: "Remove",
            ariaLabel: `Remove ${label}`,
            hook: "justify-self-start",
          }).on("click", CreatorMessage.RemovedTree({ project })),
        )
    })
    // A repository's name typed or pasted, not picked: asked about, never guessed.
    const loose = unpicked(model, h.props)
    const looseNote =
      loose !== undefined &&
      h.div
        .key("loose")
        .class("creator-loose flex flex-wrap items-center gap-x-3 gap-y-2 text-12 text-warn")
        .attr("role", model.asking ? "alert" : undefined)
        .children(
          h.p
            .class("min-w-0")
            .children(
              loose.repos.length === 1
                ? `@${loose.word} is a repository's name. Did you mean it?`
                : `@${loose.word} is the name of ${loose.repos.length} repositories. Which one?`,
            ),
          h.div
            .class("flex flex-wrap gap-2")
            .children(
              ...loose.repos.map((one) =>
                Button(h, { kind: "secondary", label: one.detail }).on(
                  "click",
                  CreatorMessage.ResolvedRepo({ path: repoPath(one.token)! }),
                ),
              ),
              Button(h, { kind: "quiet", label: "Just text" }).on(
                "click",
                CreatorMessage.ResolvedRepo({ path: "" }),
              ),
            ),
        )
    // What the worktree starts from: the project's branches, the one it is on marked;
    // any ref may be typed (a remote branch is fetched first). Empty is the repository's HEAD.
    const baseRow = row(
      "base",
      "Base branch",
      PickerField(h, {
        key: "base",
        props: {
          label: "Base branch",
          id: h.id("base"),
          value: model.base,
          placeholder: model.current || "HEAD",
          items: model.branches.map((name) => ({
            value: name,
            label: name,
            ...(name === model.current ? { note: "current" } : {}),
          })),
          custom: true,
          disabled: model.project === "" || !local,
        },
        onEmit: { Chose: ({ value }) => CreatorMessage.PickedBase({ value }) },
      }),
    )
    // The start's local branch is behind its upstream: say so, and offer to bring it up to
    // date with the Create. Create pressed, it waits here for one of the two.
    const late = behinds(model)
    const plural = (n: number) => `${n} commit${n === 1 ? "" : "s"}`
    const behindNote =
      late.length > 0 &&
      h.div
        .key("behind")
        .class("creator-behind flex flex-wrap items-center gap-x-3 gap-y-2 text-12 text-warn")
        .attr("role", model.asking ? "alert" : undefined)
        .children(
          h.div
            .class("min-w-0 flex-1 max-md:basis-full")
            .children(
              late.map((status) =>
                h.p
                  .key(status.project)
                  .children(
                    several && `${labelOf(model, status.project)}: `,
                    status.ahead > 0
                      ? `${status.branch} has diverged from ${status.upstream}: ${plural(status.behind)} behind, ${plural(status.ahead)} ahead. ${
                          fromUpstream(model, status)
                            ? `It starts from ${status.upstream}; pick ${status.branch} to keep the local commits.`
                            : `It starts from the local ${status.branch}.`
                        }`
                      : `${status.branch} is ${plural(status.behind)} behind ${status.upstream}.`,
                  ),
              ),
            ),
          late.some(updatable) &&
            h.div.class("flex flex-wrap gap-2").children(
              Button(h, {
                kind: model.asking ? "primary" : "secondary",
                label: several
                  ? "Update and create"
                  : `Update ${late.find(updatable)!.branch} and create`,
              })
                .ref(UpdateButton)
                .disabled(h.props.busy || unavailable !== null)
                .on("click", CreatorMessage.ChoseUpdate({ update: true })),
              Button(h, {
                kind: "quiet",
                label: "Create anyway",
              })
                .disabled(h.props.busy || unavailable !== null)
                .on("click", CreatorMessage.ChoseUpdate({ update: false })),
            ),
        )
    // What Create will do, in words: the fields themselves are under Advanced.
    const list = (all: ReadonlyArray<string>) =>
      all.length < 2 ? all.join("") : `${all.slice(0, -1).join(", ")} and ${all.at(-1)}`
    const others = model.trees.map((one) => labelOf(model, one.project))
    const start = model.base.trim() || model.current
    const place = git
      ? [
          homeLabel,
          !local ? `on ${model.machine}` : !model.worktree && "in its own checkout",
          local && model.worktree && `in a new worktree${start === "" ? "" : ` from ${start}`}`,
          several && `with a worktree of ${list(others)} too`,
        ]
      : model.own
        ? ["the cloud"]
        : [
            several
              ? `a new folder, with a worktree each of ${list(others)}`
              : "a new empty folder",
            !local && `on ${model.machine}`,
          ]
    const words = (all: ReadonlyArray<string | false>) => all.filter(Boolean).join(", ")
    const summary = `Works in ${words(place)}. Runs on ${words([
      `${model.own ? ownName : harnessName[model.harness]} (${model.own ? ownModelName(model.own, model.ompModel) : model.ompModel || "default model"})`,
      effort !== "" && (model.own ? effortName(effort) : `${effort} effort`),
      model.planMode && !sdk && "planning first",
      model.archiveWhenFinished && archivable(model, machines) && "archiving itself when done",
      helpers.length > 0 && `with ${list([...new Set(helpers.map((one) => one.label))])} to help`,
    ])}.`
    const { says } = set
    const fromPrompt =
      says === null
        ? []
        : [
            says.home !== null &&
              set.home === null &&
              several &&
              git &&
              `most of the work is in ${homeLabel}`,
            effort !== pickedEffort(set) && (model.own ? effortName(effort) : `${effort} effort`),
            model.planMode !== set.planMode && "a plan first",
            model.archiveWhenFinished !== set.archiveWhenFinished && "archive when done",
            model.worktree !== set.worktree && git && "no new worktree",
          ].filter((one) => one !== false)
    const summaryNote = h.div
      .key("summary")
      .class("creator-summary flex flex-col gap-1 text-12 text-muted")
      .attr("aria-live", "polite")
      .children(
        h.p.class("wrap-anywhere").children(summary),
        fromPrompt.length > 0 &&
          h.p
            .class("creator-heard text-ink")
            .children(`From your prompt: ${fromPrompt.join(", ")}.`),
      )
    const advanced =
      model.advanced &&
      h.div.class("creator-advanced grid grid-cols-2 gap-x-4 gap-y-3 max-md:grid-cols-1").children(
        h.div
          .key("where")
          .class(
            cx(
              "creator-place col-span-2 grid gap-x-4 gap-y-3 max-md:col-span-1 max-md:grid-cols-1",
              git ? "grid-cols-3" : "grid-cols-2",
            ),
          )
          .children(homeRow, git && checkoutRow, git && local && model.worktree && baseRow),
        several &&
          h.div
            .key("places")
            .class("creator-places col-span-2 flex flex-col gap-2 max-md:col-span-1")
            .children(
              h.p
                .class("text-12 text-muted")
                .children(git ? "And a worktree of its own in:" : "A worktree of its own in:"),
              ...treeRows,
            ),
        h.div
          .key("who")
          .class(
            "creator-agent-row col-span-2 grid grid-cols-3 gap-x-4 gap-y-3 max-md:col-span-1 max-md:grid-cols-1",
          )
          .children(
            h.div.key("runner").class("col-span-2 min-w-0 max-md:col-span-1").children(runnerRow),
            (!model.own || effortChoices.length > 0) && ompEffortRow,
          ),
        gatewayModel &&
          h.p
            .class("creator-hint col-span-2 text-12 text-muted max-md:col-span-1")
            .children(
              local
                ? "Uses throne’s gateway. Claude.ai connectors won’t load; MCP servers configured in Claude Code still work."
                : "Choose this machine or a different model. The gateway is local to throne.",
            ),
        presetRow,
        machineRow,
        claude && profileRow,
        h.div
          .class("col-span-2 grid grid-cols-2 gap-x-4 gap-y-3 max-md:col-span-1 max-md:grid-cols-1")
          .children(
            !sdk &&
              h.div.class("flex flex-col gap-3").children(
                Switch(h, {
                  on: model.planMode,
                  label: "Start in plan mode",
                  message: CreatorMessage.ToggledPlanMode(),
                }),
                archivable(model, machines) &&
                  Switch(h, {
                    on: model.archiveWhenFinished,
                    label: "Archive when finished",
                    message: CreatorMessage.ToggledArchiveWhenFinished(),
                  }),
              ),
            Switch(h, {
              on: model.autoTitle,
              label: "Auto-title from the prompt",
              hint: "Sends the prompt to the titling model. Off names the agent from the prompt's first line.",
              message: CreatorMessage.ToggledAutoTitle(),
            }),
            Switch(h, {
              on: model.readers.decision,
              label: "Read the prompt with the decision model",
              hint: "Sets the effort, plan mode and repository it asks for. Settings › Agents › Naming has the default.",
              message: CreatorMessage.ToggledReader({ which: "decision" }),
            }),
            Switch(h, {
              on: model.readers.endpoint,
              label: "Read the prompt with the naming model",
              hint: "Asked when the decision model is off or does not answer.",
              message: CreatorMessage.ToggledReader({ which: "endpoint" }),
            }),
          ),
        git &&
          local &&
          model.worktree &&
          row(
            "prefix",
            "Branch prefix",
            h.input
              .id(h.id("prefix"))
              .class(fieldClass("mono font-mono"))
              .attr("placeholder", "feat/")
              .attr("spellcheck", "false")
              .value(model.prefix)
              .on("input", ({ value }) => CreatorMessage.UpdatedPrefix({ value })),
          ),
        git &&
          local &&
          model.worktree &&
          row(
            "branch",
            "Branch name",
            h.input
              .id(h.id("branch"))
              .class(fieldClass("mono font-mono"))
              .attr("placeholder", generateName(title || "agent", suffixOf(opened)))
              .attr("spellcheck", "false")
              .value(model.branch)
              .on("input", ({ value }) => CreatorMessage.UpdatedBranch({ value })),
          ),
        git &&
          local &&
          preview !== "" &&
          h.p
            .class("creator-preview col-span-2 text-12 text-muted max-md:col-span-1")
            .children(
              "Branch ",
              h.span.class("mono font-mono text-strong wrap-anywhere").children(preview),
            ),
        !sdk &&
          h.div.class("col-span-2 max-md:col-span-1").children(
            row(
              "extraArgs",
              "Extra CLI args",
              h.input
                .id(h.id("extraArgs"))
                .class(fieldClass("mono font-mono"))
                .attr("spellcheck", "false")
                .attr("autocomplete", "off")
                .attr(
                  "placeholder",
                  linked()
                    ? "for this agent alone: the usual ones are kept at the machine"
                    : "appended to the launch command",
                )
                .value(model.extraArgs)
                .on("input", ({ value }) => CreatorMessage.UpdatedExtraArgs({ value })),
            ),
          ),
        h.div.class("col-span-2 flex items-center justify-between max-md:col-span-1").children(
          h.span.class("text-12 text-muted").children("Attachments"),
          h.label.class("relative focus-within:border-accent", buttonClass("secondary")).children(
            Icon(h, "plus"),
            "Add files",
            h.input
              .class(
                "absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-default",
              )
              .attr("type", "file")
              .attr("multiple", "")
              .attr("aria-label", "Add files")
              .disabled(uploadBlocked)
              .onMount(
                AttachPicker({ machine: pictureHost }).pipe(
                  Mount.map((done) => CreatorMessage.Attached(done)),
                ),
              ),
          ),
        ),
      )

    const grid = (...cells: View.Children<any, never>) =>
      h.div
        .class("creator-grid grid grid-cols-2 gap-x-4 gap-y-3 max-md:grid-cols-1")
        .children(...cells)
    const drawn = terminal
      ? []
      : draftSegments(model.prompt, model.mentions).flatMap(
          (one): ReadonlyArray<Segment | FileSegment> =>
            typeof one === "string" ? fileSegments(one, model.files) : [one],
        )
    const chips = drawn.some((one) => typeof one !== "string")
    const rows = terminal ? [] : rowsOf(model, h.props)
    const picked = Math.min(model.mention?.index ?? 0, rows.length - 1)
    /** What a key does while the @ list is up, or at a chip's end. */
    const mentionKey = (press: Html.KeyPayload): typeof CreatorMessage.Type | undefined => {
      if (press.composing || press.alt || press.ctrl || press.meta) return submitKey(press)
      if (rows.length > 0) {
        const by = press.key === "ArrowDown" ? 1 : press.key === "ArrowUp" ? -1 : 0
        if (by !== 0)
          return CreatorMessage.HighlightedMention({
            index: (picked + by + rows.length) % rows.length,
          })
        if ((press.key === "Enter" || press.key === "Tab") && !press.shift)
          return CreatorMessage.PickedMention({ mention: rows[picked]! })
        if (press.key === "Escape") return CreatorMessage.ClosedMentions()
      }
      if (press.key !== "Backspace" || press.selectionStart === null) return undefined
      if (press.selectionStart !== press.selectionEnd) return undefined
      const caret = press.selectionStart
      const file = fileSegments(model.prompt, model.files).find(
        (one) => typeof one !== "string" && one.at + one.file.length === caret,
      )
      const whole =
        typeof file === "object"
          ? { start: file.at, end: caret }
          : mentionBefore(model.prompt, model.mentions, caret)
      return whole && CreatorMessage.ErasedMention(whole)
    }
    // The dialog opens on its first field: a terminal's command, an agent's prompt.
    const body = (dialog: DialogParts): ReadonlyArray<View.Input<any, never>> =>
      terminal
        ? [
            row(
              "command",
              "Command",
              dialog
                .initialFocus(h.input)
                .id(h.id("command"))
                .ref(CommandField)
                // ⌘I can also open this form while the agent form is up.
                .onMount(FocusAndSelect())
                .class(fieldClass("mono font-mono"))
                .attr("spellcheck", "false")
                .attr("autocomplete", "off")
                .attr(
                  "placeholder",
                  "bun test --watch, htop, ssh laptop; empty for the login shell",
                )
                .value(model.command)
                .on("input", ({ value }) => CreatorMessage.UpdatedCommand({ value })),
            ),
            grid(
              picker("Folder"),
              // The shell in this browser is the only one that such a throne has.
              !offered("GET shell") && machineRow,
              row(
                "name",
                "Name (optional)",
                h.input
                  .id(h.id("name"))
                  .class(fieldClass())
                  .attr("placeholder", model.command.trim() || "shell")
                  .value(model.name)
                  .on("input", ({ value }) => CreatorMessage.UpdatedName({ value })),
              ),
            ),
          ]
        : [
            h.div
              .key("words")
              .class("creator-words relative")
              .children(
                chips &&
                  h.div
                    .key("chips")
                    .class("compose-chips text-13 text-strong")
                    .attr("aria-hidden", "true")
                    .onMount(ScrollsWithField())
                    .children(Words(h, drawn, true), model.prompt.endsWith("\n") && " "),
                dialog
                  .initialFocus(h.textarea)
                  .key("field")
                  .id(h.id("prompt"))
                  .ref(Prompt)
                  .class(
                    areaClass(cx("creator-prompt block resize-y", chips && "compose-field-chips")),
                  )
                  .attr("rows", "5")
                  .attr("aria-label", "Prompt (optional)")
                  .attr("aria-autocomplete", "list")
                  .attrs(
                    rows.length > 0
                      ? {
                          "aria-controls": mentionListId("creator"),
                          "aria-activedescendant": `${mentionListId("creator")}-${picked}`,
                        }
                      : {},
                  )
                  .attr("data-upload-blocked", uploadBlocked ? "" : undefined)
                  .attr(
                    "placeholder",
                    "What would you like the agent to do? @ to mention repos, models, agents, bots or machines",
                  )
                  .value(model.prompt)
                  .on("input", ({ value, selectionStart }) =>
                    CreatorMessage.UpdatedPrompt({ value, caret: selectionStart ?? null }),
                  )
                  .on("selectionchange", ({ selectionStart, selectionEnd }) =>
                    model.prompt.includes("@")
                      ? CreatorMessage.MovedCaret({
                          caret: selectionStart === selectionEnd ? selectionStart : null,
                        })
                      : undefined,
                  )
                  .on("keydown", mentionKey, { preventDefault: true })
                  .onMount(
                    PromptPaste({
                      machine:
                        model.machine === (h.props.machines[0]?.name ?? "") ? "" : model.machine,
                    }).pipe(Mount.map((pasted) => CreatorMessage.PastedFile({ event: pasted }))),
                  ),
              ),
            rows.length > 0 &&
              MentionList(h, {
                id: "creator",
                rows,
                index: picked,
                place: "creator-mentions",
                byHarness: true,
                note:
                  settledOn(model) !== undefined && rows.some((one) => one.kind === "model")
                    ? `Only ${settledOn(model) === "omp" ? "Oh My Pi" : "Claude Code"}'s models: the prompt already names one.`
                    : undefined,
                tip: model.tip,
                onTip: (tip) => CreatorMessage.ChangedTip({ tip }),
                onHighlight: (index) => CreatorMessage.HighlightedMention({ index }),
                onPick: (mention) => CreatorMessage.PickedMention({ mention }),
              }),
            looseNote,
            // A paste of a photo can take a while on a phone: the spinner says it started.
            model.uploading > 0 &&
              Loading(
                h,
                model.uploading === 1
                  ? "Uploading the file…"
                  : `Uploading ${model.uploading} files…`,
                { hook: "creator-paste" },
              ),
            model.pasteNote !== null &&
              h.p
                .class("creator-paste text-12 text-bad")
                .attr("role", "alert")
                .children(model.pasteNote),
            // The pictures it will see, as today's throne shows them: each image the
            // prompt names or that is attached, read from the agent's machine,
            // opening full size in a tab of its own.
            pictures.length > 0 &&
              h.ul
                .class("creator-images flex flex-wrap gap-2")
                .attr("aria-label", "Images")
                .children(
                  pictures.map((path) =>
                    h.li.key(path).children(
                      h.a
                        .class(
                          "creator-image block rounded-input border border-line p-1 hover:border-input-hover focus-visible:outline-2 focus-visible:outline-accent",
                        )
                        .attr("href", pictureSrc(path))
                        .attr("target", "_blank")
                        .attr("rel", "noreferrer")
                        .attr("title", path)
                        .children(
                          h.img
                            .class("thumb block object-contain")
                            .attr("src", pictureSrc(path))
                            .attr("alt", path.split("/").at(-1) ?? path)
                            .attr("loading", "lazy")
                            .attr("decoding", "async"),
                        ),
                    ),
                  ),
                ),
            // The files it is handed, each removable; named to it after the prompt.
            model.attachments.length > 0 &&
              h.ul
                .class("creator-attachments flex flex-wrap gap-2")
                .attr("aria-label", "Attachments")
                .children(
                  model.attachments.map((path) =>
                    h.li
                      .key(path)
                      .class(
                        "inline-flex min-w-0 max-w-full items-center gap-1 rounded-chip border border-line px-2 font-mono text-12 text-ink",
                      )
                      .children(
                        h.span
                          .class("min-w-0 truncate-1")
                          .attr("title", path)
                          .children(path.split("/").at(-1) ?? path),
                        Button(h, {
                          kind: "icon",
                          icon: "close",
                          ariaLabel: `Remove ${path.split("/").at(-1) ?? path}`,
                        }).on("click", CreatorMessage.RemovedAttachment({ path })),
                      ),
                  ),
                ),
            summaryNote,
            local && behindNote,
            Button(h, {
              kind: "quiet",
              hook: "creator-disclosure self-start",
              label: [
                h.span
                  .class(
                    "inline-flex motion-safe:transition-transform",
                    model.advanced && "rotate-90",
                  )
                  .attr("aria-hidden", "true")
                  .children(Icon(h, "chevron")),
                "Advanced",
              ],
            })
              .attr("aria-expanded", model.advanced ? "true" : "false")
              .on("click", CreatorMessage.ToggledAdvanced()),
            unavailable &&
              model.defaultsState !== "loading" &&
              h.p.class("text-13 text-bad").attr("role", "alert").children(unavailable),
            advanced,
          ]
    return Modal(h, {
      key: "creator",
      open: h.props.open,
      onClose: CreatorMessage.Cancelled(),
      place: "sheet",
      popupClass: cx(
        "creator @container/panel flex w-full max-w-narrow max-h-full flex-col overflow-clip p-0",
        // A full-screen sheet on a phone.
        "max-md:h-dvh max-md:max-h-dvh max-md:w-screen max-md:max-w-none max-md:border-0",
      ),
      content: (dialog) =>
        h.form
          .key(terminal ? "terminal" : "agent")
          .attr("aria-label", terminal ? "New terminal" : "New agent")
          .class("creator-form flex min-h-0 flex-1 flex-col")
          .on("submit", CreatorMessage.Submitted(), { preventDefault: true })
          .on("keydown", submitKey, { preventDefault: true })
          .children(
            h.header
              .class("creator-head flex flex-none items-start gap-3 border-b border-line px-4 py-3")
              .children(
                dialog
                  .title(
                    // As wide as the close button's side, so the kinds between them sit centred.
                    h.h2.class(
                      "creator-title flex h-control flex-1 items-center whitespace-nowrap text-16 font-medium text-strong",
                    ),
                  )
                  .children(
                    `${terminal ? "New terminal" : "New agent"}${whoseName() === undefined ? "" : ` on ${whoseName()}`}`,
                  ),
                h.div.class("creator-close flex min-w-0 flex-1 justify-end").children(
                  dialog
                    .close(h.button.class(buttonClass("icon")))
                    .attr("aria-label", "Close")
                    .children(Icon(h, "close")),
                ),
              ),
            h.div
              .class("creator-body flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4")
              .children(
                ...(body(dialog) as ReadonlyArray<View.Input<typeof CreatorMessage.Type, never>>),
              ),
            h.footer
              .class(
                "creator-foot sheet-foot flex flex-none flex-wrap items-center gap-3 border-t border-line px-4 py-3",
              )
              .children(
                // Why the server refused the last Create, beside the button that was pressed.
                h.props.refused !== null &&
                  h.p
                    .class("creator-refused basis-full text-12 text-bad")
                    .attr("role", "alert")
                    .children(`Could not start it: ${h.props.refused}`),
                [unreadable, unopened].some((one) => h.props.refused?.includes(one)) &&
                  h.button
                    .class("creator-anew", buttonClass("danger"))
                    .attr("type", "button")
                    .on("click", CreatorMessage.BeganAnew())
                    .children("Delete it and begin with an empty disk"),
                h.div.class("ml-auto flex flex-wrap items-center justify-end gap-3").children(
                  // ⌘Enter still creates; the switch says whether throne goes to it.
                  Switch(h, {
                    on: model.openAfter,
                    label: terminal ? "Go to terminal" : "Go to agent",
                    message: CreatorMessage.ToggledOpenAfter(),
                  }),
                  // On a phone the keyboard is up while the prompt has focus. A press that took
                  // focus off it would close the keyboard and move the button out from under
                  // the finger, so the click would miss: the press keeps focus where it is.
                  Button(h, {
                    kind: "primary",
                    label:
                      h.props.busy || model.holding
                        ? terminal
                          ? "Opening…"
                          : "Creating…"
                        : model.uploading > 0
                          ? "Uploading…"
                          : terminal
                            ? "Open terminal"
                            : "Create agent",
                    type: "submit",
                    pending: h.props.busy || held || model.uploading > 0,
                  })
                    .disabled(h.props.busy || held || model.uploading > 0 || unavailable !== null)
                    .on("mousedown", () => CreatorMessage.PressedCreate(), {
                      preventDefault: true,
                    }),
                ),
              ),
          ) as unknown as View.Content<typeof CreatorMessage.Type, never>,
    })
  },
})
