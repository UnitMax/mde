/** What a tool call does, as coarsely as the live view tells calls apart. */
export type LiveCallKind = 'read' | 'search' | 'edit' | 'run' | 'web' | 'other'

/**
 * Something an agent just did, for the live view: a tool call began or ended in a thread or in one of its subagents, or
 * a subagent itself did. A subagent is named by its session.
 * Sent only while the view is open, and never kept.
 */
export type LiveActivity =
  | {
    type: 'started'
    threadId: string
    callId: string
    kind: LiveCallKind
    /** What it is about in a few words: a file's name, a command. */
    label: string
    /** The subagent that made the call; null for the thread's own agent. */
    agentId: string | null
  }
  | { type: 'ended'; threadId: string; callId: string; ok: boolean }
  /** `by` is the subagent that started it; null for the thread's own agent. */
  | { type: 'agent-started'; threadId: string; agentId: string; name: string; by: string | null }
  | { type: 'agent-ended'; threadId: string; agentId: string; ok: boolean }

/** The most characters a label has. */
export const LIVE_LABEL_MAX_LENGTH = 60
