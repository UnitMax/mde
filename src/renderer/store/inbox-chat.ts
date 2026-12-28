import { refreshSandboxStatus } from '@/store/sandbox-status'
import { create } from 'zustand'
import type { ThreadPermissionMode } from '@shared/permission-modes'
import type {
  ChatEvent,
  ChatCreateRequest,
  ChatFormValue,
  ChatGoal,
  ChatGoalRequest,
  ChatMessage,
  ChatOptions,
  ChatDelivery,
  ChatPendingMessage,
  ChatRequests,
  ChatRevert,
  ChatUsage,
  InboxAddFolderRequest,
  InboxComposerState,
  InboxFolder,
  InboxThread,
  InboxUpdateFolderRequest,
  OpenCodeModelRef,
  OpenCodeTarget,
} from '@shared/types'
import { rememberChoice } from '@shared/inbox-composer'
import { appendLive, mergePending, pruneLive, type LivePart } from '@/lib/chat'
import { chatOpenAnswered, chatOpenFailed, chatOpenStarted } from '@/lib/chat-open-timing'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { mcpTargetKey } from '@/lib/mcp'
import { useInboxMcp } from '@/store/inbox-mcp'
import { useInboxSavedPermissions } from '@/store/inbox-saved-permissions'
import { getTerminalSettings, subscribeTerminalSettings } from '@/terminal/terminal-settings'
import { useWorkspace } from '@/store/workspace'
import {
  backgroundThreadToast,
  notify,
  notifyActionError,
  openThreadFromToast,
  threadDisplayTitle,
  titleErrorToastKey,
} from '@/lib/toasts'
import { useToasts } from '@/store/toasts'

export interface ChatThreadState {
  messages: ChatMessage[]
  /** Cursor for older messages, or null when the start is loaded. */
  older: string | null
  running: boolean
  loading: boolean
  loadingOlder: boolean
  error: string | null
  requests: ChatRequests
  live: LivePart[]
  /** The thread's totals from the last refetch; kept when a refetch brings none. */
  usage: ChatUsage | null
  /**
   * The revert OpenCode has staged, or null. `messages` still holds the hidden ones, so redoing
   * shows them at once; the view cuts them out. Kept when a refetch does not say.
   */
  revert: ChatRevert | null
  /** Something to tell the reader about the thread that is not an error of loading it; null for nothing. */
  notice: string | null
  /**
   * Messages OpenCode has accepted but holds for the agent, oldest first. They are not in `messages`
   * until delivered, and then they leave this list. Kept when a refetch cannot say.
   */
  pending: ChatPendingMessage[]
  /** Whether OpenCode holds a compaction until the agent is done. Kept when a refetch cannot say. */
  compactionHeld: boolean
  /** Whether OpenCode holds the side chat this thread was continued from, for its first message. As `compactionHeld`. */
  sideChatHeld?: boolean
  /** The thread's goal (`/goal`), or null for none. Kept up to date by the service's goal events. */
  goal: ChatGoal | null
  /**
   * Set while `messages` is only the end of what was loaded, kept to show at once when the thread is
   * opened again: the next read replaces it instead of adding to it. See `CHAT_KEPT_MESSAGES`.
   */
  cut?: boolean
}

export type OptionsState =
  | { status: 'loading' }
  | { status: 'ready'; value: ChatOptions }
  | { status: 'error'; error: string }

/** Threads kept in memory so switching back to one is instant. */
export const CHAT_THREAD_CACHE = 10
/**
 * How many of its newest messages a thread keeps once it is left. A thread that stays open gathers
 * every message of a long run, and drawing them all again is what makes coming back to it slow.
 */
export const CHAT_KEPT_MESSAGES = 50
/** Bursts of service events collapse into one refetch. */
export const CHAT_REFRESH_DELAY_MS = 150

const emptyThread = (): ChatThreadState => ({
  messages: [],
  older: null,
  running: false,
  loading: true,
  loadingOlder: false,
  error: null,
  requests: { permissions: [], forms: [] },
  live: [],
  usage: null,
  revert: null,
  notice: null,
  pending: [],
  compactionHeld: false,
  goal: null,
})

/** Keeps the newest page when a refetch arrives: earlier pages stay loaded. */
function mergeNewest(current: readonly ChatMessage[], newest: readonly ChatMessage[]): ChatMessage[] {
  const first = newest[0]
  if (!first) return [...current]
  const cut = current.findIndex((message) => message.id === first.id)
  if (cut < 0) return [...newest]
  return [...current.slice(0, cut), ...newest]
}

