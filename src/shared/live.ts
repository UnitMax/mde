/** What a tool call does, as coarsely as the live view tells calls apart. */
export type LiveCallKind = 'read' | 'search' | 'edit' | 'run' | 'web' | 'agent' | 'other'

/**
 * Something an agent just did, for the live view: a tool call began or ended in a thread or in one of its subagents.
 * Sent only while the view is open, and never kept.
 */
export type LiveActivity =
  | {
    type: 'started'
    threadId: string
    callId: string
    kind: LiveCallKind
    /** What it is about in a few words: a file's name, a command, what a subagent was asked. */
    label: string
    /** A subagent of the thread made the call. */
    subagent: boolean
  }
  | { type: 'ended'; threadId: string; callId: string; ok: boolean }

/** The most characters a label has. */
export const LIVE_LABEL_MAX_LENGTH = 60
