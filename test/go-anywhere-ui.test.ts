// @vitest-environment happy-dom
import { act, createElement, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatSearchResponse, InboxThread } from '../src/shared/types'
import { GoAnywhere } from '../src/renderer/components/inbox/GoAnywhere'
import { useInboxChat } from '../src/renderer/store/inbox-chat'
import { useInboxDialogs } from '../src/renderer/store/inbox-dialogs'
import { useInboxFind } from '../src/renderer/store/inbox-find'
import { useInboxHistory } from '../src/renderer/store/inbox-history'
import { useInboxSearch } from '../src/renderer/store/inbox-search'
import { useWorkspace } from '../src/renderer/store/workspace'
import { getTerminalSettings } from '../src/renderer/terminal/terminal-settings'

vi.mock('../src/renderer/terminal/sessions', () => ({ applyTerminalSettings: vi.fn(), fitSession: () => null, getSession: () => undefined }))

const now = Date.now()
const thread = (id: string, title: string, more: Partial<InboxThread> = {}): InboxThread => ({
  id, title, directory: '/home/me/shop', target: { kind: 'wsl', distro: 'Ubuntu' }, folderId: 'fld_shop', status: 'completed',
  createdAt: now - 9e6, lastActivityAt: now - 60_000, readAt: now, archived: false, ...more,
} as InboxThread)

const threads = [
  thread('ses_open', 'Retry failed webhooks'),
  thread('ses_coupon', 'Checkout totals after a coupon', { lastActivityAt: now - 240_000, branch: 'fix-totals' }),
  thread('ses_search', 'Speed up the search', { lastActivityAt: now - 3_600_000 }),
  thread('ses_parked', 'Old coupon idea', { archived: true }),
]
const nothing: ChatSearchResponse = { results: [], matched: 0, indexed: 4, total: 4, reading: false, unread: 0, leftOut: 0 }

let root: Root
let open: boolean
let answer: ChatSearchResponse
const files = vi.fn(async () => [{ path: 'src/checkout.ts', directory: false }, { path: 'src', directory: true }])
const goToFile = vi.fn()

const q = <T extends HTMLElement>(selector: string): T | null => document.body.querySelector<T>(selector)
const field = (): HTMLInputElement => q<HTMLInputElement>('[data-testid="go-anywhere-field"]')!
const rows = (group?: string): HTMLElement[] => Array.from(document.body.querySelectorAll<HTMLElement>(`${group ? `[data-testid="go-anywhere-${group}"] ` : ''}[data-testid="go-anywhere-row"]`))
const active = (): string | undefined => q('[data-testid="go-anywhere-row"][aria-selected="true"]')?.dataset.key
const settle = (ms = 120): Promise<void> => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)) })

async function draw(): Promise<void> {
  await act(async () => root.render(element()))
}
// As the app does, in strict mode, which runs every effect twice.
const element = (): JSX.Element => createElement(StrictMode, null, createElement(GoAnywhere, {
  open,
  onOpenChange: (next: boolean) => { open = next; root.render(element()) },
  files: { place: { threadId: 'ses_open' }, rootId: 'ses_open' },
  onGoToFile: goToFile,
}))

