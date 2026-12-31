import type { ChatDraftList, ChatDraftRequest, ImageReadResponse } from '@shared/types'
import type { StoredDraftSize } from '@shared/stored-data'
import type { ChatImageRequest } from '@shared/ipc'
import type { LiveActivity } from '@shared/live'
import { recentTurns, sideChatNote, sidePrompt, type SideChats } from './side-chats'
import { ReviewHistory } from './review-history'
import { cleanSuggestion, SUGGEST_PREAMBLE, SUGGEST_TIMEOUT_MS } from './suggestion'
import type { InboxDraftStore } from './drafts'
import { imageResponse, MAX_IMAGE_BYTES, readSessionAttachment } from '../files/tree'
import { randomUUID } from 'node:crypto'
import { CHIEF_BRIEF_PROMPT, CHIEF_NOTE, CHIEF_NOTES_ENTRY, CHIEF_ROLE_ENTRY, CHIEF_TITLE, CHIEF_TOPICS, CHIEF_WAKE_SOURCE, type ChiefMuteRequest, type ChiefNotesRequest, chiefNotesText, chiefPermissionRules, type ChiefStartRequest } from '@shared/chief'
import { changeChiefNotes, cleanChiefNotes } from './chief-notes'
import { parseReviewedChanges, reviewPrompt, reviewStart } from './chief-review'
import { MDE_MCP_SERVER_NAME } from '@shared/mde-mcp'
import { ChiefProposals } from './chief-proposals'
import { CHIEF_MORNING_SHARE, ChiefWatch, localDay, type ChiefWake } from './chief-watch'
import { isThreadPermissionMode, threadPermissionRules } from '@shared/permission-modes'
import type { SandboxStack } from '@shared/sandbox'
import type {
  ChatAgent,
  ChatCreateRequest,
  ChatSideAskRequest,
  ChatSideRequest,
  ChatSideTurn,
  ChatThreadRequest,
  ChatSuggestion,
  ChatSuggestRequest,
  ChatDiscardPendingRequest,
  ChatEvent,
  ChatForkRequest,
  ChatPermissionModeRequest,
  ChatForkResult,
  ChatFormReplyRequest,
  ChatGoal,
  ChatGoalRequest,
  ChatMcpRequest,
  ChatUsageHistory,
  ChatUsageHistoryRequest,
  ChatUsageRequest,
  ChatUsageState,
  ChatMcpServer,
  ChatMcpSetRequest,
  ChatMcpState,
  ChatMessagesPage,
  ChatMessagesRequest,
  ChatOptions,
  ChatFileEntry,
  ChatFilesCheckRequest,
  ChatFilesRequest,
  ChatOptionsRequest,
  ChatPart,
  ChatPendingMessage,
  ChatPermissionReplyRequest,
  ChatSavedPermissionRemoveRequest,
  ChatSavedPermissions,
  ChatSavedPermissionsRequest,
  ChatRequests,
  ChatPermissionDecision,
  ChatReviewedCall,
  ChatSetDeliveryRequest,
  ChatRevert,
  ChatRevertRequest,
  ChatSearchRequest,
  ChatSearchResponse,
  ChatSendRequest,
  ChatSkill,
  InboxComposerState,
  InboxFolder,
  InboxFolderIcon,
  InboxFoldersState,
  InboxFolderStatus,
  InboxGitInfo,
  InboxWorktreeEntry,
  InboxWorktreeRemoveRequest,
  InboxWorktreeRemoveResult,
  InboxGitInfoRequest,
  InboxThread,
  InboxUpdateFolderRequest,
  OpenCodeModelRef,
  OpenCodeTarget,
  DirectoryContext,
} from '@shared/types'
import { rememberChoice } from '@shared/inbox-composer'
import { OpenCodeServiceError, type OpenCodeServiceClient } from '../opencode/service/client'
import { listBackgroundTasks } from '../opencode/service/background'
import { BackgroundHold } from './background-hold'
import { ReviewGate, type GateRequest } from './review-gate'
import { ReviewerUnavailableError, type ReviewEndpoint, type ReviewSendCheck } from './tool-reviewer'
import { serviceTargetKey } from '../opencode/service/discovery'
import { normalizeInboxFolderIcon } from '@shared/inbox-folder-icons'
import { goalObjectiveProblem } from '@shared/goal'
import {
  ServiceEventStreams,
  serviceEventSessionId,
  type ServiceEvent,
} from '../opencode/service/events'
import {
  parseActiveSessions,
  parseAgents,
  parseCreatedSession,
  parseDefaultModel,
  parseForms,
  parseGeneratedText,
  parseGoalAnswer,
  parseGoalChange,
  parseMcpServers,
  parseUsageStats,
  parseMessagesPage,
  messageImageBytes,
  parseModels,
  holdsCompaction,
  holdsSideChat,
  parsePendingMessages,
  parsePermissions,
  parseSavedPermissions,
  parseSessionParent,
  requestSessionIds,
  parsePromptAnswer,
  parseProviderNames,
  parseSessionInfo,
  parseSubagentModel,
  parseChildSessions,
  parseSessionRevert,
  parseStagedRevert,
  parseSessionUsage,
  parseFileEntries,
  parseSkills,
  parseTurnMarkers,
  unfinishedTurnStart,
  type TurnMarker,
} from '../opencode/service/parse'
import { skillMentions } from '@shared/skills'
import { isMentionablePath } from '@shared/file-mentions'
import { SIDE_CHAT_SOURCE, sideChatTitle } from '@shared/side-chats'
import { mentionAttachments, resolveFile } from './file-mentions'
import { LiveActivityFeed } from './live-activity'
import type { InboxRecorder } from './recorder'
import { SandboxStoppedError } from '../sandbox/stopped'
import { InboxSearch } from './search'
import { isChatAgentId, type InboxStore } from './store'
import type { CreatedWorktree, InboxWorktrees, WorktreeRecord } from './worktree'

export const CHAT_PAGE_SIZE = 50
export const CHAT_TEXT_MAX_LENGTH = 100_000
const OPTIONS_TTL_MS = 60_000
/** The `@` picker lists at most this many files and folders at once; typing narrows them down. */
const FILE_PICKER_LIMIT = 40
/** How many files the Ctrl+P search lists at most. */
const FILE_SEARCH_LIMIT = 80
/** The one case a permission request is not answered in MDE: OpenCode sent targets MDE cannot read. */
const PERMISSION_UNREADABLE = 'MDE cannot read this permission request. Reject it here, or answer it in an OpenCode terminal.'
/** The most entries of one folder the `@` picker looks at, and asks Git about. */
const FOLDER_LIST_LIMIT = 1000
/**
 * OpenCode answers the first agent request for a folder it has not loaded yet with an empty list
 * (the models are fine), and the next request is complete. Ask a few more times before giving up.
 */
const AGENT_ATTEMPTS = 6
const AGENT_RETRY_MS = 250
/**
 * Models behave alike: the first list of a folder that has not loaded yet is empty, the next can still miss some
 * providers. Read every AGENT_RETRY_MS until the list is non-empty and stops growing, at most this often. A list that
 * was believed too early all the same is mended by the events OpenCode sends once the folder has loaded.
 */
const MODEL_ATTEMPTS = 8
/**
 * The same goes for skills: OpenCode's built-in ones are always there, so an empty list only means the
 * folder has not loaded yet. Unlike agents, an empty list at the end is not an error; skills are optional.
 */
const SKILL_ATTEMPTS = 4
/**
 * MCP servers behave the same way, but slower: a folder OpenCode has not loaded yet lists none, and the real list
 * took about three seconds to appear. A folder with no servers also lists none, so the wait is only paid for the
 * first answer of a place; after that an empty list is believed.
 */
const MCP_ATTEMPTS = 6
/** How many parents up a subagent's session is followed to find its thread (a subagent of a subagent…). */
const SUBAGENT_DEPTH = 4

/**
 * Whose a session is: a recorded thread's (the session itself, or the thread at the top of its chain of parents),
 * `outside` when its chain ends at a session that is no thread, or `unknown` when the chain could not be followed
 * there (too long, an unreadable session, a thread of another OpenCode).
 */
type SessionOwner = { threadId: string; title: string | null } | 'outside' | 'unknown'
const MCP_RETRY_MS = 750
/**
 * OpenCode refuses to revert a conversation that is running, and an interrupt takes a moment to
 * land, so staging is tried again for a while: this many tries, this far apart (about ten seconds).
 */
const REVERT_ATTEMPTS = 40
const REVERT_RETRY_MS = 250
/** Pages of messages read to find where the agent's current turn began, at most. */
const TURN_SCAN_PAGES = 10
/** A side question is a model call over the whole conversation, which takes longer than a read of the service. */
export const SIDE_TIMEOUT_MS = 180_000
/**
 * Clearing a title makes OpenCode run its title agent before it answers, a model call that a slow (often free) model
 * can take well over the usual 30 s for.
 */
export const TITLE_TIMEOUT_MS = 120_000
/**
 * OpenCode counts its usage afresh from every message on each request (no cache), so on a long history All time
 * can take well over the usual 30 s.
 */
export const USAGE_TIMEOUT_MS = 180_000

/** How long the chief of staff's start waits for the MDE MCP to connect: about 15 seconds. */
const CHIEF_MCP_ATTEMPTS = 20
const CHIEF_MCP_RETRY_MS = 750
/** How long a call may take to show in OpenCode's own record of the session: about 3 seconds. */
const CALLING_ATTEMPTS = 15
const CALLING_RETRY_MS = 200

export interface InboxChatDependencies {
  drafts?: InboxDraftStore
  /** Where side chats are kept; without it they are not kept. */
  sideChats?: SideChats
  /** Git worktrees for threads; without it, worktree mode is unavailable. */
  worktrees?: Pick<InboxWorktrees, 'status' | 'info' | 'create' | 'remove' | 'discard' | 'list' | 'removeRoot' | 'deleteBranch'>
  thumbnail?(bytes: Buffer): string | undefined
  client: Pick<OpenCodeServiceClient, 'request' | 'openEvents' | 'reset' | 'endpoint'> & Partial<Pick<OpenCodeServiceClient, 'forget'>>
  store: InboxStore
  recorder: InboxRecorder
  /** Pushes a live change to the renderer. */
  send(event: ChatEvent): void
  /** Pushes what an agent does to the live view while it is open. */
  sendLive?(activity: LiveActivity): void
  /** Told of the MCP servers OpenCode listed for a directory, so a failed MDE MCP bridge can be connected again. */
  onMcpServers?(target: OpenCodeTarget, directory: string, servers: readonly ChatMcpServer[]): void
  /** Whether the Inbox can be used on this platform (macOS, or Windows with WSL). */
  enabled(): boolean
  /** The home directory where a target's OpenCode runs; the chief of staff works there. */
  home?(target: OpenCodeTarget): Promise<string>
  now(): number
  createId?(): string
  /** Waits between agent list attempts; tests replace it. */
  sleep?(ms: number): Promise<void>
  /**
   * Which of these paths (relative to the root, a folder's ending in `/`) Git ignores there. Without it, or where
   * it fails (not a repository), nothing counts as ignored.
   */
  /** Creates and joins MDE sandboxes; absent where Docker sandboxes are not offered. */
  sandboxes?: {
    create(folder: InboxFolder, base: string, stack: SandboxStack): Promise<{ record: { id: string; stack: SandboxStack; branch: string; base: string }; directory: string }>
    /** An existing sandbox of the folder's project, for another thread in it. */
    join(id: string, folderId: string): Promise<{ record: { id: string; stack: SandboxStack; branch: string; base: string }; directory: string }>
    withThread<T>(id: string, work: () => Promise<T>): Promise<T>
    /** Starts a stopped sandbox. Only the person's own actions do: looking one up never starts it. */
    start(id: string): Promise<void>
    /** Why the tool reviewer at this URL may not judge sandbox threads, or null when it may. */
    reviewerProblem(reviewerUrl: string | null): Promise<string | null>
    /** Has the sandbox's proxy allow, count and log a review request MDE sends for it; throws when it refuses. */
    sendReviewer(id: string, url: string, bytes: number): Promise<void>
  }
  ignored?(root: DirectoryContext, paths: string[]): Promise<Set<string>>
  /**
   * The tool reviewer for threads in the "Auto (reviewed)" mode: where its model is (null while it is not set up),
   * and how to reach it (tests pass a fake). Without it such threads ask about everything, like "Ask first".
   */
  reviewer?: { endpoint(): Promise<ReviewEndpoint | null>; fetch?: typeof fetch }
  /** Where the decisions on reviewed threads' tool calls are kept; without it they last while MDE runs. */
  reviews?: ReviewHistory
}

/** How many of the person's messages the tool reviewer is shown, read from this many of the newest messages. */
const REVIEW_MESSAGE_SCAN = 40

/** The last part of a project path, a folder's with its `/`. */
function fileName(path: string): string {
  const bare = path.endsWith('/') ? path.slice(0, -1) : path
  return `${bare.slice(bare.lastIndexOf('/') + 1)}${path.endsWith('/') ? '/' : ''}`
}

function folderName(directory: string): string {
  const parts = directory.split(/[\\/]+/).filter(Boolean)
  return parts[parts.length - 1] ?? directory
}

function modelBody(model: OpenCodeModelRef): { id: string; providerID: string; variant?: string } {
  return { id: model.id, providerID: model.providerId, ...(model.variant ? { variant: model.variant } : {}) }
}

/** The description a subagent call was given; OpenCode titles the child session with it. */
function subagentDescription(input: string): string | null {
  try {
    const value: unknown = JSON.parse(input)
    const description = value !== null && typeof value === 'object' ? (value as Record<string, unknown>).description : undefined
    return typeof description === 'string' && description.trim() ? description.trim() : null
  } catch { return null }
}

function sameModel(a: OpenCodeModelRef | null, b: OpenCodeModelRef): boolean {
  return a?.id === b.id && a.providerId === b.providerId && a.variant === b.variant
}

/** Event types that change what the conversation shows. */
const MESSAGE_EVENTS = new Set([
  // A message the agent has not taken up yet is shown apart from the conversation, so it changes too
  // when one is held, changes its way of delivery, is taken back, or is delivered.
  'session.inbox.enqueued',
  'session.inbox.delivery.changed',
  'session.inbox.cancelled',
  'session.inbox.delivered',
  'session.step.started',
  'session.step.ended',
  'session.text.started',
  'session.text.ended',
  'session.reasoning.started',
  'session.reasoning.ended',
  'session.tool.input.started',
  'session.tool.input.ended',
  'session.tool.called',
  'session.tool.progress',
  'session.tool.success',
  'session.tool.failed',
  'session.agent.selected',
  'session.model.selected',
  'session.skill.activated',
  // What a goal writes into the conversation: the start, and each time it sends the agent back to work.
  'session.synthetic',
  'session.compaction.started',
  'session.compaction.ended',
  'session.compaction.failed',
  'session.shell.started',
  'session.shell.ended',
  'session.retry.scheduled',
  'session.execution.succeeded',
  'session.execution.failed',
  'session.execution.interrupted',
  // A staged revert hides messages without changing them, so the page has to be read again.
  'session.revert.staged',
  'session.revert.cleared',
  'session.revert.committed',
])
/** After these a thread has text the search has not read: the person's message as a turn starts, the reply as it ends. */
const SEARCH_EVENTS = new Set([
  'session.execution.started',
  'session.execution.succeeded',
  'session.execution.failed',
  'session.execution.interrupted',
  'session.revert.committed',
])
const REQUEST_EVENTS = new Set(['permission.asked', 'permission.replied', 'form.created', 'form.replied', 'form.cancelled'])

/**
 * The Inbox chat GUI's main-process half. It owns the Inbox folders, talks to
 * the OpenCode background service of each folder's target, and keeps the
 * inbox record of chat threads current from the service's events.
 */
