// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatFileSourceContext } from '../src/renderer/components/inbox/mcp-context'
import { ThreadLinksCards } from '../src/renderer/components/inbox/ThreadLinksCards'
import { ChatMessageView } from '../src/renderer/components/inbox/ChatMessageView'
import { statusGlyph } from '../src/renderer/components/inbox/StatusMark'
import { TOAST_HOLD_MS } from '../src/renderer/components/ToastCard'
import { startsTurn } from '../src/renderer/lib/chat'
import { inboxStatusChip, inboxThreadNeedsYou, visibleInboxThreads } from '../src/renderer/lib/inbox'
import { linkedThread } from '../src/renderer/lib/markdown-extensions'
import { threadToast } from '../src/renderer/lib/toasts'
import { useInboxChat } from '../src/renderer/store/inbox-chat'
import { useWorkspace } from '../src/renderer/store/workspace'
import type { ThreadAsk, ThreadLinks } from '../src/shared/thread-links'
import type { ChatMessage, InboxThread } from '../src/shared/types'

const thread = (id: string, extra: Partial<InboxThread> = {}): InboxThread => ({
  id, title: `Title ${id}`, directory: '/home/me/app', target: { kind: 'native' }, branch: 'main', folderId: 'fld_app',
  createdAt: 1, lastActivityAt: 100, readAt: 100, archived: false, status: 'completed', ...extra,
})
const read: ThreadAsk = { kind: 'read', id: 'lnk_1', at: 1, threadId: 'ses_b' }
const message: ThreadAsk = { kind: 'message', id: 'lnk_2', at: 2, threadId: 'ses_b', text: 'The port is 4000.\nUse it.' }