async function type(value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), value)
    field().dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const press = (key: string, more: KeyboardEventInit = {}): Promise<void> =>
  act(async () => { field().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more })) })

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe(): void {} disconnect(): void {} unobserve(): void {} })
  localStorage.clear()
  answer = nothing
  files.mockClear()
  goToFile.mockClear()
  const areas: Record<string, Record<string, unknown>> = { chat: { files, search: vi.fn(async ({ query }) => (query ? answer : nothing)) } }
  vi.stubGlobal('api', new Proxy(areas, {
    get: (target, area: string) => target[area] ?? new Proxy({}, { get: (_api, name: string) => (name.startsWith('on') ? () => () => undefined : vi.fn(async () => undefined)) }),
  }))
  Element.prototype.scrollIntoView = vi.fn()
  useWorkspace.setState({
    platform: { platform: 'win32', isWindows: true } as never, wslAvailable: true, inboxThreads: threads, selectedInboxThreadId: 'ses_open',
    settingsDialog: { open: false, section: 'appearance' }, openFiles: {},
  })
  useInboxChat.setState({ folders: [
    { id: 'fld_shop', name: 'Shop', directory: '/home/me/shop', target: { kind: 'wsl', distro: 'Ubuntu' } },
    { id: 'fld_docs', name: 'Docs', directory: '/home/me/docs', target: { kind: 'wsl', distro: 'Ubuntu' } },
  ] as never })
  useInboxHistory.setState({ recent: [], back: [], forward: [] })
  useInboxDialogs.setState({ projects: false, usage: false })
  useInboxFind.setState({ request: null })
  useInboxSearch.setState({ query: '' })
  open = true
  root = createRoot(document.body.appendChild(document.createElement('div')))
})

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('Go anywhere', () => {
  it('starts on the thread that was open before, so Enter goes back to it', async () => {
    useInboxHistory.setState({ recent: ['ses_search', 'ses_open'] })
    await draw()
    expect(document.activeElement).toBe(field())
    expect(rows('recent').map((row) => row.dataset.key)).toEqual(['thread:ses_search', 'thread:ses_coupon'])
    expect(active()).toBe('thread:ses_search')
    await press('Enter')
    expect(open).toBe(false)
    expect(useWorkspace.getState().selectedInboxThreadId).toBe('ses_search')
    // Leaving a thread puts it first for the next time.
    expect(useInboxHistory.getState().recent[0]).toBe('ses_open')
  })

  it('has a thread that waits for the person when it is not among the recent ones', async () => {
    const many = [1, 2, 3, 4, 5, 6].map((n) => thread(`ses_${n}`, `Thread ${n}`, { lastActivityAt: now - n * 1000 }))
    useWorkspace.setState({ inboxThreads: [...many, thread('ses_ask', 'Which port?', { status: 'attention', lastActivityAt: now - 9e7 })] })
    await draw()
    expect(rows('recent')).toHaveLength(5)
    expect(rows('needs').map((row) => row.dataset.key)).toEqual(['thread:ses_ask'])
  })

  it('lists what can be done with its key, and moves with the arrows and its own shortcut', async () => {
    await draw()
    const newThread = rows('app').find((row) => row.dataset.key === 'action:new-thread')!
    expect(newThread.textContent).toContain('Ctrl+N')
    expect(rows('thread').some((row) => row.dataset.key === 'action:fork')).toBe(true)
    await press('ArrowDown')
    expect(active()).toBe('thread:ses_search')
    await press('o', { ctrlKey: true, code: 'KeyO' })
    expect(active()).toBe(rows('thread')[0]!.dataset.key)
    await press('ArrowUp')
    await press('ArrowUp')
    await press('ArrowUp')
    expect(active()).toBe(rows().at(-1)!.dataset.key)
  })

  it('puts the kind with the best match first, and does it', async () => {
    useWorkspace.setState({ inboxThreads: [...threads, thread('ses_usage', 'Memory usage of the index')] })
    await draw()
    await type('usage')
    expect(rows().slice(0, 2).map((row) => row.dataset.key)).toEqual(['action:usage', 'thread:ses_usage'])
    await press('Enter')
    expect(useInboxDialogs.getState().usage).toBe(true)
  })

  it('finds threads by title and branch, parked ones after the rest', async () => {
    await draw()
    await type('coupon')
    expect(rows('threads').map((row) => row.dataset.key)).toEqual(['thread:ses_coupon', 'thread:ses_parked'])
    expect(rows('threads')[1]!.textContent).toContain('Parked')
    await type('fix-tot')
    expect(rows('threads').map((row) => row.textContent)).toEqual([expect.stringContaining('fix-totals')])
  })

  it('opens Settings at the setting, by its name or another word for it', async () => {
    await draw()
    await type('spinner')
    expect(rows('settings').map((row) => row.dataset.key)).toEqual(['setting:inbox:Working animation'])
    await press('Enter')
    expect(useWorkspace.getState().settingsDialog).toEqual({ open: true, section: 'inbox', setting: 'Working animation' })
  })

  it('changes the theme', async () => {
    await draw()
    await type('neutral light')
    expect(active()).toBe('theme:neutral-light')
    await press('Enter')
    expect(getTerminalSettings().theme).toBe('neutral-light')
  })

  it('puts the theme in use after the others that match as well', async () => {
    const [light, dark] = ['theme:neutral-light', 'theme:neutral-dark']
    await draw()
    for (const [use, order] of [['neutral dark', [light, dark]], ['neutral light', [dark, light]]] as const) {
      await type(use)
      await press('Enter')
      open = true
      await draw()
      await type('neutral')
      expect(rows('themes').map((row) => row.dataset.key)).toEqual(order)
    }
  })

  it('shows the terminal before the settings of the terminal', async () => {
    await draw()
    await type('terminal')
    expect(active()).toBe('action:terminal')
    expect(rows('settings').length).toBeGreaterThan(0)
  })

  it('adds files and conversations below what is highlighted, and opens a conversation at the message', async () => {
    answer = { ...nothing, matched: 1, results: [{ threadId: 'ses_search', hitCount: 1, hits: [{ messageId: 'msg_1', role: 'user', before: 'why is the ', match: 'checkout', after: ' slow' }] }] }
    await draw()
    await type('checkout')
    expect(active()).toBe('thread:ses_coupon')
    await settle()
    expect(active()).toBe('thread:ses_coupon')
    expect(files).toHaveBeenLastCalledWith({ threadId: 'ses_open', query: 'checkout', search: true })
    expect(rows('files').map((row) => row.dataset.key)).toEqual(['file:src/checkout.ts'])
    expect(rows('conversations')[0]!.textContent).toContain('You: why is the checkout slow')
    expect(rows().at(-1)!.dataset.key).toBe('text:ses_search')
    await press('ArrowUp')
    await press('Enter')
    expect(useWorkspace.getState().selectedInboxThreadId).toBe('ses_search')
    expect(useInboxFind.getState().request).toEqual({ threadId: 'ses_search', query: 'checkout', messageId: 'msg_1' })
  })

  it('opens a file in the viewer', async () => {
    useWorkspace.setState({ inboxThreads: [threads[0]!] })
    await draw()
    await type('checkout.ts')
    await settle()
    expect(active()).toBe('file:src/checkout.ts')
    await press('Enter')
    expect(useWorkspace.getState().openFiles.ses_open).toBe('src/checkout.ts')
  })

  it('does not take a file found for the query before', async () => {
    useWorkspace.setState({ inboxThreads: [threads[0]!] })
    await draw()
    await type('checkout.ts')
    await settle()
    await type('checkout.tsx')
    await press('Enter')
    expect(open).toBe(true)
    expect(useWorkspace.getState().openFiles.ses_open).toBeUndefined()
  })

  it('hands a search with more results to the thread list', async () => {
    useWorkspace.setState({ inboxThreads: Array.from({ length: 9 }, (_, n) => thread(`ses_${n}`, `Coupon ${n}`)) })
    await draw()
    await type('coupon')
    expect(rows('threads')).toHaveLength(6)
    await act(async () => rows('more')[0]!.click())
    expect(useInboxSearch.getState().query).toBe('coupon')
    expect(open).toBe(false)
  })

  it('starts a thread in another project', async () => {
    await draw()
    await type('new docs')
    expect(active()).toBe('action:new-thread:fld_docs')
    await press('Enter')
    await settle(10)
    expect(useWorkspace.getState().selectedInboxThreadId).toBeNull()
    expect(useInboxChat.getState().composer.folderId).toBe('fld_docs')
  })

  it('renames the open thread in a dialog', async () => {
    await draw()
    await type('rename')
    await press('Enter')
    await settle(10)
    expect(q<HTMLInputElement>('#inbox-thread-name-ses_open')?.value).toBe('Retry failed webhooks')
  })

  it('gives the keyboard back where it was when it is closed without a choice', async () => {
    // Also after something was chosen the last time.
    await draw()
    await type('usage')
    await press('Enter')
    await settle(10)
    open = false
    const box = document.body.appendChild(document.createElement('textarea'))
    box.focus()
    await draw()
    open = true
    await draw()
    expect(document.activeElement).toBe(field())
    await press('Escape')
    await settle(10)
    expect(open).toBe(false)
    expect(document.activeElement).toBe(box)
  })

  it('says when nothing is found, once every search has answered', async () => {
    files.mockResolvedValueOnce([])
    await draw()
    await type('zzqq')
    expect(q('[data-testid="go-anywhere-empty"]')?.textContent).toBe('Searching…')
    await settle()
    expect(q('[data-testid="go-anywhere-empty"]')?.textContent).toBe('Nothing found for “zzqq”')
  })

  it('has only the terminal, To Do and Settings where the Inbox cannot be used', async () => {
    useWorkspace.setState({ platform: { platform: 'linux', isWindows: false } as never })
    await draw()
    expect(rows().map((row) => row.dataset.key)).toEqual(['action:terminal', 'action:todo', 'action:settings'])
  })
})