export class InboxChatService {
  private readonly streams: ServiceEventStreams
  private readonly searcher: InboxSearch
  private readonly subscribed = new Map<string, number>()
  /** Child sessions whose model changes should refresh an open parent conversation. */
  private readonly subagentParents = new Map<string, string>()
  /**
   * Subagent sessions open in a subagent view (keyed by service and session), with the thread they belong to and how
   * many views hold them: their changes are passed on to be read again.
   */
  private readonly watchedSubagents = new Map<string, { threadId: string; count: number }>()
  /**
   * The child session of each running subagent call, as OpenCode tells it in a passing progress event (keyed by
   * thread and call ID). OpenCode saves it with the call only when the subagent has finished.
   */
  private readonly subagentCalls = new Map<string, string>()
  /**
   * The recorded thread each other session belongs to by its chain of parents (a subagent's, a subagent's subagent's),
   * with the session's title; `outside` for a session whose chain ends without one, `unknown` when the chain could
   * not be followed to its end. Keyed by target and session; a session's parent never changes, so an answer is kept.
   */
  private readonly sessionOwners = new Map<string, Promise<SessionOwner>>()
  private readonly options = new Map<string, { at: number; value: Promise<ChatOptions> }>()
  /** Places (service + directory) whose MCP list has been answered once, so an empty one is believed. */
  private readonly mcpSettled = new Set<string>()
  /** Places whose model list was once read complete, so that a later first list is believed at once. */
  private readonly modelsSettled = new Set<string>()
  private readonly mcpListing = new Map<string, Promise<ChatMcpState>>()
  private configuredExecutable = 'opencode'
  /** The side chats waiting for an answer, each with what stops it. */
  private readonly sideAsks = new Map<string, AbortController>()
  private readonly titleRegenerations = new Map<string, Promise<void>>()
  private readonly titleReads = new Map<string, { renamed: boolean }>()
  /** Keeps a thread working while its agent's turn is over but its background work goes on. */
  private readonly hold: BackgroundHold
  /** Holds the permission requests of "Auto (reviewed)" threads back for the tool reviewer. */
  private readonly gate: ReviewGate
  /** Threads being switched out of "Auto (reviewed)", by how many such switches are under way: nothing is reviewed. */
  private readonly leavingReviewed = new Map<string, number>()
  /** Counts the permission mode changes, with the latest per thread, to tell a request asked before one. */
  private modeChanges = 0
  private readonly modeChangedAt = new Map<string, number>()
  /** Who decided about each tool call of a reviewed thread, for the call's mark. */
  private readonly reviews: ReviewHistory
  /** Tells the live view, while it is open, of the tool calls of every thread. */
  private readonly live: LiveActivityFeed

  private chiefStarting = false
  /** What the chief of staff proposes, and the person's decisions on it. */
  readonly chief: ChiefProposals
  /** Wakes the chief of staff when there is something to tell. Started with the app. */
  readonly chiefWatch: ChiefWatch

  constructor(private readonly dependencies: InboxChatDependencies) {
    this.chiefWatch = new ChiefWatch({
      threads: () => (dependencies.enabled() ? dependencies.store.list() : []),
      wake: (chief, wake) => this.wakeChief(chief, wake),
      tidy: (chief, share) => this.tidyChief(chief, share),
      keep: (chief, chiefWatch) => { dependencies.recorder.updateChief(chief.id, { chiefWatch }) },
      now: dependencies.now,
    })
    this.chief = new ChiefProposals({
      store: dependencies.store,
      recorder: dependencies.recorder,
      branch: async (folder) => (await this.gitInfo({ folderId: folder.id })).branch,
      create: (request, chiefId) => this.create(request, { spawnedBy: { threadId: chiefId } }),
      reviewText: (thread, focus) => this.reviewText(thread, focus),
      send: (request) => this.send(request),
      now: dependencies.now,
      ...(dependencies.createId ? { createId: dependencies.createId } : {}),
    })
    this.reviews = dependencies.reviews ?? new ReviewHistory(null)
    this.live = new LiveActivityFeed({
      threadOf: (target, sessionId) => this.sessionOwner(target, sessionId),
      send: (activity) => dependencies.sendLive?.(activity),
    })
    this.gate = new ReviewGate({
      readRequest: (threadId, sessionId, requestId) => this.gateRequest(threadId, sessionId, requestId),
      context: (threadId) => this.reviewContext(threadId),
      endpoint: async () => await dependencies.reviewer?.endpoint() ?? null,
      sendCheck: (threadId) => this.reviewSendCheck(threadId),
      approve: (threadId, sessionId, requestId, revision, assertCurrent) => this.answerPermission({
        threadId,
        requestId,
        decision: 'once',
        revision,
        ...(sessionId !== threadId ? { sessionId } : {}),
      }, false, assertCurrent).then(() => undefined),
      release: (threadId) => this.hold.apply({ type: 'permission.asked', data: { sessionID: threadId } }),
      changed: (threadId) => {
        if (this.subscribed.has(threadId)) this.dependencies.send({ type: 'requests', threadId })
      },
      remember: async (threadId, call) => this.reviews.add(threadId, {
        callId: call.callId,
        by: call.by,
        decision: 'once',
        reason: call.reason,
        at: call.at,
        ms: call.ms,
        ...(call.model ? { model: call.model } : {}),
      }),
      now: () => dependencies.now(),
      ...(dependencies.reviewer?.fetch ? { fetch: dependencies.reviewer.fetch } : {}),
    })
    dependencies.store.onEvicted((threadId) => this.forgetEvicted(threadId))
    this.hold = new BackgroundHold({
      thread: (id) => dependencies.store.get(id),
      now: () => dependencies.now(),
      jobs: async (thread) => {
        const state = await listBackgroundTasks(dependencies.client, thread)
        if (!state.supported) throw new Error('This OpenCode lists no background tasks.')
        return state.tasks.filter((task) => !task.persistent).map((task) => ({ id: task.id, shell: task.kind === 'shell' }))
      },
      apply: (event) => dependencies.recorder.applyServiceEvent(event),
      setBackground: (id, count) => dependencies.recorder.markBackground(id, count),
    })
    this.searcher = new InboxSearch(dependencies)
    this.streams = new ServiceEventStreams(dependencies.client, {
      onEvent: (target, event) => this.onEvent(event, target),
      // A stopped sandbox stays stopped until the person starts it; retrying would only ask Docker again.
      isFinal: (error) => error instanceof SandboxStoppedError,
      onConnected: (target, reconnected) => {
        this.searcher.connected(target)
        if (!reconnected) return
        this.live.reconnected(target)
        // Servers may have changed while the stream was down, whether or not a thread is open.
        this.dependencies.send({ type: 'mcp', target })
        this.modelsChanged(target)
        for (const threadId of this.subscribed.keys()) {
          const thread = this.dependencies.store.get(threadId)
          if (thread && serviceTargetKey(thread.target) === serviceTargetKey(target)) {
            this.dependencies.send({ type: 'reconnected', threadId })
          }
        }
      },
    })
  }

  /** The sandbox was stopped: its threads stop listening and forget its address, so nothing reconnects to it. */
  sandboxStopped(id: string): void {
    const target: OpenCodeTarget = { kind: 'sandbox', sandbox: id }
    // A restart can pick up a new model configuration for every folder in this sandbox.
    const prefix = `${serviceTargetKey(target)}\n`
    for (const key of this.options.keys()) if (key.startsWith(prefix)) this.options.delete(key)
    for (const key of this.modelsSettled) if (key.startsWith(prefix)) this.modelsSettled.delete(key)
    this.streams.stop(target)
    this.searcher.disconnected(target)
    this.dependencies.client.forget?.(target)
  }

  /** The sandbox runs again: threads open in it listen again and reload what they missed. */
  sandboxRunning(id: string): void {
    const target: OpenCodeTarget = { kind: 'sandbox', sandbox: id }
    if (this.streams.isOpen(target)) return
    const open = [...this.subscribed.keys()].filter((threadId) => {
      const thread = this.dependencies.store.get(threadId)
      return thread !== undefined && serviceTargetKey(thread.target) === serviceTargetKey(target)
    })
    if (!open.length) return
    this.streams.ensure(target)
    for (const threadId of open) this.dependencies.send({ type: 'reconnected', threadId })
  }

  /** Starts a thread's stopped sandbox before something the person asked for: sending, compacting, reverting. */
  private async wake(thread: InboxThread): Promise<void> {
    if (thread.target.kind !== 'sandbox') return
    const sandboxes = this.dependencies.sandboxes
    if (!sandboxes) throw new Error('Sandboxes are not available here.')
    await sandboxes.start(thread.target.sandbox)
  }

  /** Starts event streams for targets that have working threads, once the Inbox is usable. */
  start(): void {
    if (!this.dependencies.enabled()) return
    const targets = new Map<string, OpenCodeTarget>()
    for (const thread of this.dependencies.store.list()) {
      if (thread.status === 'working' || thread.status === 'attention') {
        targets.set(serviceTargetKey(thread.target), thread.target)
      }
    }
    for (const target of targets.values()) this.streams.ensure(target)
  }

  stop(): void {
    this.streams.stopAll()
    this.searcher.stop()
    this.hold.stop()
    this.chiefWatch.stop()
    this.subagentParents.clear()
    this.subagentCalls.clear()
    this.sessionOwners.clear()
    this.watchedSubagents.clear()
  }

  /** The OpenCode executable from Settings; discovery runs it to find each service. */
  executable(): string {
    return this.configuredExecutable
  }

  /** A changed executable makes the next request rediscover each service. */
  configure(executable: string): void {
    if (executable === this.configuredExecutable) return
    this.configuredExecutable = executable
    this.dependencies.client.reset()
    this.options.clear()
    this.mcpSettled.clear()
    this.modelsSettled.clear()
  }

  folders(): InboxFoldersState {
    return { folders: this.dependencies.store.folders(), composer: this.dependencies.store.composer() }
  }

  /**
   * Adds a folder the IPC layer already resolved and checked, or reuses the same one. A name or an icon
   * that comes with it is applied either way: the person has just chosen it for this project.
   */
  addFolder({ directory, target, name, icon, select = true }: {
    directory: string
    target: OpenCodeTarget
    name?: string
    icon?: InboxFolderIcon
    /** Make it the new-thread page's project; false when an agent added it, not the person. */
    select?: boolean
  }): InboxFolder {
    const now = this.dependencies.now()
    const existing = this.dependencies.store.folders().find((folder) =>
      folder.directory === directory && serviceTargetKey(folder.target) === serviceTargetKey(target))
    const base: InboxFolder = existing
      ? { ...existing, lastUsedAt: now }
      : {
          id: `fld_${(this.dependencies.createId ?? randomUUID)()}`,
          name: folderName(directory),
          directory,
          target,
          createdAt: now,
          lastUsedAt: now,
        }
    const label = name?.trim()
    const clean = icon ? normalizeInboxFolderIcon(icon) : undefined
    if (icon && !clean) throw new Error('That icon is not available.')
    const folder: InboxFolder = { ...base, ...(label ? { name: label } : {}), ...(clean ? { icon: clean } : {}) }
    this.dependencies.store.putFolder(folder)
    if (select) this.dependencies.store.setComposer({ ...this.dependencies.store.composer(), folderId: folder.id })
    return folder
  }

  /**
   * Renames a project or changes its icon. The folder, its target and when it was last used stay as
   * they are, so editing does not move it in the chooser or touch the threads started in it.
   */
  updateFolder({ id, name, icon }: InboxUpdateFolderRequest): InboxFolder {
    const folder = this.dependencies.store.folder(id)
    if (!folder) throw new Error('That project is no longer in the Inbox.')
    const label = name?.trim()
    if (name !== undefined && !label) throw new Error('Give the project a name.')
    const clean = icon ? normalizeInboxFolderIcon(icon) : undefined
    if (icon && !clean) throw new Error('That icon is not available.')
    const next: InboxFolder = { ...folder }
    if (label) next.name = label
    if (icon === null) delete next.icon
    else if (clean) next.icon = clean
    this.dependencies.store.putFolder(next)
    return next
  }

  removeFolder(id: string): void {
    this.dependencies.store.removeFolder(id)
  }

  setComposer(composer: InboxComposerState): InboxComposerState {
    const next: InboxComposerState = {
      ...(composer.folderId && this.dependencies.store.folder(composer.folderId) ? { folderId: composer.folderId } : {}),
      ...(composer.agent && isChatAgentId(composer.agent) ? { agent: composer.agent } : {}),
      ...(composer.model ? { model: composer.model } : {}),
      ...(composer.sandbox && (composer.sandbox.agent || composer.sandbox.model) ? {
        sandbox: {
          ...(composer.sandbox.agent && isChatAgentId(composer.sandbox.agent) ? { agent: composer.sandbox.agent } : {}),
          ...(composer.sandbox.model ? { model: composer.sandbox.model } : {}),
        },
      } : {}),
    }
    this.dependencies.store.setComposer(next)
    return next
  }

  /** Forgets the cached agents and models, e.g. after OpenCode's configuration changed what it offers. */
  invalidateOptions(): void {
    this.options.clear()
  }

  /**
   * The models or providers of a folder changed, which OpenCode also says once it has finished loading one. An answer
   * from before, also one still being read, is not kept, and the window asks again.
   */
  private modelsChanged(target: OpenCodeTarget, directory?: string): void {
    const prefix = `${serviceTargetKey(target)}\n`
    if (directory !== undefined) this.options.delete(`${prefix}${directory}`)
    else for (const key of this.options.keys()) if (key.startsWith(prefix)) this.options.delete(key)
    this.dependencies.send({ type: 'models', target, ...(directory !== undefined ? { directory } : {}) })
  }

  /** Agents and models where a folder or thread lives; cached for a minute per place. */
  async chatOptions(request: ChatOptionsRequest): Promise<ChatOptions> {
    const place = this.place(request)
    // The events that say a folder has finished loading carry no session, so the stream must run with no thread open.
    this.streams.ensure(place.target)
    const key = `${serviceTargetKey(place.target)}\n${place.directory}`
    const cached = this.options.get(key)
    const now = this.dependencies.now()
    if (cached && now - cached.at < OPTIONS_TTL_MS) return cached.value
    const value = this.loadOptions(place)
    this.options.set(key, { at: now, value })
    value.catch(() => {
      if (this.options.get(key)?.value === value) this.options.delete(key)
    })
    return value
  }

  /**
   * The MCP servers OpenCode has for a folder or thread, and how each stands. Not cached: a server connects,
   * fails and is switched while the app is open. Asks at once are shared, because opening a thread, the window
   * gaining focus and an event can arrive together.
   */
  async mcpList(request: ChatMcpRequest): Promise<ChatMcpState> {
    this.assertEnabled()
    const place = this.place(request)
    const key = `${serviceTargetKey(place.target)}\n${place.directory}`
    const running = this.mcpListing.get(key)
    if (running) return running
    const listing: Promise<ChatMcpState> = this.loadMcp(place, key).finally(() => {
      if (this.mcpListing.get(key) === listing) this.mcpListing.delete(key)
    })
    this.mcpListing.set(key, listing)
    return listing
  }

  private async loadMcp(place: { target: OpenCodeTarget; directory: string }, key: string): Promise<ChatMcpState> {
    // MCP changes carry no session, so the stream that tells the app about them must run even with no thread open.
    this.streams.ensure(place.target)
    for (let attempt = 1; ; attempt += 1) {
      let servers: ChatMcpServer[]
      try {
        servers = parseMcpServers(await this.dependencies.client.request(place.target, 'mcp.list', {
          query: { 'location[directory]': place.directory },
        }))
      } catch (error) {
        // An OpenCode older than the MCP routes answers 404 without one of its own error types.
        if (error instanceof OpenCodeServiceError && error.status === 404 && !error.tag) return { servers: [], supported: false }
        throw error
      }
      if (servers.length > 0 || this.mcpSettled.has(key) || attempt >= MCP_ATTEMPTS) {
        this.mcpSettled.add(key)
        this.dependencies.onMcpServers?.(place.target, place.directory, servers)
        return { servers, supported: true }
      }
      await this.pause(MCP_RETRY_MS)
    }
  }

  /**
   * OpenCode's usage overview from the service the folder's threads run in: every session it holds, MDE's or not,
   * as `opencode stats` counts them. An OpenCode without the statistics route says it is not supported.
   */
  async usage(request: ChatUsageRequest): Promise<ChatUsageState> {
    this.assertEnabled()
    const { target } = this.folder(request.folderId)
    const query: Record<string, string> = { tools: 'detail' }
    if (request.since !== undefined) query.from = String(request.since)
    if (request.timezone) query.timezone = request.timezone
    try {
      return { supported: true, stats: parseUsageStats(await this.dependencies.client.request(target, 'session.stats', { query, timeoutMs: USAGE_TIMEOUT_MS })) }
    } catch (error) {
      if (error instanceof OpenCodeServiceError && error.status === 404 && !error.tag) return { supported: false, stats: null }
      throw error
    }
  }

