import type { ChiefOutcome, ChiefProposal, ChiefWatchState } from './chief'
import type { SandboxStack } from './sandbox'
import type { ChatPermissionReview } from './tool-reviewer'
import type { ThreadPermissionMode } from './permission-modes'

export type SessionKind = 'native' | 'wsl'

/** Parsed argv for a command run after a login shell has loaded its environment; no shell syntax is represented. */
export interface AgentCommand {
  executable: string
  args: string[]
}

/** Narrow platform union so the renderer does not need Node's types. */
export type HostPlatform = 'win32' | 'linux' | 'darwin' | 'other'

export interface TodoProject {
  id: string
  name: string
  /** This and the tasks' numbers are no longer shown; they stay in the file so that an older version can still read it. */
  shorthand: string
  nextTaskNumber: number
  columns: TodoColumn[]
  createdAt: string
}

export interface TodoColumn {
  id: string
  name: string
}

export interface TodoTask {
  id: string
  todoProjectId: string
  columnId: string
  number: number
  title: string
  description: string
  createdAt: string
  updatedAt: string
  /** When it was finished; one finished before this was kept has only `updatedAt`. Absent while it is not done. */
  doneAt?: string
  /** The Inbox thread started from it. */
  threadId?: string
  /** The unsent new-thread draft started from it, until it is sent and becomes `threadId`. */
  draftId?: string
}

export type TerminalSplitSide = 'left' | 'right' | 'top' | 'bottom'
export type TerminalResizeAxis = 'column' | 'row'

export type TerminalLayoutNode =
  | { type: 'pane'; paneId: string }
  | {
      type: 'split'
      id: string
      axis: TerminalResizeAxis
      ratio: number
      first: TerminalLayoutNode
      second: TerminalLayoutNode
    }

export interface Session {
  id: string
  name: string
  kind: SessionKind
  /** Required when kind === 'wsl', e.g. "Ubuntu-24.04". */
  distro?: string
  createdAt: string
}

/** Runtime filesystem root resolved from a live terminal or an Inbox folder. Never stored as a session. */
export type DirectoryContext = Session & { path: string }

export interface NewTodoProject {
  name: string
}
export type NewTodoTask = Pick<TodoTask, 'todoProjectId' | 'columnId' | 'title' | 'description'>

export interface Distro {
  name: string
  state: string
  version: number
  isDefault: boolean
}

/** Lifecycle of the PTY belonging to a session, as tracked by the main process. */
export type PtyStatus = 'none' | 'running' | 'exited'

export type InboxThreadStatus = 'idle' | 'working' | 'attention' | 'completed' | 'error'

export type InboxAttentionReason = 'permission' | 'question'

/** The model an OpenCode conversation uses; identifiers only. */
export interface OpenCodeModelRef {
  id: string
  providerId: string
  variant?: string
}

/**
 * One OpenCode conversation recorded in MDE's own inbox. Only metadata is stored,
 * never prompts or messages. A thread is unread while `lastActivityAt > readAt`.
 */
export interface InboxThread {
  /** Initial prompt failed; the created thread keeps its draft for retry. */
  sendError?: string
  id: string
  title: string
  /** Local display override; the OpenCode title continues to update separately. */
  customTitle?: string
  directory: string
  target: OpenCodeTarget
  /** Branch of `directory` at the last recorded activity; null when unknown or detached. */
  branch: string | null
  model?: OpenCodeModelRef
  status: InboxThreadStatus
  attentionReason?: InboxAttentionReason
  createdAt: number
  /** Last time the agent finished, failed, or asked for input (or first seen). */
  lastActivityAt: number
  /**
   * When the current run began, on this computer's clock. Set while the thread is working or waiting
   * for an answer and gone once it stops; a run is not restarted by the agent asking and being answered.
   */
  workingSince?: number
  /**
   * Set while a working thread's agent has ended its turn but work it started in the background (subagents, shells)
   * still runs: how many such tasks. Never saved across a restart.
   */
  backgroundTasks?: number
  readAt: number
  archived: boolean
  /** Keeps the thread at the top of the sidebar list, including while it is working. */
  pinned?: boolean
  /**
   * Set while the thread is snoozed: when it comes back, on this computer's clock. Until then it is out of the
   * list, in the Snoozed section. New activity (done, failed, a question) brings it back early.
   */
  snoozedUntil?: number
  /** The thread came back from a snooze and nothing has happened in it since; shown as "Woke up". */
  woke?: boolean
  /** The Inbox folder the thread was started in. */
  folderId: string
  /** The thread this one was forked from, which may since have been removed. */
  forkedFrom?: string
  /**
   * Set when an agent started this thread through the MDE MCP: `threadId` is the Inbox thread whose agent
   * asked (it may since have been removed), absent when the caller was not an Inbox thread.
   */
  spawnedBy?: { threadId?: string }
  /** Set for the chief of staff, the one thread that looks after the others (see `shared/chief.ts`). */
  chief?: true
  /** The chief of staff's proposals that wait for the person, the oldest first. */
  proposals?: ChiefProposal[]
  /** The person's decisions the chief of staff has not been told of yet. */
  outcomes?: ChiefOutcome[]
  /** What the chief of staff keeps in mind, a page the person can change. */
  chiefNotes?: string
  /** The model that reviewed last, offered for the next review. */
  chiefReviewer?: OpenCodeModelRef
  /** What the chief of staff watches to tell the person of. */
  chiefWatch?: ChiefWatchState
  /** The chief of staff writes by itself, about nothing that needs a toast or sound. */
  chiefQuiet?: true
  /** Set when an automation started the thread on its schedule (`aut_…`); the automation may since have been deleted. */
  automationId?: string
  /** Set when the thread runs in a Git worktree MDE created; `directory` is then inside `root`. */
  worktree?: InboxWorktree
  /** Set when the thread runs in an MDE sandbox; `target` is then that sandbox. */
  sandbox?: InboxSandbox
  /**
   * The permission mode the thread was given, which OpenCode keeps with the session as rules of its own. Absent
   * means `default`: the OpenCode configuration alone decides.
   */
  permissionMode?: Exclude<ThreadPermissionMode, 'default'>
  /**
   * When the thread's worktree was deleted in the Projects dialog. The thread is kept to be read, but its
   * folder is gone, so nothing can run in it again: no message, fork, undo or terminal.
   */
  worktreeRemovedAt?: number
  /**
   * The start of the agent's last reply, as plain text of at most `INBOX_PREVIEW_MAX_LENGTH` characters, for the
   * thread list's preview line. Read from OpenCode after a turn ends; absent until then.
   */
  preview?: string
}

/** The most characters a thread's preview keeps. */
export const INBOX_PREVIEW_MAX_LENGTH = 160

