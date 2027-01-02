// @vitest-environment happy-dom
import { act, createElement, Fragment, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('../src/renderer/components/inbox/InboxTerminal', () => ({
  // The real one draws xterm.js, which needs a real browser; its own tests use a stand-in for the terminal view.
  InboxTerminal: () => createElement('div', { 'data-testid': 'inbox-terminal-stub' }),
  focusInboxTerminalWhenShown: vi.fn(),
}))
import { focusInboxTerminalWhenShown } from '../src/renderer/components/inbox/InboxTerminal'
import { useTerminalPlace } from '../src/renderer/store/terminal-place'
import { CHANGES_LIST_LIMIT, InboxChangesBadge, InboxChangeViewer, InboxSidebar } from '../src/renderer/components/inbox/InboxChanges'
import { SandboxChip } from '../src/renderer/components/inbox/SandboxChip'
import { useInboxRoom } from '../src/renderer/store/inbox-room'
import { useInboxChanges, inboxChangesKey } from '../src/renderer/store/inbox-changes'
import { useWorkspace } from '../src/renderer/store/workspace'
import { useInboxChat } from '../src/renderer/store/inbox-chat'
import { useSubagentNav } from '../src/renderer/store/subagent-nav'
import { useSubagentUnreported } from '../src/renderer/store/subagent-unreported'
import { useInboxView } from '../src/renderer/store/inbox-view'
import { useInboxMcp } from '../src/renderer/store/inbox-mcp'
import { useSandboxOverview } from '../src/renderer/store/sandbox-overview'
import { useToasts } from '../src/renderer/store/toasts'
import { useInboxTerminal } from '../src/renderer/store/inbox-terminal'
import { mcpKey } from '../src/renderer/lib/mcp'
import type { ChatMessage, ChatPart, InboxChangeDiff, InboxChangesResponse, InboxThread, DirectoryContext } from '../src/shared/types'

const thread: InboxThread = { id: 'ses_one', title: 'Fix', directory: '/home/me/app', target: { kind: 'native' }, branch: 'main', folderId: 'fld_app', createdAt: 1, lastActivityAt: 1, readAt: 0, archived: false, status: 'completed' }
const value: InboxChangesResponse = { available: true, branch: 'main', worktree: '/home/me/app', additions: 2, deletions: 1, fileCount: 1, files: [{ path: 'src/a.ts', status: 'modified', additions: 2, deletions: 1 }] }
const session: DirectoryContext = { id: thread.id, name: 'app', path: thread.directory, kind: 'native', createdAt: '' }
const diff: InboxChangeDiff = { path: 'src/a.ts', diff: '@@ -1 +1,2 @@\n-old\n+new\n+more', binary: false, truncated: false }
let root: Root
let container: HTMLDivElement
const changes = vi.fn(async (): Promise<InboxChangesResponse> => value)
const changeDiff = vi.fn(async (): Promise<InboxChangeDiff> => diff)
const chip = (): HTMLButtonElement | null => container.querySelector(`[data-testid="inbox-changes-${thread.id}"]`)
const popover = (): HTMLElement | null => document.body.querySelector('[data-testid="inbox-changes-popover"]')
const fileRow = (path = 'src/a.ts'): HTMLButtonElement | null => document.body.querySelector(`[data-testid="inbox-changes-file"][data-path="${path}"]`)
const pointer = (type: 'pointerover' | 'pointerenter' | 'pointerleave', target: Element | null): void => { target!.dispatchEvent(new MouseEvent(type, { bubbles: type === 'pointerover' })) }
/** The row the line sits in; the harness for these tests is the container itself. */
const leaveRow = (): void => pointer('pointerleave', container)
// Entering a row fires the row's own pointerenter just after the chip's, which must not cancel the wait to open.
const hover = async (): Promise<void> => {
  await act(async () => {
    pointer('pointerover', chip())
    container.dispatchEvent(new MouseEvent('pointerenter'))
    await vi.advanceTimersByTimeAsync(200)
  })
}
const unhover = async (): Promise<void> => { await act(async () => { leaveRow(); await vi.advanceTimersByTimeAsync(200) }) }
const render = (...children: ReactElement[]): Promise<void> => act(async () => root.render(createElement(Fragment, null, ...children)))
const viewerFor = (threadId: string): ReactElement => createElement(InboxChangeViewer, { threadId })
const mount = (): Promise<void> => render(createElement(InboxChangesBadge, { threadId: thread.id }), viewerFor(thread.id))

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('IntersectionObserver', undefined)
  vi.stubGlobal('api', {
    inbox: { changes, changeDiff, setRead: vi.fn(async () => null) },
    files: { list: vi.fn(async ({ path }: { path: string }) => ({ path, truncated: false, entries: [{ name: 'src', kind: 'directory' }, { name: 'README.md', kind: 'file' }] })) },
  })
  changes.mockReset().mockResolvedValue(value)
  changeDiff.mockReset().mockResolvedValue(diff)
  useWorkspace.setState({ inboxThreads: [thread], selectedInboxThreadId: thread.id, inboxCues: {}, fileTreeCollapsed: false, openFiles: {} })
  useInboxRoom.getState().measure(Infinity, true)
  useInboxChanges.setState({ entries: {}, selectedPath: null, tab: 'files' })
  useInboxView.setState({ pinned: ['changes', 'tools'], peek: null })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('shows the changes as a line under the thread and lists the files in a popover on hover', async () => {
  vi.useFakeTimers()
  await mount()
  expect(chip()?.textContent).toContain('1 file')
  expect(chip()?.textContent).toContain('+2')
  expect(chip()?.textContent).toContain('−1')
  expect(chip()?.getAttribute('aria-label')).toBe('Git changes: 1 file, 2 additions, 1 deletions')
  expect(popover()).toBeNull()
  // Passing over the line is not enough; resting on it is.
  await act(async () => { pointer('pointerover', chip()); await vi.advanceTimersByTimeAsync(50) })
  expect(popover()).toBeNull()
  await act(async () => { await vi.advanceTimersByTimeAsync(200) })
  expect(popover()?.textContent).toContain('main')
  expect(popover()?.textContent).toContain('Uncommitted, against HEAD')
  expect(fileRow()?.textContent).toContain('a.ts')
  expect(fileRow()?.textContent).toContain('+2')
  // The sidebar has no tabs: nothing but the popover shows the file list.
  expect(container.querySelector('[role="tab"]')).toBeNull()
  expect(changes).toHaveBeenLastCalledWith({ threadId: thread.id, details: true })
  await unhover()
  expect(popover()).toBeNull()
})

it('keeps the popover while the pointer crosses from the row into it, and leaves keyboard focus alone', async () => {
  vi.useFakeTimers()
  await mount()
  const composer = document.createElement('textarea')
  document.body.append(composer)
  composer.focus()
  await hover()
  // Leaving the row for the popover beside it: the pointer is in neither for a moment.
  await act(async () => { leaveRow(); await vi.advanceTimersByTimeAsync(60) })
  await act(async () => { pointer('pointerenter', popover()); await vi.advanceTimersByTimeAsync(300) })
  expect(popover()).not.toBeNull()
  // Moving off the chip but staying on the row keeps it too.
  await act(async () => { container.dispatchEvent(new MouseEvent('pointerenter')); await vi.advanceTimersByTimeAsync(300) })
  expect(popover()).not.toBeNull()
  expect(document.activeElement).toBe(composer)
  composer.remove()
})

it('pins the popover on click until Escape or a press elsewhere', async () => {
  vi.useFakeTimers()
  await mount()
  await act(async () => chip()!.click())
  expect(popover()).not.toBeNull()
  expect(chip()?.getAttribute('aria-expanded')).toBe('true')
  // Opened from the keyboard (a click with no pointer), it takes focus so arrows and Tab work from inside it.
  expect(document.activeElement).toBe(popover())
  await unhover()
  expect(popover()).not.toBeNull()
  await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  expect(popover()).toBeNull()
  await act(async () => chip()!.click())
  await act(async () => { document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })) })
  expect(popover()).toBeNull()
  // A press inside it is not "elsewhere".
  await act(async () => chip()!.click())
  await act(async () => { popover()!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })) })
  expect(popover()).not.toBeNull()
  await act(async () => chip()!.click())
  expect(popover()).toBeNull()
})