  /**
   * What was used in each of a few spans of time, by model. OpenCode's statistics give days only a count of model calls,
   * so every span is counted by a request of its own, one after another: the service that counts is also running the
   * user's agents. An OpenCode that ignores the end of a range would answer with everything since its start, which
   * its own range gives away.
   */
  async usageHistory(request: ChatUsageHistoryRequest): Promise<ChatUsageHistory> {
    this.assertEnabled()
    const { target } = this.folder(request.folderId)
    const spans: ChatUsageHistory['spans'] = []
    for (const { from, to } of request.spans) {
      const query = { tools: 'none', from: String(from), to: String(to) }
      try {
        const stats = parseUsageStats(await this.dependencies.client.request(target, 'session.stats', { query, timeoutMs: USAGE_TIMEOUT_MS }))
        if (stats.to > to) return { supported: false, spans: [] }
        spans.push({ from, to, steps: stats.steps, tokens: stats.tokens, cost: stats.cost, models: stats.models })
      } catch (error) {
        if (error instanceof OpenCodeServiceError && error.status === 404 && !error.tag) return { supported: false, spans: [] }
        throw error
      }
    }
    return { supported: true, spans }
  }

  /**
   * Connects or disconnects one MCP server for the running OpenCode, like the OpenCode TUI's list. OpenCode keeps
   * neither across a restart and MDE changes no configuration. Only a server OpenCode lists can be named, and one
   * waiting for a sign-in is left alone: connecting it could start a browser login on the OpenCode host.
   */
  async mcpSetEnabled(request: ChatMcpSetRequest): Promise<void> {
    this.assertEnabled()
    const place = this.place(request)
    const state = await this.mcpList(request)
    if (!state.supported) throw new Error('This OpenCode cannot turn MCP servers on or off. Update OpenCode.')
    const server = state.servers.find((entry) => entry.name === request.server)
    if (!server) throw new Error('That MCP server is not configured any more.')
    if (server.status === 'needs-auth') throw new Error('This MCP server needs a sign-in. Run `opencode mcp auth` for it in a terminal.')
    if (server.status === 'unknown') throw new Error('MDE does not know this MCP server’s state, so it leaves it alone.')
    const already = request.enabled ? server.status === 'connected' || server.status === 'connecting' : server.status === 'disabled'
    if (already) return
    try {
      await this.dependencies.client.request(place.target, request.enabled ? 'mcp.connect' : 'mcp.disconnect', {
        params: { server: server.name },
        query: { 'location[directory]': place.directory },
      })
    } catch (error) {
      if (error instanceof OpenCodeServiceError && error.status === 404) {
        throw new Error(error.tag === 'McpServerNotFoundError'
          ? 'That MCP server is not configured any more.'
          : 'This OpenCode cannot turn MCP servers on or off. Update OpenCode.')
      }
      throw error
    }
  }

  async draft(request: ChatDraftRequest, sourceSession?: DirectoryContext) {
    this.assertEnabled()
    const [kind, id = ''] = request.key.split(':')
    const store = this.dependencies.drafts
    if (!store) throw new Error('Draft storage is unavailable.')
    // A new thread's draft is listed under the folder it was written for, which every change to it names.
    // That folder may be gone by the time a draft is opened; the page then names the one it shows instead.
    if (kind === 'thread') this.thread(id)
    else if (request.folderId) this.folder(request.folderId)
    const meta = kind === 'draft' && request.folderId ? { folderId: request.folderId, ...(request.choice ? { choice: request.choice } : {}) } : undefined
    if ((request.action === 'text' || request.action === 'prepend' || request.action === 'add' || request.action === 'tree') && kind === 'draft' && !meta) {
      throw new Error('A new thread’s draft needs its folder.')
    }
    if (request.action === 'text') await store.text(request.key, request.text, meta)
    if (request.action === 'prepend') await store.prepend(request.key, request.text, meta)
    if (request.action === 'add') await store.add(request.key, request.name, request.mime, request.data, meta)
    if (request.action === 'tree') {
      const source = sourceSession ?? (request.sessionId ? this.fileRoot(request.sessionId) : null)
      if (!source) throw new Error('Source folder no longer exists.')
      await store.add(request.key, request.path.split('/').at(-1)!, 'application/octet-stream', await readSessionAttachment(source, request.path), meta)
    }
    if (request.action === 'remove') await store.remove(request.key, request.attachmentId)
    if (request.action === 'order') await store.order(request.key, request.ids)
    if (request.action === 'clear') await store.remove(request.key)
    // Reading or looking again at a draft is how the page says it now shows it for another folder, or with other choices.
    if ((request.action === 'load' || request.action === 'flush') && meta) await store.setMeta(request.key, meta)
    // Opening a draft, or looking at it again, is also when typing that is still only in memory is written.
    if (request.action === 'load' || request.action === 'flush') await store.save()
    return store.get(request.key)
  }

  /**
   * One picture of a draft or of a conversation, in full, for the image viewer. A message's picture is read again from
   * OpenCode, as the conversation's pages carry only previews; it is checked like a picture from the folder.
   */
  async image(request: ChatImageRequest): Promise<ImageReadResponse> {
    this.assertEnabled()
    if (request.kind === 'draft') {
      const store = this.dependencies.drafts
      if (!store) throw new Error('Draft storage is unavailable.')
      if (request.key.startsWith('thread:')) this.thread(request.key.slice('thread:'.length))
      return imageResponse(await store.bytes(request.key, request.attachmentId))
    }
    const thread = this.thread(request.threadId)
    const sessionId = await this.answeringSession(thread, request.sessionId)
    const answer = await this.dependencies.client.request(thread.target, 'session.message.get', { params: { sessionID: sessionId, messageID: request.messageId } })
    const bytes = messageImageBytes(answer, { ...(request.kind === 'tool' ? { partId: request.partId } : {}), index: request.index })
    if (!bytes) throw new Error('The image is no longer in the conversation.')
    if (bytes.length > MAX_IMAGE_BYTES) throw new Error('The image is larger than 20 MiB.')
    return imageResponse(bytes)
  }

  /** Writes typing that is still only in memory. */
  async saveDrafts(): Promise<void> {
    await this.dependencies.drafts?.save()
  }

  /** Deletes the side chats of every thread. */
  clearSideChats(): void {
    this.dependencies.sideChats?.clear()
  }

  /** Every draft that holds something, with the room it takes. */
  async draftSizes(): Promise<StoredDraftSize[]> {
    return (await this.dependencies.drafts?.sizes()) ?? []
  }

  /** The new-thread drafts that have something in them, newest change first, and the threads with an unsent message. */
  async drafts(): Promise<ChatDraftList> {
    this.assertEnabled()
    const store = this.dependencies.drafts
    if (!store) return { drafts: [], threads: [] }
    const threads = (await store.threadIds()).filter((id) => this.dependencies.store.get(id))
    return { drafts: await store.list(), threads }
  }

  /**
   * Deletes a thread's conversation from OpenCode, with those of its subagents. One that is already gone there counts as
   * deleted. Only the person's own choice does this, and the thread itself stays: `forgetThread` is the next step.
   */
  async deleteConversation(threadId: string): Promise<void> {
    this.assertEnabled()
    const thread = this.thread(threadId)
    try {
      await this.dependencies.client.request(thread.target, 'session.remove', { params: { sessionID: thread.id } })
    } catch (error) {
      if (!(error instanceof OpenCodeServiceError) || error.status !== 404) throw error
      // A route the service does not know answers 404 with no body; a missing session says so by name.
      if (error.tag === undefined) throw new Error('This OpenCode cannot delete conversations. Update OpenCode and try again.')
      if (error.tag !== 'SessionNotFoundError') throw error
    }
  }

  /**
   * Deletes a thread from the Inbox with everything MDE keeps for it: its draft, and with its row in the database its
   * side chats and the decisions on its tool calls. Its running reviews end in the same step, so none outlives it.
   */
  async forgetThread(threadId: string): Promise<void> {
    const remove = (): void => this.dependencies.recorder.remove(threadId)
    if (this.dependencies.drafts) await this.dependencies.drafts.removeThread(threadId, remove)
    else remove()
    this.reviews.forget(threadId)
    this.gate.forget(threadId)
  }

  /**
   * A thread dropped out as the oldest beyond the limit: its reviews stop. The database let go of what was kept for it
   * with its row; here the draft goes from memory too, which nothing could open any more.
   */
  private forgetEvicted(threadId: string): void {
    this.gate.forget(threadId)
    this.reviews.forget(threadId)
    void this.dependencies.drafts?.remove(`thread:${threadId}`, undefined, undefined, 'automatic').catch(() => undefined)
  }

  /**
   * Starts a thread. `spawnedBy` marks one an agent asked for through the MDE MCP: it is not the person's
   * choice of agent and model, so the new-thread page's selection is left alone.
   */
  async create(request: ChatCreateRequest, options: { spawnedBy?: InboxThread['spawnedBy']; automationId?: string } = {}): Promise<InboxThread> {
    this.assertEnabled()
    // Started by an agent or an automation rather than by the person at the new-thread page.
    const unattended = Boolean(options.spawnedBy || options.automationId)
    const folder = this.folder(request.folderId)
    // A worktree folder already is one: threads started in it run in it, and a new worktree is cut from the real folder.
    if (request.worktree && folder.worktree) throw new Error('This folder is already a worktree. Start the thread in it, or start a new worktree from the folder it came from.')
    if (request.sandbox && request.worktree) throw new Error('Choose a worktree or a sandbox, not both.')
    if (request.sandbox && unattended) throw new Error('Only you can start a sandbox thread.')
    // A goal is the objective alone: the files of the draft are not sent, and stay in the new thread's box.
    const goal = request.goal === true
    if (goal) {
      const problem = goalObjectiveProblem(request.text)
      if (problem) throw new Error(problem)
      if (request.attachmentIds?.length) throw new Error('A goal cannot carry attached files.')
    }
    const text = goal ? request.text.trim() : this.promptText(request.text, request.attachmentIds)
    if (!isChatAgentId(request.agent)) throw new Error('Choose an agent.')
    if (request.permissionMode !== undefined && !isThreadPermissionMode(request.permissionMode)) throw new Error('Choose a permission mode.')
    const permissionMode = request.permissionMode && request.permissionMode !== 'default' ? request.permissionMode : undefined
    if (request.sandbox && permissionMode === 'reviewed') await this.assertSandboxReviewer()
    // The files come from the draft this starts from, and that draft is spent once the thread has its message.
    if (request.attachmentIds?.length && !request.draftId) throw new Error('The attachments do not belong to a draft.')
    const draftKey = request.draftId ? `draft:${request.draftId}` as const : undefined
    if (draftKey) await this.dependencies.drafts?.checkSandbox(draftKey, folder.id, request.sandbox)
    const files = request.attachmentIds?.length && draftKey ? await this.dependencies.drafts?.files(draftKey, request.attachmentIds, request.draftRevision) : undefined
    let place: CreatedWorktree | undefined
    if (request.worktree) {
      if (!this.dependencies.worktrees) throw new Error('Git worktrees are unavailable.')
      place = await this.dependencies.worktrees.create(folder, request.worktree.base, request.worktree.branch)
    }
    // A sandbox thread talks to the OpenCode inside its own sandbox; everything else to the folder's.
    // An existing sandbox is joined, not made: it holds other threads' work and stays when this one fails to start.
    let boxed: { id: string; directory: string; info: NonNullable<InboxThread['sandbox']> } | undefined
    if (request.sandbox) {
      const sandboxes = this.dependencies.sandboxes
      if (!sandboxes) throw new Error('Sandboxes are not available here.')
      const got = 'existing' in request.sandbox
        ? await sandboxes.join(request.sandbox.existing, folder.id)
        : await sandboxes.create(folder, request.sandbox.base, request.sandbox.stack)
      boxed = { id: got.record.id, directory: got.directory, info: { stack: got.record.stack, branch: got.record.branch, base: got.record.base } }
    }
    const start = async (): Promise<InboxThread> => {
      const target: OpenCodeTarget = boxed ? { kind: 'sandbox', sandbox: boxed.id } : folder.target
      const directory = boxed?.directory ?? place?.directory ?? folder.directory
      this.streams.ensure(target)
      let created: ReturnType<typeof parseCreatedSession>
      let thread: InboxThread
      try {
        created = parseCreatedSession(await this.dependencies.client.request(target, 'session.create', {
          body: {
            agent: request.agent,
            model: modelBody(request.model),
            location: { directory },
            // The default mode sends nothing, so the OpenCode configuration decides alone.
            ...(permissionMode ? { permissions: threadPermissionRules(permissionMode) } : {}),
          },
        }))
        thread = this.dependencies.recorder.recordChatThread({
          id: created.id,
          title: created.title,
          folder,
          model: request.model,
          ...(permissionMode ? { permissionMode } : {}),
          ...(options.spawnedBy ? { spawnedBy: options.spawnedBy } : {}),
          ...(options.automationId ? { automationId: options.automationId } : {}),
          // A thread started in a worktree folder runs in it, and carries the folder's worktree record.
          ...(boxed
            ? { directory: boxed.directory, sandbox: { target, info: boxed.info } }
            : place ? { directory: place.directory, worktree: place.worktree } : folder.worktree ? { worktree: folder.worktree } : {}),
        })
      } catch (error) {
        // A sandbox may already have other owners. Only explicit deletion removes a completed checkout.
        if (place) await this.dependencies.worktrees?.discard(folder.target, place.worktree)
        throw error
      }
      this.dependencies.store.putFolder({ ...folder, lastUsedAt: this.dependencies.now() })
      if (place) this.addWorktreeFolder(folder, place)
      if (!unattended) {
        const remembered = rememberChoice(this.dependencies.store.composer(), Boolean(boxed), request)
        this.dependencies.store.setComposer({ ...remembered, folderId: folder.id })
      }
      if (draftKey) await this.dependencies.drafts?.move(draftKey, `thread:${thread.id}`)
      try {
        if (goal) await this.startGoal(target, thread.id, text)
        else {
          await this.dependencies.client.request(target, 'session.prompt', {
            params: { sessionID: created.id },
            body: await this.promptBody({ target, directory }, text, files),
          })
        }
      } catch (error) {
        this.dependencies.recorder.markStatus(thread.id, 'idle')
        if (goal) {
          // The box gave the command up when it ran: it goes into the thread's box, unless quotes it left there are in the way.
          const drafts = this.dependencies.drafts
          if (drafts && !(await drafts.get(`thread:${thread.id}`).catch(() => null))?.text.trim()) {
            await drafts.text(`thread:${thread.id}`, `/goal ${text}`).catch(() => undefined)
          }
          const unsupported = error instanceof Error && /does not support goals/.test(error.message)
          return { ...(this.dependencies.store.get(thread.id) ?? thread), sendError: unsupported ? error.message : 'Could not set the goal. Run /goal in this thread to try again.' }
        }
        // An agent's or an automation's prompt has no draft behind it; it becomes the thread's draft, so the person can send it.
        if (unattended) await this.dependencies.drafts?.text(`thread:${thread.id}`, text).catch(() => undefined)
        if (this.dependencies.drafts) return { ...(this.dependencies.store.get(thread.id) ?? thread), sendError: 'Could not send the first message. Your draft has been kept; try sending again.' }
        throw error
      }
      // The files and quotes a goal did not take stay in the box for the thread's next message.
      const left = goal ? await this.dependencies.drafts?.get(`thread:${thread.id}`) : undefined
      if (!left?.attachments.length && !left?.text.trim()) await this.dependencies.drafts?.remove(`thread:${thread.id}`, undefined, request.draftRevision, 'automatic')
      return this.dependencies.store.get(thread.id) ?? thread
    }
    return boxed ? this.dependencies.sandboxes!.withThread(boxed.id, start) : start()
  }

  /** Starts the chief of staff with its first briefing. There is one at a time; it goes when its thread is deleted. */
  async startChief(request: ChiefStartRequest): Promise<InboxThread> {
    this.assertEnabled()
    if (this.chiefStarting || this.dependencies.store.list().some((thread) => thread.chief)) throw new Error('There already is a chief of staff.')
    this.chiefStarting = true
    try {
      return await this.createChief(this.folder(request.folderId).target, request.model)
    } finally {
      this.chiefStarting = false
    }
  }

