// @vitest-environment happy-dom

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatDraft, ChatDraftRequest, ChatForkRequest, ChatForkResult, InboxRemoveRequest, InboxThread } from '../src/shared/types'
import { InboxPanel } from '../src/renderer/components/InboxPanel'
import { InboxThreadView } from '../src/renderer/components/InboxThreadView'
import { useInboxChat } from '../src/renderer/store/inbox-chat'
import { useInboxView } from '../src/renderer/store/inbox-view'
import { useSandboxStatus } from '../src/renderer/store/sandbox-status'
import { useWorkspace } from '../src/renderer/store/workspace'
import { messageInput, pressMessageKey } from './helpers/chat-input'
import { foundTitles, openInboxFilterMenu, openInboxSearch, showInboxThreads } from './helpers/inbox-toolbar'

const roots: Root[] = []
const setRead = vi.fn(async () => null)
const remove = vi.fn(async (_request: InboxRemoveRequest): Promise<void> => undefined)
const folders = vi.fn(async () => ({ folders: [], composer: {} }))
const fork = vi.fn(async (_request: ChatForkRequest): Promise<ChatForkResult> => ({ thread: thread({ id: 'ses_fork', title: 'Fix login (fork #1)', status: 'idle', forkedFrom: 'ses_one', readAt: Date.now(), lastActivityAt: Date.now() }) }))
const draft = vi.fn(async (_request: ChatDraftRequest): Promise<ChatDraft> => ({ text: '', revision: 0, attachments: [] }))

function thread(overrides: Partial<InboxThread> = {}): InboxThread {
  return {
    id: 'ses_one',
    title: 'Fix login',
    directory: '/home/me/app',
    target: { kind: 'wsl', distro: 'Ubuntu' },
    branch: 'feature/login',
    model: { id: 'model-1', providerId: 'provider-1' },
    status: 'completed',
    createdAt: 1,
    lastActivityAt: Date.now() - 5 * 60_000,
    readAt: 0,
    archived: false,
    folderId: 'fld_app',
    ...overrides
  }
}

async function render(element: Parameters<Root['render']>[0]): Promise<HTMLElement> {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  await act(async () => root.render(element))
  return container
}

async function openThreadMenu(row: HTMLElement): Promise<void> {
  await act(async () => row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20, button: 2 })))
}

async function chooseThreadAction(label: string): Promise<void> {
  const item = Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((entry) => entry.textContent?.trim() === label)
  if (!item) throw new Error(`Missing context menu action: ${label}`)
  await act(async () => item.click())
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('api', {
    inbox: { setRead, setArchived: vi.fn(async () => null), setPinned: vi.fn(async () => null), remove, folders },
    chat: {
      draft,
      fork,
      subscribe: vi.fn(async () => undefined),
      unsubscribe: vi.fn(async () => undefined),
      messages: vi.fn(async () => ({
        messages: [{ kind: 'user', id: 'msg_1', time: 1, text: 'Please fix the login' }],
        older: null,
        running: false
      })),
      requests: vi.fn(async () => ({ permissions: [], forms: [] })),
      options: vi.fn(() => new Promise(() => {}))
    }
  })
  setRead.mockClear()
  remove.mockReset()
  remove.mockResolvedValue(undefined)
  folders.mockClear()
  fork.mockClear()
  draft.mockClear()
  useInboxChat.setState({ threads: {}, recent: [], draftReloads: {} })
  useWorkspace.setState({
    platform: { platform: 'win32', isWindows: true },
    wslAvailable: true,
    inboxThreads: [],
    selectedInboxThreadId: null,
    inboxCues: {},
    settingsDialog: { open: false, section: 'appearance' }
  })
})

