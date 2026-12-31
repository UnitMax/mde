// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InboxNeedsYou, NEEDS_YOU_READY_SHOWN } from '../src/renderer/components/inbox/InboxNeedsYou'
import { TOAST_HOLD_MS } from '../src/renderer/components/ToastCard'
import { needsYou, needsYouWords } from '../src/renderer/lib/needs-you'
import { TOAST_ANSWERED_MS } from '../src/renderer/lib/toast-details'
import { useInboxChat } from '../src/renderer/store/inbox-chat'
import { useToasts } from '../src/renderer/store/toasts'
import { useWorkspace } from '../src/renderer/store/workspace'
import type { ChatPermission, ChatRequests, InboxThread } from '../src/shared/types'

const thread = (id: string, overrides: Partial<InboxThread> = {}): InboxThread => ({
  id, title: id, directory: '/home/me/app', target: { kind: 'native' }, branch: 'main', folderId: 'fld_app',
  createdAt: 1, lastActivityAt: 100, readAt: 100, archived: false, status: 'completed', ...overrides,
})
const asking = (id: string, overrides: Partial<InboxThread> = {}): InboxThread => thread(id, { status: 'attention', attentionReason: 'permission', ...overrides })
const permission = (id: string, command: string): ChatPermission => ({ id, action: 'shell', resources: [command], revision: `rev_${id}` })

describe('what needs the person', () => {
  it('sorts threads by what they wait for and leaves out what was put away or seen', () => {
    const needs = needsYou([
      asking('new', { lastActivityAt: 90 }),
      asking('old', { lastActivityAt: 50 }),
      asking('snoozed', { snoozedUntil: 999 }),
      asking('parked', { archived: true }),
      thread('failed', { status: 'error', readAt: 1 }),
      thread('failed-seen', { status: 'error' }),
      thread('done', { readAt: 1 }),
      thread('done-seen'),
      thread('woke', { status: 'idle', woke: true, readAt: 1, lastActivityAt: 200 }),
      thread('working', { status: 'working', readAt: 1 }),
    ])
    expect(needs.waiting.map((item) => item.id)).toEqual(['old', 'new'])
    expect(needs.failed.map((item) => item.id)).toEqual(['failed'])
    expect(needs.ready.map((item) => item.id)).toEqual(['woke', 'done'])
    expect(needsYouWords(needs)).toBe('2 waiting, 1 failed, 2 ready')
    expect(needsYouWords(needsYou([]))).toBe('All clear')
  })
})

