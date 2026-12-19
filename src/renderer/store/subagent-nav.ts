import { createContext } from 'react'
import { create } from 'zustand'

/** A subagent open in a subagent view: its session, and what its row said, for the way back to it. */
export interface SubagentCrumb {
  sessionId: string
  /** The kind of subagent and that it is one, such as "General subagent". */
  label: string
  title: string | null
}

interface SubagentNavState {
  /**
   * For each thread, the subagents opened from it, outermost first: the last is the one shown. A subagent opened from
   * a subagent goes on top. Kept only while MDE runs.
   */
  stacks: Record<string, SubagentCrumb[]>
  /**
   * What going back up left behind, so Forward (the header's button, Alt+Right, the mouse's forward button) opens it
   * again: for one thread, the subagents gone back from, the next to reopen last. Opening another subagent, or another
   * thread being opened, forgets it.
   */
  ahead: { threadId: string; crumbs: SubagentCrumb[] } | null
  /** Opens a subagent on top of what the thread shows; one already in the trail is gone back to instead. */
  open: (threadId: string, crumb: SubagentCrumb) => void
  /** Goes up one level, to the subagent or thread it was opened from. */
  back: (threadId: string) => void
  /** Goes back to a level of the trail: 0 is the thread itself, 1 the first subagent opened from it, and so on. */
  goTo: (threadId: string, depth: number) => void
  /** Opens again the subagent last gone back from, if there is one for this thread. */
  forward: (threadId: string) => void
  /** Forgets what Forward would open again. */
  forgetAhead: () => void
}

export const useSubagentNav = create<SubagentNavState>((set) => {
  /** Cuts the trail to `depth`, keeping what was cut for Forward, the deepest first in, so the nearest comes back first. */
  const cut = (state: SubagentNavState, threadId: string, depth: number): Partial<SubagentNavState> => {
    const stack = state.stacks[threadId] ?? []
    const removed = stack.slice(Math.max(0, depth))
    if (removed.length === 0) return {}
    const kept = state.ahead?.threadId === threadId ? state.ahead.crumbs : []
    return {
      stacks: { ...state.stacks, [threadId]: stack.slice(0, Math.max(0, depth)) },
      ahead: { threadId, crumbs: [...kept, ...removed.reverse()] },
    }
  }
  return {
    stacks: {},
    ahead: null,
    open: (threadId, crumb) => set((state) => {
      const stack = state.stacks[threadId] ?? []
      const at = stack.findIndex((item) => item.sessionId === crumb.sessionId)
      return { ahead: null, stacks: { ...state.stacks, [threadId]: at >= 0 ? stack.slice(0, at + 1) : [...stack, crumb] } }
    }),
    back: (threadId) => set((state) => cut(state, threadId, (state.stacks[threadId] ?? []).length - 1)),
    goTo: (threadId, depth) => set((state) => cut(state, threadId, depth)),
    forward: (threadId) => set((state) => {
      const ahead = state.ahead
      if (!ahead || ahead.threadId !== threadId || ahead.crumbs.length === 0) return {}
      const next = ahead.crumbs[ahead.crumbs.length - 1]!
      const rest = ahead.crumbs.slice(0, -1)
      return {
        stacks: { ...state.stacks, [threadId]: [...(state.stacks[threadId] ?? []), next] },
        ahead: rest.length > 0 ? { threadId, crumbs: rest } : null,
      }
    }),
    forgetAhead: () => set((state) => (state.ahead ? { ahead: null } : {})),
  }
})

/** Whether Forward would open a subagent again in this thread. */
export const hasSubagentAhead = (state: Pick<SubagentNavState, 'ahead'>, threadId: string | null): boolean =>
  threadId !== null && state.ahead?.threadId === threadId && state.ahead.crumbs.length > 0

/**
 * How a subagent row opens its subagent's conversation, given by the view it is drawn in (a thread or a subagent);
 * null where a row cannot open one, which then opens onto its answer in place.
 */
export const SubagentOpenContext = createContext<((crumb: SubagentCrumb) => void) | null>(null)