  private async createChief(target: OpenCodeTarget, model: OpenCodeModelRef): Promise<InboxThread> {
    if (!this.dependencies.home) throw new Error('The chief of staff is not available here.')
    // Not in a project, whose instructions for coding agents and MCP servers would then be its own.
    const directory = await this.dependencies.home(target)
    await this.awaitMdeMcp(target, directory)
    const created = parseCreatedSession(await this.dependencies.client.request(target, 'session.create', {
      body: { agent: 'build', model: modelBody(model), location: { directory }, permissions: chiefPermissionRules() },
    }))
    try {
      await this.instructChief(target, created.id, undefined)
    } catch (error) {
      await this.dependencies.client.request(target, 'session.remove', { params: { sessionID: created.id } }).catch(() => undefined)
      throw error
    }
    const now = this.dependencies.now()
    const thread = this.dependencies.recorder.recordChatThread({
      id: created.id,
      title: CHIEF_TITLE,
      // The home directory is no project, so the folder is not kept.
      folder: { id: `fld_${(this.dependencies.createId ?? randomUUID)()}`, name: CHIEF_TITLE, directory, target, createdAt: now, lastUsedAt: now },
      model,
      chief: true,
    })
    // It starts with a briefing, which is today's.
    this.dependencies.recorder.updateChief(thread.id, { chiefWatch: { briefedOn: localDay(now) } })
    try {
      await this.dependencies.client.request(target, 'session.prompt', {
        params: { sessionID: created.id }, body: await this.promptBody({ target, directory }, CHIEF_BRIEF_PROMPT, undefined),
      })
    } catch {
      this.dependencies.recorder.markStatus(thread.id, 'idle')
      await this.dependencies.drafts?.text(`thread:${thread.id}`, CHIEF_BRIEF_PROMPT).catch(() => undefined)
      return { ...(this.dependencies.store.get(thread.id) ?? thread), sendError: 'Could not send the first message. It is in the box; try sending it again.' }
    }
    return this.dependencies.store.get(thread.id) ?? thread
  }

  /** Its role and notes, as instructions of its session; OpenCode does nothing when they are the same. */
  private async instructChief(target: OpenCodeTarget, sessionID: string, notes: string | undefined): Promise<void> {
    try {
      for (const [key, value] of [[CHIEF_ROLE_ENTRY, CHIEF_NOTE], [CHIEF_NOTES_ENTRY, chiefNotesText(notes)]] as const) {
        await this.dependencies.client.request(target, 'session.instructions.put', { params: { sessionID, key }, body: { value } })
      }
    } catch (error) {
      // A route the service does not know answers 404 with no body; a missing session says so by name.
      if (error instanceof OpenCodeServiceError && error.status === 404 && error.tag === undefined) {
        throw new Error('This OpenCode is too old for the chief of staff. Update OpenCode and try again.')
      }
      throw error
    }
  }

  /**
   * Before each message to the chief of staff: its rules, role and notes as this MDE has them, so that one set up by an
   * earlier version is up to date, and what the person decided on its proposals.
   */
  private async prepareChief(thread: InboxThread): Promise<void> {
    const { client, recorder } = this.dependencies
    const params = { sessionID: thread.id }
    await client.request(thread.target, 'session.update', { params, body: { permissions: chiefPermissionRules() } })
    await this.instructChief(thread.target, thread.id, this.dependencies.store.get(thread.id)?.chiefNotes)
    const outcomes = this.dependencies.store.get(thread.id)?.outcomes ?? []
    if (outcomes.length === 0) return
    await client.request(thread.target, 'session.synthetic', {
      params, body: { text: this.chief.outcomeNote(outcomes), description: outcomes.length === 1 ? 'Your decision on its proposal' : 'Your decisions on its proposals', resume: false },
    })
    // A decision made while this was on its way is told with the next message.
    const told = new Set(outcomes.map((outcome) => outcome.id))
    recorder.updateChief(thread.id, { outcomes: this.dependencies.store.get(thread.id)?.outcomes?.filter((outcome) => !told.has(outcome.id)) })
  }

  /** A turn of the chief of staff that MDE asks for, not the person. */
  private async wakeChief(chief: InboxThread, wake: ChiefWake): Promise<void> {
    this.assertEnabled()
    this.streams.ensure(chief.target)
    await this.prepareChief(chief)
    // Today starts from the notes. OpenCode shortens first and then takes the message; without that it goes on as it is.
    if (wake.fresh) await this.shortenChief(chief, CHIEF_MORNING_SHARE).catch(() => false)
    await this.dependencies.client.request(chief.target, 'session.synthetic', {
      params: { sessionID: chief.id }, body: { text: wake.text, description: wake.description, metadata: { source: CHIEF_WAKE_SOURCE }, resume: true },
    })
    // What the person muted, or approved, while this was on its way stays.
    const now = this.dependencies.store.get(chief.id)?.chiefWatch
    const added = (now?.follows ?? []).filter((item) => !chief.chiefWatch?.follows?.some((old) => old.threadId === item.threadId && old.at === item.at))
    this.dependencies.recorder.updateChief(chief.id, {
      chiefWatch: { ...wake.state, muted: now?.muted, follows: [...(wake.state.follows ?? []), ...added] },
      chiefQuiet: wake.quiet ? true : undefined,
    })
    this.dependencies.recorder.markStatus(chief.id, 'working')
  }

  /** Has OpenCode shorten the chief's conversation when it fills more than this share of its model's context. */
  private async shortenChief(chief: InboxThread, share: number): Promise<boolean> {
    const params = { sessionID: chief.id }
    const answer = await this.dependencies.client.request(chief.target, 'session.contextUsage', { params }) as
      { data?: { estimatedTotal?: unknown; window?: { limit?: unknown } } } | null
    const [used, limit] = [answer?.data?.estimatedTotal, answer?.data?.window?.limit]
    if (typeof used !== 'number' || typeof limit !== 'number' || !(limit > 0) || used < limit * share) return false
    await this.dependencies.client.request(chief.target, 'session.compact', { params, body: {} })
    return true
  }

  /** The same while nobody waits for it, so that OpenCode need not do it in the middle of an answer. It is no news. */
  private async tidyChief(chief: InboxThread, share: number): Promise<boolean> {
    this.assertEnabled()
    this.streams.ensure(chief.target)
    await this.instructChief(chief.target, chief.id, chief.chiefNotes)
    this.dependencies.recorder.setTidying(chief.id, true)
    const asked = await this.shortenChief(chief, share).catch(() => false)
    if (!asked) this.dependencies.recorder.setTidying(chief.id, false)
    return asked
  }

  private chiefThread(): InboxThread | undefined {
    return this.dependencies.store.list().find((thread) => thread.chief)
  }

  /** The chief changes its notes; it has the new ones in this answer, and in its instructions from its next turn. */
  changeChiefNotes(change: { add?: string; remove?: string }): string {
    const chief = this.chiefThread()
    if (!chief) throw new Error('There is no chief of staff.')
    const notes = changeChiefNotes(chief.chiefNotes ?? '', change)
    this.dependencies.recorder.updateChief(chief.id, { chiefNotes: notes })
    return notes
  }

  /** The person changes them. */
  saveChiefNotes({ notes, base }: ChiefNotesRequest): InboxThread | null {
    const chief = this.chiefThread()
    if (!chief) return null
    if ((chief.chiefNotes ?? '') !== base) throw new Error('The chief of staff changed its notes in the meantime.')
    return this.dependencies.recorder.updateChief(chief.id, { chiefNotes: cleanChiefNotes(notes) })
  }

  /** What a reviewer of this thread is told. The changes are those of the messages in sight. */
  private async reviewText(thread: InboxThread, focus: string): Promise<string> {
    const page = await this.messages({ threadId: thread.id })
    const from = reviewStart(page)
    const to = page.messages.filter((message) => message.kind === 'user').at(-1)?.id
    const changes = from && to
      ? await this.dependencies.client.request(thread.target, 'session.diff', { params: { sessionID: thread.id }, query: { from, ...(to !== from ? { to } : {}), context: '5' } })
        .then(parseReviewedChanges, () => null)
      : null
    return reviewPrompt(focus, page, changes)
  }

  /** What the chief of staff may write about without being asked. */
  muteChief(request: ChiefMuteRequest): InboxThread | null {
    const chief = this.chiefThread()
    if (!chief) return null
    return this.dependencies.recorder.updateChief(chief.id, {
      chiefWatch: { ...chief.chiefWatch, muted: CHIEF_TOPICS.filter((topic) => request.muted.includes(topic)) },
    })
  }

  /** Waits for OpenCode to connect the MDE MCP, which takes a moment after it was installed or a folder is first used. */
  private async awaitMdeMcp(target: OpenCodeTarget, directory: string): Promise<void> {
    for (let attempt = 1; ; attempt += 1) {
      const { servers } = await this.loadMcp({ target, directory }, `${serviceTargetKey(target)}\n${directory}`)
      const server = servers.find((item) => item.name === MDE_MCP_SERVER_NAME)
      if (server?.status === 'connected') return
      if (attempt >= CHIEF_MCP_ATTEMPTS) {
        throw new Error(server
          ? 'OpenCode has not connected the MDE MCP server, which the chief of staff needs. Look at it in Settings → MCP server, then try again.'
          : 'OpenCode does not have the MDE MCP server yet, which the chief of staff needs. Install it and try again in a moment.')
      }
      await this.pause(CHIEF_MCP_RETRY_MS)
    }
  }

  /**
   * Whether OpenCode shows this session calling this tool of the MDE MCP right now. A call names its session itself, so
   * a program with the bridge's token could name any; what it cannot do that way is make OpenCode show the call.
   */
  async isCallingMdeTool(threadId: string, tool: string): Promise<boolean> {
    const thread = this.thread(threadId)
    for (let attempt = 1; ; attempt += 1) {
      const page = parseMessagesPage(await this.dependencies.client.request(thread.target, 'session.message.list', {
        params: { sessionID: threadId }, query: { order: 'desc', limit: '5' },
      }), true, 5, this.dependencies.thumbnail)
      const calling = page.messages.some((message) => message.kind === 'assistant' && message.parts.some((part) =>
        part.kind === 'tool' && part.status === 'running' && (
          part.name === `${MDE_MCP_SERVER_NAME}_${tool}` ||
          // Code Mode: the script is the tool, and lists what it calls.
          part.calls?.some((call) => call.tool === `${MDE_MCP_SERVER_NAME}.${tool}` && call.status === 'running'))))
      // The call can reach MDE a moment before OpenCode has written it down.
      if (calling || attempt >= CALLING_ATTEMPTS) return calling
      await this.pause(CALLING_RETRY_MS)
    }
  }

  async gitInfo(request: InboxGitInfoRequest): Promise<InboxGitInfo> {
    this.assertEnabled()
    const folder = this.folder(request.folderId)
    if (!this.dependencies.worktrees) return { repository: false, branch: null, branches: [] }
    return this.dependencies.worktrees.info(folder)
  }

  async folderStatus(request: InboxGitInfoRequest): Promise<InboxFolderStatus> {
    this.assertEnabled()
    const folder = this.folder(request.folderId)
    return await this.dependencies.worktrees?.status(folder) ?? { repository: false, branch: null, changes: null }
  }

  /**
   * Removes the worktree a thread runs in, unless another thread uses it or Git refuses. Once it is
   * gone, so is its entry in the folder chooser, whose directory no longer exists.
   */
  async removeThreadWorktree(id: string): Promise<void> {
    this.assertEnabled()
    const thread = this.thread(id)
    if (!this.dependencies.worktrees) throw new Error('Git worktrees are unavailable.')
    await this.dependencies.worktrees.remove(thread, this.dependencies.store.list())
    const root = thread.worktree?.root
    for (const folder of this.dependencies.store.folders()) {
      if (folder.worktree?.root !== root || serviceTargetKey(folder.target) !== serviceTargetKey(thread.target)) continue
      this.dependencies.store.removeFolder(folder.id)
    }
  }

  /** What MDE recorded about its worktrees: the threads that run in one (not those kept after it was deleted) and the folder entries. */
  private worktreeRecords(): WorktreeRecord[] {
    const records: WorktreeRecord[] = []
    for (const folder of this.dependencies.store.folders()) {
      if (folder.worktree) records.push({ target: folder.target, ...folder.worktree, createdAt: folder.createdAt })
    }
    for (const thread of this.dependencies.store.list()) {
      if (thread.worktree && thread.worktreeRemovedAt === undefined) records.push({ target: thread.target, ...thread.worktree, createdAt: thread.createdAt })
    }
    return records
  }

  /** The projects' own folders, whose repositories Git is asked about for worktrees MDE made in them. */
  private worktreeRepositories(): { target: OpenCodeTarget; directory: string }[] {
    return this.dependencies.store.folders().filter((folder) => !folder.worktree).map(({ target, directory }) => ({ target, directory }))
  }

  /** Every worktree MDE made, with what is in it now, for the Projects dialog. */
  async worktreeList(): Promise<InboxWorktreeEntry[]> {
    this.assertEnabled()
    if (!this.dependencies.worktrees) return []
    return this.dependencies.worktrees.list(this.worktreeRepositories(), this.worktreeRecords(), { status: true })
  }

  /**
   * Deletes a worktree in the Projects dialog. It must be one MDE made, and nothing may be running in it.
   * Its threads are kept to be read, its folder entry goes, and, when asked, its branch too.
   */
  async removeWorktree(request: InboxWorktreeRemoveRequest): Promise<InboxWorktreeRemoveResult> {
    this.assertEnabled()
    const worktrees = this.dependencies.worktrees
    if (!worktrees) throw new Error('Git worktrees are unavailable.')
    const key = serviceTargetKey(request.target)
    const entry = (await worktrees.list(this.worktreeRepositories(), this.worktreeRecords()))
      .find((item) => item.root === request.root && serviceTargetKey(item.target) === key)
    if (!entry) throw new Error('MDE did not make this worktree, or it is already gone.')
    const threads = this.dependencies.store.list().filter((thread) =>
      thread.worktree?.root === entry.root && thread.worktreeRemovedAt === undefined && serviceTargetKey(thread.target) === key)
    if (threads.some((thread) => thread.status === 'working' || thread.status === 'attention')) {
      throw new Error('A thread is still running in this worktree. Stop it first.')
    }
    await worktrees.removeRoot(entry.target, entry.repository, entry.root, { force: request.force })
    for (const folder of this.dependencies.store.folders()) {
      if (folder.worktree?.root === entry.root && serviceTargetKey(folder.target) === key) this.dependencies.store.removeFolder(folder.id)
    }
    const now = this.dependencies.now()
    for (const thread of threads) {
      this.dependencies.recorder.markWorktreeRemoved(thread.id, now)
      // Nothing can be sent from it any more.
      await this.dependencies.drafts?.remove(`thread:${thread.id}`, undefined, undefined, 'automatic').catch(() => undefined)
    }
    const branchError = request.deleteBranch && entry.branch
      ? await worktrees.deleteBranch(entry.target, entry.repository, entry.branch)
      : null
    return { threads: threads.map((thread) => thread.id), ...(branchError ? { branchError } : {}) }
  }

  /** Lists a worktree that was just created in the folder chooser, so more threads can be started in it. */
  private addWorktreeFolder(source: InboxFolder, place: CreatedWorktree): void {
    const now = this.dependencies.now()
    this.dependencies.store.putFolder({
      id: `fld_${(this.dependencies.createId ?? randomUUID)()}`,
      name: `${source.name.slice(0, 200)} · ${place.worktree.branch}`,
      directory: place.directory,
      target: source.target,
      createdAt: now,
      lastUsedAt: now,
      worktree: place.worktree,
    })
  }

