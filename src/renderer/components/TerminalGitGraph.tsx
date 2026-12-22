import { useEffect, useMemo, useRef, useState } from 'react'
import type { GitTerminalInfoResponse } from '@shared/types'
import { GitGraphPanel } from '@/components/inbox/GitGraphView'
import { useTerminalGitGraph } from '@/store/terminal-git-graph'
import { useWorkspace } from '@/store/workspace'

const REFRESH_INTERVAL_MS = 10_000

/**
 * The Git graph of a terminal's checkout, opened from the Git chip in the terminal's header. It reads the folder
 * the terminal is in when it opens, and closes when that terminal goes.
 * A file's diff opens in the graph's own panel.
 */
export function TerminalGitGraph({ terminalIds, filePath, backLabel }: {
  terminalIds: readonly string[]
  /** The file open in the viewer; opening one closes the graph. */
  filePath?: string
  /** What closing the graph goes back to, for its header. */
  backLabel: string
}): JSX.Element | null {
  const terminalId = useTerminalGitGraph((s) => s.terminalId)
  const mine = terminalId !== null && terminalIds.includes(terminalId)
  const [info, setInfo] = useState<GitTerminalInfoResponse | null>(null)
  const source = useMemo(() => (terminalId ? { terminalId } : null), [terminalId])

  const shownFile = useRef(filePath)
  useEffect(() => {
    if (filePath !== undefined && filePath !== shownFile.current) useTerminalGitGraph.getState().close()
    shownFile.current = filePath
  }, [filePath])

  // The graph goes with its pane.
  useEffect(() => {
    if (terminalId !== null && !mine) useTerminalGitGraph.getState().close()
  }, [terminalId, mine])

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
      onClose={() => useTerminalGitGraph.getState().close()}
      // The Inbox shows the thread; the graph does not stay over it, or wait for the terminals to be shown again.
      onOpenThread={(id) => {
        useTerminalGitGraph.getState().close()
        useWorkspace.getState().selectInboxThread(id)
      }}
      workingCount={info?.changedFiles ?? 0}
      refreshKey={summary}
    />
  )
}
