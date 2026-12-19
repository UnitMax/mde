import { create } from 'zustand'

/**
 * For each thread, the background subagents its conversation found ended without an answer: OpenCode no longer runs
 * them and they never reported back (`unreportedSubagents` in lib/chat.ts). The thread view works this out from
 * OpenCode's running jobs and publishes it here, so the Subagents list and counts, which are drawn outside the
 * conversation, say "No answer" rather than "Working" for the same subagents. Kept only while MDE runs.
 */
interface SubagentUnreportedState {
  byThread: Record<string, ReadonlySet<string>>
  set: (threadId: string, sessions: ReadonlySet<string>) => void
}

const NONE: ReadonlySet<string> = new Set()

export const useSubagentUnreported = create<SubagentUnreportedState>((set) => ({
  byThread: {},
  set: (threadId, sessions) => set((state) => {
    const before = state.byThread[threadId] ?? NONE
    if (before.size === sessions.size && [...sessions].every((id) => before.has(id))) return state
    return { byThread: { ...state.byThread, [threadId]: sessions } }
  }),
}))

/** The subagents of a thread that ended without an answer, as its conversation last found. */
export function useUnreportedSubagents(threadId: string | undefined): ReadonlySet<string> {
  return useSubagentUnreported((state) => (threadId ? state.byThread[threadId] : undefined) ?? NONE)
}