describe('what an agent asks about another thread', () => {
  let root: Root
  let container: HTMLElement
  const decideThreadAsk = vi.fn(async (_request: unknown): Promise<void> => undefined)
  const cancelThreadLink = vi.fn(async (_request: unknown): Promise<void> => undefined)
  const all = (id: string) => Array.from(container.querySelectorAll<HTMLButtonElement>(`[data-testid="${id}"]`))
  const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  const show = async (links: ThreadLinks, other: InboxThread[] = [thread('ses_b', { status: 'working' })]) => {
    const record = thread('ses_a', { links })
    useWorkspace.setState({ ready: true, inboxThreads: [record, ...other], selectedInboxThreadId: null })
    await act(async () => root.render(createElement(ThreadLinksCards, { thread: record, links })))
  }

  beforeEach(() => {
    vi.useFakeTimers()
    decideThreadAsk.mockReset().mockResolvedValue(undefined)
    cancelThreadLink.mockClear()
    useInboxChat.setState({ folders: [], threads: {} })
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('api', { chat: { decideThreadAsk, cancelThreadLink } })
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

  it('shows the whole message and takes no click right after it came', async () => {
    await show({ asks: [message] })
    expect(all('thread-ask-text')[0]!.textContent).toBe('The port is 4000.\nUse it.')
    expect(all('thread-ask-busy')).toHaveLength(1)
    expect(all('thread-ask-allow')[0]!.disabled).toBe(true)
    await wait(TOAST_HOLD_MS)
    await act(async () => all('thread-ask-allow-hour')[0]!.click())
    expect(decideThreadAsk).toHaveBeenCalledExactlyOnceWith({ threadId: 'ses_a', askId: 'lnk_2', decision: 'allow-hour' })
  })

  it('offers no hour where each message needs approval, and says why', async () => {
    await show({ asks: [{ ...message, always: 'permissions' }, read] })
    expect(all('thread-ask-allow-hour')).toHaveLength(0)
    expect(all('thread-ask-always')[0]!.textContent).toContain('this one may not')
    expect(all('thread-ask-allow-all')).toHaveLength(1)
  })

  it('says that a thread to read is parked, and that all threads means parked ones too', async () => {
    await show({ asks: [read] }, [thread('ses_b', { archived: true })])
    expect(all('thread-ask-parked')).toHaveLength(1)
    expect(container.textContent).toContain('includes parked and future ones')
    await show({ asks: [read] })
    expect(all('thread-ask-parked')).toHaveLength(0)
  })

  it('says why a decision failed, and lets only a refusal through once the thread is gone', async () => {
    decideThreadAsk.mockRejectedValueOnce(new Error('That thread was deleted, parked, or its folder is gone.'))
    await show({ asks: [read] })
    await wait(TOAST_HOLD_MS)
    await act(async () => all('thread-ask-allow')[0]!.click())
    expect(all('thread-ask-error')[0]!.textContent).toContain('deleted, parked')
    await show({ asks: [read] }, [])
    expect(all('thread-ask-allow')[0]!.disabled).toBe(true)
    expect(all('thread-ask-deny')[0]!.disabled).toBe(false)
  })

  it('lists what waits, with a way to take it back', async () => {
    await show({ watches: [{ threadId: 'ses_b', at: 1 }], held: true, mail: [
      { kind: 'message', id: 'lnk_3', at: 1, threadId: 'ses_b', title: 'Other', text: 'Hi', hops: 1 },
      { kind: 'answer', id: 'lnk_4', at: 1, threadId: 'ses_b', title: 'Other', about: 'read', allowed: false },
    ] })
    expect(all('thread-waiting-mail').map((item) => item.textContent)).toEqual(['Message from “Other” waits until you write here, as you stopped the agent'])
    expect(all('thread-waiting-watch')[0]!.textContent).toBe('Goes on when “Title ses_b” is done')
    await act(async () => all('thread-waiting-cancel')[1]!.click())
    expect(cancelThreadLink).toHaveBeenCalledWith({ threadId: 'ses_a', kind: 'watch', id: 'ses_b' })
  })

  it('shows another agent’s message as its own, with the way to its thread', async () => {
    useWorkspace.setState({ inboxThreads: [thread('ses_a'), thread('ses_b')], selectedInboxThreadId: 'ses_a' })
    const note: ChatMessage = { kind: 'note', id: 'msg_1', time: 1, tone: 'info', text: 'Message from “Other”', detail: 'Use port 4000.', thread: { kind: 'message', threadId: 'ses_b', wakes: true } }
    await act(async () => root.render(createElement(ChatMessageView, { message: note, directory: '/home/me/app', now: 1 } as never)))
    expect(container.querySelector('[data-thread-note="message"]')!.textContent).toContain('Use port 4000.')
    const select = vi.spyOn(useWorkspace.getState(), 'selectInboxThread')
    await act(async () => all('chat-thread-open')[0]!.click())
    expect(select).toHaveBeenCalledWith('ses_b')
    expect(startsTurn(note)).toBe(true)
    expect(startsTurn({ ...note, thread: { kind: 'answer', threadId: 'ses_b', wakes: false } })).toBe(false)
  })
})

describe('a message of another agent', () => {
  it('is drawn as Markdown, without raw HTML, loaded pictures or links to files of this folder', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    const detail = 'Ran `sleep 60` in `src/app.ts`:\n- **one**\n- two\n\n<img src="https://example.com/a.png" onerror="alert(1)"><script>alert(1)</script>\n\n![pic](https://example.com/b.png) [go](javascript:alert(1))'
    const note: ChatMessage = { kind: 'note', id: 'msg_1', time: 1, tone: 'info', text: 'Message from “Other”', detail, thread: { kind: 'message', threadId: 'ses_b', wakes: true } }
    const files = { known: () => true, check: () => {}, open: vi.fn() }
    await act(async () => root.render(createElement(ChatFileSourceContext.Provider, { value: files as never },
      createElement(ChatMessageView, { message: note, directory: '/home/me/app', now: 1 } as never))))
    const shown = container.querySelector('[data-testid="chat-thread-message"]')!
    expect(shown.querySelector('code')?.textContent).toBe('sleep 60')
    expect(shown.querySelectorAll('li')).toHaveLength(2)
    expect(shown.querySelector('strong')?.textContent).toBe('one')
    expect(shown.querySelectorAll('img, script, [onerror], [data-file-path], a[href^="javascript"]')).toHaveLength(0)
    await act(async () => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
  })
})

describe('a thread that asks, from outside', () => {
  const asking = thread('ses_a', { links: { asks: [read] } })
  it('looks as if it needs the person, whether its agent works on or is done', () => {
    for (const status of ['working', 'completed', 'idle'] as const) {
      expect(inboxStatusChip({ ...asking, status })).toMatchObject({ label: 'Needs permission', tone: 'accent' })
      expect(statusGlyph({ ...asking, status })).toBe('lock')
      expect(inboxThreadNeedsYou({ ...asking, status })).toBe(true)
    }
    expect(visibleInboxThreads([asking, thread('ses_b')], 'unread').map((item) => item.id)).toEqual(['ses_a'])
    expect(threadToast(thread('ses_a'), asking)).toMatchObject({ label: 'Needs permission', icon: 'permission' })
  })

  it('is opened by links that name a thread and nothing else', () => {
    expect(linkedThread('mde-thread:ses_b')).toBe('ses_b')
    expect(linkedThread('mde-thread:../x')).toBeNull()
    expect(linkedThread('https://example.com')).toBeNull()
  })
})