/** What a sandbox thread shows about its sandbox. Forks of the thread share it. */
export interface InboxSandbox {
  stack: SandboxStack
  /** The branch the sandbox works on, and the one its work comes back to in the project. */
  branch: string
  /** The project branch it started from. */
  base: string
}

/** The Git worktree an Inbox thread was started in. Forks of the thread share it. */
export interface InboxWorktree {
  /** The folder's directory when the worktree was made, where Git commands for it run. */
  repository: string
  /** The worktree's root directory, in the target's own format. */
  root: string
  /** The new branch MDE created for the worktree. */
  branch: string
  /** The branch the worktree was cut from, as the picker showed it (`main`, `origin/main`). */
  base: string
}

/** A branch a worktree can start from, named as the picker shows it. */
export interface InboxGitBranch {
  name: string
  remote: boolean
}

export interface InboxGitInfoRequest {
  folderId: string
}

/**
 * One worktree MDE made, as the Projects dialog lists it: from the threads and folder entries that record it,
 * and from what Git lists for each project, so one no thread uses any more is found too.
 */
export interface InboxWorktreeEntry {
  target: OpenCodeTarget
  /** The worktree's root directory, in the target's own format; with `target`, what names it. */
  root: string
  /** The directory Git commands for it run in: the project it was cut from. */
  repository: string
  /** The branch checked out in it; null for a detached HEAD. */
  branch: string | null
  /** The branch it was cut from, when MDE recorded it. */
  base?: string
  /** When MDE first recorded it (its folder entry or its first thread), if it did. */
  createdAt?: number
  /** Its folder no longer exists. */
  missing: boolean
  /** Files with uncommitted changes, untracked ones included; null when Git could not tell. */
  changes: number | null
  /** Commits on its branch that no other branch or remote-tracking branch has; null when unknown. */
  unmerged: number | null
}

export interface InboxWorktreeRemoveRequest {
  target: OpenCodeTarget
  root: string
  /** Remove it even with uncommitted changes, which are lost. */
  force?: boolean
  /** Delete its branch too, even with commits no other branch has. */
  deleteBranch?: boolean
}

export interface InboxWorktreeRemoveResult {
  /** The threads that ran in it, kept read-only. */
  threads: string[]
  /** Set when the branch was to be deleted and Git refused; the worktree itself is gone. */
  branchError?: string
}

/** What a project's own folder has in it now, for its page in the Projects dialog. */
export interface InboxFolderStatus {
  /** False for a folder that is no Git repository, or where Git could not tell. */
  repository: boolean
  /** The branch checked out; null for a detached HEAD. */
  branch: string | null
  /** Files with uncommitted changes, untracked ones included; null when Git could not tell. */
  changes: number | null
}

/** What the new-thread page needs to offer Git worktree mode for a folder. */
export interface InboxGitInfo {
  repository: boolean
  /** The folder's current branch; null for a detached HEAD or a folder that is not a repository. */
  branch: string | null
  /** Local branches, then remote-tracking ones, most recently committed first. */
  branches: InboxGitBranch[]
}

/** The built-in pictures a project can have, drawn from MDE's own icon set. */
export type InboxFolderSymbol =
  | 'folder' | 'terminal' | 'code' | 'database' | 'chip' | 'cloud' | 'web' | 'chart' | 'floppy' | 'bug'
  | 'bot' | 'rocket' | 'planet' | 'plane' | 'car' | 'whale' | 'crab' | 'snake' | 'cat' | 'ghost'
  | 'invader' | 'game' | 'chest' | 'coin' | 'gem' | 'lab' | 'fire' | 'mushroom' | 'coffee' | 'book'

/** The colors the ground of a built-in project picture can have; without one it has the picture's own. */
export type InboxFolderColor =
  | 'blue' | 'indigo' | 'violet' | 'pink' | 'red' | 'orange' | 'yellow' | 'green' | 'teal'

/**
 * What the sidebar shows for a project: one of the built-in pictures, tinted, a single emoji, or a lettered
 * monogram. A monogram without `text` takes its letters from the project's name, and without `color` its hue too,
 * so it follows a rename.
 */
export type InboxFolderIcon =
  | { kind: 'symbol'; id: InboxFolderSymbol; color?: InboxFolderColor }
  | { kind: 'emoji'; emoji: string }
  | { kind: 'monogram'; text?: string; color?: InboxFolderColor }

/**
 * A folder the Inbox can start chat threads in. The Inbox calls them
 * projects.
 */
export interface InboxFolder {
  id: string
  name: string
  /** Absolute directory in the target's own format. */
  directory: string
  target: OpenCodeTarget
  createdAt: number
  lastUsedAt: number
  /** Shown next to the project's threads; absent means the plain folder picture. */
  icon?: InboxFolderIcon
  /**
   * Set when the folder is a Git worktree MDE created for an earlier thread, so that more threads
   * can be started in it. `directory` is then inside `worktree.root`, and every thread started here
   * carries the same record.
   */
  worktree?: InboxWorktree
}

/** An agent and model picked in the Inbox composer. */
export interface InboxComposerChoice {
  agent?: string
  model?: OpenCodeModelRef
}

/**
 * What the next new thread starts with. Sandbox threads remember their own agent and model, since a
 * sandbox offers other models than the host, and picking one there would otherwise replace the host's.
 */
export interface InboxComposerState extends InboxComposerChoice {
  folderId?: string
  sandbox?: InboxComposerChoice
}

export interface InboxFoldersState {
  folders: InboxFolder[]
  composer: InboxComposerState
}

export interface InboxAddFolderRequest {
  kind: SessionKind
  distro?: string
  path: string
  /** What to call the project; absent means the folder's own name. */
  name?: string
  icon?: InboxFolderIcon
}

/** Changes what the project manager can edit; the folder itself stays. `icon: null` takes the picture away. */
export interface InboxUpdateFolderRequest {
  id: string
  name?: string
  icon?: InboxFolderIcon | null
}

export interface InboxRemoveFolderRequest {
  id: string
}

/** An OpenCode agent the composer can pick (primary agents that are not hidden). */
export interface ChatAgent {
  id: string
  name: string
  description?: string
  /** A CSS hex color or a theme color name, as OpenCode reports it. */
  color?: string
}

export interface ChatModel {
  id: string
  providerId: string
  providerName: string
  name: string
  /** Selectable variant IDs, in the order OpenCode reports them. Absent when none are offered. */
  variants?: string[]
  /** The context window in tokens, when OpenCode reports one. */
  contextLimit?: number
  /** The most tokens one reply can have, when OpenCode reports it. */
  outputLimit?: number
}

/** A skill a sent message invoked. */
export interface ChatSkillUse {
  id: string
  name: string
}

