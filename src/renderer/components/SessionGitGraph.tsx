import { useEffect, useMemo, useRef, useState } from 'react'
import type { GitTerminalInfoResponse } from '@shared/types'
import { GitGraphPanel } from '@/components/inbox/GitGraphView'
import { useSessionGitGraph } from '@/store/session-git-graph'
import { useWorkspace } from '@/store/workspace'

const REFRESH_INTERVAL_MS = 10_000

/**
 * The Git graph of a Sessions terminal's checkout, opened from the Git chip in the terminal's
 * header and laid over the session's terminals, which stay mounted beneath it. It reads the folder
 * the terminal is in when it opens, and closes when that terminal goes or another session is shown.
 * A file's diff opens in the graph's own panel.
 */
export function SessionGitGraph({ sessionId, terminalIds, filePath, backLabel = 'Terminals' }: {
  sessionId: string
  terminalIds: readonly string[]
  /** The file open in the viewer over the terminals; opening one closes the graph. */
  filePath?: string
  /** What closing the graph goes back to, for its header. */
  backLabel?: string
}): JSX.Element | null {
  const terminalId = useSessionGitGraph((s) => s.terminalId)
  const mine = terminalId !== null && terminalIds.includes(terminalId)
  const [info, setInfo] = useState<GitTerminalInfoResponse | null>(null)
  const source = useMemo(() => (terminalId ? { terminalId } : null), [terminalId])

  const shownFile = useRef(filePath)
  useEffect(() => {
    if (filePath !== undefined && filePath !== shownFile.current) useSessionGitGraph.getState().close()
    shownFile.current = filePath
  }, [filePath])

  // A pane that was closed, or a graph left open in another session, does not follow here.
  useEffect(() => {
    if (terminalId !== null && !mine) useSessionGitGraph.getState().close()
  }, [terminalId, mine, sessionId])

  // The same summary the header chip reads, for the dashed row and to notice a commit (an agent in
  // another pane can make one while the graph is open).
  useEffect(() => {
    if (!mine || !terminalId) return
    let current = true
    const refresh = (): void => {
      window.api.git.terminalInfo({ terminalId }).then(
        (next) => { if (current) setInfo(next) },
        () => { if (current) setInfo(null) },
      )
    }
    refresh()
    const timer = window.setInterval(refresh, REFRESH_INTERVAL_MS)
    window.addEventListener('focus', refresh)
    return () => {
      current = false
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [mine, terminalId])

  if (!mine || !terminalId || !source) return null
  const summary = info ? JSON.stringify([info.directory, info.branch, info.changedFiles, info.additions, info.deletions, info.commitsAhead]) : undefined
  return (
    <GitGraphPanel
      open
      identity={terminalId}
      source={source}
      backLabel={backLabel}
      onClose={() => useSessionGitGraph.getState().close()}
      // The Inbox shows the thread; the graph does not stay over it, or wait for the terminals to be shown again.
      onOpenThread={(id) => {
        useSessionGitGraph.getState().close()
        useWorkspace.getState().selectInboxThread(id)
      }}
      workingCount={info?.changedFiles ?? 0}
      refreshKey={summary}
    />
  )
}
