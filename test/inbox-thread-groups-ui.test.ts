// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InboxPanel } from '../src/renderer/components/InboxPanel'
import { getInboxPreviews, INBOX_PREVIEWS_STORAGE_KEY } from '../src/renderer/lib/inbox-settings'
import { useInboxAutomations } from '../src/renderer/store/inbox-automations'
import { useInboxChanges } from '../src/renderer/store/inbox-changes'
import { useInboxChat } from '../src/renderer/store/inbox-chat'
import { useInboxDrafts } from '../src/renderer/store/inbox-drafts'
import { useInboxView } from '../src/renderer/store/inbox-view'
import { useSandboxStatus } from '../src/renderer/store/sandbox-status'
import { useWorkspace } from '../src/renderer/store/workspace'
import type { InboxFolder, InboxThread } from '../src/shared/types'
import { openInboxMoreMenu, showInboxThreads } from './helpers/inbox-toolbar'

const HOUR = 3_600_000

function thread(overrides: Partial<InboxThread> = {}): InboxThread {
  return {
    id: 'ses_one', title: 'Fix login', directory: '/home/me/app', target: { kind: 'native' }, branch: 'main', folderId: 'fld_app',
    createdAt: 1, lastActivityAt: Date.now() - 60_000, readAt: Date.now(), archived: false, status: 'completed',
    ...overrides,
  }
}

function folder(id: string, name: string, overrides: Partial<InboxFolder> = {}): InboxFolder {
  return { id, name, directory: `/home/me/${name}`, target: { kind: 'native' }, createdAt: 1, lastUsedAt: 1, ...overrides }
}

const worktree = { repository: '/home/me/app', root: '/home/me/.mde/worktrees/app-abc/ab12cd34', branch: 'mde/ab12cd34', base: 'main' }
const threads: InboxThread[] = [
  thread({ id: 'ses_run', title: 'Refactor parser', status: 'working', workingSince: Date.now() - 5_000 }),
  thread({ id: 'ses_ask', title: 'Needs an answer', status: 'attention', attentionReason: 'question', readAt: 0, lastActivityAt: Date.now() - 10_000 }),
  thread({ id: 'ses_failed', title: 'Broken job', status: 'error', readAt: 0, lastActivityAt: Date.now() - 20_000 }),
  thread({ id: 'ses_pin', title: 'Pinned plan', pinned: true, lastActivityAt: Date.now() - 50 * 24 * HOUR }),
  thread({ id: 'ses_done', title: 'Finished job', lastActivityAt: Date.now() - 60_000 }),
  thread({ id: 'ses_tree', title: 'In a worktree', directory: worktree.root, worktree, branch: worktree.branch, lastActivityAt: Date.now() - 40 * 24 * HOUR }),
  thread({ id: 'ses_parked', title: 'Parked run', status: 'working', archived: true }),
]

let root: Root
let container: HTMLDivElement
const loadPreviews = vi.fn(async (_request: { enabled: boolean; ids: string[] }) => undefined)
/** The threads with unsent text in their box, as the main process reports them. */
let threadDrafts: string[] = []
const setArchived = vi.fn(async () => null)
const q = (testId: string): HTMLElement | null => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
const groupIds = (): string[] => Array.from(container.querySelectorAll('[role="group"]')).map((group) => group.getAttribute('aria-label')!)
const idsIn = (testId: string): string[] =>
  Array.from(q(testId)?.querySelectorAll('button[data-testid^="inbox-thread-ses_"]') ?? [])
    .map((row) => row.getAttribute('data-testid')!.replace('inbox-thread-', ''))
    .filter((id) => !id.startsWith('park-'))
const render = async (): Promise<void> => {
  await act(async () => root.render(createElement(InboxPanel)))
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
}

