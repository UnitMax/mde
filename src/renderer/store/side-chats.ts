import { create } from 'zustand'
import type { ChatSideTurn } from '@shared/types'
import { joinPairs, tidySelection } from '@/lib/chat-quote'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { sideChatList, type SideAsk } from '@/lib/side-chats'
import { useInboxChanges } from '@/store/inbox-changes'
import { useInboxChat } from '@/store/inbox-chat'
import { panelSqueezedOut, useInboxRoom } from '@/store/inbox-room'
import { useWorkspace } from '@/store/workspace'

/** A passage of the conversation the next question is about. */
export interface SideQuote {
  text: string
  /** The message it was selected in. */
  messageId?: string
}

export interface ThreadSideChats {
  /** The answered questions of all of the thread's side chats, oldest first. */
  turns: ChatSideTurn[]
  /** The question each side chat is waiting on, or that failed, by side chat. */
  asking: Record<string, SideAsk>
  /** The side chat shown, which may be one with no question yet; null until one was opened. */
  open: string | null
  /** The passages attached to the next question of each side chat, and what is typed there. Not kept between runs. */
  quotes: Record<string, SideQuote[]>
  drafts: Record<string, string>
  /** Side chats with an answer that came while they were not on screen. */
  unseen: string[]
}

const EMPTY: ThreadSideChats = { turns: [], asking: {}, open: null, quotes: {}, drafts: {}, unseen: [] }

interface Store {
  threads: Record<string, ThreadSideChats>
  /** Counts up each time the side chat's box is to take the keyboard. */
  focus: number
  /** Reads a thread's side chats, once; later calls do nothing. */
  load: (threadId: string) => Promise<void>
  /**
   * Shows a side chat of the thread: this one, or else the last one used, or a new one when there is none. Its box takes
   * the keyboard, unless `focus` is false.
   */
  show: (threadId: string, chatId?: string, focus?: boolean) => void
  /** Opens a new side chat, about the passages given, and asks its first question when there is one. */
  start: (threadId: string, first?: { question?: string; quotes?: SideQuote[] }) => void
  /**
   * Asks in a side chat, with the passages attached to it. It never rejects: a failure is told in the side chat, where
   * it can be tried again.
   */
  ask: (threadId: string, chatId: string, question: string) => Promise<void>
  /** Asks the question that failed once more. */
  retry: (threadId: string, chatId: string) => void
  /** Stops waiting for an answer, and puts the question back in the box. */
  stop: (threadId: string, chatId: string) => void
  /** Deletes a side chat; a rejection means it is still there. */
  remove: (threadId: string, chatId: string) => Promise<void>
  setDraft: (threadId: string, chatId: string, text: string) => void
  removeQuote: (threadId: string, chatId: string, index: number) => void
  /** The side chat shown is on screen. */
  seen: (threadId: string) => void
  /** All side chats were deleted: drops them here too. A question still being answered stays. */
  forgetAll: () => void
}

const loaded = new Set<string>()
/** For tests: forgets which threads have been read. */
export function resetSideChatLoads(): void {
  loaded.clear()
}

const without = <Value>(from: Record<string, Value>, id: string): Record<string, Value> => {
  const { [id]: _gone, ...rest } = from
  return rest
}

/** Whether the right-hand sidebar is showing the side chats. */
export function sideChatsShown(): boolean {
  return useInboxChanges.getState().tab === 'side' && !useWorkspace.getState().fileTreeCollapsed && !panelSqueezedOut(useInboxRoom.getState())
}

/** What the sidebar showed before the side chats took its place, to go back to. */
let before: { tab: ReturnType<typeof useInboxChanges.getState>['tab']; collapsed: boolean } | null = null

/** Brings the side chats into the right-hand sidebar, also in a window that has little room for it. */
function showSidebar(): void {
  if (sideChatsShown()) return
  const workspace = useWorkspace.getState()
  const room = useInboxRoom.getState()
  const { tab } = useInboxChanges.getState()
  before = { tab: tab === 'side' ? 'files' : tab, collapsed: workspace.fileTreeCollapsed || panelSqueezedOut(room) }
  useInboxChanges.getState().setTab('side')
  if (panelSqueezedOut(room)) room.force()
  if (workspace.fileTreeCollapsed) workspace.toggleFileTree()
}

/** Puts the side chats away: the sidebar goes back to what it showed before them, or is hidden again. */
export function hideSideChats(): void {
  if (!sideChatsShown()) return
  const back = before ?? { tab: 'files' as const, collapsed: true }
  before = null
  if (back.collapsed) useWorkspace.getState().toggleFileTree()
  useInboxChanges.getState().setTab(back.tab)
}