/** A file or folder a sent message named with `@path`; `text` is as it was written, with the `@` and any quotes. */
export interface ChatFileMention {
  text: string
  /** Relative to the folder the thread works in; a folder's ends in `/`. */
  path: string
  directory: boolean
}

/** A skill the user can invoke by writing `$id` in a message. */
export interface ChatSkill {
  /** What follows the `$`: the skill's directory name, which can differ from `name`. */
  id: string
  name: string
  description?: string
}

export interface ChatOptions {
  agents: ChatAgent[]
  models: ChatModel[]
  defaultModel: OpenCodeModelRef | null
  defaultAgent: string | null
  /** The skills available in this folder, built-in ones included. Empty when OpenCode could not list them. */
  skills: ChatSkill[]
}

/** Token counts for one model step, or summed over a whole thread. */
export interface ChatTokens {
  /** Prompt tokens that were not served from the cache. */
  input: number
  output: number
  reasoning: number
  cacheRead: number
  cacheWrite: number
}

/** What a thread has used in total, as OpenCode reports it for the session. */
export interface ChatUsage {
  tokens: ChatTokens
  /** The cost OpenCode reports, in US dollars; many providers report 0. */
  cost: number
}

/**
 * OpenCode's usage overview, from one OpenCode service (macOS, or one WSL distro): every session it holds, not
 * only Inbox threads. `since` (epoch ms) narrows it to recent days; `timezone` (IANA) decides where a day ends.
 */
export interface ChatUsageRequest {
  folderId: string
  since?: number
  timezone?: string
}

/** One model's share of the usage. */
export interface ChatUsageModel {
  model: OpenCodeModelRef
  steps: number
  tokens: ChatTokens
  cost: number
}

/** How often one tool was called, and how often it failed. */
export interface ChatUsageTool {
  name: string
  calls: number
  failed: number
  /** The median time a call took, in ms, when OpenCode reports it. */
  medianMs?: number
}

export interface ChatUsageStats {
  /** The span OpenCode counted, epoch ms. */
  from: number
  to: number
  sessions: number
  /** Sessions a subagent ran in; part of `sessions`. */
  subagents: number
  prompts: number
  /** Model calls; OpenCode counts activity in these. */
  steps: number
  tokens: ChatTokens
  /** In US dollars, as OpenCode reports it; free and local models count 0. */
  cost: number
  activeDays: number
  /** The most days in a row with activity within the span, not only the ones up to now. */
  streak: number
  /** Model calls per day (`YYYY-MM-DD`, in the requested time zone), oldest first; days without any are left out. */
  activity: { date: string; steps: number }[]
  /** Most tokens first. */
  models: ChatUsageModel[]
  toolCalls: number
  toolFailures: number
  /** Most calls first. */
  tools: ChatUsageTool[]
}

/** The most spans one history request may name; the renderer asks for a long history in several. */
export const USAGE_HISTORY_SPANS = 12

/** What was used in each of some spans of time (epoch ms, `to` exclusive), for the usage graph's split by model. */
export interface ChatUsageHistoryRequest {
  folderId: string
  spans: { from: number; to: number }[]
}

export interface ChatUsageSpan {
  from: number
  to: number
  steps: number
  tokens: ChatTokens
  cost: number
  models: ChatUsageModel[]
}

/** The spans in the order asked for; `supported` is false for an OpenCode that cannot count between two moments. */
export interface ChatUsageHistory {
  supported: boolean
  spans: ChatUsageSpan[]
}

/** `supported` is false for an OpenCode without the statistics route; `stats` is then null. */
export interface ChatUsageState {
  supported: boolean
  stats: ChatUsageStats | null
}

export type ChatToolStatus = 'pending' | 'running' | 'completed' | 'error'

/** One file's change as OpenCode reports it: a unified diff, possibly truncated. */
export interface ChatFilePatch {
  path: string
  patch: string
}

/**
 * One tool a Code Mode script called, as OpenCode lists it in the tool part's metadata. `tool` is
 * `<namespace>.<name>`: the namespace is an MCP server's name (normalised) or a built-in group such as `browser`.
 * OpenCode reports no result or time per call, only for the whole script.
 */
export interface ChatToolCall {
  tool: string
  status: ChatToolStatus
  /** The call's arguments as compact JSON, possibly truncated. */
  input: string
}

export type ChatPart =
  /** `truncated`: the text was longer than `CHAT_TEXT_LIMIT` and only its start is kept. */
  | { kind: 'text'; text: string; truncated?: boolean }
  | { kind: 'reasoning'; text: string; truncated?: boolean }
  | {
      kind: 'tool'
      id: string
      name: string
      status: ChatToolStatus
      /** Pretty-printed tool input, possibly truncated. */
      input: string
      /** Text output, possibly truncated. */
      output?: string
      error?: string
      truncated?: boolean
      /** The tools a Code Mode script (`execute`) called, in order. */
      calls?: ChatToolCall[]
      /** The child session reported by a subagent call, with its selected model when available. */
      subagent?: { sessionId: string; model?: OpenCodeModelRef }
      /** How long the tool ran, in milliseconds, once it has finished. */
      durationMs?: number
      /** When a running tool, or a subagent working in the background, started (epoch ms), so its time can count up. */
      startedAt?: number
      /** A subagent call that returned at once while the subagent works on in the background; its answer comes later. */
      background?: boolean
      /** A background subagent's latest report, taken from the note OpenCode adds when it goes idle (renderer only). */
      report?: ChatSubagentReport
      /** A background subagent OpenCode no longer runs although it never reported back (renderer only). */
      unreported?: boolean
      /** What an edit changed, once the tool has finished. */
      patches?: ChatFilePatch[]
      /** For a file write: whether the file was already there. Known once the tool has finished. */
      existed?: boolean
      /** For a shell command: the exit code, once it has finished. */
      exitCode?: number
      /** For the question tool: what was answered to each question, once the person has answered. */
      answers?: string[][]
      /** The pictures the tool gave the agent, as small previews. */
      images?: ChatToolImage[]
    }