it('reviews a changed file chosen in the popover, and closes the review with Escape', async () => {
  vi.useFakeTimers()
  await mount()
  await hover()
  await act(async () => fileRow()!.click())
  expect(popover()).toBeNull()
  expect(useInboxChanges.getState().selectedPath).toEqual({ threadId: thread.id, path: 'src/a.ts' })
  const viewer = container.querySelector<HTMLElement>('[data-testid="inbox-change-viewer"]')!
  expect(viewer.textContent).toContain('new')
  expect(viewer.textContent).toContain('old')
  expect(viewer.textContent).toContain('Uncommitted changes against HEAD')
  await act(async () => viewer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(container.querySelector('[data-testid="inbox-change-viewer"]')).toBeNull()
})

it('opens a file from another thread in that thread, and drops the review when a file is opened from the tree', async () => {
  const other = { ...thread, id: 'ses_two', directory: '/home/me/other' }
  useWorkspace.setState({ inboxThreads: [thread, other], selectedInboxThreadId: thread.id })
  useInboxChanges.setState({ entries: { [inboxChangesKey(other.id)]: { value, loading: false, stale: false } } })
  const closeFile = vi.spyOn(useWorkspace.getState(), 'closeFile')
  useInboxChanges.getState().openFile(other.id, 'src/a.ts')
  expect(useWorkspace.getState().selectedInboxThreadId).toBe(other.id)
  expect(closeFile).toHaveBeenCalledWith(other.id)
  await render(viewerFor(other.id))
  expect(container.querySelector('[data-testid="inbox-change-viewer"]')).not.toBeNull()
  // The file tree's viewer would open beneath the review; the review gives way instead.
  await act(async () => useWorkspace.setState({ openFiles: { [other.id]: 'README.md' } }))
  expect(container.querySelector('[data-testid="inbox-change-viewer"]')).toBeNull()
  expect(useInboxChanges.getState().selectedPath).toBeNull()
})

it('does not bring a review back when the thread is visited again', async () => {
  useInboxChanges.setState({ entries: { [inboxChangesKey(thread.id)]: { value, loading: false, stale: false } } })
  await render(viewerFor(thread.id))
  await act(async () => useInboxChanges.getState().openFile(thread.id, 'src/a.ts'))
  expect(container.querySelector('[data-testid="inbox-change-viewer"]')).not.toBeNull()
  await act(async () => root.render(createElement(Fragment)))
  expect(useInboxChanges.getState().selectedPath).toBeNull()
})

it('shows no line for a checkout without changes or without Git', async () => {
  changes.mockResolvedValue({ ...value, fileCount: 0, additions: 0, deletions: 0, files: [] })
  await mount()
  expect(chip()).toBeNull()
  changes.mockResolvedValue({ available: false, reason: 'This folder is not a Git repository.', branch: null, worktree: null, additions: 0, deletions: 0, fileCount: 0 })
  await act(async () => useInboxChanges.getState().load(thread.id, false, true))
  expect(chip()).toBeNull()
  expect(container.textContent).toBe('')
})

it('distinguishes a failed read from zero changes, and recovers on the next read', async () => {
  vi.useFakeTimers()
  changes.mockRejectedValue(new Error('Git unavailable'))
  await mount()
  expect(chip()?.textContent).toContain('Changes unavailable')
  await act(async () => chip()!.click())
  expect(popover()?.querySelector('[role="alert"]')?.textContent).toContain('Git unavailable')
  expect(popover()?.textContent).not.toContain('No uncommitted changes.')
  changes.mockResolvedValue(value)
  await act(async () => useInboxChanges.getState().load(thread.id, true, true))
  expect(chip()?.textContent).toContain('1 file')
  expect(popover()?.querySelector('[role="alert"]')).toBeNull()
  expect(fileRow()).not.toBeNull()
})

it('says when a commit empties the list while it is open, and does not reopen on its own later', async () => {
  vi.useFakeTimers()
  await mount()
  await act(async () => chip()!.click())
  changes.mockResolvedValue({ ...value, fileCount: 0, additions: 0, deletions: 0, files: [] })
  await act(async () => useInboxChanges.getState().load(thread.id, true, true))
  expect(chip()).toBeNull()
  expect(popover()).toBeNull()
  changes.mockResolvedValue(value)
  await act(async () => useInboxChanges.getState().load(thread.id, true, true))
  expect(chip()).not.toBeNull()
  expect(popover()).toBeNull()
})

it('lists a bounded number of files and says how many it left out', async () => {
  vi.useFakeTimers()
  const files = Array.from({ length: CHANGES_LIST_LIMIT + 3 }, (_, n) => ({ path: `dir/file-${n}.ts`, status: 'untracked' as const, additions: 1, deletions: 0 }))
  changes.mockResolvedValue({ ...value, fileCount: files.length, additions: files.length, deletions: 0, uncounted: 4, files })
  await mount()
  await act(async () => chip()!.click())
  expect(document.body.querySelectorAll('[data-testid="inbox-changes-file"]')).toHaveLength(CHANGES_LIST_LIMIT)
  expect(popover()?.textContent).toContain('and 3 files more not shown')
  expect(popover()?.querySelector('[title*="Line counts leave out 4 files"]')).not.toBeNull()
})

it('keeps counts, file rows, and the open diff visible throughout a background refresh', async () => {
  vi.useFakeTimers()
  await mount()
  await act(async () => chip()!.click())
  const row = fileRow()
  await act(async () => row!.click())
  await act(async () => chip()!.click())
  const scroll = container.querySelector('[data-testid="chat-diff-scroll"]')
  const original = document.body.textContent
  let finishChanges!: (next: InboxChangesResponse) => void
  let finishDiff!: (next: InboxChangeDiff) => void
  changes.mockImplementationOnce(() => new Promise((resolve) => { finishChanges = resolve }))
  changeDiff.mockImplementationOnce(() => new Promise((resolve) => { finishDiff = resolve }))
  await act(async () => vi.advanceTimersByTimeAsync(10_500))
  expect(changes).toHaveBeenLastCalledWith({ threadId: thread.id, details: true })
  expect(useInboxChanges.getState().entries[inboxChangesKey(thread.id)]).toMatchObject({ loading: true, stale: false })
  expect(document.body.textContent).toBe(original)
  expect(document.body.querySelector('[data-stale]')).toBeNull()
  expect(document.body.querySelector('[role="status"]')).toBeNull()
  expect(fileRow()).not.toBeNull()
  expect(container.querySelector('[data-testid="chat-diff-scroll"]')).toBe(scroll)
  await act(async () => finishChanges({ ...value, additions: 3, files: [{ ...value.files![0]!, additions: 3 }] }))
  expect(document.body.textContent).toContain('+3')
  expect(document.body.textContent).toContain('old')
  expect(document.body.querySelector('[role="status"]')).toBeNull()
  expect(container.querySelector('[data-testid="chat-diff-scroll"]')).toBe(scroll)
  await act(async () => finishDiff({ path: 'src/a.ts', diff: '@@ -1 +1,3 @@\n-old\n+updated\n+more\n+lines', binary: false, truncated: false }))
  expect(document.body.textContent).toContain('updated')
})

it('marks cached counts stale only on failure and keeps them visible through retry', async () => {
  vi.useFakeTimers()
  await mount()
  await act(async () => chip()!.click())
  changes.mockRejectedValueOnce(new Error('Git unavailable'))
  await act(async () => useInboxChanges.getState().load(thread.id, true, true))
  expect(chip()?.getAttribute('data-stale')).toBe('true')
  expect(chip()?.textContent).toContain('+2')
  expect(fileRow()).not.toBeNull()
  expect(popover()?.querySelector('[role="alert"]')?.textContent).toContain('Git unavailable')
  expect(popover()?.querySelector('[role="alert"]')?.textContent).toContain('Showing the last result.')
  let finish!: (next: InboxChangesResponse) => void
  changes.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
  await act(async () => { void useInboxChanges.getState().load(thread.id, true, true) })
  expect(chip()?.getAttribute('data-stale')).toBe('true')
  expect(fileRow()).not.toBeNull()
  await act(async () => finish(value))
  expect(document.body.querySelector('[data-stale]')).toBeNull()
  expect(document.body.querySelector('[role="alert"]')).toBeNull()
})

it('does not poll while the window is hidden, and catches up when it is shown again', async () => {
  vi.useFakeTimers()
  const stop = useInboxChanges.getState().watch(thread.id)
  try {
    await useInboxChanges.getState().load(thread.id)
    changes.mockClear()
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(changes).not.toHaveBeenCalled()
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
    window.dispatchEvent(new Event('focus'))
    await vi.advanceTimersByTimeAsync(500)
    expect(changes).toHaveBeenCalledTimes(1)
  } finally {
    delete (document as { hidden?: boolean }).hidden
    stop()
  }
})

it('ignores an in-flight result after deleting a thread', async () => {
  let finish!: (value: InboxChangesResponse) => void
  changes.mockImplementation(() => new Promise((resolve) => { finish = resolve }))
  const loading = useInboxChanges.getState().load(thread.id)
  useWorkspace.setState({ inboxThreads: [] })
  useInboxChanges.getState().prune([])
  finish(value)
  await loading
  expect(useInboxChanges.getState().entries[inboxChangesKey(thread.id)]).toBeUndefined()
})


it('limits simultaneous loads to two and prioritizes a selected thread already queued', async () => {
  const ids = ['ses_a', 'ses_b', 'ses_c', 'ses_d']
  useWorkspace.setState({ inboxThreads: ids.map((id) => ({ ...thread, id, directory: `/home/me/${id}` })) })
  const finish = new Map<string, (value: InboxChangesResponse) => void>()
  const calls: string[] = []
  changes.mockImplementation((...args: unknown[]) => {
    const id = (args[0] as { threadId: string }).threadId
    calls.push(id)
    return new Promise((resolve) => finish.set(id, resolve))
  })
  const loads = ids.map((id) => useInboxChanges.getState().load(id))
  const details = useInboxChanges.getState().load('ses_d', true)
  expect(calls).toEqual(['ses_a', 'ses_b'])
  finish.get('ses_a')!(value)
  await vi.waitFor(() => expect(calls).toHaveLength(3))
  expect(calls[2]).toBe('ses_d')
  finish.get('ses_b')!(value)
  await vi.waitFor(() => expect(calls).toHaveLength(4))
  finish.get('ses_c')!(value)
  finish.get('ses_d')!(value)
  await Promise.all([...loads, details])
})

it('coalesces background refresh requests and rereads Git status on focus', async () => {
  vi.useFakeTimers()
  const stop = useInboxChanges.getState().watch(thread.id, true)
  try {
    await useInboxChanges.getState().load(thread.id, true)
    expect(changes).toHaveBeenCalledTimes(1)
    for (let n = 0; n < 10; n += 1) useInboxChanges.getState().scheduleRefresh(thread.id)
    expect(useInboxChanges.getState().entries[inboxChangesKey(thread.id)]?.stale).toBe(false)
    await vi.advanceTimersByTimeAsync(500)
    expect(changes).toHaveBeenCalledTimes(2)
    window.dispatchEvent(new Event('focus'))
    await vi.advanceTimersByTimeAsync(500)
    expect(changes).toHaveBeenCalledTimes(3)
    expect(changes).toHaveBeenLastCalledWith({ threadId: thread.id, details: true })
    await vi.advanceTimersByTimeAsync(10_500)
    expect(changes).toHaveBeenCalledTimes(4)
  } finally {
    stop()
    vi.useRealTimers()
  }
})


it('shares counts and requests between conversations and forks in the same checkout', async () => {
  useWorkspace.setState({ inboxThreads: [thread, { ...thread, id: 'ses_fork', forkedFrom: thread.id }] })
  await Promise.all([useInboxChanges.getState().load(thread.id), useInboxChanges.getState().load('ses_fork')])
  expect(changes).toHaveBeenCalledTimes(1)
  expect(inboxChangesKey(thread.id)).toBe(inboxChangesKey('ses_fork'))
})


it('keeps different checkouts and WSL distros separate even when their branch names match', async () => {
  useWorkspace.setState({ inboxThreads: [
    thread,
    { ...thread, id: 'ses_other', directory: '/home/me/other' },
    { ...thread, id: 'ses_wsl', target: { kind: 'wsl', distro: 'Ubuntu' } },
  ] })
  await Promise.all(['ses_one', 'ses_other', 'ses_wsl'].map((id) => useInboxChanges.getState().load(id)))
  expect(changes).toHaveBeenCalledTimes(3)
  expect(new Set(['ses_one', 'ses_other', 'ses_wsl'].map(inboxChangesKey)).size).toBe(3)
})


it('uses one polling schedule for staggered rows and a pane sharing a checkout', async () => {
  vi.useFakeTimers()
  useWorkspace.setState({ inboxThreads: [thread, { ...thread, id: 'ses_fork', forkedFrom: thread.id }] })
  const stops: Array<() => void> = []
  try {
    stops.push(useInboxChanges.getState().watch(thread.id))
    await useInboxChanges.getState().load(thread.id)
    await vi.advanceTimersByTimeAsync(2_000)
    stops.push(useInboxChanges.getState().watch('ses_fork'))
    await vi.advanceTimersByTimeAsync(2_000)
    stops.push(useInboxChanges.getState().watch(thread.id, true))
    await useInboxChanges.getState().load(thread.id, true)
    changes.mockClear()
    await vi.advanceTimersByTimeAsync(6_500)
    expect(changes).toHaveBeenCalledTimes(1)
    // Later-mounted rows and the pane must not start their own extra polls.
    await vi.advanceTimersByTimeAsync(5_000)
    expect(changes).toHaveBeenCalledTimes(1)
    stops.shift()!()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(changes).toHaveBeenCalledTimes(2)
  } finally {
    stops.forEach((stop) => stop())
  }
})

it('keeps a cached file list when a row asks for a summary refresh', async () => {
  const key = inboxChangesKey(thread.id)
  useInboxChanges.setState({ entries: { [key]: { value, loading: false, stale: false } } })
  changes.mockImplementation(async (...args: unknown[]) => {
    const { details } = args[0] as { details?: boolean }
    const { files: _files, ...summary } = value
    return details ? value : summary
  })
  await useInboxChanges.getState().load(thread.id, false, true)
  expect(changes).toHaveBeenLastCalledWith({ threadId: thread.id, details: true })
  expect(useInboxChanges.getState().entries[key]?.value?.files).toEqual(value.files)
})

it('accepts slow poll results instead of discarding them each time a timer fires', async () => {
  vi.useFakeTimers()
  const key = inboxChangesKey(thread.id)
  useInboxChanges.setState({ entries: { [key]: { value, loading: false, stale: false } } })
  const stop = useInboxChanges.getState().watch(thread.id, true)
  let finish!: (next: InboxChangesResponse) => void
  changes.mockImplementation(() => new Promise((resolve) => { finish = resolve }))
  try {
    await vi.advanceTimersByTimeAsync(30_500)
    expect(changes).toHaveBeenCalledTimes(1)
    expect(useInboxChanges.getState().entries[key]).toMatchObject({ loading: true, stale: false })
    finish({ ...value, additions: 5 })
    await useInboxChanges.getState().load(thread.id, true)
    expect(useInboxChanges.getState().entries[key]).toMatchObject({ loading: false, stale: false, value: { additions: 5 } })
    expect(changes).toHaveBeenCalledTimes(1)
  } finally {
    stop()
  }
})

const tab = (name: 'browser' | 'files' | 'changes' | 'tools' | 'terminal'): HTMLButtonElement | null => container.querySelector(`[data-testid="inbox-sidebar-tab-${name}"]`)
const tabNames = (scope: ParentNode = container): string[] => Array.from(scope.querySelectorAll<HTMLElement>('[role="tab"][data-tab]')).map((item) => item.dataset.tab ?? '')
const changesPanel = (): HTMLElement | null => container.querySelector('[data-testid="inbox-changes-panel"]')
const sidebar = (): Promise<void> => render(createElement(InboxSidebar, { session, threadId: thread.id }), viewerFor(thread.id))

it('offers Files, Terminal and To Do, then the pinned Changes and Tools, in the activity bar for an open thread, starting on Files', async () => {
  await sidebar()
  expect(tabNames()).toEqual(['files', 'terminal', 'todo', 'side', 'changes', 'tools'])
  expect(tab('files')?.getAttribute('aria-label')).toBe('Files')
  // The bar is the last thing on the right, beside the resizable panel.
  const bar = container.querySelector('[data-testid="inbox-activity-bar"]')!
  expect(bar.previousElementSibling?.getAttribute('data-testid')).toBe('inbox-sidebar-frame')
  expect(tab('files')?.getAttribute('aria-selected')).toBe('true')
  expect(tab('changes')?.getAttribute('aria-selected')).toBe('false')
  expect(container.querySelector('[data-testid="file-tree-panel"]')?.textContent).toContain('README.md')
  expect(changesPanel()).toBeNull()
})

it('shows the changes on the Changes tab, the same view as the popover, and reviews a file chosen there', async () => {
  await sidebar()
  await act(async () => tab('changes')!.click())
  expect(tab('changes')?.getAttribute('aria-selected')).toBe('true')
  expect(changesPanel()?.textContent).toContain('main')
  // How many files there are is on the view's icon.
  expect(tab('changes')?.getAttribute('aria-label')).toContain('1')
  expect(changesPanel()?.textContent).toContain('Uncommitted, against HEAD')
  expect(changes).toHaveBeenLastCalledWith({ threadId: thread.id, details: true })
  // One activity bar, whichever view is shown.
  expect(container.querySelectorAll('[role="tab"]')).toHaveLength(6)
  const row = changesPanel()!.querySelector<HTMLButtonElement>('[data-testid="inbox-changes-file"]')!
  expect(row.getAttribute('aria-selected')).toBe('false')
  await act(async () => row.click())
  expect(useInboxChanges.getState().selectedPath).toEqual({ threadId: thread.id, path: 'src/a.ts' })
  expect(container.querySelector('[data-testid="inbox-change-viewer"]')?.textContent).toContain('new')
  // The file under review is the one chosen in the list.
  expect(changesPanel()!.querySelector('[data-testid="inbox-changes-file"]')?.getAttribute('aria-selected')).toBe('true')
  // The review stays while the tab changes; it is a file from the tree that replaces it.
  await act(async () => tab('files')!.click())
  expect(container.querySelector('[data-testid="inbox-change-viewer"]')).not.toBeNull()
})

it('says the folder is gone for a thread whose worktree was deleted, and asks nothing of it', async () => {
  const worktree = { repository: '/home/me/app', root: '/home/me/.mde/worktrees/app-abc/1a2b3c4d', branch: 'mde/1a2b3c4d', base: 'main' }
  useWorkspace.setState({ inboxThreads: [{ ...thread, worktree, worktreeRemovedAt: 5 }] })
  const list = (window as unknown as { api: { files: { list: ReturnType<typeof vi.fn> } } }).api.files.list
  list.mockClear()
  changes.mockClear()
  await sidebar()
  const panel = (): HTMLElement | null => container.querySelector('[data-testid="inbox-deleted-worktree-panel"]')
  expect(panel()?.textContent).toContain('No files to show.')
  expect(container.querySelector('[data-testid="file-tree-panel"]')).toBeNull()
  await act(async () => tab('changes')!.click())
  expect(panel()?.textContent).toContain('No changes to show.')
  expect(panel()?.textContent).toContain('mde/1a2b3c4d')
  expect(changesPanel()).toBeNull()
  // The terminal is the Inbox's own, not the thread's, so it stays.
  await act(async () => tab('terminal')!.click())
  expect(panel()).toBeNull()
  expect(list).not.toHaveBeenCalled()
  expect(changes).not.toHaveBeenCalled()
})

it('keeps the file tree mounted behind Changes, so it comes back as it was', async () => {
  await sidebar()
  const tree = container.querySelector('[data-testid="file-tree-panel"]')
  await act(async () => tab('changes')!.click())
  expect(container.querySelector('[data-testid="file-tree-panel"]')).toBe(tree)
  expect(tree?.closest('[data-testid="inbox-files-panel"]')?.className).toContain('hidden')
  await act(async () => tab('files')!.click())
  expect(container.querySelector('[data-testid="file-tree-panel"]')).toBe(tree)
  expect(tree?.closest('[data-testid="inbox-files-panel"]')?.className).toContain('contents')
  expect(changesPanel()).toBeNull()
})

it('counts the changed files on the tab without opening it, and reads Git for just this thread', async () => {
  await sidebar()
  expect(tab('changes')?.textContent).toContain('1')
  expect(tab('changes')?.getAttribute('aria-label')).toBe('Changes, 1 file changed')
  expect(changes).toHaveBeenCalledTimes(1)
  expect(changes).toHaveBeenCalledWith({ threadId: thread.id, details: false })
})

it('moves between the views with the arrow keys, Home and End', async () => {
  await sidebar()
  const key = (name: string): Promise<void> => act(async () => { container.querySelector('[data-testid="inbox-activity-bar"] [role="tablist"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })) })
  expect(container.querySelector('[data-testid="inbox-activity-bar"] [role="tablist"]')?.getAttribute('aria-orientation')).toBe('vertical')
  await key('ArrowDown')
  expect(tab('terminal')?.getAttribute('aria-selected')).toBe('true')
  expect(document.activeElement).toBe(tab('terminal'))
  await key('ArrowDown')
  expect(useInboxChanges.getState().tab).toBe('todo')
  await key('ArrowDown')
  expect(useInboxChanges.getState().tab).toBe('side')
  await key('ArrowDown')
  expect(useInboxChanges.getState().tab).toBe('changes')
  await key('ArrowDown')
  expect(useInboxChanges.getState().tab).toBe('tools')
  expect(tab('browser')).toBeNull()
  // The ends are joined, as in any set of tabs.
  await key('ArrowDown')
  expect(useInboxChanges.getState().tab).toBe('files')
  await key('ArrowUp')
  expect(tab('tools')?.getAttribute('aria-selected')).toBe('true')
  expect(document.activeElement).toBe(tab('tools'))
  await key('End')
  expect(useInboxChanges.getState().tab).toBe('tools')
  await key('Home')
  expect(useInboxChanges.getState().tab).toBe('files')
  // Moving only switches views; it never hides the sidebar.
  await key('Home')
  expect(useWorkspace.getState().fileTreeCollapsed).toBe(false)
})

it('hides the sidebar when the view already shown is chosen again, and opens it on any view, as in VS Code', async () => {
  await sidebar()
  await act(async () => tab('files')!.click())
  expect(useWorkspace.getState().fileTreeCollapsed).toBe(true)
  expect(container.querySelector('[data-testid="inbox-sidebar-frame"]')).toBeNull()
  // Hidden, the bar stays, and no view is marked as shown.
  expect(tabNames()).toEqual(['files', 'terminal', 'todo', 'side', 'changes', 'tools'])
  expect(container.querySelector('[role="tab"][aria-selected="true"]')).toBeNull()
  await act(async () => tab('changes')!.click())
  expect(useWorkspace.getState().fileTreeCollapsed).toBe(false)
  expect(tab('changes')?.getAttribute('aria-selected')).toBe('true')
  expect(changesPanel()).not.toBeNull()
  await act(async () => sidebarToggle().click())
  expect(changesPanel()).toBeNull()
  await act(async () => sidebarToggle().click())
  expect(changesPanel()).not.toBeNull()
})

const sidebarToggle = (): HTMLButtonElement =>
  container.querySelector<HTMLButtonElement>('[data-testid="inbox-activity-bar"] [data-testid="inbox-sidebar-toggle"]:last-child')!

it.each([false, true])('opens Files on the first click in a narrow window (collapsed %s)', async (fileTreeCollapsed) => {
  useWorkspace.setState({ fileTreeCollapsed })
  useInboxRoom.getState().measure(700, true)
  await sidebar()
  expect(sidebarToggle().getAttribute('aria-label')).toBe('Show the sidebar')
  expect(sidebarToggle().getAttribute('aria-expanded')).toBe('false')
  await act(async () => sidebarToggle().click())
  expect(tab('files')?.getAttribute('aria-selected')).toBe('true')
  expect(sidebarToggle().title).toBe('Hide the sidebar (F10)')
  expect(sidebarToggle().getAttribute('aria-expanded')).toBe('true')
  await act(async () => sidebarToggle().click())
  expect(container.querySelector('[data-testid="inbox-sidebar-frame"]')).toBeNull()
})

it.each([
  { platform: 'darwin', first: true },
  { platform: 'win32', first: false },
  { platform: 'linux', first: false }
] as const)('has the sidebar button above the views only on a Mac ($platform)', async ({ platform, first }) => {
  const before = useWorkspace.getState().platform
  useWorkspace.setState({ platform: { platform, isWindows: platform === 'win32' } })
  try {
    await sidebar()
    for (const open of [true, false]) {
      expect(sidebarToggle().getAttribute('aria-expanded')).toBe(String(open))
      const views = container.querySelector('[data-testid="inbox-activity-bar"] [role="tablist"]')!
      const follows = Boolean(sidebarToggle().compareDocumentPosition(views) & Node.DOCUMENT_POSITION_FOLLOWING)
      expect(follows).toBe(first)
      if (open) await act(async () => sidebarToggle().click())
    }
  } finally {
    useWorkspace.setState({ platform: before })
  }
})

it('refreshes the Changes tab by hand, and keeps the list while it does', async () => {
  await sidebar()
  await act(async () => tab('changes')!.click())
  changes.mockClear()
  let finish!: (next: InboxChangesResponse) => void
  changes.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
  await act(async () => { container.querySelector<HTMLButtonElement>('[aria-label="Refresh changes"]')!.click() })
  expect(changes).toHaveBeenCalledWith({ threadId: thread.id, details: true })
  expect(changesPanel()!.querySelector('[data-testid="inbox-changes-file"]')).not.toBeNull()
  expect(container.querySelector<HTMLButtonElement>('[aria-label="Refresh changes"]')?.disabled).toBe(true)
  await act(async () => finish({ ...value, additions: 9 }))
  expect(changesPanel()?.textContent).toContain('+9')
})

it('offers only Files, Terminal and To Do for a new thread, which has no changes yet, and only the bar for a collapsed sidebar', async () => {
  await render(createElement(InboxSidebar, { session }))
  expect(tabNames()).toEqual(['files', 'terminal', 'todo'])
  expect(container.querySelector('[data-testid="file-tree-panel"]')).not.toBeNull()
  expect(changes).not.toHaveBeenCalled()
  // A choice of Changes made for a thread does not leave the new-thread page without a panel.
  useInboxChanges.setState({ tab: 'changes' })
  await render(createElement(InboxSidebar, { session }))
  expect(tab('files')?.getAttribute('aria-selected')).toBe('true')
  expect(changesPanel()).toBeNull()
  useInboxChanges.setState({ tab: 'files' })
  useWorkspace.setState({ fileTreeCollapsed: true })
  await render(createElement(InboxSidebar, { session }))
  expect(tabNames()).toEqual(['files', 'terminal', 'todo'])
  expect(container.querySelector('[data-testid="file-tree-panel"]')).toBeNull()
  expect(changes).not.toHaveBeenCalled()
  useWorkspace.setState({ fileTreeCollapsed: false })
})

it('lists the changes on the Changes tab even when the thread list does not show them', async () => {
  useInboxChanges.setState({ sidebarChanges: false })
  await sidebar()
  await act(async () => tab('changes')!.click())
  expect(changesPanel()?.querySelectorAll('[data-testid="inbox-changes-file"]')).toHaveLength(1)
})

const terminalPanel = (): HTMLElement | null => container.querySelector('[data-testid="inbox-terminal-panel"]')

it('shows the terminal on the Terminal tab under its title, and keeps the file tree behind it', async () => {
  await sidebar()
  const tree = container.querySelector('[data-testid="file-tree-panel"]')
  await act(async () => tab('terminal')!.click())
  expect(tab('terminal')?.getAttribute('aria-selected')).toBe('true')
  expect(terminalPanel()?.querySelector('[data-testid="inbox-terminal-stub"]')).not.toBeNull()
  // The view has its name at the top like any other, and the terminal's tabs and actions in the row below.
  expect(terminalPanel()?.querySelector('h2')?.textContent).toBe('Terminal')
  expect(terminalPanel()?.querySelector('[data-testid="terminal-sidebar-header"] [data-testid="terminal-place-menu"]')).not.toBeNull()
  expect(container.querySelector('[data-testid="file-tree-panel"]')).toBe(tree)
  expect(tree?.closest('[data-testid="inbox-files-panel"]')?.className).toContain('hidden')
  expect(changesPanel()).toBeNull()
  await act(async () => tab('files')!.click())
  expect(terminalPanel()).toBeNull()
})

it('shows the terminal for a new thread too: it belongs to no thread', async () => {
  await render(createElement(InboxSidebar, { session }))
  await act(async () => tab('terminal')!.click())
  expect(terminalPanel()?.querySelector('[data-testid="inbox-terminal-stub"]')).not.toBeNull()
  expect(tabNames()).toEqual(['files', 'terminal', 'todo'])
  expect(changes).not.toHaveBeenCalled()
})

it('keeps the Terminal icon while the terminal is elsewhere: marked with where, it shows and hides it there', async () => {
  const place = useTerminalPlace
  useWorkspace.setState({ platform: { platform: 'darwin', isWindows: false } })
  place.setState({ placement: 'sidebar', bottomHidden: false, dropped: false, full: false })
  await sidebar()
  await act(async () => tab('terminal')!.click())
  await act(async () => void terminalPanel()!.querySelector('[data-testid="terminal-place-menu"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(document.querySelector('[data-testid="terminal-place-sidebar"]')?.getAttribute('aria-current')).toBe('true')
  await act(async () => document.querySelector<HTMLElement>('[data-testid="terminal-place-bottom"]')!.click())
  expect(place.getState()).toMatchObject({ placement: 'bottom', bottomHidden: false })
  // No placeholder: the sidebar is back on its files, and the icon says where the terminal went.
  expect(terminalPanel()).toBeNull()
  expect(container.querySelector('[data-testid="inbox-sidebar-terminal-where"]')?.getAttribute('data-where')).toBe('bottom')
  expect(tab('terminal')?.getAttribute('aria-selected')).toBe('false')
  expect(tab('terminal')?.getAttribute('aria-label')).toBe('Terminal, in the bottom panel, shown')
  await act(async () => tab('terminal')!.click())
  expect(place.getState().bottomHidden).toBe(true)
  expect(terminalPanel()).toBeNull()
  expect(tab('terminal')?.title).toBe('Show the terminal, in the bottom panel (F11)')
  await act(async () => tab('terminal')!.click())
  expect(place.getState().bottomHidden).toBe(false)
  // An agent's terminal that arrives while it is hidden puts a dot on the icon until it is shown.
  await act(async () => place.getState().hide())
  expect(container.querySelector('[data-testid="inbox-sidebar-terminal-news"]')).toBeNull()
  await act(async () => useInboxTerminal.setState({ agentArrivals: useInboxTerminal.getState().agentArrivals + 1 }))
  expect(container.querySelector('[data-testid="inbox-sidebar-terminal-news"]')).not.toBeNull()
  await act(async () => tab('terminal')!.click())
  expect(container.querySelector('[data-testid="inbox-sidebar-terminal-news"]')).toBeNull()
  await act(async () => place.getState().place('sidebar'))
  expect(terminalPanel()?.querySelector('[data-testid="inbox-terminal-stub"]')).not.toBeNull()
  expect(container.querySelector('[data-testid="inbox-sidebar-terminal-where"]')).toBeNull()
})

it('takes the keyboard to the terminal when the tab is clicked, but not when it is reached from the keyboard', async () => {
  vi.mocked(focusInboxTerminalWhenShown).mockClear()
  await sidebar()
  await act(async () => tab('terminal')!.click())
  expect(focusInboxTerminalWhenShown).not.toHaveBeenCalled()
  await act(async () => tab('files')!.click())
  await act(async () => { tab('terminal')!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })) })
  expect(focusInboxTerminalWhenShown).toHaveBeenCalledTimes(1)
})

it('titles every view, keeps only its own buttons in a footer, and keeps the toggle outside the tab list', async () => {
  useInboxChat.setState({ threads: {} })
  await sidebar()
  for (const [name, title] of [['changes', 'Changes'], ['tools', 'Tools'], ['terminal', 'Terminal'], ['files', 'Files']] as const) {
    await act(async () => tab(name)!.click())
    const frame = container.querySelector('[data-testid="inbox-sidebar-frame"]')!
    const visible = Array.from(frame.querySelectorAll<HTMLElement>('aside')).filter((item) => item.closest('.hidden') === null)
    expect(visible).toHaveLength(1)
    expect(visible[0]!.textContent).toContain(title)
    expect(frame.querySelector('[aria-label="Collapse files"]')).toBeNull()
    const footers = Array.from(frame.querySelectorAll<HTMLElement>('[data-testid="sidebar-footer"]')).filter((item) => item.closest('.hidden') === null)
    // No view has a sidebar footer: Changes keeps its buttons at the foot of its own view, as in the peek, Tools has
    // none, Files keeps Refresh by its title and Terminal its own header.
    expect(footers).toHaveLength(0)
  }
  const bar = container.querySelector('[data-testid="inbox-activity-bar"]')!
  expect(Array.from(bar.querySelectorAll('button:not([role="tab"])'))).toEqual([sidebarToggle()])
  expect(bar.querySelector('[data-testid="inbox-sidebar-float"]')).toBeNull()
})

it('puts every panel in the resizable frame, and leaves only the bar when hidden', async () => {
  await sidebar()
  expect(container.querySelector('[data-testid="inbox-sidebar-frame"] [data-testid="file-tree-panel"]')).not.toBeNull()
  await act(async () => tab('terminal')!.click())
  expect(container.querySelector('[data-testid="inbox-sidebar-frame"] [data-testid="inbox-terminal-panel"]')).not.toBeNull()
  useWorkspace.setState({ fileTreeCollapsed: true })
  await sidebar()
  expect(container.querySelector('[data-testid="inbox-sidebar-frame"]')).toBeNull()
  expect(container.querySelector('[data-testid="inbox-activity-bar"]')).not.toBeNull()
  useWorkspace.setState({ fileTreeCollapsed: false })
})

describe('Tools tab', () => {
  const toolPart = (id: string, name: string, input: unknown, extra: Partial<Extract<ChatPart, { kind: 'tool' }>> = {}): ChatPart =>
    ({ kind: 'tool', id, name, status: 'completed', input: JSON.stringify(input), ...extra })
  const conversation: ChatMessage[] = [
    { kind: 'user', id: 'msg_1', time: 1, text: 'Fix the build' },
    {
      kind: 'assistant', id: 'msg_2', time: 2, agent: 'build', model: { id: 'm', providerId: 'p' }, completed: true, parts: [
        toolPart('t1', 'read', { filePath: '/home/me/app/src/a.ts' }, { output: 'line one', durationMs: 12 }),
        toolPart('t2', 'bash', { command: 'npm test' }, { status: 'error', error: 'Tests failed' }),
        toolPart('t3', 'github_search_issues', { query: 'flaky' }, { output: '{"total":2}' }),
      ],
    },
  ]
  const toolsPanel = (): HTMLElement | null => container.querySelector('[data-testid="inbox-tools-panel"]')
  const rowIds = (): string[] => Array.from(toolsPanel()?.querySelectorAll('li[data-testid^="inbox-tool-"]') ?? []).map((item) => item.getAttribute('data-testid')!.slice('inbox-tool-'.length))
  const seed = (messages: ChatMessage[], older: string | null = null): void => {
    useInboxChat.setState({ threads: { [thread.id]: { messages, older, running: false, loading: false, loadingOlder: false, error: null, requests: { permissions: [], forms: [] }, live: [], usage: null, revert: null, notice: null, pending: [], compactionHeld: false, goal: null } } })
    useInboxMcp.setState({ entries: { [mcpKey(thread.target, thread.directory)]: { state: 'ready', servers: [], names: ['github'], busy: {}, rowError: {}, loadedAt: 1 } } } as never)
  }
  afterEach(() => {
    useInboxChat.setState({ threads: {} })
    useInboxMcp.setState({ entries: {} } as never)
    useInboxView.setState({ toolTurns: false })
    localStorage.removeItem('mde.inbox-tool-turns')
  })

  it('counts the calls on the tab and lists them one after another', async () => {
    seed(conversation)
    await sidebar()
    expect(container.querySelector('[data-testid="inbox-sidebar-count-tools"]')?.textContent).toBe('3')
    await act(async () => tab('tools')!.click())
    expect(toolsPanel()).not.toBeNull()
    expect(toolsPanel()?.querySelector('[data-testid="inbox-tools-flat"]')).not.toBeNull()
    expect(toolsPanel()?.querySelector('[data-testid="inbox-tool-turn-msg_1"]')).toBeNull()
    // Commands and MCP calls by default; the file read shows with All.
    expect(container.querySelector('[data-testid="inbox-tools-filter-actions"]')?.getAttribute('aria-checked')).toBe('true')
    expect(rowIds()).toEqual(['t2', 't3'])
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="inbox-tools-filter-all"]')!.click())
    expect(rowIds()).toEqual(['t1', 't2', 't3'])
    expect(toolsPanel()?.querySelector('[data-testid="inbox-tool-t1"]')?.textContent).toContain('src/a.ts')
    expect(toolsPanel()?.querySelector('[data-testid="inbox-tool-t3"]')?.textContent).toContain('github')
    expect(toolsPanel()?.querySelector('[data-testid="inbox-tool-t2"]')?.hasAttribute('data-failed')).toBe(true)
  })

  it('marks the calls the tool reviewer let through or the person answered, with the reason in the opened row', async () => {
    seed(conversation)
    useInboxChat.setState((state) => ({ threads: { [thread.id]: { ...state.threads[thread.id]!, requests: {
      permissions: [], forms: [],
      reviewedCalls: { t3: { reason: 'Searches public issues.', by: 'model', model: 'm', ms: 1_200 } },
      answeredCalls: { t2: 'reject' },
    } } } }))
    useInboxChanges.setState({ tab: 'tools' })
    await sidebar()
    const mark = (id: string) => container.querySelector(`[data-testid="inbox-tool-${id}"] [data-testid="chat-review-badge"]`)
    expect(mark('t3')?.textContent).toBe('Reviewed')
    expect(mark('t2')?.textContent).toBe('Rejected by you')
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="inbox-tools-filter-all"]')!.click())
    expect(mark('t1')).toBeNull()
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="inbox-tool-t3"] button')!.click())
    expect(container.querySelector('[data-testid="inbox-tool-t3"] [data-testid="inbox-tool-review-reason"]')?.textContent).toBe('Reviewer: Searches public issues.')
  })

  it('narrows to MCP calls or failures, searches, and opens a call onto its input and output', async () => {
    seed(conversation)
    useInboxChanges.setState({ tab: 'tools' })
    await sidebar()
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="inbox-tools-filter-mcp"]')!.click())
    expect(rowIds()).toEqual(['t3'])
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="inbox-tools-filter-failed"]')!.click())
    expect(rowIds()).toEqual(['t2'])
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="inbox-tools-filter-all"]')!.click())
    const search = container.querySelector<HTMLInputElement>('[data-testid="inbox-tools-search"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'nothing like it')
      search.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(rowIds()).toEqual([])
    expect(container.querySelector('[data-testid="inbox-tools-empty"]')?.textContent).toContain('No tool calls match')
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Clear search"]')!.click())
    expect(rowIds()).toEqual(['t1', 't2', 't3'])
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="inbox-tool-t2"] button')!.click())
    const detail = container.querySelector('[data-testid="inbox-tool-t2"] [data-testid="inbox-tool-detail"]')
    expect(detail?.textContent).toContain('npm test')
    expect(detail?.textContent).toContain('Tests failed')
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="inbox-tool-t1"] button')!.click())
    expect(container.querySelector('[data-testid="inbox-tool-t1"] [data-testid="inbox-tool-output"]')?.textContent).toBe('line one')
  })

  it('shows the messages the calls answered when asked, and remembers it', async () => {
    seed(conversation)
    useInboxChanges.setState({ tab: 'tools' })
    await sidebar()
    const toggle = container.querySelector<HTMLButtonElement>('[data-testid="inbox-tools-turns"]')!
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    await act(async () => toggle.click())
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    expect(toolsPanel()?.querySelector('[data-testid="inbox-tool-turn-msg_1"]')?.textContent).toContain('Fix the build')
    expect(toolsPanel()?.querySelector('[data-testid="inbox-tools-flat"]')).toBeNull()
    expect(rowIds()).toEqual(['t2', 't3'])
    expect(localStorage.getItem('mde.inbox-tool-turns')).toBe('on')
  })

  it('shows an icon and what each call did, not the kind of call', async () => {
    const execute = toolPart('t4', 'execute', { code: '' }, { calls: [{ tool: 'github.search', status: 'completed', input: '{}' }] })
    seed([conversation[0]!, { ...(conversation[1] as Extract<ChatMessage, { kind: 'assistant' }>), parts: [...(conversation[1] as Extract<ChatMessage, { kind: 'assistant' }>).parts, execute] }])
    useInboxChanges.setState({ tab: 'tools' })
    await sidebar()
    const row = (id: string): string => toolsPanel()!.querySelector(`[data-testid="inbox-tool-${id}"] button`)!.textContent ?? ''
    expect(row('t2')).toContain('npm test')
    expect(row('t2')).not.toContain('Shell')
    expect(row('t4')).not.toContain('Code Mode')
    // A direct MCP call keeps its tool's name: that is what it did.
    expect(row('t3')).toContain('github.search_issues')
    expect(row('t3')).toContain('query: flaky')
    // Every row says it in the same code type, with nothing in a chip or in the plain type of a heading.
    const rows = Array.from(toolsPanel()!.querySelectorAll('li[data-testid^="inbox-tool-"] button'))
    expect(rows.every((item) => item.querySelector('.inbox-code-font [data-testid="inbox-tool-name"], .inbox-code-font[data-testid="shell-steps"]'))).toBe(true)
    expect(rows.some((item) => item.querySelector('.font-medium'))).toBe(false)
    expect(toolsPanel()!.querySelector('[data-testid="inbox-tool-t2"] button')!.getAttribute('title')).toBe('Shell: npm test')
  })

  it('lists a command as its steps, with a leading cd folded into where it ran', async () => {
    const shell = (id: string, command: string): ChatPart => toolPart(id, 'bash', { command })
    seed([conversation[0]!, {
      ...(conversation[1] as Extract<ChatMessage, { kind: 'assistant' }>),
      parts: [
        shell('s1', `cd ${thread.directory} && npm test`),
        shell('s2', 'cd /tmp && rm -rf build && ls'),
        shell('s3', 'a && b && c && d && e && f'),
      ],
    }])
    useInboxChanges.setState({ tab: 'tools' })
    await sidebar()
    const row = (id: string): HTMLElement => toolsPanel()!.querySelector<HTMLElement>(`[data-testid="inbox-tool-${id}"] button`)!
    const steps = (id: string): string[] => Array.from(row(id).querySelectorAll('[data-testid="shell-step"]')).map((item) => item.textContent ?? '')
    // The cd into the thread's own folder says nothing, so it goes.
    expect(steps('s1')).toEqual(['npm test'])
    expect(row('s1').querySelector('[data-testid="shell-place"]')).toBeNull()
    expect(row('s1').getAttribute('title')).toBe(`Shell: cd ${thread.directory} && npm test`)
    // One that leaves it is marked, and each step has its line.
    expect(row('s2').querySelector('[data-testid="shell-place"]')!.getAttribute('data-status')).toBe('outside')
    expect(row('s2').querySelector('[data-testid="shell-place"]')!.textContent).toBe('in /tmp')
    expect(steps('s2')).toEqual(['rm -rf build', '&&ls'])
    // A long chain shows three steps and how many more.
    expect(steps('s3')).toEqual(['a', '&&b', '&&c'])
    expect(row('s3').textContent).toContain('+3 more')
  })

  it('folds a turn, and offers to load earlier messages when the start is not loaded', async () => {
    seed(conversation, 'cursor')
    const loadOlder = vi.fn(async () => undefined)
    useInboxChat.setState({ loadOlder })
    useInboxChanges.setState({ tab: 'tools' })
    useInboxView.setState({ toolTurns: true })
    await sidebar()
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="inbox-tool-turn-msg_1"] > button')!.click())
    expect(rowIds()).toEqual([])
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="inbox-tools-load-older"]')!.click())
    expect(loadOlder).toHaveBeenCalledWith(thread.id)
  })

  it('offers every call when the default view has none of its own', async () => {
    seed([conversation[0]!, { ...(conversation[1] as Extract<ChatMessage, { kind: 'assistant' }>), parts: [toolPart('t1', 'read', { filePath: '/home/me/app/a.ts' })] }])
    useInboxChanges.setState({ tab: 'tools' })
    await sidebar()
    expect(rowIds()).toEqual([])
    expect(container.querySelector('[data-testid="inbox-tools-empty"]')?.textContent).toContain('No commands or MCP calls yet')
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="inbox-tools-show-all"]')!.click())
    expect(rowIds()).toEqual(['t1'])
  })

  it('says when there are no calls yet', async () => {
    seed([{ kind: 'user', id: 'msg_1', time: 1, text: 'Hi' }])
    useInboxChanges.setState({ tab: 'tools' })
    await sidebar()
    expect(container.querySelector('[data-testid="inbox-tools-empty"]')?.textContent).toContain('No tool calls yet')
    expect(container.querySelector('[data-testid="inbox-sidebar-count-tools"]')).toBeNull()
  })
})