export const useSideChats = create<Store>((set, get) => {
  const patch = (threadId: string, change: (thread: ThreadSideChats) => ThreadSideChats): void => {
    set((state) => ({ threads: { ...state.threads, [threadId]: change(state.threads[threadId] ?? EMPTY) } }))
  }
  const send = async (threadId: string, chatId: string, question: string, sourceId?: string): Promise<void> => {
    const messageId = useInboxChat.getState().threads[threadId]?.messages.at(-1)?.id
    const ask: SideAsk = { question, error: null, ...(messageId ? { messageId } : {}), ...(sourceId ? { sourceId } : {}) }
    patch(threadId, (thread) => ({ ...thread, asking: { ...thread.asking, [chatId]: ask } }))
    // Stopped, deleted or asked again since: what comes now is no one's.
    const mine = (thread: ThreadSideChats): boolean => thread.asking[chatId] === ask
    try {
      const turn = await window.api.chat.askSideChat({ threadId, chatId, question, ...(messageId ? { messageId } : {}), ...(sourceId ? { sourceId } : {}) })
      const watched = sideChatsShown() && useWorkspace.getState().selectedInboxThreadId === threadId && get().threads[threadId]?.open === chatId
      patch(threadId, (thread) => !mine(thread) ? thread : {
        ...thread,
        turns: turn ? [...thread.turns, turn] : thread.turns,
        asking: without(thread.asking, chatId),
        unseen: turn && !watched ? [...thread.unseen.filter((id) => id !== chatId), chatId] : thread.unseen,
      })
    } catch (error) {
      patch(threadId, (thread) => !mine(thread) ? thread : {
        ...thread, asking: { ...thread.asking, [chatId]: { ...ask, error: ipcErrorMessage(error, 'Could not answer the question.') } },
      })
    }
  }

  return {
    threads: {},
    focus: 0,

    load: async (threadId) => {
      if (loaded.has(threadId)) return
      loaded.add(threadId)
      try {
        const kept = await window.api.chat.sideTurns({ threadId })
        patch(threadId, (thread) => {
          // Anything answered while the read was on its way is newer than what was read.
          const known = new Set(kept.map((turn) => turn.id))
          return { ...thread, turns: [...kept, ...thread.turns.filter((turn) => !known.has(turn.id))] }
        })
      } catch {
        // Not worth a message; opening the thread again reads them again.
        loaded.delete(threadId)
      }
    },

    show: (threadId, chatId, focus = true) => {
      patch(threadId, (thread) => {
        const last = sideChatList(thread.turns, thread.asking).at(-1)?.id
        const open = chatId ?? thread.open ?? last ?? crypto.randomUUID()
        return { ...thread, open, unseen: thread.unseen.filter((id) => id !== open) }
      })
      showSidebar()
      if (focus) set((state) => ({ focus: state.focus + 1 }))
    },

    start: (threadId, first) => {
      const chatId = crypto.randomUUID()
      const quotes = (first?.quotes ?? []).map((quote) => ({ ...quote, text: tidySelection(quote.text) })).filter((quote) => quote.text.trim())
      patch(threadId, (thread) => ({ ...thread, open: chatId, quotes: quotes.length ? { ...thread.quotes, [chatId]: quotes } : thread.quotes }))
      get().show(threadId, chatId)
      if (first?.question?.trim()) void get().ask(threadId, chatId, first.question)
    },

    ask: async (threadId, chatId, question) => {
      const thread = get().threads[threadId]
      const asked = question.trim()
      const quotes = thread?.quotes[chatId] ?? []
      const waiting = thread?.asking[chatId]
      if (!asked || (waiting && waiting.error === null)) return
      patch(threadId, (current) => ({ ...current, quotes: without(current.quotes, chatId), drafts: without(current.drafts, chatId) }))
      await send(threadId, chatId, joinPairs(quotes.map((quote) => ({ quote: quote.text, note: '' })), asked), quotes[0]?.messageId)
    },

    retry: (threadId, chatId) => {
      const ask = get().threads[threadId]?.asking[chatId]
      if (ask?.error) void send(threadId, chatId, ask.question, ask.sourceId)
    },

    stop: (threadId, chatId) => {
      patch(threadId, (thread) => {
        const ask = thread.asking[chatId]
        if (!ask) return thread
        // What was typed meanwhile is the newer thought.
        const drafts = thread.drafts[chatId]?.trim() ? thread.drafts : { ...thread.drafts, [chatId]: ask.question }
        return { ...thread, asking: without(thread.asking, chatId), drafts }
      })
      void window.api.chat.stopSideChat({ threadId, chatId }).catch(() => undefined)
      set((state) => ({ focus: state.focus + 1 }))
    },

    remove: async (threadId, chatId) => {
      await window.api.chat.deleteSideChat({ threadId, chatId })
      patch(threadId, (thread) => {
        const turns = thread.turns.filter((turn) => turn.chatId !== chatId)
        const asking = without(thread.asking, chatId)
        const open = thread.open === chatId ? sideChatList(turns, asking).at(-1)?.id ?? crypto.randomUUID() : thread.open
        return {
          turns, asking, open,
          quotes: without(thread.quotes, chatId), drafts: without(thread.drafts, chatId), unseen: thread.unseen.filter((id) => id !== chatId && id !== open),
        }
      })
    },

    setDraft: (threadId, chatId, text) => patch(threadId, (thread) => ({ ...thread, drafts: text ? { ...thread.drafts, [chatId]: text } : without(thread.drafts, chatId) })),

    removeQuote: (threadId, chatId, index) => patch(threadId, (thread) => ({
      ...thread, quotes: { ...thread.quotes, [chatId]: (thread.quotes[chatId] ?? []).filter((_quote, at) => at !== index) },
    })),

    seen: (threadId) => {
      const thread = get().threads[threadId]
      if (thread?.open && thread.unseen.includes(thread.open)) patch(threadId, (current) => ({ ...current, unseen: current.unseen.filter((id) => id !== current.open) }))
    },

    forgetAll: () => {
      set((state) => ({ threads: Object.fromEntries(Object.entries(state.threads).map(([id, thread]) => [id, { ...thread, turns: [], unseen: [] }])) }))
    },
  }
})
