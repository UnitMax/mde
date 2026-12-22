// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InboxTerminalGitGraph } from '../src/renderer/components/inbox/InboxTerminalGitGraph'
import { useInboxChanges } from '../src/renderer/store/inbox-changes'
import { useTerminalPlace } from '../src/renderer/store/terminal-place'
import { useInboxTerminal } from '../src/renderer/store/inbox-terminal'
import { useTerminalGitGraph } from '../src/renderer/store/terminal-git-graph'
import type { GitTerminalInfoResponse, InboxGitGraph } from '../src/shared/types'

const pane = 'inbox-terminal:tab:t1:pane:p1'
const graph: InboxGitGraph = {
  available: true, worktree: '/home/me/app', head: 'b'.repeat(40), branch: 'mybranch', upstream: null, remotes: [],
  refs: [{ hash: 'b'.repeat(40), name: 'mybranch', kind: 'branch' }],
  commits: [{ hash: 'b'.repeat(40), parents: [], author: 'Ada', time: 1_700_000_000, subject: 'First' }],
  more: false,
}
const info: GitTerminalInfoResponse = {
  repository: true, branch: 'mybranch', additions: 3, deletions: 1, commitsAhead: null, changedFiles: 14, directory: '/home/me/app', worktree: '/home/me/app',
}
let root: Root
let container: HTMLDivElement
const layout = useInboxTerminal.getState().layout

const view = (): HTMLElement | null => container.querySelector('[data-testid="git-graph-view"]')
const render = (filePath?: string): Promise<void> => act(async () => {
  root.render(createElement(InboxTerminalGitGraph, { filePath }))
})

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('api', {
    git: { graph: vi.fn(async () => graph), terminalInfo: vi.fn(async () => info), changes: vi.fn(async () => ({ available: false, branch: null, worktree: null, additions: 0, deletions: 0, fileCount: 0 })), changeDiff: vi.fn(), commit: vi.fn(), fetch: vi.fn() },
  })
  useTerminalGitGraph.setState({ terminalId: null })
  useInboxChanges.setState({ graphThreadId: null, selectedPath: null, graphReturn: null })
  useInboxTerminal.setState({ tabs: [{ id: 'one', layout: { ...layout, panes: [{ ...layout.panes[0]!, terminalId: pane }] } }] })
  useTerminalPlace.setState({ placement: 'drop-down', dropped: true, full: false })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('the Git chip of an Inbox terminal pane', () => {
  it('opens the pane checkout’s graph over the conversation, and the chip closes it again', async () => {
    useTerminalPlace.setState({ placement: 'sidebar', dropped: false })
    await render()
    expect(view()).toBeNull()
    await act(async () => useTerminalGitGraph.getState().toggle(pane))
    expect(view()).not.toBeNull()
    expect(window.api.git.graph).toHaveBeenCalledWith({ terminalId: pane, limit: 400, scope: 'all', threads: true })
    await act(async () => useTerminalGitGraph.getState().toggle(pane))
    expect(view()).toBeNull()
  })

  it('puts away a terminal dropped down over the conversation, so the graph is seen', async () => {
    await render()
    await act(async () => useTerminalGitGraph.getState().toggle(pane))
    expect(view()).not.toBeNull()
    expect(useTerminalPlace.getState()).toMatchObject({ placement: 'drop-down', dropped: false })
  })

  it('brings a thread’s graph, a diff or a file from the tree into view the same way', async () => {
    await render()
    await act(async () => useInboxChanges.getState().openGraph('thread-1'))
    expect(useTerminalPlace.getState().dropped).toBe(false)
    await act(async () => useTerminalPlace.getState().show())
    await act(async () => useInboxChanges.setState({ graphThreadId: null, selectedPath: { threadId: 'thread-1', path: 'a.ts' } }))
    expect(useTerminalPlace.getState().dropped).toBe(false)
    await act(async () => useTerminalPlace.getState().show())
    await render('README.md')
    expect(useTerminalPlace.getState().dropped).toBe(false)
  })

  it('keeps one graph over the conversation: the one opened last', async () => {
    useInboxChanges.setState({ graphThreadId: 'thread-1' })
    await render()
    await act(async () => useTerminalGitGraph.getState().toggle(pane))
    expect(useInboxChanges.getState().graphThreadId).toBeNull()
    expect(view()).not.toBeNull()
    await act(async () => useInboxChanges.getState().openGraph('thread-1'))
    expect(useTerminalGitGraph.getState().terminalId).toBeNull()
    expect(useInboxChanges.getState().graphThreadId).toBe('thread-1')
  })

  it('closes when its pane closes, and on leaving the Inbox', async () => {
    useTerminalGitGraph.setState({ terminalId: pane })
    await render()
    expect(view()).not.toBeNull()
    await act(async () => useInboxTerminal.setState({ tabs: [{ id: 'one', layout: { ...layout, panes: [{ ...layout.panes[0]!, terminalId: 'inbox-terminal:tab:t1:pane:p2' }] } }] }))
    expect(useTerminalGitGraph.getState().terminalId).toBeNull()

    useInboxTerminal.setState({ tabs: [{ id: 'one', layout: { ...layout, panes: [{ ...layout.panes[0]!, terminalId: pane }] } }] })
    useTerminalGitGraph.setState({ terminalId: pane })
    await render()
    await act(async () => root.unmount())
    expect(useTerminalGitGraph.getState().terminalId).toBeNull()
    root = createRoot(container)
  })
})