  /**
   * A page of a thread's conversation, or of one of its subagents' (`sessionId`): only a session whose chain of parents
   * leads to the thread can be read this way, so the renderer cannot open any other session through a thread. A
   * subagent's conversation is read without the thread's extras (held messages, totals, revert).
   */
  async messages(request: ChatMessagesRequest): Promise<ChatMessagesPage> {
    const thread = this.thread(request.threadId)
    this.streams.ensure(thread.target)
    const sessionId = await this.answeringSession(thread, request.sessionId)
    const own = sessionId === thread.id
    const query: Record<string, string> = { limit: String(CHAT_PAGE_SIZE) }
    if (request.cursor) query.cursor = request.cursor
    else query.order = 'desc'
    let pageSize = CHAT_PAGE_SIZE
    const loadPage = async (): Promise<unknown> => {
      try { return await this.dependencies.client.request(thread.target, 'session.message.list', { params: { sessionID: sessionId }, query: { ...query, limit: String(pageSize) } }) }
      catch (error) {
        if (!(error instanceof Error) || error.message !== 'The OpenCode service sent more data than MDE accepts.' || pageSize === 1) throw error
        pageSize = Math.max(1, Math.floor(pageSize / 2))
        return loadPage()
      }
    }
    const startedAt = performance.now()
    // Read before the conversation: a message delivered in between is then in both, which the reader
    // sorts out by ID, and not in neither. The newest page only; and a service that cannot say leaves it unknown.
    const inbox = request.cursor || !own
      ? undefined
      : await this.dependencies.client.request(thread.target, 'session.inbox.list', { params: { sessionID: thread.id } })
        .then((answer) => ({ pending: parsePendingMessages(answer, this.dependencies.thumbnail), compactionHeld: holdsCompaction(answer), sideChatHeld: holdsSideChat(answer) }))
        .catch(() => undefined)
    const heldAt = performance.now()
    const [page, active, session] = await Promise.all([
      loadPage(),
      this.dependencies.client.request(thread.target, 'session.active'),
      // The thread's totals are only wanted with the newest page, and the conversation shows without them.
      request.cursor || !own
        ? null
        : this.dependencies.client.request(thread.target, 'session.get', { params: { sessionID: thread.id } }).catch(() => null),
    ])
    const result = parseMessagesPage(page, parseActiveSessions(active).has(sessionId), pageSize, this.dependencies.thumbnail)
    const readAt = performance.now()
    await this.loadSubagentModels(thread, result, sessionId)
    const timing = request.cursor || !own
      ? undefined
      : { held: heldAt - startedAt, conversation: readAt - heldAt, subagents: performance.now() - readAt }
    const usage = session ? parseSessionUsage(session) : null
    // Only an answer from the service says whether a revert is staged; without one it stays unknown.
    const revert = session ? parseSessionRevert(session) : undefined
    return { ...result, ...(usage ? { usage } : {}), ...(revert !== undefined ? { revert } : {}), ...(inbox ?? {}), ...(timing ? { timing } : {}) }
  }

  /** Looks for text in the messages of all threads; see `InboxSearch`. */
  search(request: ChatSearchRequest): Promise<ChatSearchResponse> {
    return this.searcher.search(request)
  }

  /**
   * Gives a running subagent call its child session, which OpenCode saves with the call only once it has finished:
   * from the progress event when MDE saw it, otherwise the thread's child session titled with the call's description
   * (only when exactly one unclaimed child is). The listing also carries each child's model.
   */
  private async findRunningSubagents(thread: InboxThread, page: ChatMessagesPage, parentId: string): Promise<Map<string, OpenCodeModelRef>> {
    const models = new Map<string, OpenCodeModelRef>()
    const unknown: Extract<ChatPart, { kind: 'tool' }>[] = []
    const claimed = new Set<string>()
    for (const message of page.messages) {
      if (message.kind !== 'assistant') continue
      for (const part of message.parts) {
        if (part.kind !== 'tool' || (part.name !== 'subagent' && part.name !== 'task')) continue
        const key = `${parentId}\n${part.id}`
        if (part.subagent) {
          this.subagentCalls.delete(key)
          claimed.add(part.subagent.sessionId)
          continue
        }
        if (part.status !== 'running' && part.status !== 'pending') continue
        const known = this.subagentCalls.get(key)
        if (known) {
          part.subagent = { sessionId: known }
          claimed.add(known)
        } else unknown.push(part)
      }
    }
    if (unknown.length === 0) return models
    try {
      const children = parseChildSessions(await this.dependencies.client.request(thread.target, 'session.children', {
        query: { parentID: parentId, order: 'desc', limit: '50' },
        timeoutMs: 2_000,
      }), parentId)
      for (const part of unknown) {
        const description = subagentDescription(part.input)
        const matches = children.filter((child) => child.title.trim() === description && !claimed.has(child.id))
        if (!description || matches.length !== 1) continue
        const [child] = matches as [typeof matches[number]]
        part.subagent = { sessionId: child.id }
        claimed.add(child.id)
        if (child.model) models.set(child.id, child.model)
      }
    } catch { /* The child sessions are an extra; the conversation still loads. */ }
    return models
  }

  /** Read only the child sessions named by these calls; a missing child must never hide the chat. */
  /** `parentId` is the session the page is from: the thread's, or a subagent's whose own subagents these are. */
  private async loadSubagentModels(thread: InboxThread, page: ChatMessagesPage, parentId: string): Promise<void> {
    const listed = await this.findRunningSubagents(thread, page, parentId)
    const children = new Map<string, NonNullable<Extract<ChatPart, { kind: 'tool' }>['subagent']>[]>()
    for (const message of page.messages) {
      if (message.kind !== 'assistant') continue
      for (const part of message.parts) {
        if (part.kind !== 'tool' || !part.subagent) continue
        const model = listed.get(part.subagent.sessionId)
        if (model) {
          part.subagent.model = model
          if (this.subscribed.has(thread.id)) {
            this.subagentParents.set(`${serviceTargetKey(thread.target)}\n${part.subagent.sessionId}`, thread.id)
          }
          continue
        }
        const calls = children.get(part.subagent.sessionId) ?? []
        calls.push(part.subagent)
        children.set(part.subagent.sessionId, calls)
      }
    }
    const pending = [...children.entries()]
    // Limit simultaneous requests even when a history page contains many subagents.
    await Promise.all(Array.from({ length: Math.min(4, pending.length) }, async () => {
      for (let child = pending.shift(); child; child = pending.shift()) {
        const [sessionId, calls] = child
        try {
          const answer = await this.dependencies.client.request(thread.target, 'session.get', {
            params: { sessionID: sessionId },
            timeoutMs: 2_000,
          })
          const model = parseSubagentModel(answer, sessionId, parentId)
          if (model) {
            for (const call of calls) call.model = model
            if (this.subscribed.has(thread.id)) {
              this.subagentParents.set(`${serviceTargetKey(thread.target)}\n${sessionId}`, thread.id)
            }
          }
        } catch { /* Model details are optional; the conversation still loads. */ }
      }
    }))
  }

  /**
   * Sends a message to a thread. Returns the message as OpenCode took it, which is how the reader learns,
   * when the agent was busy, that it is being held; null when OpenCode's answer cannot be read.
   */
  async send(request: ChatSendRequest): Promise<ChatPendingMessage | null> {
    this.assertEnabled()
    const thread = this.liveThread(request.threadId)
    const text = this.promptText(request.text, request.attachmentIds)
    const files = request.attachmentIds?.length ? await this.dependencies.drafts?.files(`thread:${thread.id}`, request.attachmentIds, request.draftRevision) : undefined
    await this.wake(thread)
    this.streams.ensure(thread.target)
    if (thread.chief) {
      await this.prepareChief(thread)
      // Asked by the person, its answer is told like any thread's.
      this.dependencies.recorder.updateChief(thread.id, { chiefQuiet: undefined })
    }
    await this.applyChoice(thread, request)
    const answer = await this.dependencies.client.request(thread.target, 'session.prompt', {
      params: { sessionID: thread.id },
      body: { ...await this.promptBody(thread, text, files), ...(request.delivery ? { delivery: request.delivery } : {}) },
    })
    if (!request.keepDraft) await this.dependencies.drafts?.remove(`thread:${thread.id}`, undefined, request.draftRevision, 'automatic')
    this.dependencies.recorder.markStatus(thread.id, 'working')
    return parsePromptAnswer(answer, this.dependencies.thumbnail)
  }

  /** Switches the thread to the agent and model the composer shows, when it shows others, and remembers them for the next thread. */
  private async applyChoice(thread: InboxThread, choice: { agent?: string; model?: OpenCodeModelRef }): Promise<void> {
    if (choice.agent === undefined && choice.model === undefined) return
    const session = parseSessionInfo(await this.dependencies.client.request(thread.target, 'session.get', {
      params: { sessionID: thread.id },
    }))
    if (choice.agent !== undefined && choice.agent !== session.agent) {
      if (!isChatAgentId(choice.agent)) throw new Error('Choose an agent.')
      await this.dependencies.client.request(thread.target, 'session.switchAgent', {
        params: { sessionID: thread.id }, body: { agent: choice.agent },
      })
    }
    if (choice.model !== undefined && !sameModel(session.model, choice.model)) {
      await this.dependencies.client.request(thread.target, 'session.switchModel', {
        params: { sessionID: thread.id }, body: { model: modelBody(choice.model) },
      })
    }
    this.dependencies.store.setComposer(rememberChoice(this.dependencies.store.composer(), thread.target.kind === 'sandbox', choice))
  }

  /**
   * Takes back a message OpenCode holds for the agent. A message it delivered in the meantime is part of
   * the conversation by then, and the service leaves it be and says nothing.
   */
  async discardPending(request: ChatDiscardPendingRequest): Promise<void> {
    this.assertEnabled()
    const thread = this.thread(request.threadId)
    await this.dependencies.client.request(thread.target, 'session.inbox.cancel', {
      params: { sessionID: thread.id, inboxID: request.messageId },
    })
  }

  /**
   * Changes how a held message is delivered: steering (the agent reads it at its next step) or queued
   * (it waits until the agent is done). The service refuses with a conflict when the message is no longer
   * held, because the agent took it up, or already has that delivery, and that is told plainly.
   */
  async setDelivery(request: ChatSetDeliveryRequest): Promise<void> {
    this.assertEnabled()
    const thread = this.thread(request.threadId)
    try {
      await this.dependencies.client.request(thread.target, 'session.inbox.update', {
        params: { sessionID: thread.id, inboxID: request.messageId },
        body: { delivery: request.delivery },
      })
    } catch (error) {
      if (error instanceof OpenCodeServiceError && error.status === 409) {
        // The reason only: the reader's notice says that the switch failed.
        throw new Error('the agent may already have taken it up.')
      }
      throw error
    }
  }

  /**
   * Answers a question of a side chat from the thread's conversation as it stands, without adding anything to it:
   * the service writes no message and does not wake or disturb the agent, so this also works while the
   * agent is busy. The answer is the thread's current model's, and it is Markdown. OpenCode keeps nothing of a side
   * chat, so what was said in it before goes along with the question, and so do the files it names with `@path`.
   * Null when it was stopped.
   */
  async askSideChat(request: ChatSideAskRequest): Promise<ChatSideTurn | null> {
    this.assertEnabled()
    const { chatId, messageId, sourceId } = request
    const thread = this.thread(request.threadId)
    const question = request.question.trim()
    if (!question) throw new Error('Ask a question.')
    if (this.sideAsks.has(chatId)) throw new Error('This side chat is still being answered.')
    const stop = new AbortController()
    this.sideAsks.set(chatId, stop)
    try {
      await this.wake(thread)
      const earlier = recentTurns(this.dependencies.sideChats?.list(thread.id, chatId) ?? [])
      // The new question first: of too many files, those named in it are the ones it needs.
      const files = await this.sideFiles(thread, [question, ...earlier.map((turn) => turn.question)].join('\n'))
      if (stop.signal.aborted) return null
      const answer = await this.dependencies.client.request(thread.target, 'session.generate', {
        params: { sessionID: thread.id },
        body: { prompt: sidePrompt(earlier, question), ...(files.length ? { files } : {}) },
        timeoutMs: SIDE_TIMEOUT_MS,
        signal: stop.signal,
      })
      const text = parseGeneratedText(answer)
      if (!text) throw new Error('OpenCode gave no answer. Try asking again.')
      if (stop.signal.aborted) return null
      const turn = { chatId, question, answer: text, ...(messageId ? { messageId } : {}), ...(sourceId ? { sourceId } : {}) }
      return this.dependencies.sideChats?.add(thread.id, turn) ?? { ...turn, id: `${chatId}:${this.dependencies.now()}`, askedAt: this.dependencies.now() }
    } catch (error) {
      if (stop.signal.aborted) return null
      // A route the service does not know answers 404 with no body; a missing session says so by name.
      if (error instanceof OpenCodeServiceError && error.status === 404 && error.tag === undefined) {
        throw new Error('This OpenCode service cannot answer side questions. Update OpenCode and try again.')
      }
      throw error
    } finally {
      if (this.sideAsks.get(chatId) === stop) this.sideAsks.delete(chatId)
    }
  }

  /** The files a side chat names. They are an extra: without them, or without the folder, the question goes on its own. */
  private async sideFiles(thread: InboxThread, text: string): Promise<{ uri: string; name: string }[]> {
    if (!text.includes('@') || thread.worktreeRemovedAt !== undefined) return []
    const named = await mentionAttachments((query) => this.findFiles(thread, query), thread.directory, text).catch(() => [])
    return named.map(({ uri, name }) => ({ uri, name }))
  }

  /** Stops the answer a side chat is waiting for, which ends the model's work on it too. */
  stopSideChat(request: ChatSideRequest): void {
    this.sideAsks.get(request.chatId)?.abort()
    // Free for its next question at once, however long the stopped one takes to end.
    this.sideAsks.delete(request.chatId)
  }

  /** The answered questions of a thread's side chats, oldest first. */
  sideTurns(request: ChatThreadRequest): ChatSideTurn[] {
    return this.dependencies.sideChats?.list(request.threadId) ?? []
  }

  /** Deletes a side chat. An answer it is waiting for is stopped. */
  deleteSideChat(request: ChatSideRequest): void {
    this.stopSideChat(request)
    this.dependencies.sideChats?.remove(request.threadId, request.chatId)
  }

  /**
   * Guesses the message the person would most likely send next, from the conversation as it stands. Like a side
   * question it adds nothing to the conversation and uses the thread's current model; unlike one it is not kept.
   */
  async suggest(request: ChatSuggestRequest): Promise<ChatSuggestion> {
    this.assertEnabled()
    const thread = this.thread(request.threadId)
    const answer = await this.dependencies.client.request(thread.target, 'session.generate', {
      params: { sessionID: thread.id },
      body: { prompt: SUGGEST_PREAMBLE },
      timeoutMs: SUGGEST_TIMEOUT_MS,
    })
    return { text: cleanSuggestion(parseGeneratedText(answer)) }
  }

  /**
   * Summarizes the conversation to free up context. OpenCode answers at once and does the work in the
   * background, so a failure of the work itself (nothing to compact yet, the model not answering) shows up as
   * a note in the conversation, not here. It is asked to wait for the agent when the agent is busy, so that
   * a turn is not cut in the middle; it then runs when the agent is done.
   */
  async compact(threadId: string): Promise<void> {
    this.assertEnabled()
    const thread = this.liveThread(threadId)
    await this.wake(thread)
    this.streams.ensure(thread.target)
    try {
      await this.dependencies.client.request(thread.target, 'session.compact', {
        params: { sessionID: thread.id },
        body: { delivery: 'queue' },
      })
    } catch (error) {
      // A route the service does not know answers 404 with no body; a missing session says so by name.
      if (error instanceof OpenCodeServiceError && error.status === 404 && error.tag === undefined) {
        throw new Error('This OpenCode service cannot compact conversations. Update OpenCode and try again.')
      }
      throw error
    }
  }

  /**
   * The thread's goal (`/goal`), or null when it has none. The goal is a plugin of OpenCode's, and a service
   * without it has no such route or does not know the plugin: that is "no goal" and not a failure.
   */
  async goal(threadId: string): Promise<ChatGoal | null> {
    this.assertEnabled()
    const thread = this.thread(threadId)
    try {
      return parseGoalAnswer(await this.dependencies.client.request(thread.target, 'goal.get', {
        query: { 'location[directory]': thread.directory },
        body: { input: { sessionID: thread.id } },
      }))
    } catch (error) {
      if (error instanceof OpenCodeServiceError && (error.status === 404 || (error.status === 400 && error.tag === 'RpcError'))) return null
      throw error
    }
  }