export type ChatMessage =
  | { kind: 'user'; id: string; time: number; text: string; attachments?: ChatAttachment[]; skills?: ChatSkillUse[]; mentions?: ChatFileMention[] }
  | {
      kind: 'assistant'
      id: string
      time: number
      agent: string
      model: OpenCodeModelRef
      parts: ChatPart[]
      completed: boolean
      /** When the step finished, on the service's clock; absent while it runs. */
      completedAt?: number
      /**
       * When the model stopped generating, on the service's clock; absent while it still does. Tools
       * the step ran afterwards come between this and `completedAt`.
       */
      streamedAt?: number
      error?: string
      /** How serious `error` is; absent means a failure. */
      errorTone?: ChatNoticeTone
      providerError?: ChatProviderError
      /** What the step used, once OpenCode has reported it. */
      tokens?: ChatTokens
    }
  /** Agent or model switches, compaction, shell commands, and other notes. */
  | {
      kind: 'note'
      id: string
      time: number
      /** `warn` is for a run that ended on a limit (usage, rate, budget), which passes. */
      tone: 'info' | 'warn' | 'error'
      text: string
      detail?: string
      /** The run ended with a failure; may repeat the preceding assistant message's error. */
      runFailure?: boolean
      providerError?: ChatProviderError
      /** The run was stopped (by the person, or by a rejected permission). */
      runStopped?: boolean
      compaction?: ChatCompaction
      goal?: ChatGoalNote
      /** MDE woke the chief of staff with this, which starts a turn. */
      wake?: true
      /** Routine work or context notifications that can join a compact activity group. */
      activity?: 'shell' | 'skill' | 'notice'
      /** A background subagent reporting back: its session and the state it reached. The answer is the detail. */
      subagentReport?: { sessionId: string; state: string }
    }

/**
 * What is known about a provider's failure, each part only when it was reported. Only what is shown: the provider's
 * response and its headers stay in main.
 */
export interface ChatProviderError {
  /** OpenCode's type, such as `provider.internal`. */
  type: string
  /** Whose words the notice's text is: the provider's, or those of the service behind it. Absent for OpenCode's own. */
  from?: 'provider' | 'upstream'
  /** The service behind the provider, where the provider named it (OpenRouter does for some errors). */
  upstream?: string
  /** Such as "503 Service Unavailable". */
  status?: string
  /** What OpenCode said, where the text is someone else's. */
  opencodeMessage?: string
  /** What the provider said, where the text is not that. */
  providerMessage?: string
}

/**
 * How a notice at the end of a turn reads: `quiet` for what the person did (stopped the run, rejected a call), `warn`
 * for what passes on its own (a usage or rate limit), `error` for a failure.
 */
export type ChatNoticeTone = 'quiet' | 'warn' | 'error'

/**
 * What a note says about a goal: OpenCode writes a message into the conversation when a goal is set, when it
 * is resumed, and each time its reviewer finds the goal not met yet and asks the agent to go on.
 */
export type ChatGoalNote = 'set' | 'resume' | 'continue'

/**
 * A goal OpenCode keeps for a session (`/goal`): an objective the agent works toward across turns, until a
 * reviewer finds it met. The state lives in OpenCode; MDE only reads and changes it.
 */
export interface ChatGoal {
  id: string
  objective: string
  /** `complete` is a goal the reviewer found met. */
  status: 'active' | 'paused' | 'complete'
  /**
   * Why the goal is in this state: the reviewer's finding while it goes on (what is still missing), the
   * evidence once it is met, or the reason it stopped. Absent when OpenCode gave none.
   */
  reason?: string
  /** How many times the reviewer has sent the agent back to work. */
  rounds: number
  /** OpenCode pauses the goal when `rounds` reaches this. */
  maxRounds: number
  /** In a row, the rounds in which the agent made no progress; OpenCode pauses the goal after a few. */
  stalls?: number
  /** When the goal last changed, in milliseconds since the epoch, by the service's clock. */
  updatedAt: number
}

/** What to do with a thread's goal: set one, or pause, resume or clear the one it has. */
export type ChatGoalRequest =
  | { threadId: string; action: 'set'; objective: string; agent?: string; model?: OpenCodeModelRef }
  | { threadId: string; action: 'pause' | 'resume' | 'clear' }

/**
 * What a note says about a compaction, which OpenCode writes into the conversation when it summarizes it
 * to free up context: it is running, done (the note's detail is the summary) or failed.
 */
export interface ChatCompaction {
  status: 'running' | 'completed' | 'failed'
  /** `auto` when OpenCode did it because the window was full, `manual` when it was asked for. */
  reason: 'auto' | 'manual'
  /** About how many tokens the summary takes, when OpenCode reported it. */
  summaryTokens?: number
}

/** One file a staged revert restored, as OpenCode summarizes it (without the diff). */
export interface ChatRevertFile {
  path: string
  status: 'added' | 'deleted' | 'modified'
  additions: number
  deletions: number
}

/**
 * A revert OpenCode has staged: the conversation from `messageId` on is hidden, and the files its
 * steps changed were restored. Redoing brings it all back; the next message makes it permanent.
 */
export interface ChatRevert {
  /** The first message that is hidden. Message IDs sort in the order the messages were written. */
  messageId: string
  files: ChatRevertFile[]
}

/** Reverts a thread to just before one of the user's messages. */
export interface ChatRevertRequest {
  threadId: string
  /** The user message to revert to: it and everything after it is hidden. */
  messageId: string
  /** Whether the files the agent changed from there on are put back. Left out means they are. */
  files?: boolean
}

/**
 * Forks a thread into a new one. The new thread is a separate OpenCode session that starts with a
 * copy of the conversation and goes on from there; the original is not changed.
 */
export interface ChatForkRequest {
  threadId: string
  /**
   * Fork from just before this message, which is not copied. Left out, the whole conversation is
   * copied, except what a staged revert hides and, while the agent is working, the unfinished turn.
   */
  messageId?: string
  /**
   * Go on from this side chat of the thread: the whole conversation is copied, and the new thread's agent is told what
   * was said in the side chat.
   */
  sideChatId?: string
}

export interface ChatForkResult {
  /** The new thread, already recorded in the Inbox. */
  thread: InboxThread
  /**
   * The text of the unfinished turn's message when the fork was cut before it, so the new thread can
   * offer it again. Absent when the fork was not cut for that reason.
   */
  text?: string
}

/**
 * How a message sent to a busy agent reaches it. `steer`: the agent reads it at its next step. `queue`:
 * it waits until the agent is done.
 */
export type ChatDelivery = 'steer' | 'queue'

/**
 * A message of the user that OpenCode has accepted but not yet handed to the agent, because the agent
 * was busy. It is not in the conversation until it is delivered, and then it keeps its `id`.
 */
export interface ChatPendingMessage {
  id: string
  /** OpenCode keeps either one until the agent next runs, so after a Stop a message can wait with nothing running. */
  delivery: ChatDelivery
  /** The message as the conversation will show it. */
  message: Extract<ChatMessage, { kind: 'user' }>
}

/** How long the parts of reading a conversation took in the main process, in ms. */
export interface ChatReadTiming {
  /** The messages OpenCode holds for the agent, read before the conversation. */
  held: number
  /** The conversation itself, with what is read at the same time. */
  conversation: number
  /** The subagents' models and sessions, read after it. */
  subagents: number
}

