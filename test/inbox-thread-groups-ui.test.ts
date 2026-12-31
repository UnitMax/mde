// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InboxPanel } from '../src/renderer/components/InboxPanel'
import { getInboxPreviews, getInboxWorkingGroup, INBOX_OLDER_OPEN_STORAGE_KEY, INBOX_PREVIEWS_STORAGE_KEY } from '../src/renderer/lib/inbox-settings'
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
    useInboxView.setState({ workingGroup: true, previews: false, draftsCollapsed: false, snoozedOpen: false, olderOpen: true, projectFilter: null })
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

  it('puts pinned threads first, those at work under Working, and the rest by the last action', async () => {
    await render()
    expect(groupIds()).toEqual(['Pinned', 'Working', 'Recent', 'Older'])
    expect(idsIn('inbox-group-pinned')).toEqual(['ses_pin'])
    expect(idsIn('inbox-group-working')).toEqual(['ses_run', 'ses_ask'])
    expect(idsIn('inbox-group-recent')).toEqual(['ses_failed', 'ses_done'])
    expect(idsIn('inbox-group-older')).toEqual(['ses_tree'])
    expect(q('inbox-group-pinned-header')).toBeNull()
    expect(q('inbox-group-working-header')?.textContent).toBe('Working2')
    expect(q('inbox-group-recent-header')?.textContent).toBe('Recent2')
    expect(q('inbox-group-older-header')?.textContent).toBe('Older1')
    // A parked thread is under Parked only.
    expect(container.textContent).not.toContain('Parked run')
  })

  it('gives the threads of the last week a line for the project over the title, and the older ones one quiet line', async () => {
    useWorkspace.setState({ inboxThreads: [
      thread({ id: 'ses_now' }),
      thread({ id: 'ses_past', folderId: 'fld_web', directory: '/home/me/web', lastActivityAt: Date.now() - 9 * 24 * HOUR }),
      thread({ id: 'ses_week', lastActivityAt: Date.now() - 6 * 24 * HOUR }),
    ] })
    await render()
    const now = q('inbox-thread-ses_now')!
    expect(now.querySelectorAll(':scope > span')).toHaveLength(2)
    expect(now.children[0]!.textContent).toBe('app1m')
    // The title has its line to itself.
    expect(now.children[1]!.textContent).toBe('Fix login')
    // Nothing is at work, so the list begins without a heading.
    expect(idsIn('inbox-group-recent')).toEqual(['ses_now', 'ses_week'])
    expect(q('inbox-group-recent-header')).toBeNull()
    expect(q('inbox-thread-ses_week')!.querySelectorAll(':scope > span')).toHaveLength(2)
    const past = q('inbox-thread-ses_past')!
    expect(past.querySelectorAll(':scope > span')).toHaveLength(1)
    expect(past.textContent).toBe('Fix login9d')
    expect(q('inbox-thread-project-icon-ses_past')?.getAttribute('class')).toContain('grayscale')
    expect(q('inbox-thread-project-icon-ses_now')?.getAttribute('class')).not.toContain('grayscale')
  })

  it('ends the first line of a roomy row with the time or the state alone, and puts the marks after the title', async () => {
    useWorkspace.setState({ inboxThreads: [
      thread({ id: 'ses_auto', automationId: 'aut_one', pinned: true }),
      thread({ id: 'ses_done', folderId: 'fld_web', directory: '/home/me/web', pinned: true, readAt: 0 }),
    ] })
    await render()
    for (const id of ['ses_auto', 'ses_done']) {
      const [first, second] = Array.from(q(`inbox-thread-${id}`)!.children)
      const marks = q(`inbox-thread-marks-${id}`)!
      expect(marks.children.length).toBeGreaterThan(0)
      expect(first!.contains(marks)).toBe(false)
      expect(second!.lastElementChild).toBe(marks)
    }
    expect(q('inbox-thread-ses_done')!.children[0]!.querySelector('[data-sign="check"]')).not.toBeNull()
  })

  it('folds Older up to its heading, which keeps the open and the selected threads in sight', async () => {
    useInboxView.setState({ olderOpen: false })
    const old = (id: string, days: number): InboxThread => thread({ id, title: id, lastActivityAt: Date.now() - days * 24 * HOUR })
    useWorkspace.setState({ inboxThreads: [thread({ id: 'ses_now' }), old('ses_x', 20), old('ses_y', 30), old('ses_z', 40)] })
    await render()
    const heading = q('inbox-group-older-header')!
    expect(heading.tagName).toBe('BUTTON')
    expect(heading.textContent).toBe('Older3')
    expect(heading.getAttribute('aria-expanded')).toBe('false')
    expect(idsIn('inbox-group-older')).toEqual([])
    await act(async () => useWorkspace.setState({ selectedInboxThreadId: 'ses_y' }))
    expect(idsIn('inbox-group-older')).toEqual(['ses_y'])
    await act(async () => heading.click())
    expect(idsIn('inbox-group-older')).toEqual(['ses_x', 'ses_y', 'ses_z'])
    expect(localStorage.getItem(INBOX_OLDER_OPEN_STORAGE_KEY)).toBe('on')
    await act(async () => q('inbox-thread-ses_z')!.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true })))
    await act(async () => q('inbox-group-older-header')!.click())
    expect(idsIn('inbox-group-older')).toEqual(['ses_y', 'ses_z'])
    expect(localStorage.getItem(INBOX_OLDER_OPEN_STORAGE_KEY)).toBe('off')
  })

  it('does not fold Older when there is nothing else to show', async () => {
    useInboxView.setState({ olderOpen: false })
    useWorkspace.setState({ inboxThreads: [thread({ id: 'ses_x', lastActivityAt: Date.now() - 20 * 24 * HOUR })] })
    await render()
    expect(q('inbox-group-older-header')?.tagName).toBe('DIV')
    expect(idsIn('inbox-group-older')).toEqual(['ses_x'])
  })

  it('moves no row, and changes none in height, when a thread is marked unread, opened or read', async () => {
    useInboxView.setState({ previews: true })
    const list = ['ses_a', 'ses_b', 'ses_c', 'ses_d'].map((id, index) => thread({ id, preview: id === 'ses_c' ? undefined : 'Said this.', lastActivityAt: Date.now() - (index + 1) * 60_000 }))
    const show = (readAt: number, selected: string | null) => act(async () => useWorkspace.setState({
      selectedInboxThreadId: selected, inboxThreads: list.map((item) => item.id === 'ses_c' ? { ...item, readAt } : item),
    }))
    const layout = (): string[] => idsIn('inbox-thread-list').map((id) => `${id} ${q(`inbox-thread-${id}`)!.querySelectorAll(':scope > span').length}`)
    await show(Date.now(), null)
    await render()
    const before = layout()
    expect(before.map((row) => row.split(' ')[0])).toEqual(['ses_a', 'ses_b', 'ses_c', 'ses_d'])
    for (const [readAt, selected] of [[0, null], [0, 'ses_c'], [Date.now(), 'ses_c'], [Date.now(), 'ses_a']] as const) {
      await show(readAt, selected)
      expect(layout()).toEqual(before)
    }
  })

  it('keeps old threads that are unread or need you in sight while Older is folded', async () => {
    useInboxView.setState({ olderOpen: false })
    const old = (id: string, overrides: Partial<InboxThread>): InboxThread => thread({ id, lastActivityAt: Date.now() - 20 * 24 * HOUR, ...overrides })
    useWorkspace.setState({ inboxThreads: [
      thread({ id: 'ses_now' }), old('ses_failed', { status: 'error', readAt: 0 }), old('ses_news', { readAt: 0 }), old('ses_quiet', {}),
    ] })
    await render()
    expect(idsIn('inbox-group-older').sort()).toEqual(['ses_failed', 'ses_news'])
  })

  it('leaves the project, the branch and other marks out while one project is in view', async () => {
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

  it('marks unread with Done and a heavier title, or with a dot when there is no state to name', async () => {
    useWorkspace.setState({ inboxThreads: [thread({ id: 'ses_new', readAt: 0 }), thread({ id: 'ses_idle', readAt: 0, status: 'idle' }), thread({ id: 'ses_old', lastActivityAt: Date.now() - 120_000 })] })
    await render()
    const unread = q('inbox-thread-ses_new')!
    expect(unread.textContent).toContain('Unread')
    expect(unread.querySelector('[data-testid="inbox-status-chip"]')?.textContent).toBe('Done')
    expect(unread.querySelector('[aria-label="Unread"]')).toBeNull()
    expect(q('inbox-thread-ses_idle')!.querySelector('[aria-label="Unread"]')).not.toBeNull()
    expect(q('inbox-thread-title-ses_new')?.className).toContain('font-bold')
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

  it('has a thread under Working from the start of its run to the end, and then at the top of the list below', async () => {
    const old = thread({ id: 'ses_a', lastActivityAt: Date.now() - 20 * 24 * HOUR })
    const newer = thread({ id: 'ses_b' })
    const show = (item: InboxThread) => act(async () => useWorkspace.setState({ inboxThreads: [newer, item] }))
    await show(old)
    await render()
    expect(idsIn('inbox-thread-list')).toEqual(['ses_b', 'ses_a'])
    const now = Date.now()
    await show({ ...old, status: 'working', workingSince: now })
    expect(idsIn('inbox-group-working')).toEqual(['ses_a'])
    await show({ ...old, status: 'attention', attentionReason: 'permission', workingSince: now, lastActivityAt: now + 1 })
    expect(idsIn('inbox-group-working')).toEqual(['ses_a'])
    await show({ ...old, lastActivityAt: now + 2 })
    expect(q('inbox-group-working')).toBeNull()
    expect(idsIn('inbox-group-recent')).toEqual(['ses_a', 'ses_b'])
  })

  it('leaves the threads at work in the list while the Working section is off, and remembers it', async () => {
    await render()
    await act(async () => useInboxView.getState().setWorkingGroup(false))
    expect(groupIds()).toEqual(['Pinned', 'Recent', 'Older'])
    expect(idsIn('inbox-group-recent')).toEqual(['ses_run', 'ses_ask', 'ses_failed', 'ses_done'])
    expect(q('inbox-group-recent-header')).toBeNull()
    expect(getInboxWorkingGroup()).toBe(false)
    localStorage.clear()
    expect(getInboxWorkingGroup()).toBe(true)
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
    expect(groupIds()).toEqual(['Working', 'Recent'])
    expect(idsIn('inbox-group-working')).toEqual(['ses_ask'])
    expect(idsIn('inbox-group-recent')).toEqual(['ses_failed'])
    await showInboxThreads(container, 'Parked')
    expect(groupIds()).toEqual(['Recent'])
    expect(idsIn('inbox-group-recent')).toEqual(['ses_parked'])
    const back = q('inbox-thread-park-ses_parked')!
    expect(back.textContent).toBe('To Inbox')
    expect(back.getAttribute('aria-label')).toBe('Move to Inbox')
    expect(back.querySelector('.status-tile[data-sign="tray"]')).not.toBeNull()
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
      inboxThreads: [
        thread({ id: 'ses_said', readAt: 0, preview: 'Added left-pad and committed it.' }),
        thread({ id: 'ses_new', readAt: 0, lastActivityAt: Date.now() - 120_000 }),
        thread({ id: 'ses_read', preview: 'Nothing new here.' }),
        thread({ id: 'ses_read_new' }),
      ],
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
    // One with nothing yet keeps the line, so that no row grows later.
    expect(q('inbox-thread-preview-ses_new')?.textContent).toBe('\u00a0')
    expect(q('inbox-thread-preview-ses_read')?.textContent).toBe('Nothing new here.')
    expect(loadPreviews).toHaveBeenCalledWith({ enabled: true, ids: ['ses_read_new', 'ses_new'] })
    // Once it arrives, nothing more is asked.
    loadPreviews.mockClear()
    await act(async () => useWorkspace.setState({ inboxThreads: useWorkspace.getState().inboxThreads.map((item) => ({ ...item, preview: item.preview ?? 'Hello.' })) }))
    expect(q('inbox-thread-preview-ses_new')?.textContent).toBe('Hello.')
    expect(loadPreviews).not.toHaveBeenCalled()
  })

  it('says to start a stopped sandbox to see its last reply, and reads it once the sandbox runs', async () => {
    const sandboxed = thread({ readAt: 0,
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
    expect(items).toEqual(['inbox-setting-working', 'inbox-setting-previews', 'inbox-setting-changes', 'inbox-setting-next-suggestion'])
    const item = document.body.querySelector<HTMLElement>('[data-testid="inbox-setting-previews"]')!
    expect(item.textContent).toContain('Preview line')
    await act(async () => item.click())
    expect(useInboxView.getState().previews).toBe(true)
    expect(q('inbox-thread-preview-ses_said')).not.toBeNull()
  })
})