  /**
   * Sets the thread's goal, or pauses, resumes or clears it, by running OpenCode's `/goal` command. Setting
   * one starts the agent on it (or steers a busy agent to it), with the agent and model the composer shows,
   * as a message would. OpenCode refuses what makes no sense, such as pausing a goal that is not active, with
   * a reason in plain words, which is passed on. The new state arrives as a goal event.
   */
  async setGoal(request: ChatGoalRequest): Promise<void> {
    this.assertEnabled()
    const thread = this.liveThread(request.threadId)
    let text: string
    if (request.action === 'set') {
      const problem = goalObjectiveProblem(request.objective)
      if (problem) throw new Error(problem)
      text = request.objective.trim()
    } else {
      text = request.action
    }
    await this.wake(thread)
    this.streams.ensure(thread.target)
    if (request.action === 'set') await this.applyChoice(thread, request)
    await this.startGoal(thread.target, thread.id, text)
    if (request.action === 'set' || request.action === 'resume') this.dependencies.recorder.markStatus(thread.id, 'working')
  }

  /** Runs OpenCode's `goal` command in a session: an objective sets the goal, a keyword pauses, resumes or clears it. */
  private async startGoal(target: OpenCodeTarget, sessionId: string, text: string): Promise<void> {
    try {
      await this.dependencies.client.request(target, 'session.command', {
        params: { sessionID: sessionId },
        body: { name: 'goal', text },
      })
    } catch (error) {
      // A command the service does not know answers 404; a missing session says so by name.
      if (error instanceof OpenCodeServiceError && error.status === 404 && (error.tag === undefined || error.tag === 'CommandNotFoundError')) {
        throw new Error('This OpenCode service does not support goals. Update OpenCode and try again.')
      }
      throw error
    }
  }

  async interrupt(threadId: string): Promise<void> {
    const thread = this.thread(threadId)
    await this.dependencies.client.request(thread.target, 'session.interrupt', { params: { sessionID: thread.id } })
  }

  /**
   * Brings back what a staged revert hid: OpenCode shows the messages again and puts the files back
   * as they were when the revert was staged. With no revert staged it does nothing.
   */
  async redo(threadId: string): Promise<void> {
    this.assertEnabled()
    const thread = this.liveThread(threadId)
    await this.wake(thread)
    this.streams.ensure(thread.target)
    try {
      await this.dependencies.client.request(thread.target, 'session.revert.clear', { params: { sessionID: thread.id } })
    } catch (error) {
      if (error instanceof OpenCodeServiceError) {
        if (error.status === 409) throw new Error('OpenCode is still working on this thread. Stop it, then redo.')
        // A route the service does not know answers 404 with no body; a missing session says so by name.
        if (error.status === 404 && error.tag === undefined) {
          throw new Error('This OpenCode service does not support redo. Update OpenCode and try again.')
        }
      }
      throw error
    }
  }

  /**
   * Reverts a thread to just before one of the user's messages: the agent is stopped if it is
   * working, then OpenCode hides that message and everything after it and, unless asked not to,
   * puts back the files the agent changed from there on. Nothing is deleted until the next message
   * is sent, so a redo undoes it. Returns the revert OpenCode staged.
   */
  async revert(request: ChatRevertRequest): Promise<ChatRevert> {
    this.assertEnabled()
    const thread = this.liveThread(request.threadId)
    await this.wake(thread)
    this.streams.ensure(thread.target)
    // Interrupting a thread that is idle does nothing.
    await this.dependencies.client.request(thread.target, 'session.interrupt', { params: { sessionID: thread.id } })
    for (let attempt = 1; ; attempt += 1) {
      try {
        const answer = await this.dependencies.client.request(thread.target, 'session.revert.stage', {
          params: { sessionID: thread.id },
          body: { messageID: request.messageId, ...(request.files === false ? { files: false } : {}) },
        })
        // The revert is staged; an answer MDE cannot read still leaves the next read to say what it holds.
        return parseStagedRevert(answer) ?? { messageId: request.messageId, files: [] }
      } catch (error) {
        if (error instanceof OpenCodeServiceError) {
          if (error.status === 409 && attempt < REVERT_ATTEMPTS) {
            await this.pause(REVERT_RETRY_MS)
            continue
          }
          if (error.status === 409) throw new Error('OpenCode is still stopping this thread. Try again in a moment.')
          if (error.status === 404 && error.tag === 'MessageNotFoundError') throw new Error('That message is no longer in the conversation.')
          // A route the service does not know answers 404 with no body; a missing session says so by name.
          if (error.status === 404 && error.tag === undefined) {
            throw new Error('This OpenCode service does not support reverting. Update OpenCode and try again.')
          }
        }
        throw error
      }
    }
  }

  /**
   * Forks a thread into a new one that starts with a copy of the conversation. OpenCode copies the
   * messages under new IDs inside the service, and the new session works in the same directory.
   * Nothing is stopped or changed in the original. With a side chat, the new thread goes on from it: it is named after
   * it, and its agent reads what was said in it with the first message.
   */
  async fork(request: ChatForkRequest): Promise<ChatForkResult> {
    this.assertEnabled()
    const source = this.liveThread(request.threadId)
    if (source.chief) throw new Error('The chief of staff cannot be forked.')
    if (source.target.kind === 'sandbox') {
      const sandboxes = this.dependencies.sandboxes
      if (!sandboxes) throw new Error('Sandboxes are not available here.')
      return sandboxes.withThread(source.target.sandbox, () => this.forkSession(request, source))
    }
    return this.forkSession(request, source)
  }

  private async forkSession(request: ChatForkRequest, source: InboxThread): Promise<ChatForkResult> {
    this.streams.ensure(source.target)
    const sideTurns = request.sideChatId ? this.dependencies.sideChats?.list(source.id, request.sideChatId) : undefined
    if (request.sideChatId && !sideTurns?.length) throw new Error('This side chat is no longer there.')
    const { before, text } = request.messageId ? { before: request.messageId, text: undefined } : await this.forkBoundary(source)
    let answer: unknown
    try {
      answer = await this.dependencies.client.request(source.target, 'session.fork', {
        params: { sessionID: source.id },
        body: { before },
      })
    } catch (error) {
      if (error instanceof OpenCodeServiceError && error.status === 404) {
        if (error.tag === 'MessageNotFoundError') throw new Error('That message is no longer in the conversation.')
        // A route the service does not know answers 404 with no body; a missing session says so by name.
        if (error.tag === undefined) throw new Error('This OpenCode service does not support forking. Update OpenCode and try again.')
      }
      throw error
    }
    const created = parseCreatedSession(answer)
    const model = parseSessionInfo(answer).model
    if (sideTurns) await this.bringSideChat(source, created.id, sideTurns, text)
    // A fork works with the same permissions as its source. They are given to it outright rather than trusting the
    // copy to carry them; if that fails the fork still exists, and runs under the configuration alone, as it says.
    let permissionMode = source.permissionMode
    if (permissionMode) {
      try {
        await this.dependencies.client.request(source.target, 'session.update', {
          params: { sessionID: created.id },
          body: { permissions: threadPermissionRules(permissionMode) },
        })
      } catch {
        permissionMode = undefined
      }
    }
    const thread = this.dependencies.recorder.recordForkedThread({
      id: created.id,
      title: created.title,
      source,
      ...(model ? { model } : {}),
      ...(permissionMode ? { permissionMode } : {}),
    })
    if (sideTurns) return { thread: this.dependencies.recorder.setCustomTitle(thread.id, sideChatTitle(sideTurns[0]!.question)) ?? thread }
    return { thread, ...(text ? { text } : {}) }
  }

  /**
   * Gives a new fork what was said in a side chat, as context its agent reads with the first message; nothing runs until
   * then. A fork that cannot have it is not what was asked for, so it is deleted again and nothing is left behind.
   */
  private async bringSideChat(source: InboxThread, sessionID: string, turns: readonly ChatSideTurn[], unfinished?: string): Promise<void> {
    try {
      await this.dependencies.client.request(source.target, 'session.synthetic', {
        params: { sessionID },
        body: { text: sideChatNote(turns, unfinished), description: `Side chat: ${sideChatTitle(turns[0]!.question)}`, metadata: { source: SIDE_CHAT_SOURCE }, resume: false },
      })
    } catch (error) {
      await this.dependencies.client.request(source.target, 'session.remove', { params: { sessionID } }).catch(() => undefined)
      if (error instanceof OpenCodeServiceError && error.status === 404 && error.tag === undefined) {
        throw new Error('This OpenCode service cannot continue a side chat as a thread. Update OpenCode and try again.')
      }
      throw error
    }
  }

  /**
   * Gives a thread another permission mode. OpenCode keeps the rules with the session and reads them at every check,
   * so a working agent follows them from its next step; subagents already running keep the rules they started with.
   * The default mode clears the rules, which leaves the OpenCode configuration to decide alone.
   *
   * Leaving "Auto (reviewed)" ends its reviews at once, before OpenCode is told: requests still being reviewed go to
   * the person, also when the switch then fails or the thread returns to the mode.
   */
  async setPermissionMode(request: ChatPermissionModeRequest): Promise<InboxThread> {
    this.assertEnabled()
    if (!isThreadPermissionMode(request.mode)) throw new Error('Choose a permission mode.')
    const thread = this.liveThread(request.threadId)
    // A mode replaces the session's rules, which are what holds it to reading.
    if (thread.chief) throw new Error('The chief of staff’s permissions cannot be changed.')
    if (thread.target.kind === 'sandbox' && request.mode === 'reviewed') await this.assertSandboxReviewer()
    this.streams.ensure(thread.target)
    const leaving = request.mode !== 'reviewed'
    if (leaving) {
      this.leavingReviewed.set(thread.id, (this.leavingReviewed.get(thread.id) ?? 0) + 1)
      this.modeChangedAt.set(thread.id, ++this.modeChanges)
      this.gate.invalidate(thread.id)
    }
    try {
      await this.dependencies.client.request(thread.target, 'session.update', {
        params: { sessionID: thread.id },
        body: { permissions: threadPermissionRules(request.mode) },
      })
      this.modeChangedAt.set(thread.id, ++this.modeChanges)
      return this.dependencies.recorder.setPermissionMode(thread.id, request.mode) ?? thread
    } catch (error) {
      // An OpenCode that does not know session permissions refuses the field it has never heard of.
      if (error instanceof OpenCodeServiceError && error.status === 400) {
        throw new Error('This OpenCode service does not support permissions per thread. Update OpenCode and try again.')
      }
      throw error
    } finally {
      if (leaving) {
        const left = (this.leavingReviewed.get(thread.id) ?? 1) - 1
        if (left > 0) this.leavingReviewed.set(thread.id, left)
        else this.leavingReviewed.delete(thread.id)
      }
    }
  }

  /**
   * Where a fork of the whole conversation is cut. OpenCode copies every message, so two things it
   * would copy are left out here: what a staged revert hides, which the copy would bring back, and the
   * turn the agent is working on, which would arrive as a message with no reply. Null copies it all.
   */
  private async forkBoundary(thread: InboxThread): Promise<{ before: string | null; text?: string }> {
    const [session, active] = await Promise.all([
      this.dependencies.client.request(thread.target, 'session.get', { params: { sessionID: thread.id } }),
      this.dependencies.client.request(thread.target, 'session.active'),
    ])
    const revert = parseSessionRevert(session)
    if (revert) return { before: revert.messageId }
    if (!parseActiveSessions(active).has(thread.id)) return { before: null }
    const markers: TurnMarker[] = []
    let cursor: string | null = null
    for (let page = 0; page < TURN_SCAN_PAGES; page += 1) {
      const answer = parseTurnMarkers(await this.dependencies.client.request(thread.target, 'session.message.list', {
        params: { sessionID: thread.id },
        query: { limit: String(CHAT_PAGE_SIZE), ...(cursor ? { cursor } : { order: 'desc' }) },
      }))
      markers.push(...answer.markers)
      cursor = answer.count >= CHAT_PAGE_SIZE ? answer.next : null
      // The turn began after the newest `idle` found so far, or there is nothing older to read.
      if (!cursor || markers.some((marker) => marker.kind === 'idle')) break
    }
    const start = unfinishedTurnStart(markers)
    return start ? { before: start.id, ...(start.text?.trim() ? { text: start.text } : {}) } : { before: null }
  }

  async regenerateTitle(threadId: string): Promise<void> {
    this.assertEnabled()
    const thread = this.thread(threadId)
    const pending = this.titleRegenerations.get(threadId)
    if (pending) return pending
    const run = (async () => {
      this.streams.ensure(thread.target)
      // A rename received from here on is newer than any snapshot read below and must win. One that arrives while
      // the update is still waiting also means the new title is there, even if the update itself then times out.
      const read = { renamed: false }
      this.titleReads.set(threadId, read)
      try {
        try {
          await this.dependencies.client.request(thread.target, 'session.update', {
            params: { sessionID: threadId }, body: { title: '' }, timeoutMs: TITLE_TIMEOUT_MS,
          })
        } catch (error) {
          if (read.renamed) return
          if (error instanceof OpenCodeServiceError && (error.status === 405 || error.status === 501)) {
            throw new Error('This OpenCode service does not support native title regeneration. Update OpenCode and try again.')
          }
          throw error
        }
        // The update returns no content. Read it back in case the event stream missed the rename.
        const session = parseSessionInfo(await this.dependencies.client.request(thread.target, 'session.get', {
          params: { sessionID: threadId },
        }))
        if (!session.title) throw new Error('OpenCode returned an invalid session title.')
        if (!read.renamed) this.dependencies.recorder.updateTitle(threadId, session.title)
      } finally {
        this.titleReads.delete(threadId)
      }
    })()
    this.titleRegenerations.set(threadId, run)
    try {
      await run
    } finally {
      this.titleRegenerations.delete(threadId)
    }
  }

  /**
   * What the thread waits for: its own permission requests and questions, and those of its subagents. OpenCode files
   * a subagent's under the subagent's session, so they are found in the directory's lists and kept when that session
   * belongs to this thread.
   */
  async requests(threadId: string): Promise<ChatRequests> {
    const thread = this.thread(threadId)
    const [permissions, forms, subagents] = await Promise.all([
      this.dependencies.client.request(thread.target, 'session.permission.list', { params: { sessionID: thread.id } }),
      this.dependencies.client.request(thread.target, 'session.form.list', { params: { sessionID: thread.id } }),
      // A subagent's request that cannot be listed is no reason to hide the thread's own.
      this.subagentRequests(thread).catch((): ChatRequests => ({ permissions: [], forms: [] })),
    ])
    const decisions = this.reviews.list(threadId)
    const reviewedCalls: Record<string, ChatReviewedCall> = {}
    const answeredCalls: Record<string, ChatPermissionDecision> = {}
    // Oldest first, so a later decision on the same call is the one shown.
    for (const { callId, by, decision, reason, model, ms } of decisions) {
      if (by === 'you') answeredCalls[callId] = decision
      else reviewedCalls[callId] = { reason: reason ?? '', by, ...(ms !== undefined ? { ms } : {}), ...(model ? { model } : {}) }
    }
    return {
      permissions: [...parsePermissions(permissions), ...subagents.permissions].map((permission) => {
        const review = this.gate.review(permission.id)
        return review ? { ...permission, review } : permission
      }),
      forms: [...parseForms(forms), ...subagents.forms],
      ...(Object.keys(reviewedCalls).length > 0 ? { reviewedCalls } : {}),
      ...(Object.keys(answeredCalls).length > 0 ? { answeredCalls } : {}),
    }
  }

  /**
   * MDE sends a sandbox thread's review requests from outside the sandbox, so its sandbox decides first: only to one of
   * its model endpoints, within its upload limit, and logged with its connections. Other threads need no such check. The
   * thread is looked up for each request: one no longer in the Inbox cannot say whether it was a sandbox's, so nothing
   * is sent for it.
   */
  private reviewSendCheck(threadId: string): ReviewSendCheck {
    const threadTarget = (): OpenCodeTarget => {
      const thread = this.dependencies.store.get(threadId)
      if (!thread) throw new ReviewerUnavailableError('The thread is no longer in the Inbox.')
      return thread.target
    }
    return async (url, bytes) => {
      const target = threadTarget()
      if (target.kind !== 'sandbox') return
      const sandboxes = this.dependencies.sandboxes
      if (!sandboxes) throw new ReviewerUnavailableError('Sandboxes are not available here.')
      const problem = await sandboxes.reviewerProblem(url)
      if (problem) throw new ReviewerUnavailableError(problem)
      try {
        await sandboxes.sendReviewer(target.sandbox, url, bytes)
      } catch (error) {
        throw new ReviewerUnavailableError(error instanceof Error && error.message ? error.message : 'The sandbox did not allow the review request.')
      }
      // It may have gone while its sandbox decided.
      threadTarget()
    }
  }