export interface ChatMessagesPage {
  /** Oldest first. */
  messages: ChatMessage[]
  /** Cursor for the next older page, or null at the start of the thread. */
  older: string | null
  /** Whether OpenCode is currently running this thread. */
  running: boolean
  /** The thread's totals; only on the newest page, and only when OpenCode answered. */
  usage?: ChatUsage
  /**
   * The staged revert, or null when there is none. Like `usage` it comes with the newest page only;
   * it is absent on older pages and when OpenCode did not answer, which means "unknown", not "none".
   * The messages are all of them: hiding the reverted ones is up to the reader.
   */
  revert?: ChatRevert | null
  /**
   * The user's messages OpenCode holds for the agent, oldest first. Like `usage` it comes with the
   * newest page only, and is absent when OpenCode did not answer, which means "unknown", not "none".
   */
  pending?: ChatPendingMessage[]
  /**
   * Whether OpenCode holds a compaction for when the agent is done (asked for while it was busy). Like
   * `pending` it comes with the newest page only, and is absent when OpenCode did not answer.
   */
  compactionHeld?: boolean
  /** Whether OpenCode holds a side chat this thread was continued from, for its first message. As `compactionHeld`. */
  sideChatHeld?: boolean
  /** With the thread's own newest page only; see `lib/chat-open-timing.ts`. */
  timing?: ChatReadTiming
}

export interface ChatPermission {
  id: string
  action: string
  resources: string[]
  message?: string
  /** The message passed MDE's limit and was cut; the card says so. */
  messageShortened?: boolean
  /** MDE cannot read the request's targets (malformed or past its limits): it can only be rejected. */
  incomplete?: boolean
  /** The patterns "Always allow" saves for the project (`git status *`, or `*` for every edit), all of them. */
  save?: string[]
  /** MDE cannot read what "Always allow" would save: only that choice is unavailable. */
  saveIncomplete?: boolean
  /** A fingerprint of what the card shows; an approval carries it, and main refuses one for a changed request. */
  revision: string
  /** Set when a subagent of the thread asks: its session, where the answer goes, and its title (the task). */
  subagent?: ChatRequestSubagent
  /** In the "Auto (reviewed)" mode: what the tool reviewer made of the request. */
  review?: ChatPermissionReview
  /** The tool call the request is for (its part ID), when OpenCode names it: the conversation shows the review there. */
  callId?: string
}

/** The subagent session a permission request or question came from. */
export interface ChatRequestSubagent {
  sessionId: string
  title?: string
}

export interface ChatFormOption {
  value: string
  label: string
  description?: string
}

export interface ChatFormField {
  key: string
  type: 'string' | 'number' | 'integer' | 'boolean' | 'multiselect'
  title?: string
  description?: string
  required: boolean
  options: ChatFormOption[]
  /** Whether a free-text answer is allowed besides the options. */
  custom: boolean
  placeholder?: string
}

export interface ChatForm {
  id: string
  title: string
  fields: ChatFormField[]
  /** Fields MDE cannot show; such a form has to be answered in a terminal. */
  unsupported: boolean
  /** Set when a subagent of the thread asks. */
  subagent?: ChatRequestSubagent
}

/** A tool call the reviewer let through: why, by its rules or its model (named), and how long the review took. */
export interface ChatReviewedCall {
  reason: string
  by: 'rules' | 'model'
  model?: string
  ms?: number
}

export interface ChatRequests {
  permissions: ChatPermission[]
  forms: ChatForm[]
  /**
   * The tool calls the tool reviewer let through without asking, by call ID, with its reason: the conversation marks
   * them. Kept with the thread across restarts.
   */
  reviewedCalls?: Record<string, ChatReviewedCall>
  /** The person's own answers to the requests of a reviewed thread, by call ID: the conversation marks those too. */
  answeredCalls?: Record<string, ChatPermissionDecision>
}

export type ChatFormValue = string | number | boolean | string[]

export interface ChatConfigureRequest {
  executable: string
}

/** Options for a folder (new thread) or for an existing thread; exactly one is given. */
export interface ChatOptionsRequest {
  folderId?: string
  threadId?: string
}

/** One file or folder of the project, as the `@` picker lists it. */
export interface ChatFileEntry {
  /** Relative to the folder, written with `/`; a folder's ends in `/`. */
  path: string
  directory: boolean
}

/**
 * The files and folders of a folder (new thread) or of an existing thread that fit `query`, best first; exactly one
 * place is given. `search` searches the whole project for the query as Ctrl+P does, even when it holds a `/`, and
 * answers with more of them.
 */
export type ChatFilesRequest = ChatOptionsRequest & { query: string; search?: boolean }

/**
 * Which of these paths exist in the folder or thread (a path without the closing `/` also finds a folder).
 * Answers with the ones that do, each with the path as it was asked.
 */
export type ChatFilesCheckRequest = ChatOptionsRequest & { paths: string[] }

/**
 * How an MCP server stands, as far as MDE tells apart. OpenCode's `pending` is `connecting`, `needs_auth` is
 * `needs-auth`, and anything it adds later is `unknown`.
 */
export type ChatMcpStatus = 'connected' | 'connecting' | 'disabled' | 'failed' | 'needs-auth' | 'unknown'

/** One MCP server OpenCode has configured for a folder. Commands, URLs, headers and environment are never sent. */
export interface ChatMcpServer {
  name: string
  /** A display name the server gave itself, when it differs from `name`. */
  title?: string
  status: ChatMcpStatus
  /** Why a `failed` or `needs-auth` server is not usable: one line, with paths and secrets removed. */
  error?: string
}

export interface ChatMcpState {
  servers: ChatMcpServer[]
  /** False when this OpenCode has no MCP list at all, so there is nothing to show. */
  supported: boolean
}

/** The MCP servers of a folder (new thread) or of an existing thread; exactly one is given. */
export type ChatMcpRequest = ChatOptionsRequest

/** Connects (`enabled`) or disconnects one server for the running OpenCode. Nothing is written to its configuration. */
export type ChatMcpSetRequest = ChatOptionsRequest & { server: string; enabled: boolean }

export interface ChatCreateRequest {
  attachmentIds?: string[]
  draftRevision?: number
  /** The new-thread draft this starts from (`drf_…`): its files are sent and it is removed once the thread has its first message. */
  draftId?: string
  folderId: string
  text: string
  agent: string
  model: OpenCodeModelRef
  /**
   * Run the thread in a new Git worktree cut from `base`, instead of in the folder itself. `branch`
   * names the new branch; without it MDE generates `mde/<id>`.
   */
  worktree?: { base: string; branch?: string }
  /**
   * Run the thread in a new sandbox made from `base`, with the stack's image, or in an existing sandbox of the same
   * project (`existing`, its ID), beside the threads already in it: same checkout, same branch.
   */
  sandbox?: { base: string; stack: SandboxStack } | { existing: string }
  /** Left out, or `default`, sends no rules: the OpenCode configuration decides. */
  permissionMode?: ThreadPermissionMode
  /**
   * Start with a goal (`/goal`) instead of a message: `text` is the objective, and the agent keeps working until
   * OpenCode's reviewer finds it met. Attachments are not sent; they stay in the new thread's box.
   */
  goal?: true
}

