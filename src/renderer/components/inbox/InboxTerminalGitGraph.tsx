import { useEffect, useMemo, useRef } from 'react'
import { INBOX_TERMINAL_SESSION_ID } from '@shared/inbox-terminal'
import { SessionGitGraph } from '@/components/SessionGitGraph'
import { useInboxChanges } from '@/store/inbox-changes'
import { useInboxTerminal } from '@/store/inbox-terminal'
import { useSessionGitGraph } from '@/store/session-git-graph'
import { useTerminalPlace } from '@/store/terminal-place'

/**
 * The Git graph of an Inbox terminal pane's checkout, opened from the Git chip in the pane's header and laid over the
 * conversation like the thread's own graph (over the board in To Do). Only one of the two, or a
 * diff under review, is open at a time. Whatever opens over the conversation is brought into view: a terminal
 * dropped down over it is put away. `filePath` is the file open from the tree, which closes the graph.
 */
export function InboxTerminalGitGraph({ filePath, backLabel = 'Conversation' }: { filePath?: string; backLabel?: string }): JSX.Element {
  const tabs = useInboxTerminal((s) => s.tabs)
  const terminalIds = useMemo(() => tabs.flatMap((tab) => tab.layout.panes.map((pane) => pane.terminalId)), [tabs])
  const ids = useRef(terminalIds)
  ids.current = terminalIds
  const terminalGraph = useSessionGitGraph((s) => (s.terminalId !== null && terminalIds.includes(s.terminalId) ? s.terminalId : null))
  const threadGraph = useInboxChanges((s) => s.graphThreadId)
  const review = useInboxChanges((s) => s.selectedPath)

  // Opening one closes the other. Each effect runs only when its own side changes, so the one opened last stays.
  useEffect(() => {
    if (!terminalGraph) return
    const changes = useInboxChanges.getState()
    if (changes.graphThreadId !== null) changes.closeGraph()
    if (changes.selectedPath !== null) changes.closeFile()
  }, [terminalGraph])
  useEffect(() => {
    if (threadGraph !== null || review !== null) useSessionGitGraph.getState().close()
  }, [threadGraph, review])

  // Leaving the view closes the graph rather than keeping it for the next visit.
  useEffect(() => () => {
    const open = useSessionGitGraph.getState().terminalId
    if (open !== null && ids.current.includes(open)) useSessionGitGraph.getState().close()
  }, [])

  // What lies over the conversation now; a change means something was just opened there (or closed).
  const covers = [
    terminalGraph !== null && `terminal:${terminalGraph}`,
    threadGraph !== null && `graph:${threadGraph}`,
    review !== null && `diff:${review.threadId}:${review.path}`,
    filePath !== undefined && `file:${filePath}`,
  ].filter(Boolean).join('\n')
  useEffect(() => {
    if (covers) useTerminalPlace.getState().uncover()
  }, [covers])

  return <SessionGitGraph sessionId={INBOX_TERMINAL_SESSION_ID} terminalIds={terminalIds} filePath={filePath} backLabel={backLabel} />
}