  /** Refuses "Auto (reviewed)" for a sandbox thread while the reviewer is not on one of the sandbox's model endpoints. */
  private async assertSandboxReviewer(): Promise<void> {
    const sandboxes = this.dependencies.sandboxes
    if (!sandboxes) throw new Error('Sandboxes are not available here.')
    const endpoint = await this.dependencies.reviewer?.endpoint() ?? null
    const problem = await sandboxes.reviewerProblem(endpoint?.baseUrl ?? null)
    if (problem) throw new Error(problem)
  }

  /** Whether a thread's permission requests go to the tool reviewer first. */
  private reviewed(threadId: string): boolean {
    return this.dependencies.reviewer !== undefined && !this.leavingReviewed.has(threadId) &&
      this.dependencies.store.get(threadId)?.permissionMode === 'reviewed'
  }

  /**
   * An open permission request as the tool reviewer reads it, with OpenCode's details and the tool call it is for;
   * a subagent's is looked for in the directory's list, under its own session.
   */
  private async gateRequest(threadId: string, sessionId: string, requestId: string): Promise<GateRequest | null> {
    const thread = this.thread(threadId)
    const answer = sessionId === thread.id
      ? await this.dependencies.client.request(thread.target, 'session.permission.list', { params: { sessionID: thread.id } })
      : await this.dependencies.client.request(thread.target, 'permission.request.list', { query: { 'location[directory]': thread.directory } })
    if (sessionId !== thread.id && requestSessionIds(answer).get(requestId) !== sessionId) return null
    const permission = parsePermissions(answer).find((entry) => entry.id === requestId)
    if (!permission) return null
    const raw = (answer as { data?: unknown[] }).data?.find((item) => (item as { id?: unknown } | null)?.id === requestId) as Record<string, unknown> | undefined
    const source = raw?.source as Record<string, unknown> | undefined
    const callId = typeof source?.id === 'string' && source.id.length <= 200 ? source.id : undefined
    return { permission, ...(raw?.metadata !== undefined ? { metadata: raw.metadata } : {}), ...(callId ? { callId } : {}) }
  }

  /** The folder a thread works in and the person's latest messages, oldest first, for the tool reviewer. */
  private async reviewContext(threadId: string): Promise<{ directory: string; userMessages: string[] }> {
    const thread = this.thread(threadId)
    const answer = parseTurnMarkers(await this.dependencies.client.request(thread.target, 'session.message.list', {
      params: { sessionID: thread.id },
      query: { limit: String(REVIEW_MESSAGE_SCAN), order: 'desc' },
    }))
    const userMessages = answer.markers.filter((marker) => marker.kind === 'user' && marker.text?.trim()).map((marker) => marker.text!).reverse()
    return { directory: thread.directory, userMessages }
  }

  private async subagentRequests(thread: InboxThread): Promise<ChatRequests> {
    if (thread.worktreeRemovedAt !== undefined) return { permissions: [], forms: [] }
    const query = { 'location[directory]': thread.directory }
    const listed = (operation: 'permission.request.list' | 'form.list') =>
      this.dependencies.client.request(thread.target, operation, { query }).catch((error: unknown) => {
        // An OpenCode without the route has nothing more to show.
        if (error instanceof OpenCodeServiceError && error.status === 404 && !error.tag) return { data: [] }
        throw error
      })
    const [permissionList, formList] = await Promise.all([listed('permission.request.list'), listed('form.list')])
    const mine = async <T extends { id: string }>(items: T[], sessions: Map<string, string>): Promise<(T & { subagent: { sessionId: string; title?: string } })[]> => {
      const found = await Promise.all(items.map(async (item) => {
        const sessionId = sessions.get(item.id)
        if (!sessionId || sessionId === thread.id) return null
        const owner = await this.sessionOwner(thread.target, sessionId)
        if (owner?.threadId !== thread.id) return null
        return { ...item, subagent: { sessionId, ...(owner.title ? { title: owner.title } : {}) } }
      }))
      return found.filter((item) => item !== null)
    }
    const [permissions, forms] = await Promise.all([
      mine(parsePermissions(permissionList), requestSessionIds(permissionList)),
      mine(parseForms(formList), requestSessionIds(formList)),
    ])
    return { permissions, forms }
  }

  /**
   * The recorded thread a session of `target` belongs to (itself, or the thread a subagent's session runs under), or
   * null for a session whose chain of parents ends without reaching a thread. Throws when that cannot be told: the
   * chain is too long, a session cannot be read, or OpenCode cannot be asked.
   */
  async threadOfSession(target: OpenCodeTarget, sessionId: string): Promise<InboxThread | null> {
    const owner = await this.sessionPlace(target, sessionId)
    if (owner === 'outside') return null
    const thread = owner === 'unknown' ? undefined : this.dependencies.store.get(owner.threadId)
    if (!thread || serviceTargetKey(thread.target) !== serviceTargetKey(target)) throw new Error('MDE cannot tell which thread this session belongs to.')
    return thread
  }

  /**
   * The recorded thread a session belongs to: itself, or the thread at the top of its chain of parents (at most a
   * few subagents deep), with the session's own title. Null for a session that is no recorded thread's, or whose
   * thread cannot be told.
   */
  private async sessionOwner(target: OpenCodeTarget, sessionId: string): Promise<{ threadId: string; title: string | null } | null> {
    const owner = await this.sessionPlace(target, sessionId)
    return typeof owner === 'object' && this.dependencies.store.get(owner.threadId) ? owner : null
  }

  private sessionPlace(target: OpenCodeTarget, sessionId: string): Promise<SessionOwner> {
    if (this.dependencies.store.get(sessionId)) return Promise.resolve({ threadId: sessionId, title: null })
    const key = `${serviceTargetKey(target)}\n${sessionId}`
    const known = this.sessionOwners.get(key)
    if (known) return known
    const lookup = (async (): Promise<SessionOwner> => {
      let title: string | null = null
      let current = sessionId
      for (let depth = 0; depth < SUBAGENT_DEPTH; depth += 1) {
        const session = parseSessionParent(
          await this.dependencies.client.request(target, 'session.get', { params: { sessionID: current } }),
          current,
        )
        if (!session) return 'unknown'
        if (depth === 0) title = session.title
        if (!session.parentId) return 'outside'
        const thread = this.dependencies.store.get(session.parentId)
        if (thread) return serviceTargetKey(thread.target) === serviceTargetKey(target) ? { threadId: thread.id, title } : 'unknown'
        current = session.parentId
      }
      // The chain goes on past where it is followed, so it may still lead to a thread.
      return 'unknown'
    })()
    this.sessionOwners.set(key, lookup)
    // A failed read is not an answer: the next request asks again.
    lookup.catch(() => {
      if (this.sessionOwners.get(key) === lookup) this.sessionOwners.delete(key)
    })
    return lookup
  }

  /** The session an answer goes to: the thread's own, or a subagent's that belongs to the thread. */
  private async answeringSession(thread: InboxThread, sessionId: string | undefined): Promise<string> {
    if (!sessionId || sessionId === thread.id) return thread.id
    const owner = await this.sessionOwner(thread.target, sessionId)
    if (owner?.threadId !== thread.id) throw new Error('That request is not from this thread or its subagents.')
    return sessionId
  }

  /**
   * The person's answer to a permission request. In an "Auto (reviewed)" thread it is kept beside the reviewer's
   * decisions, so the call's row says the person answered it, also after a restart.
   */
  async replyPermission(request: ChatPermissionReplyRequest): Promise<void> {
    const thread = this.thread(request.threadId)
    const reviewed = thread.permissionMode === 'reviewed'
    const callId = await this.answerPermission(request, reviewed)
    if (!reviewed || !callId) return
    this.reviews.add(thread.id, { callId, by: 'you', decision: request.decision, at: this.dependencies.now() })
    if (this.subscribed.has(thread.id)) this.dependencies.send({ type: 'requests', threadId: thread.id })
  }

  /**
   * Answers a permission request, after checking that one being approved is still what was shown. Gives back the
   * tool call it was for, when known; a rejection reads the request only when `needCall` asks for it, and never
   * fails for it. `assertCurrent` is the tool reviewer's: it throws when its approval must no longer be sent.
   */
  private async answerPermission(request: ChatPermissionReplyRequest, needCall = false, assertCurrent?: () => void): Promise<string | undefined> {
    const thread = this.thread(request.threadId)
    const sessionId = await this.answeringSession(thread, request.sessionId)
    let callId: string | undefined
    if (request.decision !== 'reject') {
      const answer = await this.dependencies.client.request(thread.target, 'session.permission.list', { params: { sessionID: sessionId } })
      const permission = parsePermissions(answer).find((entry) => entry.id === request.requestId)
      if (!permission) throw new Error('This permission request is no longer open.')
      if (permission.incomplete) throw new Error(PERMISSION_UNREADABLE)
      if (request.decision === 'always' && permission.saveIncomplete) throw new Error('MDE cannot show what Always allow would save. Allow it once, or reject it.')
      // What the card showed is what is approved: a request that changed since must be looked at again.
      if (request.revision !== permission.revision) throw new Error('This permission request changed. Check it again before you answer.')
      callId = permission.callId
    } else if (needCall) {
      // A rejection is always possible: a request that cannot be read only leaves its call unmarked.
      callId = await this.dependencies.client.request(thread.target, 'session.permission.list', { params: { sessionID: sessionId } })
        .then((answer) => parsePermissions(answer).find((entry) => entry.id === request.requestId)?.callId)
        .catch(() => undefined)
    }
    assertCurrent?.()
    await this.dependencies.client.request(thread.target, 'session.permission.reply', {
      params: { sessionID: sessionId, requestID: request.requestId },
      body: { decision: request.decision },
      // Finding the service can take a while too, so the client checks again right before it sends.
      ...(assertCurrent ? { beforeSend: assertCurrent } : {}),
    })
    return callId
  }

  /**
   * The "Always allow" approvals OpenCode saved for the project the thread works in (OpenCode keeps them per project,
   * a Git repository and its worktrees being one). A thread whose worktree was deleted has no folder to name the
   * project by, and an OpenCode without the routes has none to list.
   */
  async savedPermissions(request: ChatSavedPermissionsRequest): Promise<ChatSavedPermissions> {
    this.assertEnabled()
    const place = this.permissionPlace(request)
    if (!place) return { supported: true, permissions: [] }
    try {
      const answer = await this.dependencies.client.request(place.target, 'permission.saved.list', {
        query: { 'location[directory]': place.directory },
      })
      return { supported: true, permissions: parseSavedPermissions(answer) }
    } catch (error) {
      if (error instanceof OpenCodeServiceError && error.status === 404 && !error.tag) return { supported: false, permissions: [] }
      throw error
    }
  }

  /** Where the approvals are asked for; null for a thread whose worktree was deleted, which has no folder any more. */
  private permissionPlace(request: ChatSavedPermissionsRequest): { target: OpenCodeTarget; directory: string } | null {
    if ('folderId' in request) return this.folder(request.folderId)
    const thread = this.thread(request.threadId)
    return thread.worktreeRemovedAt === undefined ? thread : null
  }

  /**
   * Forgets one saved approval, so OpenCode asks again. Only one listed for the thread's or folder's project can be
   * named: the renderer cannot reach another project's approvals through it.
   */
  async removeSavedPermission(request: ChatSavedPermissionRemoveRequest): Promise<void> {
    const place = this.permissionPlace(request)
    const { permissions } = await this.savedPermissions(request)
    // Already gone, removed elsewhere: what was asked for is true.
    if (!place || !permissions.some((entry) => entry.id === request.id)) return
    try {
      await this.dependencies.client.request(place.target, 'permission.saved.remove', { params: { savedID: request.id } })
    } catch (error) {
      if (error instanceof OpenCodeServiceError && error.status === 404 && error.tag === 'PermissionSavedNotFoundError') return
      throw error
    }
  }

  async replyForm(request: ChatFormReplyRequest): Promise<void> {
    const thread = this.thread(request.threadId)
    const sessionId = await this.answeringSession(thread, request.sessionId)
    await this.dependencies.client.request(thread.target, 'session.form.reply', {
      params: { sessionID: sessionId, formID: request.formId },
      body: { answer: request.answer },
    })
  }

  subscribe(threadId: string): void {
    const thread = this.thread(threadId)
    this.subscribed.set(threadId, (this.subscribed.get(threadId) ?? 0) + 1)
    this.streams.ensure(thread.target)
  }

  unsubscribe(threadId: string): void {
    const count = (this.subscribed.get(threadId) ?? 0) - 1
    if (count > 0) this.subscribed.set(threadId, count)
    else {
      this.subscribed.delete(threadId)
      for (const [child, parent] of this.subagentParents) {
        if (parent === threadId) this.subagentParents.delete(child)
      }
      for (const key of this.subagentCalls.keys()) {
        if (key.startsWith(`${threadId}\n`)) this.subagentCalls.delete(key)
      }
    }
  }

  /**
   * Passes on the changes of a subagent open in a subagent view, once it is known to belong to the thread: a session
   * that does not is refused, as reading it would be.
   */
  async watchSubagent(threadId: string, sessionId: string): Promise<void> {
    const thread = this.thread(threadId)
    if (sessionId === thread.id) throw new Error('A thread is not its own subagent.')
    await this.answeringSession(thread, sessionId)
    const key = `${serviceTargetKey(thread.target)}\n${sessionId}`
    const watched = this.watchedSubagents.get(key)
    if (watched) watched.count += 1
    else this.watchedSubagents.set(key, { threadId, count: 1 })
    this.streams.ensure(thread.target)
  }

  unwatchSubagent(threadId: string, sessionId: string): void {
    const thread = this.dependencies.store.get(threadId)
    if (!thread) {
      // The thread is gone: nothing of it is passed on any more.
      for (const [key, watched] of this.watchedSubagents) if (watched.threadId === threadId) this.watchedSubagents.delete(key)
      return
    }
    const key = `${serviceTargetKey(thread.target)}\n${sessionId}`
    const watched = this.watchedSubagents.get(key)
    if (!watched || watched.threadId !== threadId) return
    if (watched.count > 1) watched.count -= 1
    else this.watchedSubagents.delete(key)
  }

  /** The live view was opened or closed. */
  watchLive(active: boolean): void {
    this.live.setActive(active)
  }