export interface ChatThreadRequest {
  threadId: string
}

export interface ChatPermissionModeRequest {
  threadId: string
  mode: ThreadPermissionMode
}

/** A running job owned by the thread or one of its subagents, as reported by OpenCode. */
/** What a background subagent last reported: how it ended, when, and its answer. */
export interface ChatSubagentReport {
  state: string
  time: number
  text: string
}

export interface ChatBackgroundTask {
  id: string
  kind: 'shell' | 'subagent' | 'image' | 'other'
  title: string
  command?: string
  startedAt?: number
  persistent?: boolean
  /** For a subagent: its own session, which is how its call in the conversation is found. */
  sessionId?: string
}

export interface ChatBackgroundState {
  supported: boolean
  tasks: ChatBackgroundTask[]
}

/** A subagent of a thread, open in a subagent view. */
export interface ChatSubagentRequest {
  threadId: string
  sessionId: string
}

export interface ChatMessagesRequest {
  threadId: string
  /** A subagent of the thread (any depth) to read instead of the thread itself. */
  sessionId?: string
  /** Cursor from a previous page's `older`; omitted for the newest page. */
  cursor?: string
}

/** Search over the text of the Inbox's conversations, from the thread list's search field. */
export interface ChatSearchRequest {
  /** Every word of it must be in a message. Empty finds nothing, but has the conversations read. */
  query: string
  /** Search parked threads too; they are left out by default. */
  includeParked?: boolean
  /** Only these threads, while the list is narrowed to a project or to unread ones. */
  only?: string[]
}

/** One message that matches: a stretch of its text around the match, cut into the part before, the match and the part after. */
export interface ChatSearchHit {
  messageId: string
  role: 'user' | 'assistant'
  before: string
  match: string
  after: string
}

export interface ChatSearchResult {
  threadId: string
  /** The messages that match best, of equals the newest first; there may be more (`hitCount`). */
  hits: ChatSearchHit[]
  /** How many messages of the thread match. */
  hitCount: number
}

export interface ChatSearchResponse {
  /** Threads with a match: the best match first, of equals the most recently active. */
  results: ChatSearchResult[]
  /** How many threads match, listed or not. */
  matched: number
  /** Threads read so far and threads there are. */
  indexed: number
  total: number
  /** Threads are still being read, so asking again can find more. */
  reading: boolean
  /** Threads whose newest text could not be read (a stopped sandbox, or OpenCode not answering). */
  unread: number
  /** Older threads not searched because the text of the newer ones fills the memory set aside for search. */
  leftOut: number
}

export interface ChatSendRequest {
  attachmentIds?: string[]
  draftRevision?: number
  threadId: string
  text: string
  agent?: string
  model?: OpenCodeModelRef
  /** How the message reaches an agent that is busy; an idle agent takes it up at once either way. OpenCode steers when this is left out. */
  delivery?: ChatDelivery
  /** The text did not come from the thread's message box, so what waits unsent there stays. */
  keepDraft?: true
}

export interface ChatDiscardPendingRequest {
  threadId: string
  /** The `id` of a {@link ChatPendingMessage}. */
  messageId: string
}

export interface ChatSetDeliveryRequest {
  threadId: string
  /** The `id` of a {@link ChatPendingMessage}. */
  messageId: string
  delivery: ChatDelivery
}

/**
 * A question of a side chat (`/btw`) about a thread: OpenCode answers it from the conversation as it stands, and neither
 * the question nor the answer becomes part of the conversation. It can be asked while the agent works.
 */
export interface ChatSideAskRequest {
  threadId: string
  /** The side chat it goes on with, or a new ID to start one. */
  chatId: string
  /** May start with quoted passages, as a message does. */
  question: string
  /** The newest message of the conversation as the person sees it. */
  messageId?: string
  /** The message a quoted passage is from. */
  sourceId?: string
}

/** One answered question of a side chat, as it is kept. The turns with the same `chatId`, in order, are the side chat. */
export interface ChatSideTurn {
  id: string
  chatId: string
  question: string
  /** The answer, in Markdown. */
  answer: string
  /** When the answer arrived, in milliseconds since the epoch. */
  askedAt: number
  /** The thread's newest message when it was asked; absent for what 0.3.0 and earlier kept. */
  messageId?: string
  sourceId?: string
}

/** Names one side chat of a thread. */
export interface ChatSideRequest {
  threadId: string
  chatId: string
}

/**
 * Asks for the message the person would most likely send next in a thread, guessed from the conversation as it
 * stands. Like a side chat, nothing is added to the conversation and the agent is not told.
 */
export interface ChatSuggestRequest {
  threadId: string
}

export interface ChatSuggestion {
  /** The suggested message, as plain text; null when the model had nothing obvious to suggest. */
  text: string | null
}

/** An answer to a permission request: allow this once, allow it from now on (saved by OpenCode), or reject it. */
export type ChatPermissionDecision = 'once' | 'always' | 'reject'

export interface ChatPermissionReplyRequest {
  threadId: string
  requestId: string
  decision: ChatPermissionDecision
  /** The `revision` of the request as the card showed it; required to allow. */
  revision?: string
  /** The subagent session that asked, when it was not the thread itself. */
  sessionId?: string
}

/**
 * An "Always allow" OpenCode saved for the project a thread works in: the tool's action (`shell`, `edit`, an MCP
 * tool's `<server>_<tool>`) and the pattern it allows (`git status *`, a path, `*`). OpenCode saves no rejections.
 */
export interface ChatSavedPermission {
  id: string
  action: string
  resource: string
  /** When it was saved, epoch ms. */
  created: number
}

export interface ChatSavedPermissions {
  /** False for an OpenCode without the saved-permissions routes. */
  supported: boolean
  permissions: ChatSavedPermission[]
}

/** The project is named by a thread that works in it, or by its own folder. */
export type ChatSavedPermissionsRequest = { threadId: string } | { folderId: string }

export type ChatSavedPermissionRemoveRequest = ChatSavedPermissionsRequest & { id: string }

export interface ChatFormReplyRequest {
  threadId: string
  formId: string
  answer: Record<string, ChatFormValue>
  /** The subagent session that asked, when it was not the thread itself. */
  sessionId?: string
}