interface InboxChatStore {
  /** Threads whose title is being regenerated. A failure is told in a toast. */
  titleRegenerations: Record<string, { pending: boolean }>
  regenerateTitle: (threadId: string) => Promise<void>
  folders: InboxFolder[]
  composer: InboxComposerState
  foldersLoaded: boolean
  /** Options keyed by `folder:<id>` or `thread:<id>`. */
  options: Record<string, OptionsState>
  threads: Record<string, ChatThreadState>
  /** Most recently opened first; bounds the cache. */
  recent: string[]
  /**
   * Set when text has been put in a thread's draft from outside the composer, so the composer that
   * shows it reads the draft again and takes focus. `caret` is where the added text ends. It stays
   * until a composer has taken it, so it does not matter whether the box was there yet.
   */
  draftReloads: Record<string, { id: number; caret: number | null }>
  /** Deletes a thread's unsent message with its files; an open box empties. */
  clearDraft: (threadId: string) => Promise<void>

  /** Lets go of a draft reload a composer has taken, unless a newer one has been set since. */
  clearDraftReload: (threadId: string, id: number) => void
  init: () => () => void
  addFolder: (request: InboxAddFolderRequest) => Promise<InboxFolder>
  /** Renames a project or changes its icon. */
  updateFolder: (request: InboxUpdateFolderRequest) => Promise<InboxFolder>
  removeFolder: (id: string) => Promise<void>
  /** Reads the folders again, after main added or dropped one itself (a worktree was created or removed). */
  reloadFolders: () => Promise<void>
  setComposer: (patch: InboxComposerState) => void
  loadOptions: (key: { folderId: string } | { threadId: string }, force?: boolean) => Promise<void>
  createThread: (input: ChatCreateRequest, options?: { background?: boolean }) => Promise<InboxThread>
  openThread: (threadId: string) => () => void
  refresh: (threadId: string) => Promise<void>
  refreshRequests: (threadId: string) => Promise<void>
  loadOlder: (threadId: string) => Promise<void>
  send: (threadId: string, text: string, choice?: { agent?: string; model?: OpenCodeModelRef; attachmentIds?: string[]; draftRevision?: number; delivery?: ChatDelivery }) => Promise<void>
  interrupt: (threadId: string) => Promise<void>
  /**
   * Takes back a message OpenCode holds for the agent. It leaves the list at once; a rejection puts it
   * back and tells the reader why. One the agent took up in the meantime stays in the conversation.
   */
  discardPending: (threadId: string, messageId: string) => Promise<void>
  /**
   * Changes how a held message is delivered, steering or queued. It shows at once; a rejection puts the
   * old way back and tells the reader why. A message the agent took up in the meantime is shown in the
   * conversation by the next refetch.
   */
  setPendingDelivery: (threadId: string, messageId: string, delivery: ChatPendingMessage['delivery']) => Promise<void>
  /** Undoes a staged revert; the messages and files come back. A rejection leaves the thread as it was. */
  redo: (threadId: string) => Promise<void>
  /**
   * Reverts a thread to before one of its user messages and puts that message's text above whatever
   * is in the box. A rejection means nothing was reverted.
   */
  revert: (threadId: string, input: { messageId: string; text: string; files: boolean }) => Promise<void>
  /**
   * Forks a thread into a new one and opens it. Given a user message, the new thread starts from just
   * before it with its text in the box; otherwise it starts from the whole conversation, with the
   * text of an unfinished turn in the box when the fork was cut before one. The original is not
   * touched. With `focus`, the new thread's box takes the caret even when there is no text to put in it.
   * A rejection means no thread was made.
   */
  forkThread: (threadId: string, input?: { messageId: string; text: string }, options?: { focus?: boolean; sideChatId?: string }) => Promise<InboxThread>
  /**
   * Gives a thread another permission mode; a working agent follows it from its next step. A rejection means the
   * thread keeps the mode it had.
   */
  setPermissionMode: (threadId: string, mode: ThreadPermissionMode) => Promise<void>
  /**
   * Asks OpenCode to compact the conversation: it summarizes it to free up context, in the background, and
   * writes the result into the conversation. A request while the agent is busy waits for it to finish. A
   * rejection means the request was not taken; the work failing shows up as a note in the conversation.
   */
  compactThread: (threadId: string) => Promise<void>
  /** Reads the thread's goal from OpenCode. A failed read leaves what is shown; the service's goal events keep it current. */
  refreshGoal: (threadId: string) => Promise<void>
  /**
   * Sets the thread's goal, or pauses, resumes or clears it. The new state arrives as a goal event. A rejection
   * carries OpenCode's reason (there is no goal to pause, say) and means nothing changed.
   */
  setGoal: (threadId: string, request: DistributiveOmit<ChatGoalRequest, 'threadId'>) => Promise<void>
  /** `revision` is the request as the card showed it when clicked, not the store's copy, which may be newer. */
  replyPermission: (threadId: string, requestId: string, decision: 'once' | 'always' | 'reject', revision: string) => Promise<void>
  replyForm: (threadId: string, formId: string, answer: Record<string, ChatFormValue>) => Promise<void>
  applyEvent: (event: ChatEvent) => void
}