  private onEvent(event: ServiceEvent, target: OpenCodeTarget): void {
    this.live.apply(event, target)
    const sessionId = serviceEventSessionId(event)
    const requestId = typeof event.data.id === 'string' && /^per_[A-Za-z0-9_-]{1,200}$/.test(event.data.id) ? event.data.id : null
    if (event.type === 'permission.replied' && requestId) this.gate.settle(requestId)
    // A request of an "Auto (reviewed)" thread waits for the reviewer before the thread is said to need input.
    if (event.type === 'permission.asked' && requestId && sessionId && this.reviewed(sessionId)) {
      this.gate.begin(sessionId, sessionId, requestId)
      return
    }
    this.hold.apply(event)
    // A subagent open in a subagent view: its conversation or its running changed, and is read again.
    const watched = sessionId && this.watchedSubagents.size > 0 ? this.watchedSubagents.get(`${serviceTargetKey(target)}\n${sessionId}`) : undefined
    if (watched && sessionId && (MESSAGE_EVENTS.has(event.type) || event.type.startsWith('session.execution.') ||
      event.type === 'session.model.selected' || event.type === 'session.agent.selected')) {
      this.dependencies.send({ type: 'subagent', threadId: watched.threadId, sessionId })
    }
    // A subagent's permission request or question is filed under its own session, which is no thread.
    if (sessionId && REQUEST_EVENTS.has(event.type) && !this.dependencies.store.get(sessionId)) {
      void this.forwardSubagentRequest(event, target, sessionId)
    }
    // Shell lifecycle events need not carry a session ID. Refresh open lists on this service,
    // including parents whose subagents own the shell. The list API supplies the actual scope.
    if (event.type.startsWith('shell.') || event.type.startsWith('session.shell.')) {
      for (const threadId of this.subscribed.keys()) {
        const thread = this.dependencies.store.get(threadId)
        if (thread && serviceTargetKey(thread.target) === serviceTargetKey(target)) {
          this.dependencies.send({ type: 'background', threadId })
        }
      }
    }
    // An MCP server changed. It belongs to no session, so it is passed on before the thread checks below.
    if (event.type === 'mcp.status.changed' || event.type === 'mcp.tools.changed') {
      this.dependencies.send({ type: 'mcp', target })
      return
    }
    if (event.type === 'model.updated' || event.type === 'provider.updated') {
      this.modelsChanged(target, event.directory)
      return
    }
    const threadId = serviceEventSessionId(event)
    if (threadId && (event.type === 'session.model.selected' || event.type === 'session.agent.selected')) {
      const parent = this.subagentParents.get(`${serviceTargetKey(target)}\n${threadId}`)
      if (parent && this.subscribed.has(parent)) this.dependencies.send({ type: 'messages', threadId: parent })
    }
    if (threadId && SEARCH_EVENTS.has(event.type) && this.dependencies.store.get(threadId)) {
      this.searcher.changed(threadId, event.type === 'session.revert.committed')
    }
    if (threadId && event.type === 'session.renamed') {
      const read = this.titleReads.get(threadId)
      if (read) read.renamed = true
    }
    if (!threadId || !this.subscribed.has(threadId)) return
    // The goal plugin tells every change of a goal by this event; one MDE cannot read is not passed on.
    if (event.type === 'rpc.opencode.goal.changed') {
      const change = parseGoalChange(event)
      if (change) this.dependencies.send({ type: 'goal', threadId: change.threadId, goal: change.goal })
      return
    }
    if ((event.type === 'session.text.delta' || event.type === 'session.reasoning.delta')) {
      const { assistantMessageID: messageId, ordinal, delta } = event.data
      if (typeof messageId === 'string' && /^msg_[A-Za-z0-9_-]{1,200}$/.test(messageId) &&
        typeof ordinal === 'number' && Number.isInteger(ordinal) && ordinal >= 0 && ordinal < 10_000 &&
        typeof delta === 'string' && delta.length <= 1024 * 1024) {
        this.dependencies.send({
          type: 'delta',
          threadId,
          messageId,
          part: event.type === 'session.text.delta' ? 'text' : 'reasoning',
          ordinal,
          delta,
        })
      }
      return
    }
    if (event.type === 'session.execution.started') {
      this.dependencies.send({ type: 'running', threadId, running: true })
    }
    if (event.type === 'session.execution.succeeded' || event.type === 'session.execution.failed' ||
      event.type === 'session.execution.interrupted') {
      this.dependencies.send({ type: 'running', threadId, running: false })
    }
    if (event.type === 'session.tool.progress') {
      const metadata = event.data.metadata
      const child = metadata !== null && typeof metadata === 'object' ? (metadata as Record<string, unknown>).sessionID : undefined
      if (typeof event.data.id === 'string' && event.data.id.length <= 200 && typeof child === 'string' && /^ses_[A-Za-z0-9_-]{1,200}$/.test(child)) {
        this.subagentCalls.set(`${threadId}\n${event.data.id}`, child)
      }
    }
    if (MESSAGE_EVENTS.has(event.type)) this.dependencies.send({ type: 'messages', threadId })
    if (REQUEST_EVENTS.has(event.type)) this.dependencies.send({ type: 'requests', threadId })
    // An "Always allow", from MDE or an OpenCode terminal on the same session, saved an approval for the project.
    if (event.type === 'permission.replied' && event.data.reply === 'always') {
      this.dependencies.send({ type: 'saved-permissions', threadId })
    }
  }

  /**
   * Passes a subagent's request event on to the thread it belongs to, as if the thread had asked: the thread needs
   * input (or goes back to work), an open one reads its requests again, and an "Always allow" changes its project's
   * saved approvals.
   */
  private async forwardSubagentRequest(event: ServiceEvent, target: OpenCodeTarget, sessionId: string): Promise<void> {
    const asked = this.modeChanges
    const owner = await this.sessionOwner(target, sessionId).catch(() => null)
    if (!owner) return
    // A request asked before the thread's mode changed is the person's, whatever the mode is by now.
    const modeKept = (this.modeChangedAt.get(owner.threadId) ?? 0) <= asked
    const requestId = typeof event.data.id === 'string' && /^per_[A-Za-z0-9_-]{1,200}$/.test(event.data.id) ? event.data.id : null
    if (event.type === 'permission.asked' && requestId && modeKept && this.reviewed(owner.threadId)) {
      this.gate.begin(owner.threadId, sessionId, requestId)
      return
    }
    this.dependencies.recorder.applyServiceEvent({ ...event, data: { ...event.data, sessionID: owner.threadId } })
    if (!this.subscribed.has(owner.threadId)) return
    this.dependencies.send({ type: 'requests', threadId: owner.threadId })
    if (event.type === 'permission.replied' && event.data.reply === 'always') {
      this.dependencies.send({ type: 'saved-permissions', threadId: owner.threadId })
    }
  }

  private async loadOptions(folder: { target: OpenCodeTarget; directory: string }): Promise<ChatOptions> {
    const query = { 'location[directory]': folder.directory }
    const { agents: agentList, waited } = await this.loadAgents(folder, query)
    // After the agents, which wait for the folder to finish loading. The default model is asked for only once the
    // models are complete: before that OpenCode names one of its own instead of the configured one.
    const models = await this.loadModels(folder, query, waited)
    const [providers, defaultModel] = await Promise.all([
      this.dependencies.client.request(folder.target, 'provider.list', { query }).catch(() => ({ data: [] })),
      this.dependencies.client.request(folder.target, 'model.default', { query }).catch(() => ({ data: null })),
    ])
    // Skills are optional: an OpenCode that cannot list them still gets working pickers.
    const skills = await this.loadSkills(folder).catch((): ChatSkill[] => [])
    return {
      agents: agentList,
      models: parseModels(models, parseProviderNames(providers)),
      defaultModel: parseDefaultModel(defaultModel),
      defaultAgent: agentList.find((agent) => agent.id === 'build')?.id ?? agentList[0]?.id ?? null,
      skills,
    }
  }

  /**
   * The files and folders of a folder (new thread) or an existing thread that fit what was typed after an `@`,
   * best first. OpenCode ranks them, and leaves out what Git ignores. Nothing typed lists the most recent.
   */
  async files(request: ChatFilesRequest): Promise<ChatFileEntry[]> {
    this.assertEnabled()
    const place = this.place(request)
    if (request.search) return this.findFiles(place, request.query, FILE_SEARCH_LIMIT)
    const listed = request.query.includes('/') ? await this.folderFiles(request, place, request.query).catch(() => null) : null
    return listed ?? this.findFiles(place, request.query)
  }

  /**
   * What was typed after an `@` read like a path in a shell: `src/li` is what `src/` holds that starts with (then
   * contains) `li`, folders first. With nothing after the `/` the folder itself leads the list, so it can be chosen as
   * it is. Git-ignored entries and `.git` are left out, as the search leaves them out. Null, for the search to answer
   * instead, when that is no folder of the project or nothing in it fits.
   */
  private async folderFiles(request: ChatOptionsRequest, place: { target: OpenCodeTarget; directory: string }, query: string): Promise<ChatFileEntry[] | null> {
    const cut = query.lastIndexOf('/')
    const folder = query.slice(0, cut + 1)
    const typed = query.slice(cut + 1).toLowerCase()
    if (!isMentionablePath(folder)) return null
    const children = parseFileEntries(await this.dependencies.client.request(place.target, 'fs.list', {
      query: { 'location[directory]': place.directory, path: folder },
    })).filter((entry) => entry.path.startsWith(folder) && entry.path !== folder && fileName(entry.path) !== '.git/').slice(0, FOLDER_LIST_LIMIT)
    const root = this.fileRoot(request.threadId ?? request.folderId ?? '')
    const ignored = root && this.dependencies.ignored && children.length
      ? await this.dependencies.ignored(root, children.map((entry) => entry.path)).catch(() => new Set<string>())
      : new Set<string>()
    const kept = children.filter((entry) => !ignored.has(entry.path))
    const rank = (entry: ChatFileEntry): number => {
      const name = fileName(entry.path).toLowerCase()
      return name.startsWith(typed) ? 0 : name.includes(typed) ? 1 : -1
    }
    const fitting = kept
      .filter((entry) => rank(entry) >= 0)
      .sort((a, b) => rank(a) - rank(b) || Number(b.directory) - Number(a.directory) || a.path.localeCompare(b.path))
      .slice(0, FILE_PICKER_LIMIT)
    if (typed) return fitting.length ? fitting : null
    return [{ path: folder, directory: true }, ...fitting.slice(0, FILE_PICKER_LIMIT - 1)]
  }

  /** Which of these paths the folder or thread has; the answer holds the ones it does, as they were written. */
  async checkFiles(request: ChatFilesCheckRequest): Promise<ChatFileEntry[]> {
    this.assertEnabled()
    const place = this.place(request)
    const found = await Promise.all([...new Set(request.paths)].map(async (path) => {
      const entry = await resolveFile((query) => this.findFiles(place, query), path).catch(() => null)
      return entry ? [{ path, directory: entry.directory }] : []
    }))
    return found.flat()
  }

  private async findFiles(place: { target: OpenCodeTarget; directory: string }, query: string, limit = FILE_PICKER_LIMIT): Promise<ChatFileEntry[]> {
    return parseFileEntries(await this.dependencies.client.request(place.target, 'fs.find', {
      query: { 'location[directory]': place.directory, query, limit: String(limit) },
    }))
  }

  private async loadSkills(place: { target: OpenCodeTarget; directory: string }): Promise<ChatSkill[]> {
    for (let attempt = 1; ; attempt += 1) {
      const skills = parseSkills(await this.dependencies.client.request(place.target, 'skill.list', {
        query: { 'location[directory]': place.directory },
      }))
      if (skills.length > 0 || attempt >= SKILL_ATTEMPTS) return skills
      await this.pause(AGENT_RETRY_MS)
    }
  }

  /**
   * The body of a prompt. A `$id` that names a skill becomes a real skill invocation, so OpenCode gives
   * the model the skill's text; the message text itself is sent unchanged. The skills are listed for the
   * directory the session runs in, because that is what OpenCode checks them against: a skill that
   * exists only in the main checkout is not one in a worktree. Text without a `$` costs no request, and a
   * listing that fails sends the message as plain text rather than losing it.
   */
  private async promptBody(
    place: { target: OpenCodeTarget; directory: string },
    text: string,
    files: unknown[] | undefined,
  ): Promise<Record<string, unknown>> {
    let mentions: ReturnType<typeof skillMentions> = []
    if (text.includes('$')) {
      try {
        mentions = skillMentions(text, (await this.loadSkills(place)).map((skill) => skill.id))
      } catch { /* The skills are an extra; the message goes without them. */ }
    }
    // A path after an `@` that the project has is attached as a file; one it does not have is just text.
    let attached = files
    if (text.includes('@')) {
      try {
        const named = await mentionAttachments((query) => this.findFiles(place, query), place.directory, text)
        if (named.length) attached = [...(files ?? []), ...named]
      } catch { /* The files are an extra; the message goes without them. */ }
    }
    return {
      text,
      ...(attached?.length ? { files: attached } : {}),
      ...(mentions.length ? { skills: mentions.map(({ id, start, end, text: written }) => ({ id, mention: { start, end, text: written } })) } : {}),
    }
  }

  private async loadAgents(
    folder: { target: OpenCodeTarget },
    query: Record<string, string>,
  ): Promise<{ agents: ChatAgent[]; waited: boolean }> {
    for (let attempt = 1; ; attempt += 1) {
      const agents = parseAgents(await this.dependencies.client.request(folder.target, 'agent.list', { query }))
      if (agents.length > 0) return { agents, waited: attempt > 1 }
      if (attempt >= AGENT_ATTEMPTS) throw new Error('OpenCode has not finished loading this folder yet. Try again in a moment.')
      await this.pause(AGENT_RETRY_MS)
    }
  }

  /**
   * OpenCode's model list for a folder. A folder it has not loaded yet lists no models, and right after that only
   * some providers' models (its agents are there by then), so the list is read until two in a row are the same size.
   * A first list is believed at once only for a place that was read complete before and whose agents were there
   * without waiting. A folder that really has no models costs a few tries.
   */
  private async loadModels(
    folder: { target: OpenCodeTarget; directory: string },
    query: Record<string, string>,
    waited: boolean,
  ): Promise<unknown> {
    const key = `${serviceTargetKey(folder.target)}\n${folder.directory}`
    const settled = !waited && this.modelsSettled.has(key)
    let previous: number | null = null
    for (let attempt = 1; ; attempt += 1) {
      const models = await this.dependencies.client.request(folder.target, 'model.list', { query })
      const size = modelCount(models)
      if (size > 0 && ((attempt === 1 && settled) || size === previous)) {
        this.modelsSettled.add(key)
        return models
      }
      if (attempt >= MODEL_ATTEMPTS) return models
      previous = size
      await this.pause(AGENT_RETRY_MS)
    }
  }

  /** Waits between attempts; tests replace the wait. */
  private pause(ms: number): Promise<void> {
    return (this.dependencies.sleep ?? ((wait: number) => new Promise<void>((resolve) => setTimeout(resolve, wait))))(ms)
  }

  /**
   * The directory behind a folder or thread ID, shaped like a session so the file tree and viewer
   * can list and read it. Only the directory fields are meaningful; null for anything else.
   */
  fileRoot(id: string): DirectoryContext | null {
    const source = id.startsWith('fld_')
      ? this.dependencies.store.folder(id)
      : id.startsWith('ses_') ? this.dependencies.store.get(id) : null
    if (!source) return null
    const target = source.target
    // A sandbox thread's files are inside its container, not on this computer.
    if (target.kind === 'sandbox') return null
    return {
      id,
      name: 'name' in source ? source.name : folderName(source.directory),
      kind: target.kind,
      ...(target.kind === 'wsl' ? { distro: target.distro } : {}),
      path: source.directory,
      createdAt: '',
    }
  }

  private folder(id: string): InboxFolder {
    const folder = this.dependencies.store.folder(id)
    if (!folder) throw new Error('This folder is no longer in the Inbox.')
    return folder
  }

  /** The service and directory a folder (new thread) or an existing thread works in; the request names one. */
  private place(request: ChatOptionsRequest): { target: OpenCodeTarget; directory: string } {
    return request.threadId ? this.thread(request.threadId) : this.folder(request.folderId ?? '')
  }

  private thread(id: string): InboxThread {
    const thread = this.dependencies.store.get(id)
    if (!thread) throw new Error('This thread is no longer in the Inbox.')
    return thread
  }

  /** A thread something is to run in: not one whose worktree was deleted, which is kept only to be read. */
  private liveThread(id: string): InboxThread {
    const thread = this.thread(id)
    if (thread.worktreeRemovedAt !== undefined) throw new Error('This thread’s worktree was deleted, so it can only be read.')
    return thread
  }

  async stopBackgroundTask(threadId: string, taskId: string): Promise<void> {
    this.assertEnabled()
    const thread = this.liveThread(threadId)
    // Cancellation is service-wide. Never trust a job ID from the last renderer snapshot alone.
    const state = await listBackgroundTasks(this.dependencies.client, thread)
    if (!state.supported || !state.tasks.some((task) => task.id === taskId && task.kind !== 'subagent')) {
      throw new Error('This task is no longer running in this thread.')
    }
    await this.dependencies.client.request(thread.target, 'job.cancel', {
      params: { jobID: taskId },
      query: { quiet: 'true' },
    })
  }

  async backgroundTasks(threadId: string) {
    this.assertEnabled()
    return listBackgroundTasks(this.dependencies.client, this.thread(threadId))
  }

  private promptText(text: string, attachments?: string[]): string {
    if (!text.trim() && !attachments?.length) throw new Error('Type a message first.')
    if (text.length > CHAT_TEXT_MAX_LENGTH) throw new Error('The message is too long.')
    return text
  }

  private assertEnabled(): void {
    if (!this.dependencies.enabled()) throw new Error('The Inbox is only available on macOS and on Windows with WSL.')
  }
}

/** How many entries an OpenCode model list holds, without parsing them; 0 for anything that is no list. */
function modelCount(value: unknown): number {
  const data = value && typeof value === 'object' ? (value as { data?: unknown }).data : undefined
  return Array.isArray(data) ? data.length : 0
}
