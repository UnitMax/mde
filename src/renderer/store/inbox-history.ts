import { create } from 'zustand'
import { hasSubagentAhead, useSubagentNav } from '@/store/subagent-nav'
import { useWorkspace } from '@/store/workspace'

/** How many threads Back remembers. */
const LIMIT = 50

/**
 * The threads opened in the Inbox, in order, so Back and Forward (the thread header's arrows, Alt+Left and Alt+Right,
 * the mouse's side buttons) can walk them like a browser's history. Memory only: a restart starts it afresh. Threads
 * removed from the Inbox since are skipped when walked to. Inside a thread, a subagent opened from it comes first:
 * Back goes up from the subagent shown to the one or the thread it was opened from, and Forward opens again the one
 * just gone back from, before either walks to another thread.
 */
interface InboxHistoryState {
  back: string[]
  forward: string[]
  goBack: () => void
  goForward: () => void
}

// Set while Back or Forward selects a thread, so that the selection is not taken as a new visit.
let walking = false

function walk(direction: 'back' | 'forward'): void {
  const history = useInboxHistory.getState()
  const from = [...history[direction]]
  const threads = useWorkspace.getState().inboxThreads
  let target: string | undefined
  while (from.length > 0) {
    const id = from.pop()!
    if (threads.some((thread) => thread.id === id)) {
      target = id
      break
    }
  }
  if (!target) {
    useInboxHistory.setState({ [direction]: from })
    return
  }
  const other = direction === 'back' ? 'forward' : 'back'
  const current = useWorkspace.getState().selectedInboxThreadId
  const to = current ? [...history[other], current] : [...history[other]]
  useInboxHistory.setState({ [direction]: from, [other]: to.slice(-LIMIT) })
  walking = true
  try {
    useWorkspace.getState().selectInboxThread(target)
  } finally {
    walking = false
  }
}

export const useInboxHistory = create<InboxHistoryState>(() => ({
  back: [],
  forward: [],
  goBack: () => {
    const threadId = useWorkspace.getState().selectedInboxThreadId
    const nav = useSubagentNav.getState()
    if (threadId && (nav.stacks[threadId]?.length ?? 0) > 0) nav.back(threadId)
    else walk('back')
  },
  goForward: () => {
    const threadId = useWorkspace.getState().selectedInboxThreadId
    const nav = useSubagentNav.getState()
    if (threadId && hasSubagentAhead(nav, threadId)) nav.forward(threadId)
    else walk('forward')
  },
}))

// Any other change of thread is a new visit: the one left goes on the Back list and Forward is forgotten.
useWorkspace.subscribe((state, previous) => {
  if (state.selectedInboxThreadId === previous.selectedInboxThreadId) return
  // A subagent gone back from belongs to the thread it was in; Forward does not reopen it from another.
  useSubagentNav.getState().forgetAhead()
  if (walking) return
  const left = previous.selectedInboxThreadId
  useInboxHistory.setState((history) => ({
    back: left && history.back[history.back.length - 1] !== left ? [...history.back, left].slice(-LIMIT) : history.back,
    forward: [],
  }))
})

/** Whether Back and Forward have somewhere to go: a remembered thread that is still in the Inbox. */
export function useInboxHistoryAvailable(): { back: boolean; forward: boolean } {
  const threads = useWorkspace((state) => state.inboxThreads)
  const back = useInboxHistory((state) => state.back)
  const forward = useInboxHistory((state) => state.forward)
  const selected = useWorkspace((state) => state.selectedInboxThreadId)
  const inSubagent = useSubagentNav((state) => selected !== null && (state.stacks[selected]?.length ?? 0) > 0)
  const subagentAhead = useSubagentNav((state) => hasSubagentAhead(state, selected))
  const present = (ids: string[]): boolean => ids.some((id) => threads.some((thread) => thread.id === id))
  return { back: inSubagent || present(back), forward: subagentAhead || present(forward) }
}

/**
 * Whether a key goes back or forward: Alt+Left and Alt+Right, or Cmd+[ and Cmd+] on a Mac, where Alt+Left moves by
 * a word in text.
 */
export function inboxHistoryKey(event: KeyboardEvent, mac: boolean): 'back' | 'forward' | null {
  if (event.isComposing || event.shiftKey) return null
  if (mac) {
    if (!event.metaKey || event.altKey || event.ctrlKey) return null
    return event.key === '[' ? 'back' : event.key === ']' ? 'forward' : null
  }
  if (!event.altKey || event.ctrlKey || event.metaKey) return null
  return event.key === 'ArrowLeft' ? 'back' : event.key === 'ArrowRight' ? 'forward' : null
}
