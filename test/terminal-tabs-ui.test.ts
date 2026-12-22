// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/renderer/components/inbox/InboxTerminal', () => ({ InboxTerminal: () => null, focusInboxTerminalWhenShown: vi.fn() }))

import { TerminalTabs } from '../src/renderer/components/inbox/TerminalTabs'
import { useInboxChat } from '../src/renderer/store/inbox-chat'
import { useInboxTerminal, type InboxTerminalTab } from '../src/renderer/store/inbox-terminal'
import { useToasts } from '../src/renderer/store/toasts'
import { useWorkspace } from '../src/renderer/store/workspace'
import type { InboxFolder, InboxThread } from '../src/shared/types'

let root: Root
let container: HTMLDivElement
const q = (testId: string): HTMLElement | null => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
const menu = (testId: string): Promise<void> => act(async () => {
  q(testId)!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse' }))
})
const click = (testId: string): Promise<void> => act(async () => { q(testId)!.click() })
const startInFolder = vi.fn(async (_req: unknown) => {})

const tab = (id: string, name?: string): InboxTerminalTab => ({
  id,
  ...(name ? { name } : {}),
  layout: { tree: { type: 'pane', paneId: `pane-${id}` }, panes: [{ terminalId: `inbox-terminal:tab:${id}:pane:pane-${id}`, paneId: `pane-${id}` }] },
})
const thread = (over: Partial<InboxThread> = {}): InboxThread => ({
  id: 'ses_1', title: 'Fix login', directory: '/home/me/app', target: { kind: 'native' }, branch: 'main', folderId: 'fld_1',
  createdAt: 1, lastActivityAt: 1, readAt: 1, archived: false, status: 'completed', ...over,
})
const folder: InboxFolder = { id: 'fld_1', name: 'app', directory: '/home/me/app', target: { kind: 'native' }, createdAt: 1, lastUsedAt: 1 }

async function setUp(tabs: InboxTerminalTab[], view: { thread?: InboxThread; view?: 'inbox' | 'todo' } = {}): Promise<void> {
  useInboxTerminal.setState({ tabs, activeTabId: tabs[0]!.id, layout: tabs[0]!.layout, agentCommands: {} })
  useWorkspace.setState({
    platform: { platform: 'darwin', isWindows: false }, activeWorkspaceView: view.view ?? 'inbox', terminalDirectories: {},
    inboxThreads: view.thread ? [view.thread] : [], selectedInboxThreadId: view.thread?.id ?? null,
  })
  useInboxChat.setState({ folders: [folder], composer: { folderId: 'fld_1' } })
  await act(async () => root.render(createElement(TerminalTabs)))
}

beforeEach(() => {
  localStorage.clear()
  startInFolder.mockClear()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe(): void {} disconnect(): void {} unobserve(): void {} })
  vi.stubGlobal('api', { pty: { startInFolder, dispose: vi.fn(async () => {}) }, terminalReferences: { forget: vi.fn(async () => {}) } })
  useToasts.setState({ toasts: [] })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

describe('the Inbox terminal\'s tabs', () => {
  it('opens a tab at home with the plus, and shows, names and closes tabs', async () => {
    await setUp([tab('one', 'Server')])
    await click('terminal-tab-add')
    const { tabs, activeTabId } = useInboxTerminal.getState()
    expect(tabs).toHaveLength(2)
    expect(activeTabId).toBe(tabs[1]!.id)
    expect(startInFolder).not.toHaveBeenCalled()
    await click('terminal-tab-one')
    expect(useInboxTerminal.getState().activeTabId).toBe('one')
    await click(`terminal-tab-close-${tabs[1]!.id}`)
    expect(useInboxTerminal.getState().tabs.map((item) => item.id)).toEqual(['one'])
  })

  it('offers only the thread\'s folder and home for a new tab', async () => {
    await setUp([tab('one')], { thread: thread() })
    await menu('terminal-new-tab-menu')
    expect(Array.from(document.querySelectorAll('[role="menuitem"]')).map((item) => item.textContent)).toEqual(['This thread’s folderapp', 'Home'])
    await click('terminal-new-tab-folder')
    await vi.waitFor(() => expect(useInboxTerminal.getState().tabs).toHaveLength(2))
    expect(startInFolder).toHaveBeenCalledWith(expect.objectContaining({ folder: { sessionId: 'ses_1', path: '' } }))
  })

  it('offers the project\'s folder on the new-thread page', async () => {
    await setUp([tab('one')])
    await menu('terminal-new-tab-menu')
    expect(q('terminal-new-tab-folder')!.textContent).toContain('This project’s folder')
  })

  it.each([
    ['a sandbox', { thread: thread({ target: { kind: 'sandbox', sandbox: 'sbx000000000000' } as never }) }],
    ['a deleted worktree', { thread: thread({ worktreeRemovedAt: 5 }) }],
    ['To Do', { view: 'todo' as const }],
  ])('has only the plus where there is no folder to start in: %s', async (_name, view) => {
    await setUp([tab('one')], view)
    expect(q('terminal-new-tab-menu')).toBeNull()
    expect(q('terminal-tab-add')).not.toBeNull()
  })

  it('says why no tab could be opened', async () => {
    startInFolder.mockRejectedValueOnce(new Error('Folder not found.'))
    await setUp([tab('one')], { thread: thread() })
    await menu('terminal-new-tab-menu')
    await click('terminal-new-tab-folder')
    await vi.waitFor(() => expect(useToasts.getState().toasts[0]).toMatchObject({ title: 'Folder not found.' }))
  })

  it('has a list for a narrow header, which opens and closes tabs', async () => {
    await setUp([tab('one', 'Server'), tab('two', 'Logs')])
    expect(q('terminal-tab-picker')!.textContent).toBe('Server1 of 2')
    await menu('terminal-tab-picker')
    await click('terminal-tab-choice-two')
    expect(useInboxTerminal.getState().activeTabId).toBe('two')
    await menu('terminal-tab-picker')
    await click('terminal-tab-close')
    expect(useInboxTerminal.getState().tabs.map((item) => item.id)).toEqual(['one'])
  })

  it('marks a tab whose pane waits for a command to be approved', async () => {
    const other = tab('two', 'Logs')
    await setUp([tab('one', 'Server'), other])
    expect(q('terminal-tab-waiting')).toBeNull()
    await act(async () => useInboxTerminal.setState({ agentCommands: { [other.layout.panes[0]!.terminalId]: { command: 'npm run dev', from: null } } }))
    expect(q('terminal-tab-waiting')!.closest('[role="tab"]')!.textContent).toBe('Logs')
    expect(q('terminal-tab-picker')!.getAttribute('aria-label')).toContain('another tab waits for you')
  })
})