afterEach(async () => {
  await act(async () => roots.splice(0).forEach((root) => root.unmount()))
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('Inbox chat message history', () => {
  it('recalls only nonempty user text from this conversation and pending messages', async () => {
    vi.mocked(window.api.chat.messages).mockResolvedValue({
      messages: [
        { kind: 'user', id: 'msg_1', time: 1, text: 'First message' },
        { kind: 'assistant', id: 'msg_2', time: 2, agent: 'build', model: { id: 'm', providerId: 'p' }, completed: true, parts: [{ kind: 'text', text: 'Reply' }] },
        { kind: 'user', id: 'msg_3', time: 3, text: ' \n ' },
        { kind: 'user', id: 'msg_4', time: 4, text: 'Second message', attachments: [{ id: 'file_1', name: 'notes.txt', mime: 'text/plain', size: 10 }] },
        { kind: 'user', id: 'msg_8', time: 8, text: 'Reverted message' },
      ],
      older: null,
      running: false,
      revert: { messageId: 'msg_8', files: [] },
      pending: [{ id: 'msg_9', delivery: 'queue', message: { kind: 'user', id: 'msg_9', time: 9, text: 'Queued message' } }],
    })
    useWorkspace.setState({ inboxThreads: [thread()], selectedInboxThreadId: 'ses_one' })
    const main = await render(createElement(InboxThreadView))
    const input = messageInput(main)
    await pressMessageKey(input, 'ArrowUp')
    expect(input.state.doc.toString()).toBe('Queued message')
    await pressMessageKey(input, 'ArrowUp')
    expect(input.state.doc.toString()).toBe('Second message')
    expect(main.querySelector('[aria-label="Attachments"]')).toBeNull()
    await pressMessageKey(input, 'ArrowUp')
    expect(input.state.doc.toString()).toBe('First message')
    await pressMessageKey(input, 'ArrowUp')
    expect(input.state.doc.toString()).toBe('First message')
    expect(draft).toHaveBeenLastCalledWith({ key: 'thread:ses_one', action: 'text', text: 'First message' })
  })

  it('loads earlier pages when Up reaches the oldest loaded user message', async () => {
    vi.mocked(window.api.chat.messages).mockImplementation(async ({ cursor }) => {
      if (cursor === 'earliest') return { messages: [{ kind: 'user', id: 'msg_1', time: 1, text: 'First message' }], older: null, running: false }
      if (cursor === 'earlier') return {
        messages: [{ kind: 'assistant', id: 'msg_4', time: 4, agent: 'build', model: { id: 'm', providerId: 'p' }, completed: true, parts: [{ kind: 'text', text: 'Reply' }] }],
        older: 'earliest', running: false,
      }
      return { messages: [{ kind: 'user', id: 'msg_5', time: 5, text: 'Latest message' }], older: 'earlier', running: false }
    })
    useWorkspace.setState({ inboxThreads: [thread()], selectedInboxThreadId: 'ses_one' })
    const main = await render(createElement(InboxThreadView))
    const input = messageInput(main)
    await pressMessageKey(input, 'ArrowUp')
    expect(input.state.doc.toString()).toBe('Latest message')
    expect(window.api.chat.messages).toHaveBeenCalledTimes(1)
    await pressMessageKey(input, 'ArrowUp')
    expect(input.state.doc.toString()).toBe('First message')
    expect(window.api.chat.messages).toHaveBeenCalledWith({ threadId: 'ses_one', cursor: 'earlier' })
    expect(window.api.chat.messages).toHaveBeenCalledWith({ threadId: 'ses_one', cursor: 'earliest' })
    await pressMessageKey(input, 'ArrowUp')
    expect(input.state.doc.toString()).toBe('First message')
    expect(window.api.chat.messages).toHaveBeenCalledTimes(3)
    await pressMessageKey(input, 'ArrowDown')
    expect(input.state.doc.toString()).toBe('Latest message')
    await pressMessageKey(input, 'ArrowDown')
    expect(input.state.doc.toString()).toBe('')
  })

  it('keeps recalled text after a page fails and allows another Up to retry', async () => {
    vi.mocked(window.api.chat.messages)
      .mockResolvedValueOnce({ messages: [{ kind: 'user', id: 'msg_5', time: 5, text: 'Latest message' }], older: 'earlier', running: false })
      .mockRejectedValueOnce(new Error('Service unavailable'))
      .mockResolvedValueOnce({ messages: [{ kind: 'user', id: 'msg_1', time: 1, text: 'First message' }], older: null, running: false })
    useWorkspace.setState({ inboxThreads: [thread()], selectedInboxThreadId: 'ses_one' })
    const main = await render(createElement(InboxThreadView))
    const input = messageInput(main)
    await pressMessageKey(input, 'ArrowUp')
    await pressMessageKey(input, 'ArrowUp')
    expect(input.state.doc.toString()).toBe('Latest message')
    expect(main.textContent).toContain('Service unavailable')
    expect(window.api.chat.messages).toHaveBeenCalledTimes(2)
    await pressMessageKey(input, 'ArrowUp')
    expect(input.state.doc.toString()).toBe('First message')
    expect(window.api.chat.messages).toHaveBeenCalledTimes(3)
  })
})

describe('Inbox', () => {
  it.each([
    ['Pin', 'setPinned', { pinned: true }],
    ['Mark as unread', 'setRead', { read: false }],
    ['Park', 'setArchived', { archived: true }],
  ] as const)('applies %s to selected threads without opening them', async (label, method, values) => {
    useWorkspace.setState({
      inboxThreads: [thread({ readAt: Date.now() }), thread({ id: 'ses_two', title: 'Second', readAt: Date.now() }), thread({ id: 'ses_three', title: 'Third', readAt: Date.now() })],
      selectedInboxThreadId: 'ses_one',
    })
    const panel = await render(createElement(InboxPanel))
    const second = panel.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-ses_two"]')!
    await act(async () => second.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true })))
    expect(useWorkspace.getState().selectedInboxThreadId).toBe('ses_one')
    expect(panel.querySelectorAll('[aria-label$=", selected"]')).toHaveLength(2)
    expect(second.getAttribute('aria-label')).toBe('Second, selected')
    await openThreadMenu(second)
    expect(Array.from(document.body.querySelectorAll('[role="menuitem"]')).map((item) => item.textContent?.trim())).toEqual(['Pin', 'Mark as unread', 'Snooze', 'Park', 'Delete…'])
    await chooseThreadAction(label)
    expect(window.api.inbox[method]).toHaveBeenCalledTimes(2)
    expect(window.api.inbox[method]).toHaveBeenCalledWith({ id: 'ses_one', ...values })
    expect(window.api.inbox[method]).toHaveBeenCalledWith({ id: 'ses_two', ...values })
    expect(panel.querySelectorAll('[aria-label$=", selected"]')).toHaveLength(0)
  })

  it('keeps only failed threads selected for retry and lets a regular click clear selection', async () => {
    useWorkspace.setState({ inboxThreads: [thread({ readAt: Date.now() }), thread({ id: 'ses_two', title: 'Second', readAt: Date.now() })], selectedInboxThreadId: 'ses_one' })
    vi.mocked(window.api.inbox.setPinned).mockImplementation(async ({ id }) => {
      if (id === 'ses_two') throw new Error('Failed')
      return null
    })
    const panel = await render(createElement(InboxPanel))
    const second = panel.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-ses_two"]')!
    await act(async () => second.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true })))
    await openThreadMenu(second)
    await chooseThreadAction('Pin')
    expect(panel.querySelectorAll('[aria-label$=", selected"]')).toHaveLength(1)
    expect(panel.querySelector('[role="alert"]')?.textContent).toContain('Could not update 1 thread')
    await act(async () => second.click())
    expect(panel.querySelectorAll('[aria-label$=", selected"]')).toHaveLength(0)
    expect(useWorkspace.getState().selectedInboxThreadId).toBe('ses_two')
  })

  it('uses the clicked selected thread to choose the action and leaves an unselected thread menu alone', async () => {
    useWorkspace.setState({
      inboxThreads: [thread({ pinned: false, readAt: Date.now() }), thread({ id: 'ses_two', title: 'Second', pinned: true, readAt: Date.now() }), thread({ id: 'ses_three', title: 'Third', readAt: Date.now() })],
      selectedInboxThreadId: 'ses_one',
    })
    const panel = await render(createElement(InboxPanel))
    const second = panel.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-ses_two"]')!
    const third = panel.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-ses_three"]')!
    await act(async () => second.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true })))
    await openThreadMenu(third)
    expect(document.body.textContent).toContain('Rename')
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    await openThreadMenu(second)
    await chooseThreadAction('Unpin')
    expect(window.api.inbox.setPinned).toHaveBeenCalledTimes(2)
    expect(window.api.inbox.setPinned).toHaveBeenCalledWith({ id: 'ses_one', pinned: false })
    expect(window.api.inbox.setPinned).toHaveBeenCalledWith({ id: 'ses_two', pinned: false })
  })

  it('selects and deselects threads across the groups of the list', async () => {
    useWorkspace.setState({ inboxThreads: [thread({ readAt: Date.now() }), thread({ id: 'ses_two', pinned: true, readAt: Date.now() })], selectedInboxThreadId: 'ses_one' })
    const panel = await render(createElement(InboxPanel))
    const pinned = panel.querySelector<HTMLButtonElement>('[data-testid="inbox-group-pinned"] [data-testid="inbox-thread-ses_two"]')!
    await act(async () => pinned.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true })))
    expect(panel.querySelectorAll('[aria-label$=", selected"]')).toHaveLength(2)
    await act(async () => pinned.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true })))
    expect(panel.querySelectorAll('[aria-label$=", selected"]')).toHaveLength(1)
  })

  it('is locked where OpenCode’s service is not reachable, and works elsewhere', async () => {
    useWorkspace.setState({ platform: { platform: 'linux', isWindows: false }, inboxThreads: [thread()] })
    const panel = await render(createElement(InboxPanel))
    expect(panel.querySelector('[data-testid="inbox-locked"]')).not.toBeNull()
    expect(panel.querySelector('[data-testid="inbox-thread-ses_one"]')).toBeNull()
    const main = await render(createElement(InboxThreadView))
    expect(main.querySelector('[data-testid="inbox-locked"]')).not.toBeNull()
    expect(main.querySelector('[aria-label="Regenerate title"]')).toBeNull()

    useWorkspace.setState({ platform: { platform: 'win32', isWindows: true } })
    const open = await render(createElement(InboxPanel))
    expect(open.querySelector('[data-testid="inbox-locked"]')).toBeNull()
    expect(open.querySelector('[data-testid="inbox-thread-ses_one"]')).not.toBeNull()
  })

  it('says how to start a thread while empty', async () => {
    useWorkspace.setState({ inboxThreads: [] })
    const panel = await render(createElement(InboxPanel))
    expect(panel.textContent).toContain('No threads yet.')
    expect(panel.textContent).toContain('Start one with New thread.')
  })

  it('lists threads like mail and opens the selected one', async () => {
    useWorkspace.setState({
      inboxThreads: [
        thread(),
        thread({ id: 'ses_two', title: 'Old work', readAt: Date.now(), lastActivityAt: Date.now() - 2 * 3_600_000, status: 'idle' })
      ]
    })
    const panel = await render(createElement(InboxPanel))
    const rows = panel.querySelectorAll('[data-testid^="inbox-thread-ses_"]')
    expect(Array.from(rows).map((row) => row.getAttribute('data-testid'))).toEqual(['inbox-thread-ses_one', 'inbox-thread-ses_two'])
    const first = rows[0] as HTMLElement
    expect(first.dataset.unread).toBe('true')
    expect(first.textContent).toContain('Fix login')
    // The project (with one project in view) and the branch are left to the hover card.
    expect(first.textContent).not.toContain('app')
    expect(first.textContent).not.toContain('feature/login')
    // The model is left out of the row; the thread's header says it.
    expect(first.textContent).not.toContain('model-1')
    // Finished is news while it is unread, so its row says so where the time is; read, the row has its time.
    expect(first.textContent).toContain('Done')
    expect(first.textContent).not.toContain('5m')
    expect(rows[1]!.textContent).not.toContain('Done')
    expect((rows[1] as HTMLElement).dataset.unread).toBeUndefined()
    expect(rows[1]!.textContent).toContain('2h')
    // Unread stands out by weight and colour: heavier and full colour against regular and softer.
    const title = (row: Element) => row.querySelector('.truncate')!.className
    expect(title(rows[0]!)).toContain('font-bold')
    expect(title(rows[1]!)).toContain('font-normal')
    expect(title(rows[1]!)).not.toContain('text-fg-muted')
    expect(title(rows[0]!)).toContain('text-fg')
    expect(title(rows[1]!)).toContain('text-(--title-rest)')

    await act(async () => first.click())
    expect(useWorkspace.getState().selectedInboxThreadId).toBe('ses_one')
    expect(setRead).toHaveBeenCalledWith({ id: 'ses_one', read: true })

    const main = await render(createElement(InboxThreadView))
    expect(main.textContent).toContain('Fix login')
    await act(async () => main.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-capsule"]')!.click())
    expect(document.querySelector('[data-testid="inbox-thread-folder"]')?.textContent).toBe('app')
    expect(document.querySelector('[data-testid="inbox-thread-folder"]')?.getAttribute('title')).toBe('/home/me/app (Ubuntu)')
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    await vi.waitFor(() => expect(main.textContent).toContain('Please fix the login'))
    expect(main.querySelector('[data-testid="chat-composer"]')).not.toBeNull()
  })

  it('parks a thread straight from its row and shows a spinner while it works', async () => {
    useWorkspace.setState({ inboxThreads: [thread({ status: 'working' })] })
    const panel = await render(createElement(InboxPanel))
    expect(panel.querySelector('[data-testid="inbox-status-chip"] svg.animate-spin')).not.toBeNull()
    const park = panel.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-park-ses_one"]')!
    expect(park.getAttribute('aria-label')).toBe('Park')
    expect(park.textContent).toBe('Park')
    expect(park.querySelector('.status-tile[data-sign="park"]')).not.toBeNull()
    await act(async () => park.click())
    expect(window.api.inbox.setArchived).toHaveBeenCalledWith({ id: 'ses_one', archived: true })
    // The row itself is not clicked, so the thread is not opened.
    expect(useWorkspace.getState().selectedInboxThreadId).toBeNull()
  })

  it('counts up how long a working thread has been going in its pill', async () => {
    vi.useFakeTimers({ now: 5_000_000 })
    try {
      useWorkspace.setState({
        inboxThreads: [
          thread({ id: 'ses_one', status: 'working', workingSince: 5_000_000 - 90_000 }),
          // Working, but nothing says since when: the spinner alone, named for screen readers.
          thread({ id: 'ses_two', status: 'working' }),
          thread({ id: 'ses_three', status: 'completed', readAt: Date.now() })
        ]
      })
      const panel = await render(createElement(InboxPanel))
      const chip = (id: string): string | undefined =>
        panel.querySelector(`[data-testid="inbox-thread-${id}"] [data-testid="inbox-status-chip"]`)?.textContent ?? undefined
      // The row has room for the spinner and the time only.
      expect(chip('ses_one')).toBe('1m 30s')
      expect(chip('ses_two')).toBe('Working')
      expect(chip('ses_three')).toBeUndefined()
      // A status takes the time's place at the top of the row; a finished thread shows its time there instead.
      expect(panel.querySelector('[data-testid="inbox-thread-ses_one"] time')).toBeNull()
      expect(panel.querySelector('[data-testid="inbox-thread-ses_three"] time')).not.toBeNull()

      // The count moves on a moment after each whole second has passed, never before it.
      await act(async () => { vi.advanceTimersByTime(900) })
      expect(chip('ses_one')).toBe('1m 30s')
      await act(async () => { vi.advanceTimersByTime(200) })
      expect(chip('ses_one')).toBe('1m 31s')
      await act(async () => { vi.advanceTimersByTime(30_000) })
      expect(chip('ses_one')).toBe('2m 1s')
      expect(panel.querySelector('[data-testid="inbox-thread-ses_one"] [role="timer"]')).not.toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops the clock when the thread stops working', async () => {
    vi.useFakeTimers({ now: 5_000_000 })
    try {
      useWorkspace.setState({ inboxThreads: [thread({ status: 'working', workingSince: 5_000_000 - 5_000 })] })
      const panel = await render(createElement(InboxPanel))
      expect(panel.querySelector('[data-testid="inbox-status-chip"]')?.textContent).toBe('5s')
      await act(async () => {
        useWorkspace.setState({ inboxThreads: [thread({ status: 'completed', readAt: Date.now() })] })
      })
      expect(panel.querySelector('[data-testid="inbox-status-chip"]')).toBeNull()
      expect(panel.querySelector('[role="timer"]')).toBeNull()
      // Nothing is left ticking once the pill no longer shows a count.
      expect(vi.getTimerCount()).toBeLessThanOrEqual(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('cues something new in the thread being read with a glow on its row and a pop of its chip, for a moment', async () => {
    useWorkspace.setState({
      // Failed rather than Done, which a row does not show.
      inboxThreads: [thread({ status: 'error', readAt: Date.now() }), thread({ id: 'ses_two', status: 'error', readAt: Date.now() })],
      inboxCues: { ses_one: Date.now() - 100, ses_two: Date.now() - 60_000 }
    })
    const panel = await render(createElement(InboxPanel))
    const row = (id: string): Element => panel.querySelector(`[data-testid="inbox-thread-${id}"]`)!.parentElement!
    expect(panel.querySelector('[data-testid="inbox-thread-cue-ses_one"]')).not.toBeNull()
    expect(row('ses_one').querySelector('[data-testid="inbox-status-chip"]')?.classList.contains('inbox-cue-pop')).toBe(true)
    // A cue that has run its course is not played again when the row is drawn anew.
    expect(panel.querySelector('[data-testid="inbox-thread-cue-ses_two"]')).toBeNull()
    expect(row('ses_two').querySelector('[data-testid="inbox-status-chip"]')?.classList.contains('inbox-cue-pop')).toBe(false)
    // It is only a cue: the thread stays read.
    expect(panel.querySelector('[data-unread]')).toBeNull()

    // A newer cue replaces the element, which is what starts the animation again.
    const first = panel.querySelector('[data-testid="inbox-thread-cue-ses_one"]')
    await act(async () => useWorkspace.setState({ inboxCues: { ses_one: Date.now() + 1 } }))
    expect(panel.querySelector('[data-testid="inbox-thread-cue-ses_one"]')).not.toBe(first)
  })

  it('keeps the open thread unread when the window comes back, until a click or a key in the thread', async () => {
    useWorkspace.setState({ inboxThreads: [thread()], selectedInboxThreadId: 'ses_one' })
    const view = await render(createElement(InboxThreadView))
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(setRead).not.toHaveBeenCalled()

    const inside = view.firstElementChild!.lastElementChild!
    await act(async () => { inside.dispatchEvent(new Event('pointerdown', { bubbles: true })) })
    expect(setRead).toHaveBeenCalledWith({ id: 'ses_one', read: true })

    setRead.mockClear()
    await act(async () => { inside.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true })) })
    expect(setRead).toHaveBeenCalledWith({ id: 'ses_one', read: true })
  })

  it('filters and searches the list', async () => {
    useWorkspace.setState({
      inboxThreads: [
        thread({ readAt: Date.now() }),
        thread({ id: 'ses_two', title: 'Question', status: 'attention', attentionReason: 'question', branch: null, readAt: Date.now() })
      ]
    })
    const panel = await render(createElement(InboxPanel))
    await openInboxFilterMenu(panel)
    expect(Array.from(document.body.querySelectorAll('[role="menuitemradio"]')).map((item) => item.textContent))
      .toEqual(['All', 'Unread', 'Parked'])
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    await showInboxThreads(panel, 'Parked')
    expect(panel.textContent).toContain('No parked threads.')
    // A narrowed list says so, with a way back, under the toolbar.
    expect(panel.querySelector('[data-testid="inbox-status-filter"]')?.textContent).toBe('Parked')
    await showInboxThreads(panel, 'Unread')
    expect(panel.querySelector('[data-testid="inbox-thread-ses_one"]')).toBeNull()
    expect(panel.querySelector('[data-testid="inbox-thread-ses_two"]')).not.toBeNull()
    await act(async () => panel.querySelector<HTMLElement>('[aria-label="Show all threads"]')!.click())
    expect(panel.querySelector('[data-testid="inbox-status-filter"]')).toBeNull()

    // The search field is always there.
    const search = await openInboxSearch(panel)
    expect(search.getAttribute('placeholder')).toBe('Search')
    expect(panel.querySelector('[aria-label="Clear search"]')).toBeNull()
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(search, 'feature')
      search.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(foundTitles(panel)).toEqual(['ses_one'])
    expect(panel.querySelector('[data-testid="inbox-thread-list"]')!.getAttribute('aria-hidden')).toBe('true')
    await act(async () => panel.querySelector<HTMLButtonElement>('[aria-label="Clear search"]')!.click())
    expect(panel.querySelector('[data-testid="inbox-thread-list"]')!.hasAttribute('aria-hidden')).toBe(false)
    expect(search.value).toBe('')
    expect(document.activeElement).toBe(search)
    expect(panel.querySelector('[aria-label="Clear search"]')).toBeNull()
    expect(panel.querySelector('[data-testid="inbox-thread-ses_one"]')).not.toBeNull()
    expect(panel.querySelector('[data-testid="inbox-thread-ses_two"]')).not.toBeNull()
  })

  it('empties the search with the first Escape and leaves the field with the next', async () => {
    useWorkspace.setState({ inboxThreads: [thread({ readAt: Date.now() })] })
    const panel = await render(createElement(InboxPanel))
    const field = (): HTMLInputElement => panel.querySelector<HTMLInputElement>('[aria-label="Search inbox"]')!
    await act(async () => {
      field().focus()
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), 'zebra')
      field().dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(foundTitles(panel)).toEqual([])
    const escape = (): Promise<void> => act(async () => void field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    await escape()
    expect(field().value).toBe('')
    expect(document.activeElement).toBe(field())
    expect(panel.querySelector('[data-testid="inbox-thread-ses_one"]')).not.toBeNull()
    await escape()
    expect(document.activeElement).not.toBe(field())
    expect(field()).not.toBeNull()
  })

  it('shows the filter button as on while the list is narrowed, and not otherwise', async () => {
    useWorkspace.setState({ inboxThreads: [thread({ readAt: Date.now() })] })
    const panel = await render(createElement(InboxPanel))
    const filterButton = (): HTMLElement => panel.querySelector<HTMLElement>('[data-testid="inbox-filter-button"]')!
    expect(filterButton().getAttribute('data-active')).toBeNull()
    expect(panel.querySelector('[data-testid="inbox-active-filters"]')).toBeNull()
    await showInboxThreads(panel, 'Parked')
    expect(filterButton().getAttribute('data-active')).toBe('true')
    await act(async () => panel.querySelector<HTMLElement>('[aria-label="Show all threads"]')!.click())
    expect(filterButton().getAttribute('data-active')).toBeNull()
  })
})

describe('Inbox thread fork', () => {
  const menuItem = (label: string): HTMLElement | undefined =>
    Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((item) => item.textContent?.trim() === label)
  const openMenu = async (panel: HTMLElement, id = 'ses_one'): Promise<void> => {
    const row = panel.querySelector(`[data-testid="inbox-thread-${id}"]`)!.parentElement!
    await act(async () => { row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20, button: 2 })) })
  }
  const choose = async (label: string): Promise<void> => {
    await act(async () => menuItem(label)!.click())
  }
  const alertText = (panel: HTMLElement): string | undefined => panel.querySelector('[data-testid="inbox-fork-error"]')?.textContent?.trim()

  it('offers Fork thread in the right-click menu, next to the other thread actions', async () => {
    useWorkspace.setState({ inboxThreads: [thread()] })
    const panel = await render(createElement(InboxPanel))
    await openMenu(panel)
    const labels = Array.from(document.body.querySelectorAll('[role="menuitem"]')).map((item) => item.textContent?.trim())
    expect(labels).toEqual(['Pin', 'Mark as read', 'Snooze', 'Park', 'Rename', 'Fork', 'Delete…'])
    expect(fork).not.toHaveBeenCalled()
  })

  it('renames a thread and clears the override using the context menu', async () => {
    useWorkspace.setState({ inboxThreads: [thread()] })
    const setCustomTitle = vi.fn(async ({ customTitle }: { id: string; customTitle: string | null }) => {
      const current = useWorkspace.getState().inboxThreads[0]!
      const { customTitle: _old, ...rest } = current
      return { ...rest, ...(customTitle ? { customTitle } : {}) }
    })
    window.api.inbox.setCustomTitle = setCustomTitle
    const panel = await render(createElement(InboxPanel))
    await openMenu(panel)
    // Nothing to clear yet, so it is not offered.
    expect(menuItem('Clear custom name')).toBeUndefined()
    await choose('Rename')
    const input = document.body.querySelector<HTMLInputElement>('input[id="inbox-thread-name-ses_one"]')!
    expect(input.value).toBe('Fix login')
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
      setter.call(input, 'My task')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => input.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    expect(setCustomTitle).toHaveBeenLastCalledWith({ id: 'ses_one', customTitle: 'My task' })
    expect(panel.textContent).toContain('My task')
    await act(async () => useWorkspace.getState().upsertInboxThread({ ...useWorkspace.getState().inboxThreads[0]!, title: 'Updated OpenCode title' }))
    expect(panel.querySelector('[data-testid="inbox-thread-ses_one"]')?.textContent).toContain('My task')
    await openMenu(panel)
    await choose('Clear custom name')
    expect(setCustomTitle).toHaveBeenLastCalledWith({ id: 'ses_one', customTitle: null })
    expect(panel.textContent).toContain('Updated OpenCode title')
    expect(panel.textContent).not.toContain('My task')
  })

  it('forks the whole thread, adds the new thread to the list and opens it', async () => {
    useWorkspace.setState({ inboxThreads: [thread(), thread({ id: 'ses_two', title: 'Other', lastActivityAt: Date.now() - 9 * 60_000 })], selectedInboxThreadId: 'ses_two' })
    const panel = await render(createElement(InboxPanel))
    await openMenu(panel)
    await choose('Fork')
    // Only the thread is named: the service decides where a whole-conversation fork is cut.
    expect(fork).toHaveBeenCalledTimes(1)
    expect(fork).toHaveBeenCalledWith({ threadId: 'ses_one' })
    expect(draft).not.toHaveBeenCalled()
    expect(useWorkspace.getState().selectedInboxThreadId).toBe('ses_fork')
    const row = panel.querySelector('[data-testid="inbox-thread-ses_fork"]')
    expect(row?.textContent).toContain('Fix login (fork #1)')
    expect(row?.getAttribute('aria-current')).toBe('true')
    // The original is where it was, unchanged.
    expect(panel.querySelector('[data-testid="inbox-thread-ses_one"]')?.getAttribute('aria-current')).toBeNull()
    // The open thread is the card, and every title is in the full text colour, read or not.
    expect(panel.querySelector('[data-testid="inbox-thread-ses_fork"]')?.parentElement?.className).toContain('selected-row')
    expect(panel.querySelector('[data-testid="inbox-thread-ses_one"]')?.parentElement?.className).not.toContain('selected-row')
    expect(panel.querySelector('[data-testid="inbox-thread-ses_one"] .truncate')?.className).toContain('text-fg')
    expect(panel.querySelector('[data-testid="inbox-thread-ses_one"] .truncate')?.className).not.toContain('text-fg-muted')
    expect(useWorkspace.getState().inboxThreads.find((item) => item.id === 'ses_one')).toEqual(thread({ lastActivityAt: expect.any(Number) }))
    expect(panel.querySelector('[data-testid="inbox-fork-status"]')).toBeNull()
    expect(alertText(panel)).toBeUndefined()
  })

  it('puts the unfinished turn\'s text in the new thread\'s box when the fork was cut before it', async () => {
    fork.mockResolvedValueOnce({ thread: thread({ id: 'ses_fork', title: 'Fix login (fork #1)', status: 'idle', forkedFrom: 'ses_one' }), text: 'Run the whole suite' })
    useWorkspace.setState({ inboxThreads: [thread({ status: 'working' })] })
    const panel = await render(createElement(InboxPanel))
    await openMenu(panel)
    await choose('Fork')
    expect(draft).toHaveBeenCalledTimes(1)
    expect(draft).toHaveBeenCalledWith({ key: 'thread:ses_fork', action: 'prepend', text: 'Run the whole suite' })
    // The box that shows the draft is told to read it again, with the caret after the added text.
    expect(useInboxChat.getState().draftReloads.ses_fork).toEqual({ id: 1, caret: 'Run the whole suite'.length })
    expect(useWorkspace.getState().selectedInboxThreadId).toBe('ses_fork')
  })

  it('still opens the fork and says so when the text could not be put in its box', async () => {
    fork.mockResolvedValueOnce({ thread: thread({ id: 'ses_fork', title: 'Fix login (fork #1)', status: 'idle', forkedFrom: 'ses_one' }), text: 'Run the whole suite' })
    draft.mockRejectedValueOnce(new Error("Error invoking remote method 'chat:draft': Error: The text is too long to add to this draft."))
    useWorkspace.setState({ inboxThreads: [thread()] })
    const panel = await render(createElement(InboxPanel))
    await openMenu(panel)
    await choose('Fork')
    expect(useWorkspace.getState().selectedInboxThreadId).toBe('ses_fork')
    expect(useInboxChat.getState().threads.ses_fork?.notice)
      .toBe('The thread was forked, but the message could not be put in its box: The text is too long to add to this draft.')
    expect(useInboxChat.getState().draftReloads.ses_fork).toBeUndefined()
    expect(alertText(panel)).toBeUndefined()
  })

  it('shows that it is forking and waits for it before another fork', async () => {
    let finish!: (result: ChatForkResult) => void
    fork.mockImplementationOnce(() => new Promise<ChatForkResult>((resolve) => { finish = resolve }))
    useWorkspace.setState({ inboxThreads: [thread(), thread({ id: 'ses_two', title: 'Other', lastActivityAt: Date.now() - 9 * 60_000 })] })
    const panel = await render(createElement(InboxPanel))
    await openMenu(panel)
    await choose('Fork')
    expect(panel.querySelector('[data-testid="inbox-fork-status"]')?.textContent).toContain('Forking thread…')
    expect(useWorkspace.getState().selectedInboxThreadId).toBeNull()
    // Any thread's menu waits, so the same click cannot make two forks.
    await openMenu(panel, 'ses_two')
    expect(menuItem('Fork')?.hasAttribute('data-disabled')).toBe(true)
    await choose('Fork')
    expect(fork).toHaveBeenCalledTimes(1)
    await act(async () => finish({ thread: thread({ id: 'ses_fork', title: 'Fix login (fork #1)', status: 'idle', forkedFrom: 'ses_one' }) }))
    expect(panel.querySelector('[data-testid="inbox-fork-status"]')).toBeNull()
    expect(useWorkspace.getState().selectedInboxThreadId).toBe('ses_fork')
  })

  it('says why a fork failed, changes nothing, and lets the message be dismissed', async () => {
    fork.mockRejectedValueOnce(new Error("Error invoking remote method 'chat:fork': Error: This OpenCode service does not support forking. Update OpenCode and try again."))
    useWorkspace.setState({ inboxThreads: [thread()], selectedInboxThreadId: 'ses_one' })
    const panel = await render(createElement(InboxPanel))
    await openMenu(panel)
    await choose('Fork')
    expect(alertText(panel)).toBe('This OpenCode service does not support forking. Update OpenCode and try again.')
    expect(panel.querySelector('[data-testid="inbox-fork-status"]')).toBeNull()
    expect(useWorkspace.getState().selectedInboxThreadId).toBe('ses_one')
    expect(useWorkspace.getState().inboxThreads.map((item) => item.id)).toEqual(['ses_one'])

    // Trying again clears the old message first, and a dismissed one is gone.
    await openMenu(panel)
    await choose('Fork')
    expect(alertText(panel)).toBeUndefined()
    expect(useWorkspace.getState().selectedInboxThreadId).toBe('ses_fork')
    fork.mockRejectedValueOnce(new Error('Service unavailable'))
    await openMenu(panel, 'ses_one')
    await choose('Fork')
    expect(alertText(panel)).toBe('Service unavailable')
    await act(async () => (panel.querySelector('[data-testid="inbox-fork-error"] button') as HTMLButtonElement).click())
    expect(alertText(panel)).toBeUndefined()
  })
})