describe('the Needs you view', () => {
  let root: Root
  let container: HTMLElement
  let requests: Record<string, ChatRequests>
  const readRequests = vi.fn(async ({ threadId }: { threadId: string }) => requests[threadId] ?? { permissions: [], forms: [] })
  const replyPermission = vi.fn(async (_request: unknown) => {})
  const setRead = vi.fn(async ({ id }: { id: string; read: boolean }) => {
    const item = useWorkspace.getState().inboxThreads.find((entry) => entry.id === id)!
    return { ...item, readAt: item.lastActivityAt }
  })
  const wait = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  const all = (id: string) => Array.from(container.querySelectorAll<HTMLButtonElement>(`[data-testid="${id}"]`))
  const card = (id: string) => container.querySelector<HTMLElement>(`[data-thread="${id}"]`)!
  const inCard = (id: string, testId: string) => card(id).querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)
  const show = async (threads: InboxThread[]) => {
    useWorkspace.setState({ ready: true, inboxThreads: threads, selectedInboxThreadId: null })
    await act(async () => root.render(createElement(InboxNeedsYou)))
    await wait()
  }

  beforeEach(() => {
    vi.useFakeTimers()
    requests = {}
    for (const mock of [readRequests, replyPermission, setRead]) mock.mockClear()
    replyPermission.mockResolvedValue(undefined)
    useToasts.setState({ toasts: [] })
    useInboxChat.setState({ folders: [], threads: {} })
    vi.stubGlobal('api', {
      inbox: { setRead },
      chat: { requests: readRequests, messages: vi.fn(async () => ({ messages: [{ kind: 'assistant', id: 'a', time: 1, completed: true, parts: [{ kind: 'text', text: 'All fixed.' }] }], older: null, running: false })), replyPermission },
    })
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('answers a permission with what the card showed, then offers the next one', async () => {
    requests.ask = { permissions: [permission('per_1', 'npm test'), permission('per_2', 'npm run build')], forms: [] }
    await show([asking('ask')])
    expect(card('ask').textContent).toContain('npm test')
    expect(inCard('ask', 'toast-action-once')!.disabled).toBe(true)
    await wait(TOAST_HOLD_MS)
    await act(async () => inCard('ask', 'toast-action-once')!.click())
    expect(replyPermission).toHaveBeenCalledWith({ threadId: 'ask', requestId: 'per_1', decision: 'once', revision: 'rev_per_1' })
    expect(inCard('ask', 'toast-said')!.textContent).toBe('Allowed once')
    requests.ask = { permissions: [permission('per_2', 'npm run build')], forms: [] }
    await wait(TOAST_ANSWERED_MS)
    expect(card('ask').textContent).toContain('npm run build')
    expect(inCard('ask', 'toast-action-once')).not.toBeNull()
  })

  it('keeps an answer that was refused on the card, without offering to allow it again', async () => {
    requests.ask = { permissions: [permission('per_1', 'npm test')], forms: [] }
    replyPermission.mockRejectedValue(new Error('The request changed.'))
    await show([asking('ask')])
    await wait(TOAST_HOLD_MS)
    await act(async () => inCard('ask', 'toast-action-once')!.click())
    expect(inCard('ask', 'toast-problem')!.textContent).toBe('The request changed.')
    expect(inCard('ask', 'toast-action-once')).toBeNull()
  })

  it('holds the buttons of a card that moves up when one above it goes', async () => {
    requests.one = { permissions: [permission('per_1', 'npm test')], forms: [] }
    requests.two = { permissions: [permission('per_2', 'npm run build')], forms: [] }
    const two = asking('two', { lastActivityAt: 200 })
    await show([asking('one'), two])
    await wait(TOAST_HOLD_MS)
    expect(inCard('two', 'toast-action-once')!.disabled).toBe(false)
    await act(async () => useWorkspace.setState({ inboxThreads: [two] }))
    expect(inCard('two', 'toast-action-once')!.disabled).toBe(true)
    await wait(TOAST_HOLD_MS)
    expect(inCard('two', 'toast-action-once')!.disabled).toBe(false)
  })

  it('reads the request again when it was answered in the open conversation', async () => {
    requests.ask = { permissions: [permission('per_1', 'npm test')], forms: [] }
    await show([asking('ask')])
    requests.ask = { permissions: [permission('per_2', 'npm run build')], forms: [] }
    await act(async () => useInboxChat.setState({ threads: { ask: { requests: requests.ask } } as never }))
    await wait()
    expect(card('ask').textContent).toContain('npm run build')
  })

  it('marks what was seen as read, and never a question', async () => {
    await show([asking('ask', { readAt: 1 }), thread('one', { readAt: 1 }), thread('two', { readAt: 1 })])
    expect(card('one').textContent).toContain('All fixed.')
    expect(inCard('ask', 'needs-you-read')).toBeNull()
    await act(async () => inCard('one', 'needs-you-read')!.click())
    expect(card('one')).toBeNull()
    await act(async () => all('needs-you-read-all')[0]!.click())
    expect(setRead.mock.calls.map(([request]) => request.id)).toEqual(['one', 'two'])
    expect(all('needs-you-card').map((item) => item.dataset.thread)).toEqual(['ask'])
  })

  it('opens the thread from its card', async () => {
    await show([thread('one', { readAt: 1 })])
    await act(async () => inCard('one', 'needs-you-open')!.click())
    expect(useWorkspace.getState().selectedInboxThreadId).toBe('one')
  })

  it('draws only the first results until asked for the rest', async () => {
    await show(Array.from({ length: NEEDS_YOU_READY_SHOWN + 2 }, (_, index) => thread(`t${index}`, { readAt: 1 })))
    expect(all('needs-you-card')).toHaveLength(NEEDS_YOU_READY_SHOWN)
    await act(async () => all('needs-you-more')[0]!.click())
    expect(all('needs-you-card')).toHaveLength(NEEDS_YOU_READY_SHOWN + 2)
  })

  it('says so when nothing is left', async () => {
    await show([thread('seen')])
    expect(all('needs-you-empty')).toHaveLength(1)
    expect(all('needs-you-words')[0]!.textContent).toBe('All clear')
  })
})