/** Live changes for subscribed chat threads, pushed from the main process. */
export type ChatEvent =
  | { type: 'background'; threadId: string }
  | { type: 'delta'; threadId: string; messageId: string; part: 'text' | 'reasoning'; ordinal: number; delta: string }
  /** The thread's messages changed; refetch the newest page. */
  | { type: 'messages'; threadId: string }
  /** Pending permissions or questions changed; refetch them. */
  | { type: 'requests'; threadId: string }
  /** A permission request of the thread was answered "Always allow": its project's saved approvals changed. */
  | { type: 'saved-permissions'; threadId: string }
  | { type: 'running'; threadId: string; running: boolean }
  /** The thread's goal was set, changed or cleared (null). */
  | { type: 'goal'; threadId: string; goal: ChatGoal | null }
  /** The service connection was lost and restored; refetch everything. */
  | { type: 'reconnected'; threadId: string }
  /** A subagent open in a subagent view changed (its messages or whether it runs); read it again. */
  | { type: 'subagent'; threadId: string; sessionId: string }
  /** An MCP server of this target changed (connected, failed, lost its tools); not tied to one thread. */
  | { type: 'mcp'; target: OpenCodeTarget }
  /** OpenCode's models or providers changed for a folder of this target, or for any of them when none is named. */
  | { type: 'models'; target: OpenCodeTarget; directory?: string }

export interface InboxSetReadRequest {
  id: string
  read: boolean
}

export interface InboxSetArchivedRequest {
  id: string
  archived: boolean
}

export interface InboxSetCustomTitleRequest {
  id: string
  /** null restores the current OpenCode title. */
  customTitle: string | null
}

/**
 * Whether the thread list's preview line is on, and the threads it shows with no preview yet (whose previews then
 * arrive as thread changes). Off, MDE keeps no previews and deletes those it had.
 */
export interface InboxPreviewsRequest {
  enabled: boolean
  ids: string[]
}

export interface InboxSetPinnedRequest {
  id: string
  pinned: boolean
}

export interface InboxSetSnoozedRequest {
  id: string
  /** When the thread comes back (ms since the epoch), or null to bring it back now. */
  until: number | null
}

export interface InboxRemoveRequest {
  id: string
  /** Also remove the thread's Git worktree, which Git refuses while it has uncommitted changes. */
  removeWorktree?: boolean
  /** Also delete the conversation from OpenCode, with those of its subagents. */
  deleteConversation?: boolean
}

export type OpenCodeTarget =
  | { kind: 'native' }
  | { kind: 'wsl'; distro: string }
  /** A thread's own OpenCode inside an MDE sandbox container; see `src/main/sandbox/`. */
  | { kind: 'sandbox'; sandbox: string }

/** Where a sandbox's Docker runs: the machine itself or a WSL distro. */
export type HostTarget = Exclude<OpenCodeTarget, { kind: 'sandbox' }>

export interface PtySize {
  cols: number
  rows: number
}

export interface PtyExitInfo {
  sessionId: string
  /** Runtime terminal identity for the pane that exited. */
  terminalId: string
  exitCode: number
  signal?: number
}

export interface PtyDataChunk {
  terminalId: string
  data: string
}

export interface PtyDirectoryUpdate {
  terminalId: string
  directory: string | null
}

export interface PathCheckResult {
  exists: boolean
  /** Populated when the check itself could not run (e.g. distro not running). */
  error?: string
}

/**
 * Result of normalising a path the user picked with the native folder dialog
 * into the format the target expects.
 */
export interface PathResolution {
  /** Path in the target's own format, ready to store on the Session. */
  path: string
  /** Distro parsed out of a \\wsl$\ or \\wsl.localhost\ UNC path, if any. */
  distro?: string
  /** Non-blocking advice to surface inline in the UI. */
  warning?: string
}

/** The folders directly inside one folder of a WSL distro, for the in-app folder browser. */
export interface WslDirectoryListing {
  /** The absolute Linux path that was listed (the home directory when none was asked for). */
  path: string
  /** Folder names, sorted, without any path. */
  directories: string[]
  /** More folders exist than were returned. */
  truncated: boolean
}

export type GitChangeStatus =
  | 'modified'
  | 'added'
  | 'deleted'
  | 'renamed'
  | 'copied'
  | 'type-changed'
  | 'unmerged'
  | 'untracked'

/** Lightweight Git state for a checkout. */
export interface GitStatusResponse {
  repository: boolean
  /** Null when the repository is in a detached HEAD state. */
  branch: string | null
  /** Tracked additions relative to HEAD, including staged and unstaged work. */
  additions: number
  /** Tracked deletions relative to HEAD, including staged and unstaged work. */
  deletions: number
  /** Commits ahead of the configured upstream, or null when no upstream exists. */
  commitsAhead: number | null
}

/** Lightweight Git identity for one live terminal working directory. */
export interface GitTerminalInfoResponse extends GitStatusResponse {
  /** Changed entries, including untracked files and directories. */
  changedFiles: number
  /** Current directory used for this snapshot. */
  directory: string
  /** Absolute root of the Git worktree containing the terminal directory. */
  worktree: string | null
}

export interface GitDiffResponse {
  path: string
  diff: string
  binary: boolean
}

export type FileTreeEntryKind = 'directory' | 'file' | 'symlink' | 'other'

/** One child of a listed directory. Symlinks are reported, never followed. */
export interface FileTreeEntry {
  name: string
  kind: FileTreeEntryKind
}

export interface FileTreeListResponse {
  /** Directory path relative to the session root; '' is the root itself. */
  path: string
  entries: FileTreeEntry[]
  /** True when the directory held more entries than the listing returns. */
  truncated: boolean
}

/** One file read for the viewer. Content is omitted for binary or oversized files. */
export interface FileReadResponse {
  /** File path relative to the session root. */
  path: string
  content: string | null
  size: number
  binary: boolean
  tooLarge: boolean
}

/**
 * A picture read for showing. The main process checked its kind from its bytes and, for a raster picture, that its
 * header gives a size within the pixel budget; `width` and `height` are that size (absent for an SVG).
 */
export interface ImageReadResponse {
  mime: string
  /** Bytes in the file. */
  size: number
  width?: number
  height?: number
  bytes: Uint8Array
}

/**
 * A draft belongs to a thread, or is a new thread not yet started (`draft:drf_…`): the Inbox lists
 * those, and any number of them can wait, each for the folder it was written for.
 */
export type ChatDraftKey = `thread:${string}` | `draft:${string}`
export interface ChatAttachment {
  id: string
  name: string
  mime: string
  size: number
  thumbnail?: string
  /** A picture's own size, when its header gives one. */
  width?: number
  height?: number
}

/**
 * A picture a tool gave the agent: a file it read, a screenshot, an MCP tool's image. The tool part carries only a
 * small preview; the full picture is asked for with `chat.image` when it is opened.
 */