/** `Omit` that keeps the members of a union apart. */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

export function optionsKey(key: { folderId: string } | { threadId: string }): string {
  return 'folderId' in key ? `folder:${key.folderId}` : `thread:${key.threadId}`
}

/** Fire-and-forget IPC: failures are not worth surfacing and must not go unhandled. */
/** Whether a thread runs in a sandbox, whose agent and model are remembered apart from the host's. */
function sandboxed(threadId: string): boolean {
  return useWorkspace.getState().inboxThreads.find((thread) => thread.id === threadId)?.target.kind === 'sandbox'
}

function quietly(call: () => PromiseLike<unknown>): void {
  void Promise.resolve().then(call).catch(() => {})
}

const refreshTimers = new Map<string, ReturnType<typeof setTimeout>>()
const refreshing = new Map<string, Promise<void>>()

/**
 * Drops the refreshes that are waiting for their turn. They are kept per thread ID outside the store's state, so
 * a test that starts the store over for the next case calls this, or a refresh asked for by the last case
 * fires in the middle of the next one.
 */
export function cancelScheduledRefreshes(): void {
  for (const timer of refreshTimers.values()) clearTimeout(timer)
  refreshTimers.clear()
  for (const timer of optionsTimers.values()) clearTimeout(timer)
  optionsTimers.clear()
  staleOptions.clear()
}

/** One change arrives as an event for the providers and one for the models; they are read once. */
export const OPTIONS_REFRESH_DELAY_MS = 200
const optionsTimers = new Map<string, ReturnType<typeof setTimeout>>()
/** Options that changed while nothing on screen used them: shown as they are, and read again on the next `loadOptions`. */
const staleOptions = new Set<string>()
/** The newest read whose answer was taken, per options key: a slower, older read does not undo it. */
const optionsTaken = new Map<string, number>()
let optionsReads = 0
/**
 * When this app last changed the messages held for a thread's agent (sent one, took one back). A read
 * of the service that began before then cannot know of the change, so it does not get to undo it.
 */
const pendingChangedAt = new Map<string, number>()
/** Held messages whose way of delivery is being changed; a second change waits for the first to be answered. */
const switchingDelivery = new Set<string>()
/** When a thread's goal was last told by an event or changed from here: a read that began earlier cannot know of it. */
const goalChangedAt = new Map<string, number>()