describe('Inbox thread list in groups', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('IntersectionObserver', undefined)
    vi.stubGlobal('api', {
      inbox: { changes: vi.fn(), setRead: vi.fn(async () => null), setArchived, setPinned: vi.fn(), remove: vi.fn(), folders: vi.fn(), previews: loadPreviews },
      chat: { drafts: vi.fn(async () => ({ drafts: [], threads: threadDrafts })) },
      automations: { list: vi.fn(async () => []) },
    })
    threadDrafts = []
    useSandboxStatus.setState({ summaries: null })
    loadPreviews.mockClear()
    setArchived.mockClear()
    useWorkspace.setState({
      platform: { platform: 'darwin', isWindows: false },
      inboxThreads: threads,
      selectedInboxThreadId: null,
      inboxCues: {},
    })
    useInboxChanges.setState({ entries: {}, selectedPath: null, tab: 'files', sidebarChanges: false })
    useInboxView.setState({ previews: false, draftsCollapsed: false, snoozedOpen: false, projectFilter: null })
    useInboxDrafts.setState({ drafts: [], threadDrafts: [], page: { id: 'drf_page', opened: false } })
    useInboxChat.setState({ folders: [folder('fld_app', 'app'), folder('fld_web', 'web')], foldersLoaded: true })
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  it('puts what needs you first, then what is working, what is pinned, and the rest by day, each under its heading', async () => {
    await render()
    expect(groupIds()).toEqual(['Needs you', 'Working', 'Pinned', 'Today', 'Older'])
    expect(idsIn('inbox-group-needs')).toEqual(['ses_ask', 'ses_failed'])
    expect(idsIn('inbox-group-working')).toEqual(['ses_run'])
    expect(idsIn('inbox-group-pinned')).toEqual(['ses_pin'])
    expect(idsIn('inbox-group-today')).toEqual(['ses_done'])
    expect(idsIn('inbox-group-older')).toEqual(['ses_tree'])
    // A heading counts its threads when there is more than one.
    expect(q('inbox-group-needs-header')?.textContent).toBe('Needs you2')
    expect(q('inbox-group-working-header')?.textContent).toBe('Working')
    // A parked thread is under Parked only.
    expect(container.textContent).not.toContain('Parked run')
  })

  it('draws each thread on one line: no project name, branch or marks beyond where it runs', async () => {
    await render()
    const row = q('inbox-thread-ses_done')!
    expect(row.querySelectorAll(':scope > span')).toHaveLength(1)
    expect(row.textContent).toBe('Finished job1m')
    expect(row.textContent).not.toContain('main')
    // A thread in a worktree shows a branch glyph; the branch itself is in the hover card.
    expect(q('inbox-thread-worktree-mark-ses_tree')).not.toBeNull()
    expect(q('inbox-thread-worktree-mark-ses_tree')?.getAttribute('title')).toBe('In a worktree on mde/ab12cd34')
    expect(q('inbox-thread-worktree-mark-ses_done')).toBeNull()
  })

  it('marks a thread an automation started, by the automation\'s name while it exists', async () => {
    useWorkspace.setState({ inboxThreads: [thread({ id: 'ses_auto', automationId: 'aut_one' }), thread({ id: 'ses_mine' })] })
    await render()
    const mark = (): HTMLElement | null => q('inbox-thread-automation-mark-ses_auto')
    expect(mark()?.title).toBe('Started by an automation')
    expect(mark()?.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe('Started by an automation')
    expect(q('inbox-thread-automation-mark-ses_mine')).toBeNull()
    await act(async () => useInboxAutomations.setState({
      automations: [{ id: 'aut_one', name: 'Watch CI', folderId: 'fld_app', text: 'Check it', agent: 'build', model: { id: 'm', providerId: 'p' }, schedule: { kind: 'interval', minutes: 60 }, enabled: true, createdAt: 1, nextRunAt: 1, runs: 1 }],
    }))
    expect(mark()?.title).toBe('Started by the automation “Watch CI”')
    useInboxAutomations.setState({ automations: [] })
  })

  it('marks unread with a dot and a heavier title only', async () => {
    useWorkspace.setState({ inboxThreads: [thread({ id: 'ses_new', readAt: 0 }), thread({ id: 'ses_old', lastActivityAt: Date.now() - 120_000 })] })
    await render()
    const unread = q('inbox-thread-ses_new')!
    expect(unread.querySelector('[aria-label="Unread"]')).not.toBeNull()
    expect(q('inbox-thread-title-ses_new')?.className).toContain('font-semibold')
    expect(unread.parentElement?.className).not.toContain('bg-accent')
    expect(q('inbox-thread-ses_old')!.querySelector('[aria-label="Unread"]')).toBeNull()
    expect(q('inbox-thread-title-ses_old')?.className).toContain('font-normal')
  })

  it('says what is going on where the time is: a timer while working, Needs input, Failed', async () => {
    useWorkspace.setState({ inboxThreads: [...threads.slice(0, 3), thread({ id: 'ses_bg', title: 'Waits', status: 'working', workingSince: Date.now() - 1_000, backgroundTasks: 2 })] })
    await render()
    const tail = (id: string): string | null | undefined => q(`inbox-thread-${id}`)?.querySelector('[data-testid="inbox-status-chip"]')?.textContent
    expect(tail('ses_run')).toMatch(/^\d+s$/)
    expect(tail('ses_ask')).toBe('Needs input')
    expect(tail('ses_failed')).toBe('Failed')
    expect(q('inbox-thread-ses_bg')?.querySelector('[data-testid="inbox-status-chip"]')?.getAttribute('title')).toBe('Working; waits for 2 in background')
  })

  it('moves a thread between groups as it starts, asks and finishes', async () => {
    useWorkspace.setState({ inboxThreads: [thread({ id: 'ses_a' })] })
    await render()
    expect(groupIds()).toEqual(['Today'])
    await act(async () => useWorkspace.setState({ inboxThreads: [thread({ id: 'ses_a', status: 'working', workingSince: Date.now() })] }))
    expect(groupIds()).toEqual(['Working'])
    await act(async () => useWorkspace.setState({ inboxThreads: [thread({ id: 'ses_a', status: 'attention', attentionReason: 'permission' })] }))
    expect(groupIds()).toEqual(['Needs you'])
    await act(async () => useWorkspace.setState({ inboxThreads: [thread({ id: 'ses_a' })] }))
    expect(groupIds()).toEqual(['Today'])
  })

  it('shows project icons only while more than one project is in view', async () => {
    useWorkspace.setState({ inboxThreads: [thread({ id: 'ses_app' }), thread({ id: 'ses_web', folderId: 'fld_web', directory: '/home/me/web' })] })
    await render()
    expect(q('inbox-thread-project-icon-ses_app')).not.toBeNull()
    expect(q('inbox-thread-project-icon-ses_web')).not.toBeNull()
    await act(async () => useWorkspace.setState({ inboxThreads: [thread({ id: 'ses_app' })] }))
    expect(q('inbox-thread-project-icon-ses_app')).toBeNull()
  })

  it('counts a worktree thread under the project it was cut from', async () => {
    useWorkspace.setState({ inboxThreads: [thread({ id: 'ses_app' }), threads.find((item) => item.id === 'ses_tree')!] })
    await render()
    expect(q('inbox-thread-project-icon-ses_app')).toBeNull()
  })

  it('keeps the unsent-message pen on the row', async () => {
    threadDrafts = ['ses_done']
    await render()
    expect(q('inbox-thread-draft-ses_done')).not.toBeNull()
  })

  it('shows a sandbox as a box, amber with a count when connections wait for an answer', async () => {
    const sandboxed = thread({
      id: 'ses_box', target: { kind: 'sandbox', sandbox: 'sbx0123456789ab' }, branch: 'mde/sandbox-01234567',
      sandbox: { stack: 'node', branch: 'mde/sandbox-01234567', base: 'main' },
    })
    useWorkspace.setState({ inboxThreads: [sandboxed] })
    useSandboxStatus.setState({ summaries: [{
      sandboxId: 'sbx0123456789ab', folderId: 'fld_app', stack: 'node', branch: 'mde/sandbox-01234567', base: 'main', createdAt: 1,
      host: 'This computer', status: 'running', containers: 'running', questions: 2, uploaded: 0, allow: [], directModel: false, threadIds: ['ses_box'],
    }] })
    await render()
    const mark = q('inbox-thread-sandbox-ses_box')!
    expect(mark.querySelector('[aria-label="Sandbox"]')).not.toBeNull()
    expect(mark.className).toContain('text-warn')
    expect(q('inbox-thread-sandbox-questions-ses_box')?.textContent).toBe('2')
    expect(mark.getAttribute('title')).toContain('2 connections wait for an answer')
    expect(q('inbox-thread-ses_box')?.textContent).not.toContain('Sandbox')
  })

  it('keeps the groups under the Unread and Parked filters', async () => {
    await render()
    await showInboxThreads(container, 'Unread')
    expect(groupIds()).toEqual(['Needs you'])
    await showInboxThreads(container, 'Parked')
    expect(groupIds()).toEqual(['Today'])
    expect(idsIn('inbox-group-today')).toEqual(['ses_parked'])
  })

  it('parks from the row with a pointer cursor on the button', async () => {
    await render()
    const park = q('inbox-thread-park-ses_done')!
    expect(park.className).toContain('cursor-pointer')
    await act(async () => park.click())
    expect(setArchived).toHaveBeenCalledWith({ id: 'ses_done', archived: true })
  })

  it('opens a thread from its row', async () => {
    await render()
    await act(async () => q('inbox-thread-ses_pin')!.click())
    expect(useWorkspace.getState().selectedInboxThreadId).toBe('ses_pin')
    expect(q('inbox-thread-ses_pin')?.getAttribute('aria-current')).toBe('true')
  })

  it('draws only the rows something changed for, and works out snooze times only for an open menu', async () => {
    const clock = vi.spyOn(Date.prototype, 'toLocaleTimeString')
    const drawn = vi.spyOn(Date.prototype, 'toLocaleString')
    try {
      await render()
      const rows = drawn.mock.calls.length
      expect(rows).toBeGreaterThan(3)
      // No menu is open, so no row has asked for the time of "Tomorrow morning".
      expect(clock).not.toHaveBeenCalled()

      // A row asks once for the date in its tooltip each time it is drawn.
      drawn.mockClear()
      await act(async () => useWorkspace.setState({ selectedInboxThreadId: 'ses_done' }))
      expect(drawn).toHaveBeenCalledTimes(1)
      expect(q('inbox-thread-ses_done')!.getAttribute('aria-current')).toBe('true')

      drawn.mockClear()
      await act(async () => useWorkspace.getState().upsertInboxThread({ ...threads[4]!, title: 'Finished job, renamed' }))
      expect(drawn).toHaveBeenCalledTimes(1)
      expect(q('inbox-thread-title-ses_done')!.textContent).toBe('Finished job, renamed')

      drawn.mockClear()
      await render()
      expect(drawn).not.toHaveBeenCalled()
    } finally {
      clock.mockRestore()
      drawn.mockRestore()
    }
  })
})