export interface ChatToolImage {
  /** Its place in the tool's output, which `chat.image` asks for. */
  index: number
  /** The file name, or a name for a picture that came without one. */
  name: string
  /** The file it was read from, as the tool named it (absolute), when it named one. */
  path?: string
  mime: string
  size: number
  width?: number
  height?: number
  thumbnail?: string
}
export interface ChatDraft {
  revision: number
  text: string
  attachments: ChatAttachment[]
}
export type ChatDraftRequest = (
  | { key: ChatDraftKey; action: 'load' | 'flush' | 'clear' }
  | { key: ChatDraftKey; action: 'text'; text: string }
  /** Puts text above what the draft already holds. */
  | { key: ChatDraftKey; action: 'prepend'; text: string }
  | { key: ChatDraftKey; action: 'add'; name: string; mime: string; data: Uint8Array }
  | { key: ChatDraftKey; action: 'tree'; sessionId: string; path: string }
  | { key: ChatDraftKey; action: 'remove'; attachmentId: string }
  /** Puts the draft's files in this order; `ids` names each of them once. */
  | { key: ChatDraftKey; action: 'order'; ids: string[] }
) & {
  /** The folder a new-thread draft is for. Every change to such a draft names it, so the draft can be listed and reopened there. */
  folderId?: string
  /** How the new thread would start, as it is now; it replaces what the draft remembered. Left out while that is not known yet. */
  choice?: ChatDraftChoice
}

/** What a new thread's draft remembers of how it would start, so reopening it brings the same choices back. */
export interface ChatDraftChoice {
  agent?: string
  model?: OpenCodeModelRef
  /** A damaged sandbox selection still requires an explicit destination before sending. */
  sandbox?: ChatCreateRequest['sandbox'] | { unresolved: true }
  /** The thread would run in a new Git worktree cut from `base`; `branch` is the name typed for it, valid or not yet. */
  worktree?: { base: string; branch?: string }
  /** Left out for `default`. */
  permissionMode?: Exclude<ThreadPermissionMode, 'default'>
}

/** One unsent new thread, as the Inbox sidebar lists it. Only what the row shows; the draft itself is read by its composer. */
export interface ChatDraftSummary {
  /** `drf_…`; the draft's key is `draft:<id>`. */
  id: string
  folderId: string
  /** The start of the text, cut at a bounded length. */
  preview: string
  /** How many files are attached, and the name of the first. */
  attachments: number
  attachmentName?: string
  updatedAt: number
  choice?: ChatDraftChoice
}

/** What the sidebar knows about unsent text. */
export interface ChatDraftList {
  /** The new threads that were started and not sent. */
  drafts: ChatDraftSummary[]
  /** The threads in the Inbox with an unsent message in their box. */
  threads: string[]
}

/** Git changes in the checkout a thread uses, relative to HEAD. Memory only. */
export interface InboxChangesRequest {
  threadId: string
  details?: boolean
}

export interface InboxChangedFile {
  path: string
  status: GitChangeStatus
  additions: number
  deletions: number
  binary?: boolean
}

export interface InboxChangeDiffRequest {
  threadId: string
  path: string
}

export interface InboxChangeDiff extends GitDiffResponse {
  truncated: boolean
}

export interface InboxChangesResponse {
  branch: string | null
  worktree: string | null
  available: boolean
  reason?: string
  additions: number
  deletions: number
  fileCount: number
  /** Untracked files past the counting limit: listed, but their line counts are left out of the totals. */
  uncounted?: number
  files?: InboxChangedFile[]
}

export type GitGraphScope = 'all' | 'local' | 'head'

/**
 * The checkout a Git graph request reads: an Inbox thread's (its recorded directory) or a
 * terminal's (its current directory, verified by main). Exactly one is given.
 */
export type GitRootRequest = { threadId: string } | { terminalId: string }

/** A fetch can also be for a project folder, from the branch picker of a new thread's worktree. */
export type GitFetchRequest = GitRootRequest | { folderId: string }

/** The commit graph of a checkout, read when the Git graph view opens. Memory only. */
export type GitGraphRequest = GitRootRequest & {
  /** How many commits to read, newest first; the view asks for more as the person scrolls. */
  limit: number
  /**
   * `all`: every local branch, remote-tracking branch and tag; `local`: local branches and tags;
   * `head`: only what HEAD can reach.
   */
  scope: GitGraphScope
  /** Also say which Inbox threads run in a checkout of this repository, and at which commit. */
  threads?: boolean
}

export interface GitGraphCommit {
  hash: string
  parents: string[]
  author: string
  /** Author date, in seconds since the epoch. */
  time: number
  subject: string
}

export interface GitGraphRef {
  /** The commit the ref points at (a tag's target commit, not the tag object). */
  hash: string
  /** `main`, `origin/main` or `v1.0`. */
  name: string
  kind: 'branch' | 'remote' | 'tag'
}

/** An Inbox thread that runs in a checkout (the main one or a worktree) of the repository a graph shows. */
export interface GitGraphThread {
  threadId: string
  /** The commit checked out where the thread runs; null in a checkout with no commits yet. */
  head: string | null
  /** The branch checked out there; null for a detached HEAD. */
  branch: string | null
  /** That checkout's root, which tells the threads of one checkout from those of another. */
  root: string
}

export interface InboxGitGraph {
  available: boolean
  reason?: string
  /** The checkout's root. */
  worktree: string | null
  /** The commit checked out; null in a repository with no commits yet. */
  head: string | null
  /** The branch checked out; null for a detached HEAD. */
  branch: string | null
  /** The current branch's upstream, with how far the branch is ahead of and behind it. */
  upstream: { name: string; ahead: number; behind: number } | null
  remotes: string[]
  refs: GitGraphRef[]
  commits: GitGraphCommit[]
  /** More commits exist past the limit. */
  more: boolean
  /** Only when asked for: the Inbox threads in this repository's checkouts. Archived threads are left out. */
  threads?: GitGraphThread[]
}

export type GitCommitRequest = GitRootRequest & { hash: string }

/** One file's change in a commit; the path must be one the commit changed. */
export type GitCommitDiffRequest = GitRootRequest & { hash: string; path: string }

export interface InboxGitCommitFile {
  path: string
  /** The old path of a renamed or copied file. */
  from?: string
  status: GitChangeStatus
  additions: number
  deletions: number
  binary: boolean
}

export interface InboxGitCommitDetails {
  hash: string
  parents: string[]
  author: string
  authorTime: number
  committer: string
  commitTime: number
  /** The full message: subject and body. */
  message: string
  /** Files changed against the first parent (the empty tree for a root commit). */
  files: InboxGitCommitFile[]
  /** Files past the listing limit were left out. */
  truncated: boolean
}

export interface InboxGitFetchResult {
  /** The remotes fetched. */
  remotes: string[]
}