export const useInboxChat = create<InboxChatStore>((set, get) => {
  const patchThread = (threadId: string, patch: Partial<ChatThreadState> | ((thread: ChatThreadState) => Partial<ChatThreadState>)): void => {
    set((state) => {
      const thread = state.threads[threadId]
      if (!thread) return {}
      const next = typeof patch === 'function' ? patch(thread) : patch
      return { threads: { ...state.threads, [threadId]: { ...thread, ...next } } }
    })
  }

  const scheduleRefresh = (threadId: string): void => {
    if (refreshTimers.has(threadId)) return
    refreshTimers.set(threadId, setTimeout(() => {
      refreshTimers.delete(threadId)
      void get().refresh(threadId)
    }, CHAT_REFRESH_DELAY_MS))
  }

  /** Reads the options and shows the answer, unless a read that began later has answered already. */
  const readOptions = async (key: { folderId: string } | { threadId: string }): Promise<void> => {
    const id = optionsKey(key)
    const read = ++optionsReads
    staleOptions.delete(id)
    let next: OptionsState
    try {
      next = { status: 'ready', value: await window.api.chat.options(key) }
    } catch (error) {
      next = { status: 'error', error: ipcErrorMessage(error, 'Something went wrong.') }
    }
    if (read < (optionsTaken.get(id) ?? 0)) return
    // A failed read does not count as taken: an older one that still succeeds is better than its error.
    if (next.status === 'ready') optionsTaken.set(id, read)
    const current = get().options[id]
    if (current?.status === 'ready') {
      // Working choices stay on screen when reading them again fails; they are asked for again on the next open.
      if (next.status === 'error') { staleOptions.add(id); return }
      // OpenCode announces its models every few minutes. The same answer must not redraw an open menu.
      if (next.status === 'ready' && JSON.stringify(next.value) === JSON.stringify(current.value)) return
    }
    set((state) => ({ options: { ...state.options, [id]: next } }))
  }

  /** Reads the options of what is open on this folder again; those of other threads wait until they are opened. */
  const refreshOptions = (target: OpenCodeTarget, directory: string | undefined): void => {
    const { inboxThreads, selectedInboxThreadId } = useWorkspace.getState()
    const targetKey = mcpTargetKey(target)
    const affected = (place: { target: OpenCodeTarget; directory: string } | undefined): boolean => place !== undefined &&
      mcpTargetKey(place.target) === targetKey && (directory === undefined || place.directory === directory)
    const refresh = (key: { folderId: string } | { threadId: string }, open: boolean): void => {
      const id = optionsKey(key)
      if (!get().options[id]) return
      staleOptions.add(id)
      if (!open || optionsTimers.has(id)) return
      optionsTimers.set(id, setTimeout(() => {
        optionsTimers.delete(id)
        if (get().options[id]) void readOptions(key)
      }, OPTIONS_REFRESH_DELAY_MS))
    }
    for (const folder of get().folders) if (affected(folder)) refresh({ folderId: folder.id }, selectedInboxThreadId === null)
    for (const thread of inboxThreads) if (affected(thread)) refresh({ threadId: thread.id }, thread.id === selectedInboxThreadId)
  }

  return {
    titleRegenerations: {},
    regenerateTitle: async (threadId) => {
      if (get().titleRegenerations[threadId]?.pending) return
      const patch = (pending: boolean): void => {
        set((state) => ({ titleRegenerations: { ...state.titleRegenerations, [threadId]: { pending } } }))
      }
      patch(true)
      useToasts.getState().dismissKey(titleErrorToastKey(threadId))
      try {
        await window.api.chat.regenerateTitle({ threadId })
        patch(false)
      } catch (error) {
        patch(false)
        const thread = useWorkspace.getState().inboxThreads.find((item) => item.id === threadId)
        notifyActionError({
          key: titleErrorToastKey(threadId),
          label: 'Title not regenerated',
          title: thread ? threadDisplayTitle(thread) : 'Untitled thread',
          detail: ipcErrorMessage(error, 'Could not regenerate the title.'),
          onOpen: () => openThreadFromToast(threadId),
        })
      }
    },
    folders: [],
    composer: {},
    foldersLoaded: false,
    options: {},
    threads: {},
    recent: [],
    draftReloads: {},

    init: () => {
      const configure = (): void => {
        const executable = getTerminalSettings().openCodeExecutable.trim()
        if (executable) quietly(() => window.api.chat.configure({ executable }))
      }
      configure()
      const unsubscribeSettings = subscribeTerminalSettings(configure)
      const unsubscribeSelection = useWorkspace.subscribe((state, previous) => {
        const id = state.selectedInboxThreadId
        if (id !== previous.selectedInboxThreadId) chatOpenStarted(id, id ? get().threads[id]?.messages.length ?? 0 : 0)
      })
      const unsubscribeEvents = window.api.chat.onEvent((event) => get().applyEvent(event))
      // An agent added a project (or a worktree) through the MDE MCP. Only the list is read again: the
      // new-thread page's own choice is the person's, and stays.
      const unsubscribeFolders = window.api.inbox.onFoldersChanged?.(() => {
        void Promise.resolve()
          .then(() => window.api.inbox.folders())
          .then((state) => { if (state) set({ folders: state.folders }) })
          .catch(() => undefined)
      })
      void Promise.resolve()
        .then(() => window.api.inbox.folders())
        .then((state) => set({ folders: state?.folders ?? [], composer: state?.composer ?? {}, foldersLoaded: true }))
        .catch(() => set({ foldersLoaded: true }))
      return () => {
        unsubscribeSettings()
        unsubscribeSelection()
        unsubscribeEvents()
        unsubscribeFolders?.()
      }
    },

    addFolder: async (request) => {
      const folder = await window.api.inbox.addFolder(request)
      set((state) => ({
        folders: [folder, ...state.folders.filter((item) => item.id !== folder.id)],
        composer: { ...state.composer, folderId: folder.id },
      }))
      return folder
    },

    updateFolder: async (request) => {
      const folder = await window.api.inbox.updateFolder(request)
      // In place: renaming a project must not move it, and the chooser's order follows when it was last used.
      set((state) => ({ folders: state.folders.map((item) => (item.id === folder.id ? folder : item)) }))
      return folder
    },

    removeFolder: async (id) => {
      await window.api.inbox.removeFolder({ id })
      set((state) => {
        const { folderId: _removed, ...rest } = state.composer
        return {
          folders: state.folders.filter((folder) => folder.id !== id),
          composer: state.composer.folderId === id ? rest : state.composer,
        }
      })
    },

    reloadFolders: async () => {
      try {
        const state = await window.api.inbox.folders()
        if (state) set({ folders: state.folders, composer: state.composer })
      } catch {
        // The list on screen stays; the next start reads it again.
      }
    },

    setComposer: (patch) => {
      const composer = { ...get().composer, ...patch }
      set({ composer })
      quietly(() => window.api.inbox.setComposer(composer))
    },

    loadOptions: async (key, force = false) => {
      const id = optionsKey(key)
      const current = get().options[id]
      if (!force && current && current.status !== 'error' && !staleOptions.has(id)) return
      // Choices that are only out of date stay usable while they are read again.
      if (force || current?.status !== 'ready') set((state) => ({ options: { ...state.options, [id]: { status: 'loading' } } }))
      await readOptions(key)
    },

    createThread: async (input, options) => {
      const thread = await window.api.chat.create(input)
      set((state) => ({
        composer: { ...rememberChoice(state.composer, Boolean(input.sandbox), input), folderId: input.folderId },
        folders: state.folders.map((folder) => (folder.id === input.folderId ? { ...folder, lastUsedAt: Date.now() } : folder)),
      }))
      const workspace = useWorkspace.getState()
      workspace.upsertInboxThread(thread)
      if (input.draftId) void workspace.linkTodoThread(input.draftId, thread.id)
      // A failed first prompt keeps its draft in the thread; open it so the error and retry are visible.
      if (!options?.background || thread.sendError) workspace.selectInboxThread(thread.id)
      // Out of sight, so a toast says where it went and takes the person there.
      else notify(backgroundThreadToast(thread, { project: get().folders.find((folder) => folder.id === input.folderId)?.name }))
      // A new worktree was added to the folder list by main, so that more threads can be started in it.
      if (input.worktree) void get().reloadFolders()
      return thread
    },

    openThread: (threadId) => {
      set((state) => {
        const recent = [threadId, ...state.recent.filter((id) => id !== threadId)]
        const keep = new Set(recent.slice(0, CHAT_THREAD_CACHE))
        const threads: Record<string, ChatThreadState> = {}
        for (const [id, thread] of Object.entries(state.threads)) if (keep.has(id)) threads[id] = thread
        threads[threadId] = state.threads[threadId] ?? emptyThread()
        return { recent: recent.slice(0, CHAT_THREAD_CACHE), threads }
      })
      quietly(() => window.api.chat.subscribe({ threadId }))
      void get().refresh(threadId)
      void get().refreshRequests(threadId)
      void get().refreshGoal(threadId)
      return () => {
        quietly(() => window.api.chat.unsubscribe({ threadId }))
        // Left with a long conversation loaded: only its end is kept. The cursor for what is older does not
        // fit the cut, so it goes too, and the next read brings the newest page with its own.
        patchThread(threadId, (thread) => (thread.messages.length > CHAT_KEPT_MESSAGES
          ? { messages: thread.messages.slice(-CHAT_KEPT_MESSAGES), older: null, cut: true }
          : {}))
      }
    },

    refresh: (threadId) => {
      const pending = refreshing.get(threadId)
      if (pending) {
        // One refetch at a time; a change during it schedules one more.
        scheduleRefresh(threadId)
        return pending
      }
      const run = (async () => {
        const startedAt = Date.now()
        try {
          const page = await window.api.chat.messages({ threadId })
          // What was held when this read began is old news if this app changed it since.
          const read = (pendingChangedAt.get(threadId) ?? 0) >= startedAt ? undefined : page.pending
          chatOpenAnswered(threadId, page.messages.length, page.timing)
          patchThread(threadId, (thread) => {
            const messages = thread.cut ? [...page.messages] : mergeNewest(thread.messages, page.messages)
            const keptOlder = !thread.cut && thread.messages.length > 0 && messages.length > page.messages.length
            return {
              messages,
              older: keptOlder ? thread.older : page.older,
              running: page.running,
              loading: false,
              error: null,
              cut: false,
              live: page.running ? pruneLive(messages, thread.live) : [],
              usage: page.usage ?? thread.usage,
              revert: page.revert === undefined ? thread.revert : page.revert,
              pending: mergePending(thread.pending, read, messages),
              compactionHeld: page.compactionHeld ?? thread.compactionHeld,
              sideChatHeld: page.sideChatHeld ?? thread.sideChatHeld,
            }
          })
        } catch (error) {
          chatOpenFailed(threadId)
          patchThread(threadId, { loading: false, error: ipcErrorMessage(error, 'Something went wrong.') })
        } finally {
          refreshing.delete(threadId)
        }
      })()
      refreshing.set(threadId, run)
      return run
    },

    refreshRequests: async (threadId) => {
      try {
        const requests = await window.api.chat.requests({ threadId })
        patchThread(threadId, { requests })
      } catch {
        // Requests are refetched on the next change; the conversation still shows.
      }
    },

    loadOlder: async (threadId) => {
      const thread = get().threads[threadId]
      if (!thread?.older || thread.loadingOlder) return
      const cursor = thread.older
      patchThread(threadId, { loadingOlder: true })
      try {
        const page = await window.api.chat.messages({ threadId, cursor })
        patchThread(threadId, (current) => {
          const known = new Set(current.messages.map((message) => message.id))
          return {
            messages: [...page.messages.filter((message) => !known.has(message.id)), ...current.messages],
            older: page.older,
            loadingOlder: false,
          }
        })
      } catch (error) {
        patchThread(threadId, { loadingOlder: false, error: ipcErrorMessage(error, 'Something went wrong.') })
      }
    },

    send: async (threadId, text, choice = {}) => {
      // Only a message sent to a busy agent is held; to an idle one it goes straight into the conversation.
      const busy = get().threads[threadId]?.running === true
      const held = await window.api.chat.send({ threadId, text, ...choice })
      const workspace = useWorkspace.getState()
      const record = workspace.inboxThreads.find((thread) => thread.id === threadId)
      if (record?.sendError) workspace.upsertInboxThread({ ...record, sendError: undefined })
      if (choice.agent || choice.model) {
        set((state) => ({ composer: rememberChoice(state.composer, sandboxed(threadId), choice) }))
      }
      // Shown at once, so it does not vanish from the box and reappear when the next refetch finds it.
      if (busy && held) pendingChangedAt.set(threadId, Date.now())
      patchThread(threadId, (thread) => ({
        running: true,
        notice: null,
        ...(busy && held && !thread.pending.some((entry) => entry.id === held.id) && !thread.messages.some((message) => message.id === held.id)
          ? { pending: [...thread.pending, held] }
          : {}),
      }))
      scheduleRefresh(threadId)
    },

    discardPending: async (threadId, messageId) => {
      const at = get().threads[threadId]?.pending.findIndex((entry) => entry.id === messageId) ?? -1
      const entry = at >= 0 ? get().threads[threadId]!.pending[at]! : undefined
      if (!entry) return
      pendingChangedAt.set(threadId, Date.now())
      patchThread(threadId, (thread) => ({ pending: thread.pending.filter((item) => item.id !== messageId) }))
      try {
        await window.api.chat.discardPending({ threadId, messageId })
      } catch (error) {
        pendingChangedAt.set(threadId, Date.now())
        patchThread(threadId, (thread) => ({
          pending: thread.pending.some((item) => item.id === messageId)
            ? thread.pending
            : [...thread.pending.slice(0, at), entry, ...thread.pending.slice(at)],
          notice: `The message could not be taken back: ${ipcErrorMessage(error, 'OpenCode did not answer.')}`,
        }))
      } finally {
        scheduleRefresh(threadId)
      }
    },

    setPendingDelivery: async (threadId, messageId, delivery) => {
      const entry = get().threads[threadId]?.pending.find((item) => item.id === messageId)
      if (!entry || entry.delivery === delivery || switchingDelivery.has(messageId)) return
      const before = entry.delivery
      const withDelivery = (value: ChatPendingMessage['delivery']) => (thread: ChatThreadState): Partial<ChatThreadState> => ({
        pending: thread.pending.map((item) => (item.id === messageId ? { ...item, delivery: value } : item)),
      })
      switchingDelivery.add(messageId)
      pendingChangedAt.set(threadId, Date.now())
      patchThread(threadId, withDelivery(delivery))
      try {
        await window.api.chat.setDelivery({ threadId, messageId, delivery })
      } catch (error) {
        pendingChangedAt.set(threadId, Date.now())
        patchThread(threadId, (thread) => ({
          ...withDelivery(before)(thread),
          notice: `The message could not be switched to ${delivery === 'queue' ? 'queued' : 'steering'}: ${ipcErrorMessage(error, 'OpenCode did not answer.')}`,
        }))
      } finally {
        switchingDelivery.delete(messageId)
        scheduleRefresh(threadId)
      }
    },

    interrupt: async (threadId) => {
      await window.api.chat.interrupt({ threadId })
    },

    redo: async (threadId) => {
      await window.api.chat.redo({ threadId })
      // The hidden messages were never dropped, so they are back at once; the service's events and
      // this refetch then confirm what it holds.
      patchThread(threadId, { revert: null, notice: null })
      scheduleRefresh(threadId)
    },

    revert: async (threadId, input) => {
      const revert = await window.api.chat.revert({ threadId, messageId: input.messageId, ...(input.files ? {} : { files: false }) })
      // The agent was stopped for this, and the messages stay loaded, only hidden.
      patchThread(threadId, { revert, running: false, notice: null })
      scheduleRefresh(threadId)
      if (!input.text.trim()) return
      // The text goes above whatever is in the box already. The revert has happened either way, so a
      // draft that cannot take the text is told to the reader, not thrown at the dialog that is closing.
      try {
        await window.api.chat.draft({ key: `thread:${threadId}`, action: 'prepend', text: input.text })
        set((state) => ({
          draftReloads: { ...state.draftReloads, [threadId]: { id: (state.draftReloads[threadId]?.id ?? 0) + 1, caret: input.text.length } },
        }))
      } catch (error) {
        patchThread(threadId, {
          notice: `The conversation was reverted, but the message could not be put back in the box: ${ipcErrorMessage(error, 'the draft could not be saved.')}`,
        })
      }
    },

    clearDraft: async (threadId) => {
      await window.api.chat.draft({ key: `thread:${threadId}`, action: 'clear' })
      // No caret: whoever deletes it from elsewhere is not about to type here.
      set((state) => ({ draftReloads: { ...state.draftReloads, [threadId]: { id: (state.draftReloads[threadId]?.id ?? 0) + 1, caret: null } } }))
    },

    clearDraftReload: (threadId, id) => {
      set((state) => {
        if (state.draftReloads[threadId]?.id !== id) return {}
        const { [threadId]: _taken, ...rest } = state.draftReloads
        return { draftReloads: rest }
      })
    },

    forkThread: async (threadId, input, options) => {
      const result = await window.api.chat.fork({ threadId, ...(input ? { messageId: input.messageId } : {}), ...(options?.sideChatId ? { sideChatId: options.sideChatId } : {}) })
      const forkId = result.thread.id
      const workspace = useWorkspace.getState()
      workspace.upsertInboxThread(result.thread)
      workspace.selectInboxThread(forkId)
      const text = input?.text ?? result.text
      if (!text?.trim()) {
        // With no text to put in, the new box still takes the caret when the person was typing (`/fork`).
        if (options?.focus) {
          set((state) => ({ draftReloads: { ...state.draftReloads, [forkId]: { id: (state.draftReloads[forkId]?.id ?? 0) + 1, caret: 0 } } }))
        }
        return result.thread
      }
      // The new thread's box is shown by now, so it reads the draft again once the text is in it. The
      // fork has happened either way, so a draft that cannot take the text is told to the reader.
      try {
        await window.api.chat.draft({ key: `thread:${forkId}`, action: 'prepend', text })
        set((state) => ({
          draftReloads: { ...state.draftReloads, [forkId]: { id: (state.draftReloads[forkId]?.id ?? 0) + 1, caret: text.length } },
        }))
      } catch (error) {
        set((state) => ({ threads: { ...state.threads, [forkId]: { ...(state.threads[forkId] ?? emptyThread()), notice: `The thread was forked, but the message could not be put in its box: ${ipcErrorMessage(error, 'the draft could not be saved.')}` } } }))
      }
      return result.thread
    },

    setPermissionMode: async (threadId, mode) => {
      const thread = await window.api.chat.setPermissionMode({ threadId, mode })
      useWorkspace.getState().upsertInboxThread(thread)
    },

    compactThread: async (threadId) => {
      await window.api.chat.compact({ threadId })
      // The service says a request was taken by events too; reading now shows a waiting one without them.
      void get().refresh(threadId)
    },

    refreshGoal: async (threadId) => {
      const startedAt = Date.now()
      try {
        const goal = await window.api.chat.goal({ threadId })
        // An event, or a change made from here, since this read began is newer than what it found.
        if ((goalChangedAt.get(threadId) ?? 0) >= startedAt) return
        patchThread(threadId, { goal })
      } catch {
        // The card on screen stays; the next event or the next time the thread is opened reads it again.
      }
    },

    setGoal: async (threadId, request) => {
      await window.api.chat.setGoal({ threadId, ...request } as ChatGoalRequest)
      if (request.action === 'set') {
        set((state) => ({ composer: rememberChoice(state.composer, sandboxed(threadId), request) }))
      }
      // Setting or resuming a goal starts the agent; the events say so too, but not before this returns.
      if (request.action === 'set' || request.action === 'resume') patchThread(threadId, { running: true, notice: null })
      scheduleRefresh(threadId)
      // The goal event normally told the new state already; reading it again covers a stream that was not up.
      void get().refreshGoal(threadId)
    },

    replyPermission: async (threadId, requestId, decision, revision) => {
      // A subagent's request is answered in the subagent's session.
      const permission = get().threads[threadId]?.requests.permissions.find((item) => item.id === requestId)
      const sessionId = permission?.subagent?.sessionId
      try {
        await window.api.chat.replyPermission({
          threadId, requestId, decision,
          ...(decision !== 'reject' ? { revision } : {}),
          ...(sessionId ? { sessionId } : {}),
        })
      } catch (error) {
        // The request may have changed or gone: show it as it is now, beside the error.
        void get().refreshRequests(threadId)
        throw error
      }
      // "Always allow" saved an approval for the project; the event says so too, but not before this returns.
      if (decision === 'always') void useInboxSavedPermissions.getState().load(threadId)
      // In a reviewed thread main keeps the answer for the call's row and says so with a `requests` event.
      patchThread(threadId, (thread) => ({
        requests: { ...thread.requests, permissions: thread.requests.permissions.filter((item) => item.id !== requestId) },
      }))
    },

    replyForm: async (threadId, formId, answer) => {
      const sessionId = get().threads[threadId]?.requests.forms.find((item) => item.id === formId)?.subagent?.sessionId
      await window.api.chat.replyForm({ threadId, formId, answer, ...(sessionId ? { sessionId } : {}) })
      patchThread(threadId, (thread) => ({
        requests: { ...thread.requests, forms: thread.requests.forms.filter((item) => item.id !== formId) },
      }))
    },

    applyEvent: (event) => {
      // An MCP server changed. It belongs to no thread, so it is passed on before the thread is looked up.
      if (event.type === 'mcp') {
        useInboxMcp.getState().refreshTarget(mcpTargetKey(event.target))
        return
      }
      // Neither do OpenCode's models: they belong to a folder, which a new thread or any open one can be in.
      if (event.type === 'models') {
        refreshOptions(event.target, event.directory)
        return
      }
      if (!get().threads[event.threadId]) return
      switch (event.type) {
        case 'delta':
          patchThread(event.threadId, (thread) => ({ live: appendLive(thread.live, event), running: true }))
          return
        case 'messages':
          scheduleRefresh(event.threadId)
          return
        case 'requests':
          void get().refreshRequests(event.threadId)
          return
        case 'saved-permissions':
          void useInboxSavedPermissions.getState().load(event.threadId)
          return
        case 'running':
          patchThread(event.threadId, { running: event.running })
          scheduleRefresh(event.threadId)
          if (!event.running) void get().refreshRequests(event.threadId)
          return
        case 'goal':
          goalChangedAt.set(event.threadId, Date.now())
          patchThread(event.threadId, { goal: event.goal })
          return
        case 'reconnected':
          if (useWorkspace.getState().inboxThreads.some((thread) => thread.id === event.threadId && thread.target.kind === 'sandbox')) {
            refreshSandboxStatus()
            void get().loadOptions({ threadId: event.threadId })
          }
          scheduleRefresh(event.threadId)
          void get().refreshRequests(event.threadId)
          void get().refreshGoal(event.threadId)
          if (useInboxSavedPermissions.getState().entries[event.threadId]) void useInboxSavedPermissions.getState().load(event.threadId)
      }
    },
  }
})