describe('Inbox row marks', () => {
  it('leaves a thread’s permissions, a fork and the agent that started it to the hover card, and marks a pin', async () => {
    useWorkspace.setState({ inboxThreads: [
      thread({ id: 'ses_ro', title: 'Looking', permissionMode: 'read-only', forkedFrom: 'ses_plain', spawnedBy: {}, pinned: true, readAt: Date.now() }),
    ] })
    const panel = await render(createElement(InboxPanel))
    const row = panel.querySelector('[data-testid="inbox-thread-ses_ro"]')!
    expect(row.querySelectorAll(':scope > span')).toHaveLength(1)
    expect(row.querySelector('[data-testid="inbox-thread-marks-ses_ro"]')?.children).toHaveLength(1)
    expect(Array.from(row.querySelectorAll('svg'), (icon) => icon.getAttribute('aria-label'))).toEqual(['Pinned'])
  })
})

describe('Inbox fork marker', () => {
  const original = (): InboxThread => thread({ id: 'ses_one', title: 'Fix login' })
  const fork = (): InboxThread => thread({ id: 'ses_fork', title: 'Fix login (fork #1)', forkedFrom: 'ses_one', status: 'idle', readAt: Date.now() })

  it('says in the header which thread this one was forked from, and opens that thread from there', async () => {
    useWorkspace.setState({ inboxThreads: [original(), fork()], selectedInboxThreadId: 'ses_fork' })
    const view = await render(createElement(InboxThreadView))
    expect(view.querySelector('[data-testid="inbox-thread-origin-badge"]')?.getAttribute('title')).toBe('Forked from another thread')
    await act(async () => view.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-capsule"]')!.click())
    const line = document.querySelector('[data-testid="inbox-forked-from"]')!
    expect(line.textContent).toBe('Forked fromFix login')
    expect(line.getAttribute('title')).toContain('same folder')
    await act(async () => line.querySelector('button')!.click())
    expect(useWorkspace.getState().selectedInboxThreadId).toBe('ses_one')
    // The original is not a fork, so it has no such line or mark.
    await act(async () => view.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-capsule"]')!.click())
    expect(document.querySelector('[data-testid="inbox-forked-from"]')).toBeNull()
    expect(view.querySelector('[data-testid="inbox-thread-origin-badge"]')).toBeNull()
  })

  it('does not offer a link when the thread it came from is no longer in the Inbox', async () => {
    useWorkspace.setState({ inboxThreads: [fork()], selectedInboxThreadId: 'ses_fork' })
    const view = await render(createElement(InboxThreadView))
    await act(async () => view.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-capsule"]')!.click())
    const line = document.querySelector('[data-testid="inbox-forked-from"]')!
    expect(line.textContent).toBe('Forked froma thread that is no longer in the Inbox')
    expect(line.querySelector('button')).toBeNull()
  })
})

describe('Inbox thread deletion and worktrees', () => {
  const worktree = { repository: '/home/me/app', root: '/home/me/.mde/worktrees/app-abc/1a2b3c4d', branch: 'mde/1a2b3c4d', base: 'main' }
  const inWorktree = (overrides: Partial<InboxThread> = {}): InboxThread =>
    thread({ directory: worktree.root, branch: worktree.branch, worktree, ...overrides })
  const dialog = (): HTMLElement | null => document.body.querySelector('[role="alertdialog"]')
  const checkbox = (): HTMLInputElement | null => document.body.querySelector('[data-testid="inbox-remove-worktree"]')
  const openDialog = async (panel: HTMLElement, id = 'ses_one'): Promise<void> => {
    const row = panel.querySelector(`[data-testid="inbox-thread-${id}"]`)!.parentElement!
    await act(async () => { row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20, button: 2 })) })
    const item = Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((entry) => entry.textContent?.trim() === 'Delete…')!
    await act(async () => item.click())
  }
  const confirm = async (): Promise<void> => {
    const button = Array.from(dialog()!.querySelectorAll('button')).find((entry) => /^Delete (from MDE|permanently)$/.test(entry.textContent!.trim()))!
    await act(async () => button.click())
  }

  it('deletes an ordinary thread with no worktree choice and no worktree flag', async () => {
    useWorkspace.setState({ inboxThreads: [thread()] })
    const panel = await render(createElement(InboxPanel))
    await openDialog(panel)
    expect(dialog()).not.toBeNull()
    expect(checkbox()).toBeNull()
    await confirm()
    expect(remove).toHaveBeenCalledWith({ id: 'ses_one' })
    await vi.waitFor(() => expect(useWorkspace.getState().inboxThreads).toEqual([]))
    expect(dialog()).toBeNull()
  })

  it('offers to remove a worktree thread’s worktree, off unless ticked', async () => {
    useWorkspace.setState({ inboxThreads: [inWorktree()] })
    const panel = await render(createElement(InboxPanel))
    await openDialog(panel)
    expect(checkbox()?.checked).toBe(false)
    expect(dialog()?.textContent).toContain('Also remove the worktree')
    expect(dialog()?.textContent).toContain('mde/1a2b3c4d')
    await confirm()
    expect(remove).toHaveBeenCalledWith({ id: 'ses_one' })
    expect(remove.mock.calls[0]?.[0]).not.toHaveProperty('removeWorktree')
  })

  it('removes the worktree too when ticked', async () => {
    useWorkspace.setState({ inboxThreads: [inWorktree()] })
    const panel = await render(createElement(InboxPanel))
    await openDialog(panel)
    await act(async () => checkbox()!.click())
    expect(checkbox()?.checked).toBe(true)
    await confirm()
    expect(remove).toHaveBeenCalledWith({ id: 'ses_one', removeWorktree: true })
    await vi.waitFor(() => expect(useWorkspace.getState().inboxThreads).toEqual([]))
  })

  it('reads the folder list again when the worktree went with the thread, since its entry did too', async () => {
    useInboxChat.setState({ folders: [{ id: 'fld_tree', name: 'app · mde/1a2b3c4d', directory: worktree.root, target: { kind: 'wsl', distro: 'Ubuntu' }, createdAt: 1, lastUsedAt: 1, worktree }], composer: {} })
    useWorkspace.setState({ inboxThreads: [inWorktree()] })
    const panel = await render(createElement(InboxPanel))
    await openDialog(panel)
    await act(async () => checkbox()!.click())
    await confirm()
    await vi.waitFor(() => expect(folders).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(useInboxChat.getState().folders).toEqual([]))
  })

  it('leaves the folder list alone when only the thread is deleted', async () => {
    useWorkspace.setState({ inboxThreads: [inWorktree()] })
    const panel = await render(createElement(InboxPanel))
    await openDialog(panel)
    await confirm()
    await vi.waitFor(() => expect(useWorkspace.getState().inboxThreads).toEqual([]))
    expect(folders).not.toHaveBeenCalled()
  })

  it('leaves the folder list alone when Git refuses to remove the worktree', async () => {
    remove.mockRejectedValueOnce(new Error('Could not remove the worktree: it has changes'))
    useWorkspace.setState({ inboxThreads: [inWorktree()] })
    const panel = await render(createElement(InboxPanel))
    await openDialog(panel)
    await act(async () => checkbox()!.click())
    await confirm()
    await vi.waitFor(() => expect(dialog()?.querySelector('[role="alert"]')).not.toBeNull())
    expect(folders).not.toHaveBeenCalled()
  })

  it('does not offer a worktree that another thread still runs in', async () => {
    useWorkspace.setState({ inboxThreads: [inWorktree(), inWorktree({ id: 'ses_fork', title: 'Fix login (fork #1)', forkedFrom: 'ses_one' })] })
    const panel = await render(createElement(InboxPanel))
    await openDialog(panel)
    expect(checkbox()).toBeNull()
    await confirm()
    expect(remove).toHaveBeenCalledWith({ id: 'ses_one' })
  })

  it('keeps the dialog and the thread when Git refuses, shows why, and lets the user delete without it', async () => {
    remove.mockRejectedValueOnce(new Error("Error invoking remote method 'inbox:remove': Error: Could not remove the worktree: contains modified or untracked files"))
    useWorkspace.setState({ inboxThreads: [inWorktree()] })
    const panel = await render(createElement(InboxPanel))
    await openDialog(panel)
    await act(async () => checkbox()!.click())
    await confirm()
    await vi.waitFor(() => expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe('Could not remove the worktree: contains modified or untracked files'))
    expect(useWorkspace.getState().inboxThreads.map((item) => item.id)).toEqual(['ses_one'])
    expect(checkbox()?.checked).toBe(true)
    // Untick it and delete the thread alone.
    await act(async () => checkbox()!.click())
    await confirm()
    expect(remove).toHaveBeenLastCalledWith({ id: 'ses_one' })
    await vi.waitFor(() => expect(useWorkspace.getState().inboxThreads).toEqual([]))
  })

  describe('and the conversation in OpenCode', () => {
    const conversation = (): HTMLInputElement => document.body.querySelector('[data-testid="inbox-delete-conversation"]')!
    const confirmLabel = (): string | null | undefined => document.body.querySelector('[data-testid="inbox-delete-confirm"]')?.textContent
    const sandboxed = (id: string): InboxThread => thread({ id, title: id, target: { kind: 'sandbox', sandbox: 'sbx0123456789ab' } })
    const select = async (panel: HTMLElement, ...ids: string[]): Promise<void> => {
      for (const id of ids) {
        const row = panel.querySelector<HTMLElement>(`[data-testid="inbox-thread-${id}"]`)!
        await act(async () => row.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true })))
      }
    }
    afterEach(() => {
      useInboxView.setState({ deleteConversation: false })
      useSandboxStatus.setState({ summaries: null })
    })

    it('keeps it unless ticked, says which it is on the button, and names a fork that stays', async () => {
      useWorkspace.setState({ inboxThreads: [thread(), thread({ id: 'ses_fork', title: 'Try PKCE', forkedFrom: 'ses_one' })] })
      const panel = await render(createElement(InboxPanel))
      await openDialog(panel)
      expect(conversation().checked).toBe(false)
      expect(confirmLabel()).toBe('Delete from MDE')
      expect(dialog()?.textContent).toContain('The fork “Try PKCE” is kept.')
      await act(async () => conversation().click())
      expect(confirmLabel()).toBe('Delete permanently')
      await confirm()
      expect(remove).toHaveBeenCalledExactlyOnceWith({ id: 'ses_one', deleteConversation: true })
      await vi.waitFor(() => expect(useWorkspace.getState().inboxThreads.map((item) => item.id)).toEqual(['ses_fork']))
      expect(dialog()).toBeNull()
    })

    it('starts ticked when Settings say so, and one change there or here does not change the other', async () => {
      useInboxView.setState({ deleteConversation: true })
      useWorkspace.setState({ inboxThreads: [thread()] })
      const panel = await render(createElement(InboxPanel))
      await openDialog(panel)
      expect(conversation().checked).toBe(true)
      await act(async () => conversation().click())
      await confirm()
      expect(remove).toHaveBeenCalledWith({ id: 'ses_one' })
      expect(useInboxView.getState().deleteConversation).toBe(true)
    })

    it('says what happens to an agent that is still working', async () => {
      useWorkspace.setState({ inboxThreads: [thread({ status: 'working' })] })
      const panel = await render(createElement(InboxPanel))
      await openDialog(panel)
      const note = (): string | null | undefined => document.body.querySelector('[data-testid="inbox-delete-working"]')?.textContent
      expect(note()).toBe('The agent is still working and will go on in OpenCode.')
      await act(async () => conversation().click())
      expect(note()).toBe('The agent is still working. Deleting the conversation stops it.')
    })

    it('stays with the thread when OpenCode cannot be reached, and deletes the thread alone once unticked', async () => {
      remove.mockRejectedValueOnce(new Error("Error invoking remote method 'inbox:remove': Error: Could not reach the OpenCode background service."))
      useWorkspace.setState({ inboxThreads: [thread()] })
      const panel = await render(createElement(InboxPanel))
      await openDialog(panel)
      await act(async () => conversation().click())
      await confirm()
      await vi.waitFor(() => expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe('Could not reach the OpenCode background service.'))
      expect(useWorkspace.getState().inboxThreads).toHaveLength(1)
      await act(async () => conversation().click())
      await confirm()
      expect(remove).toHaveBeenLastCalledWith({ id: 'ses_one' })
    })

    it('is not offered for a sandbox that is not running', async () => {
      useInboxView.setState({ deleteConversation: true })
      useWorkspace.setState({ inboxThreads: [sandboxed('ses_box')] })
      const panel = await render(createElement(InboxPanel))
      await openDialog(panel, 'ses_box')
      expect([conversation().checked, conversation().disabled]).toEqual([false, true])
      expect(dialog()?.textContent).toContain('Its sandbox is not running.')
      await act(async () => useSandboxStatus.setState({ summaries: [{ sandboxId: 'sbx0123456789ab', containers: 'running', threadIds: ['ses_box'] }] as never }))
      expect([conversation().checked, conversation().disabled]).toEqual([true, false])
    })

    it('deletes the selected threads together, each only where that is possible, and keeps those that failed', async () => {
      const three = [thread(), thread({ id: 'ses_two', title: 'Second' }), sandboxed('ses_box')]
      useWorkspace.setState({ inboxThreads: [...three, thread({ id: 'ses_other', title: 'Other' })] })
      const panel = await render(createElement(InboxPanel))
      await select(panel, 'ses_one', 'ses_two', 'ses_box')
      await openDialog(panel, 'ses_two')
      expect(dialog()?.textContent).toContain('Delete 3 threads?')
      expect(dialog()?.textContent).toContain('1 in sandboxes that are not running is kept.')
      await act(async () => conversation().click())
      remove.mockImplementation(async ({ id }) => { if (id === 'ses_two') throw new Error('No answer.') })
      await confirm()
      await vi.waitFor(() => expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe('1 of 3 threads could not be deleted. No answer.'))
      expect(remove.mock.calls.map(([request]) => request)).toEqual(expect.arrayContaining([
        { id: 'ses_one', deleteConversation: true }, { id: 'ses_two', deleteConversation: true }, { id: 'ses_box' },
      ]))
      expect(useWorkspace.getState().inboxThreads.map((item) => item.id).sort()).toEqual(['ses_other', 'ses_two'])
      expect(dialog()?.textContent).toContain('Delete “Second”?')
      remove.mockImplementation(async () => undefined)
      await confirm()
      await vi.waitFor(() => expect(useWorkspace.getState().inboxThreads.map((item) => item.id)).toEqual(['ses_other']))
    })
  })

  it('marks a worktree thread with a branch glyph that names the branch, and not the worktree’s random folder', async () => {
    useWorkspace.setState({ inboxThreads: [inWorktree()], selectedInboxThreadId: 'ses_one' })
    const panel = await render(createElement(InboxPanel))
    const row = panel.querySelector('[data-testid="inbox-thread-ses_one"]')!
    expect(row.querySelector('[data-testid="inbox-thread-worktree-mark-ses_one"]')?.getAttribute('title')).toBe('In a worktree on mde/1a2b3c4d')
    expect(row.textContent).not.toContain('.mde/worktrees')
  })

  it('names a worktree thread in its inspector by its project and branch, with the details in the tooltip', async () => {
    useWorkspace.setState({ inboxThreads: [inWorktree()], selectedInboxThreadId: 'ses_one' })
    const view = await render(createElement(InboxThreadView))
    const header = view.querySelector('header')!
    expect(header.textContent).not.toContain('.mde/worktrees')
    await act(async () => view.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-capsule"]')!.click())
    expect(document.querySelector('[data-testid="inbox-thread-folder"]')?.textContent).toBe('app')
    expect(document.querySelector('[data-testid="inbox-thread-folder"]')?.getAttribute('title')).toContain(worktree.root)
    const marker = document.querySelector('[data-testid="inbox-thread-worktree"]')
    expect(marker?.textContent).toContain('mde/1a2b3c4d')
    expect(marker?.getAttribute('title')).toContain('started from main')
    expect(marker?.getAttribute('title')).toContain(worktree.root)
  })

  it('keeps a thread whose worktree was deleted to read, with nothing to send, fork or open', async () => {
    useWorkspace.setState({ inboxThreads: [inWorktree({ worktreeRemovedAt: Date.UTC(2026, 10, 14), archived: true })], selectedInboxThreadId: 'ses_one' })
    const view = await render(createElement(InboxThreadView))
    expect(view.querySelector('[data-testid="inbox-thread-origin-badge"]')?.getAttribute('title')).toBe('Its worktree was deleted')
    expect(view.querySelector('[data-testid="open-folder-menu"]')).toBeNull()
    await act(async () => view.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-capsule"]')!.click())
    const marker = document.querySelector('[data-testid="inbox-thread-worktree"]')
    expect(marker?.hasAttribute('data-removed')).toBe(true)
    expect(document.querySelector<HTMLButtonElement>('[data-testid="inbox-inspector-fork"]')?.disabled).toBe(true)
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(marker?.getAttribute('title')).toContain('was deleted')
    expect(view.querySelector('[data-testid="inbox-thread-read-only"]')?.textContent).toContain('mde/1a2b3c4d')
    expect(view.querySelector('[data-testid="chat-composer"]')).toBeNull()
  })
})