describe('Subagents tab', () => {
  const seed = (parts: ChatPart[]): void => {
    useInboxChat.setState({ threads: { [thread.id]: { messages: [{ kind: 'assistant', id: 'msg_2', time: 2, agent: 'build', model: { id: 'm', providerId: 'p' }, completed: true, parts }], older: null, running: false, loading: false, loadingOlder: false, error: null, requests: { permissions: [], forms: [] }, live: [], usage: null, revert: null, notice: null, pending: [], compactionHeld: false, goal: null } } })
  }
  afterEach(() => {
    useInboxChat.setState({ threads: {} })
    useInboxView.setState({ pinned: ['changes', 'tools'] })
    useSubagentNav.setState({ stacks: {}, ahead: null })
  })

  it('pinned, counts the subagents on the bar and opens one from its row', async () => {
    useInboxView.setState({ pinned: ['subagents'] })
    seed([{ kind: 'tool', id: 's1', name: 'subagent', status: 'completed', input: JSON.stringify({ agent: 'general', description: 'Write a haiku', prompt: 'A haiku.' }), output: 'Silent server hums', subagent: { sessionId: 'ses_s1' }, durationMs: 2000 }])
    await sidebar()
    expect(container.querySelector('[data-testid="inbox-sidebar-count-subagents"]')?.textContent).toBe('1')
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="inbox-sidebar-tab-subagents"]')!.click())
    const panel = container.querySelector('[data-testid="inbox-subagents-panel"]')!
    expect(panel.textContent).toContain('Subagents')
    const row = panel.querySelector<HTMLButtonElement>('[data-testid="inbox-subagent-s1"]')!
    expect(row.textContent).toContain('Write a haiku')
    expect(row.textContent).toContain('General subagent')
    expect(row.textContent).toContain('2s')
    await act(async () => row.click())
    expect(useSubagentNav.getState().stacks[thread.id]?.map((crumb) => crumb.sessionId)).toEqual(['ses_s1'])
    // The open one is marked in the list.
    expect(row.getAttribute('aria-current')).toBe('true')
  })

  const subagent = (id: string, extra: Partial<Extract<ChatPart, { kind: 'tool' }>> = {}): ChatPart => ({
    kind: 'tool', id, name: 'subagent', status: 'completed', input: JSON.stringify({ agent: 'general', description: `Task ${id}` }), output: 'Done.', durationMs: 2000,
    subagent: { sessionId: `ses_${id}`, model: { id: 'qwen3-coder', providerId: 'cluster', variant: 'high' } }, ...extra,
  })
  const running = { status: 'running' as const, output: undefined, durationMs: undefined, startedAt: Date.now() }
  const find = <T extends HTMLElement = HTMLElement>(id: string): T | null => container.querySelector<T>(`[data-testid="${id}"]`)

  it('says which model does it and where, and stops one from its row', async () => {
    useInboxView.setState({ pinned: ['subagents'] })
    useInboxChanges.setState({ tab: 'subagents' })
    const stopSubagent = vi.fn<(req: unknown) => Promise<void>>().mockRejectedValueOnce(new Error('OpenCode did not answer.')).mockResolvedValue(undefined)
    const api = (window as unknown as { api: { chat: object } }).api
    vi.stubGlobal('api', { ...api, chat: { ...api.chat, stopSubagent } })
    try {
      seed([subagent('run', running), subagent('end')])
      await sidebar()
      expect(find('inbox-subagent-run')!.querySelector('[data-testid="inbox-subagent-model"]')!.textContent).toBe('qwen3-coder high · cluster')
      expect(find('inbox-subagent-run')!.textContent).toContain('Working')
      expect(find('inbox-subagent-end')!.querySelector('[data-testid="inbox-subagent-state"]')).toBeNull()
      // Only one at work can be stopped. A failure says so and leaves the button.
      expect(find('inbox-subagent-stop-end')).toBeNull()
      await act(async () => find('inbox-subagent-stop-run')!.click())
      expect(stopSubagent).toHaveBeenCalledWith({ threadId: thread.id, sessionId: 'ses_run' })
      expect(find('inbox-subagents-list')!.querySelector('[role="alert"]')!.textContent).toBe('OpenCode did not answer.')
      await act(async () => find('inbox-subagent-stop-run')!.click())
      expect(find('inbox-subagents-list')!.querySelector('[role="alert"]')).toBeNull()
      expect(find('inbox-subagent-run')!.textContent).toContain('Stopping…')
      expect(find('inbox-subagent-stop-run')).toBeNull()
      // Stopping is no click on the row.
      expect(useSubagentNav.getState().stacks[thread.id]).toBeUndefined()
    } finally {
      vi.stubGlobal('api', api)
    }
  })

  it('goes to what a subagent asks rather than over it, and puts that one first', async () => {
    useInboxView.setState({ pinned: ['subagents'] })
    useInboxChanges.setState({ tab: 'subagents' })
    seed([subagent('run', running), subagent('ask', running)])
    useInboxChat.setState((state) => ({ threads: { [thread.id]: { ...state.threads[thread.id]!, requests: { permissions: [{ id: 'per_1', subagent: { sessionId: 'ses_ask' } } as never], forms: [] } } } }))
    await sidebar()
    expect(Array.from(container.querySelectorAll('[data-subagent-row]')).map((row) => row.getAttribute('data-testid'))).toEqual(['inbox-subagent-ask', 'inbox-subagent-run'])
    expect(find('inbox-subagents-summary')!.textContent).toBe('1 needs you, 1 working')
    expect(find('inbox-subagent-ask')!.textContent).toContain('Needs you')
    useSubagentNav.getState().open(thread.id, { sessionId: 'ses_run', label: 'General subagent', title: 'Task run' })
    await act(async () => find('inbox-subagent-ask')!.click())
    // The request's card is in the thread, which a subagent's view would cover.
    expect(useSubagentNav.getState().stacks[thread.id] ?? []).toEqual([])
  })

  it('folds the older ones of a long list, but never the one that is open', async () => {
    useInboxView.setState({ pinned: ['subagents'] })
    useInboxChanges.setState({ tab: 'subagents' })
    const rows = (): number => container.querySelectorAll('[data-subagent-row]').length
    seed([subagent('run', running), ...Array.from({ length: 8 }, (_, index) => subagent(`e${index}`, index === 0 ? { status: 'error', error: 'Model overloaded' } : {}))])
    await sidebar()
    expect(rows()).toBe(5)
    expect(find('inbox-subagents-older')!.textContent).toBe('Show 4 older, 1 failed')
    await act(async () => find('inbox-subagents-older')!.click())
    expect(rows()).toBe(9)
    expect(find('inbox-subagents-older')).toBeNull()
    // A click the keyboard made moves on to the first row it brought: the ended ones are newest first.
    expect(document.activeElement).toBe(find('inbox-subagent-e3'))
  })

  it('shows the whole list while a folded one is open', async () => {
    useInboxView.setState({ pinned: ['subagents'] })
    useInboxChanges.setState({ tab: 'subagents' })
    seed([subagent('run', running), ...Array.from({ length: 8 }, (_, index) => subagent(`e${index}`))])
    useSubagentNav.getState().open(thread.id, { sessionId: 'ses_e0', label: 'General subagent', title: 'Task e0' })
    await sidebar()
    expect(find('inbox-subagent-e0')!.getAttribute('aria-current')).toBe('true')
  })

  it('says No answer for a background subagent the conversation found ended without one', async () => {
    useInboxView.setState({ pinned: ['subagents'] })
    useInboxChanges.setState({ tab: 'subagents' })
    seed([{ kind: 'tool', id: 'bg', name: 'subagent', status: 'completed', background: true, startedAt: 1, input: JSON.stringify({ agent: 'general', description: 'Write a haiku' }), output: 'Started.', subagent: { sessionId: 'ses_bg' } }])
    await sidebar()
    const row = (): Element => container.querySelector('[data-testid="inbox-subagent-bg"]')!
    expect(row().getAttribute('data-state')).toBe('running')
    await act(async () => useSubagentUnreported.getState().set(thread.id, new Set(['ses_bg'])))
    expect(row().getAttribute('data-state')).toBe('unreported')
    expect(row().textContent).toContain('No answer')
    useSubagentUnreported.setState({ byThread: {} })
  })

  it('says when there are none yet', async () => {
    useInboxView.setState({ pinned: ['subagents'] })
    useInboxChanges.setState({ tab: 'subagents' })
    seed([{ kind: 'text', text: 'Hi' }])
    await sidebar()
    expect(container.querySelector('[data-testid="inbox-subagents-list"]')?.textContent).toContain('No subagents in this thread yet')
  })
})