describe('Inbox preview line', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('IntersectionObserver', undefined)
    vi.stubGlobal('api', {
      inbox: { changes: vi.fn(), setRead: vi.fn(), setArchived, folders: vi.fn(), previews: loadPreviews },
      chat: { drafts: vi.fn(async () => ({ drafts: [], threads: [] })) },
      automations: { list: vi.fn(async () => []) },
    })
    loadPreviews.mockClear()
    useWorkspace.setState({
      platform: { platform: 'darwin', isWindows: false },
      inboxThreads: [thread({ id: 'ses_said', preview: 'Added left-pad and committed it.' }), thread({ id: 'ses_new', lastActivityAt: Date.now() - 120_000 })],
      selectedInboxThreadId: null,
      inboxCues: {},
    })
    useInboxChanges.setState({ entries: {}, sidebarChanges: false })
    useInboxView.setState({ previews: false, projectFilter: null })
    useInboxDrafts.setState({ drafts: [], threadDrafts: [], page: { id: 'drf_page', opened: false } })
    useInboxChat.setState({ folders: [folder('fld_app', 'app')], foldersLoaded: true })
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('is off until turned on, and reads nothing while off', async () => {
    expect(getInboxPreviews()).toBe(false)
    await render()
    expect(q('inbox-thread-preview-ses_said')).toBeNull()
    expect(loadPreviews).not.toHaveBeenCalled()
  })

  it('shows the start of the last reply under the title, and asks for the previews the list does not have yet', async () => {
    await act(async () => useInboxView.getState().setPreviews(true))
    expect(localStorage.getItem(INBOX_PREVIEWS_STORAGE_KEY)).toBe('on')
    await render()
    expect(q('inbox-thread-preview-ses_said')?.textContent).toBe('Added left-pad and committed it.')
    // A thread with nothing yet keeps an empty line, so the rows stay the same height.
    expect(q('inbox-thread-preview-ses_new')?.textContent).toBe('\u00a0')
    expect(loadPreviews).toHaveBeenCalledWith({ enabled: true, ids: ['ses_new'] })
    // Once it arrives, nothing more is asked.
    loadPreviews.mockClear()
    await act(async () => useWorkspace.setState({ inboxThreads: useWorkspace.getState().inboxThreads.map((item) => ({ ...item, preview: item.preview ?? 'Hello.' })) }))
    expect(q('inbox-thread-preview-ses_new')?.textContent).toBe('Hello.')
    expect(loadPreviews).not.toHaveBeenCalled()
  })

  it('says to start a stopped sandbox to see its last reply, and reads it once the sandbox runs', async () => {
    const sandboxed = thread({
      id: 'ses_box', target: { kind: 'sandbox', sandbox: 'sbx0123456789ab' }, branch: 'mde/sandbox-01234567',
      sandbox: { stack: 'node', branch: 'mde/sandbox-01234567', base: 'main' },
    })
    const summary = (containers: 'running' | 'stopped') => ({
      sandboxId: 'sbx0123456789ab', folderId: 'fld_app', stack: 'node' as const, branch: 'mde/sandbox-01234567', base: 'main', createdAt: 1,
      host: 'This computer', status: 'stopped' as const, containers, questions: 0, uploaded: 0, allow: [], directModel: false, threadIds: ['ses_box'],
    })
    useWorkspace.setState({ inboxThreads: [sandboxed, ...useWorkspace.getState().inboxThreads] })
    useSandboxStatus.setState({ summaries: [summary('stopped')] })
    useInboxView.setState({ previews: true })
    await render()
    expect(q('inbox-thread-preview-ses_box')?.textContent).toBe('Start the sandbox to see its last reply')
    // A thread outside a sandbox with nothing yet keeps an empty line.
    expect(q('inbox-thread-preview-sandbox-ses_new')).toBeNull()
    loadPreviews.mockClear()
    await act(async () => useSandboxStatus.setState({ summaries: [summary('running')] }))
    expect(q('inbox-thread-preview-sandbox-ses_box')).toBeNull()
    expect(loadPreviews).toHaveBeenCalledWith({ enabled: true, ids: ['ses_box'] })
    useSandboxStatus.setState({ summaries: null })
  })

  it('is a switch in the toolbar menu, which has the display settings and nothing else', async () => {
    await render()
    await openInboxMoreMenu(container)
    const items = Array.from(document.body.querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"]')).map((entry) => entry.getAttribute('data-testid'))
    expect(items).toEqual(['inbox-setting-previews', 'inbox-setting-changes', 'inbox-setting-next-suggestion'])
    const item = document.body.querySelector<HTMLElement>('[data-testid="inbox-setting-previews"]')!
    expect(item.textContent).toContain('Preview line')
    await act(async () => item.click())
    expect(useInboxView.getState().previews).toBe(true)
    expect(q('inbox-thread-preview-ses_said')).not.toBeNull()
  })
})