describe('Sandbox menu', () => {
  it('opens the sandbox menu from the message box chip', async () => {
    const sandboxed: InboxThread = { ...thread, directory: '/workspace', target: { kind: 'sandbox', sandbox: 'sbx_ce90' }, sandbox: { stack: 'python', branch: 'mde/sandbox-ce90a25f', base: 'mybranch' } }
    const exportChanges = vi.fn(async () => ({ status: 'done' as const, branch: 'mde/sandbox-ce90a25f', commit: 'f122088aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }))
    const api = (window as unknown as { api: object }).api
    vi.stubGlobal('api', { ...api, sandbox: {
      list: async () => [{ sandboxId: 'sbx_ce90', status: 'running', containers: 'running' }],
      state: vi.fn(async () => ({ sandboxId: 'sbx_ce90', status: 'running', stack: 'python', branch: 'mde/sandbox-ce90a25f', base: 'mybranch', events: [], questions: [], allow: [], uploaded: 0 })),
      onChanged: vi.fn(() => () => undefined),
      exportChanges,
    } })
    useInboxChat.setState({ folders: [{ id: 'fld_app', name: 'app', directory: '/home/me/app', target: { kind: 'native' }, createdAt: 1, lastUsedAt: 1 }] })
    useWorkspace.setState({ inboxThreads: [sandboxed] })
    await render(createElement(SandboxChip, { thread: sandboxed }))
    const row = (): HTMLElement | null => container.querySelector('[data-testid="sandbox-chip"]')
    await vi.waitFor(() => expect(row()?.getAttribute('data-status')).toBe('running'))
    // The menu says where the sandbox came from.
    const open = async (): Promise<HTMLElement> => {
      await act(async () => {
        row()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      })
      return await vi.waitFor(() => {
        const found = document.body.querySelector<HTMLElement>('[data-testid="sandbox-menu"]')
        expect(found).not.toBeNull()
        return found!
      })
    }
    let menuBox = await open()
    expect(menuBox.querySelector('[data-testid="sandbox-menu-name"]')?.textContent).toBe('ce90a25f')
    expect(menuBox.querySelector('[data-testid="sandbox-menu-stack"]')?.textContent).toBe('Python')
    expect(menuBox.querySelector('[data-testid="sandbox-menu-folder"]')?.textContent).toBe('/home/me/app')
    expect(menuBox.querySelector('[data-testid="sandbox-menu-base"]')?.textContent).toBe('mybranch')
    expect(menuBox.querySelector('[data-testid="sandbox-menu-branch"]')?.textContent).toBe('mde/sandbox-ce90a25f')
    await act(async () => menuBox.querySelector<HTMLElement>('[data-testid="sandbox-export"]')!.click())
    expect(exportChanges).toHaveBeenCalledWith({ threadId: thread.id })
    await vi.waitFor(() => expect(useToasts.getState().toasts.some((toast) => toast.label === 'Changes brought back')).toBe(true))
    menuBox = await open()
    await act(async () => menuBox.querySelector<HTMLElement>('[data-testid="sandbox-open-overview"]')!.click())
    expect(useSandboxOverview.getState()).toMatchObject({ open: true, sandboxId: 'sbx_ce90' })
    useSandboxOverview.setState({ open: false, sandboxId: null })
    // A terminal in the running sandbox opens at once, as a new pane of the Inbox terminal.
    const openSandbox = vi.fn()
    const realOpenSandbox = useInboxTerminal.getState().openSandbox
    useInboxTerminal.setState({ openSandbox })
    menuBox = await open()
    await act(async () => menuBox.querySelector<HTMLElement>('[data-testid="sandbox-open-terminal"]')!.click())
    await vi.waitFor(() => expect(openSandbox).toHaveBeenCalledExactlyOnceWith('sbx_ce90'))
    useInboxTerminal.setState({ openSandbox: realOpenSandbox })
    useInboxChat.setState({ folders: [] })
  })

  it('starts a stopped sandbox before opening a terminal in it', async () => {
    const sandboxed: InboxThread = { ...thread, directory: '/workspace', target: { kind: 'sandbox', sandbox: 'sbx_ce90' }, sandbox: { stack: 'python', branch: 'mde/sandbox-ce90a25f', base: 'mybranch' } }
    const order: string[] = []
    const api = (window as unknown as { api: object }).api
    vi.stubGlobal('api', { ...api, sandbox: {
      list: async () => [{ sandboxId: 'sbx_ce90', status: 'stopped', containers: 'stopped' }],
      state: vi.fn(async () => ({ sandboxId: 'sbx_ce90', status: 'stopped', stack: 'python', branch: 'mde/sandbox-ce90a25f', base: 'mybranch', events: [], questions: [], allow: [], uploaded: 0 })),
      onChanged: vi.fn(() => () => undefined),
      start: vi.fn(async () => { order.push('start') }),
    } })
    const realOpenSandbox = useInboxTerminal.getState().openSandbox
    useInboxTerminal.setState({ openSandbox: (sandboxId: string) => { order.push(`open ${sandboxId}`) } })
    useWorkspace.setState({ inboxThreads: [sandboxed] })
    await render(createElement(SandboxChip, { thread: sandboxed }))
    const row = (): HTMLElement | null => container.querySelector('[data-testid="sandbox-chip"]')
    await vi.waitFor(() => expect(row()?.getAttribute('data-status')).toBe('stopped'))
    await act(async () => { row()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    const item = await vi.waitFor(() => {
      const found = document.body.querySelector<HTMLElement>('[data-testid="sandbox-open-terminal"]')
      expect(found).not.toBeNull()
      return found!
    })
    await act(async () => item.click())
    await vi.waitFor(() => expect(order).toEqual(['start', 'open sbx_ce90']))
    useInboxTerminal.setState({ openSandbox: realOpenSandbox })
  })

})

it('gives every view its name and one row of tools, and draws the frame around the window buttons only with the sidebar closed', async () => {
  const foot = (): Element | null => container.querySelector('[data-testid="window-frame-foot"]')
  await sidebar()
  for (const [name, title] of [['files', 'Files'], ['terminal', 'Terminal'], ['todo', 'To Do'], ['side', 'Side chats'], ['changes', 'Changes'], ['tools', 'Tools']] as const) {
    if (tab(name as 'files')!.getAttribute('aria-selected') !== 'true') await act(async () => tab(name as 'files')!.click())
    const shown = Array.from(container.querySelectorAll('[data-testid="inbox-sidebar-frame"] h2')).filter((heading) => !heading.closest('.hidden'))
    expect(shown.map((heading) => heading.textContent)).toEqual([title])
    // Whatever wraps it, the first thing on the sheet is the row of tools, so the line under it stays where it is.
    let first = shown[0]!.closest('aside')!.querySelector('.sidebar-sheet')!.firstElementChild
    while (first && !first.hasAttribute('data-sidebar-tools')) first = first.firstElementChild
    expect(first, name).not.toBeNull()
  }
  expect(foot()).toBeNull()
  await act(async () => useWorkspace.setState({ fileTreeCollapsed: true }))
  expect(foot()).not.toBeNull()
})

describe('Pinned views', () => {
  it('offers only Files, Terminal and To Do until Changes or Tools is pinned', async () => {
    useInboxView.setState({ pinned: [] })
    useInboxChanges.setState({ tab: 'changes' })
    await sidebar()
    expect(tabNames()).toEqual(['files', 'terminal', 'todo', 'side'])
    // A view that is not offered shows Files in its place.
    expect(tab('files')?.getAttribute('aria-selected')).toBe('true')
    expect(container.querySelector('[data-testid="inbox-activity-bar"] [role="separator"]')).toBeNull()
  })

  it('lists pinned views after a line, in the order pinned', async () => {
    useInboxView.setState({ pinned: ['tools', 'changes'] })
    await sidebar()
    expect(tabNames()).toEqual(['files', 'terminal', 'todo', 'side', 'tools', 'changes'])
    expect(container.querySelector('[data-testid="inbox-activity-bar"] [role="separator"]')?.nextElementSibling?.getAttribute('data-tab')).toBe('tools')
  })

  it('unpins a view back to being a peek, kept between runs', async () => {
    useInboxView.setState({ pinned: [] })
    useInboxView.getState().setPinned('changes', true)
    useInboxView.getState().setPinned('tools', true)
    expect(localStorage.getItem('mde.inbox-pinned-views')).toBe('changes,tools')
    useInboxChanges.setState({ tab: 'changes' })
    await sidebar()
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="inbox-sidebar-unpin-changes"]')!.click())
    expect(useInboxView.getState().pinned).toEqual(['tools'])
    expect(useInboxView.getState().peek).toBe('changes')
    expect(localStorage.getItem('mde.inbox-pinned-views')).toBe('tools')
    expect(tabNames()).toEqual(['files', 'terminal', 'todo', 'side', 'tools'])
    expect(tab('files')?.getAttribute('aria-selected')).toBe('true')
  })

  it('offers no changes or tools on the new-thread page, pinned or not', async () => {
    await render(createElement(InboxSidebar, { session }))
    expect(tabNames()).toEqual(['files', 'terminal', 'todo'])
  })
})
