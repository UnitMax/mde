// @vitest-environment happy-dom

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatMessage, ChatMessagesPage, InboxFolder, InboxThread } from '../src/shared/types'
import { InboxThreadView, KEPT_CHATS } from '../src/renderer/components/InboxThreadView'
import { cancelScheduledRefreshes, useInboxChat } from '../src/renderer/store/inbox-chat'
import { useWorkspace } from '../src/renderer/store/workspace'

const roots: Root[] = []
const folder: InboxFolder = {
  id: 'fld_app', name: 'app', directory: '/home/me/app',
  target: { kind: 'wsl', distro: 'Ubuntu' }, createdAt: 1, lastUsedAt: 1,
}
const model = { id: 'free-1', providerId: 'opencode' }
const thread = (id: string): InboxThread => ({
  id, title: id, directory: '/home/me/app', target: { kind: 'wsl', distro: 'Ubuntu' },
  branch: 'main', model, status: 'idle',
  createdAt: 1, lastActivityAt: Date.now(), readAt: Date.now(), archived: false, folderId: 'fld_app',
})
const id = (index: number): string => `msg_${String(index).padStart(4, '0')}`
/** Messages `from` to `to`, the first of every four a prompt. */
const range = (from: number, to: number): ChatMessage[] => Array.from({ length: to - from + 1 }, (_, offset): ChatMessage => {
  const index = from + offset
  return index % 4 === 0
    ? { kind: 'user', id: id(index), time: index, text: `Prompt ${index}` }
    : { kind: 'assistant', id: id(index), time: index, agent: 'build', model, completed: true, parts: [{ kind: 'text', text: `Answer ${index}` }] }
})

let pages: Record<string, ChatMessagesPage>
const api = {
  inbox: {
    setRead: vi.fn(async () => null),
    folders: vi.fn(async () => ({ folders: [folder], composer: {} })),
    gitInfo: vi.fn(async () => ({ repository: false, branch: null, branches: [] })),
  },
  clipboard: { writeText: vi.fn(async () => undefined), paste: vi.fn(async () => undefined) },
  chat: {
    backgroundTasks: vi.fn(async (_request: { threadId: string }) => ({ supported: true, tasks: [] })),
    draft: vi.fn(async (req: { text?: string }) => ({ text: req.text ?? '', revision: 1, attachments: [] })),
    options: vi.fn(() => new Promise(() => {})),
    messages: vi.fn(async (req: { threadId: string; cursor?: string }): Promise<ChatMessagesPage> => pages[req.cursor ?? req.threadId]!),
    requests: vi.fn(async () => ({ permissions: [], forms: [] })),
    goal: vi.fn(async () => null),
    subscribe: vi.fn(async () => undefined),
    unsubscribe: vi.fn(async () => undefined),
  },
}

async function render(): Promise<HTMLElement> {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  await act(async () => root.render(createElement(InboxThreadView)))
  await vi.waitFor(() => expect(container.textContent).not.toContain('Loading conversation'))
  return container
}
const IDS = ['ses_a', 'ses_b', 'ses_c', 'ses_d']
const open = async (threadId: string | null): Promise<void> => {
  await act(async () => useWorkspace.setState({ selectedInboxThreadId: threadId }))
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
}
const chats = (): HTMLElement[] => Array.from(document.body.querySelectorAll<HTMLElement>('[data-testid="chat-thread"]'))
const shown = (): HTMLElement[] => chats().filter((chat) => !chat.closest('.hidden'))
const last = (chat: HTMLElement | undefined): string | undefined =>
  Array.from(chat?.querySelectorAll<HTMLElement>('[data-chat-message]') ?? []).at(-1)?.dataset.chatMessage

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal('api', api)
  vi.clearAllMocks()
  pages = Object.fromEntries(IDS.map((threadId, index) => [threadId, { messages: range(index * 10 + 1, index * 10 + 4), older: null, running: false, pending: [] }]))
  useWorkspace.setState({
    platform: { platform: 'win32', isWindows: true }, wslAvailable: true, todoPlace: 'hidden',
    inboxThreads: IDS.map(thread), selectedInboxThreadId: 'ses_a',
  })
  useInboxChat.setState({ folders: [folder], composer: { folderId: 'fld_app' }, foldersLoaded: true, options: {}, threads: {}, recent: [], titleRegenerations: {} })
})
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount())
  cancelScheduledRefreshes()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('chats kept drawn after they are left', () => {
  it('shows a chat again as it was drawn, and lets the one left longest go', async () => {
    await render()
    const first = shown()[0]!
    const reply = first.querySelector('.chat-markdown')
    await open('ses_b')
    expect(chats()).toHaveLength(2)
    expect(shown()).toHaveLength(1)
    expect(shown()[0]).not.toBe(first)
    await open('ses_a')
    expect(shown()).toEqual([first])
    expect(first.querySelector('.chat-markdown')).toBe(reply)

    await open('ses_c')
    await open('ses_d')
    expect(chats()).toHaveLength(KEPT_CHATS + 1)
    // ses_b was left longest ago.
    expect(chats().map(last).sort()).toEqual([id(4), id(24), id(34)])
  })

  it('leaves a hidden chat with nothing but its messages: no box, no subscription, no polling, no keys', async () => {
    await render()
    await open('ses_b')
    expect(document.body.querySelectorAll('[data-testid="chat-composer"]')).toHaveLength(1)
    expect(shown()[0]!.querySelector('[data-testid="chat-composer"]')).not.toBeNull()
    expect(api.chat.unsubscribe).toHaveBeenCalledWith({ threadId: 'ses_a' })

    api.chat.backgroundTasks.mockClear()
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(api.chat.backgroundTasks.mock.calls.map(([request]) => request.threadId)).toEqual(['ses_b'])

    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true, bubbles: true, cancelable: true })) })
    const bars = Array.from(document.body.querySelectorAll('[data-testid="chat-find"]'))
    expect(bars).toHaveLength(1)
    expect(shown()[0]!.contains(bars[0]!)).toBe(true)
    // The bar does not come back with the chat.
    await open('ses_a')
    await open('ses_b')
    expect(document.body.querySelector('[data-testid="chat-find"]')).toBeNull()
  })

  it('reads a kept chat again when it is opened, so what happened meanwhile shows', async () => {
    await render()
    await open('ses_b')
    pages.ses_a = { ...pages.ses_a!, messages: range(1, 6) }
    await open('ses_a')
    await vi.waitFor(() => expect(last(shown()[0])).toBe(id(6)))
    expect(api.chat.subscribe).toHaveBeenLastCalledWith({ threadId: 'ses_a' })
  })

  it('keeps chats through a visit to the new-thread page, and drops a deleted one', async () => {
    await render()
    const first = shown()[0]!
    await open(null)
    expect(shown()).toHaveLength(0)
    expect(document.body.querySelectorAll('[data-testid="chat-composer"]')).toHaveLength(1)
    await open('ses_a')
    expect(shown()).toEqual([first])
    await open('ses_b')
    await act(async () => useWorkspace.getState().forgetInboxThreads(['ses_a']))
    expect(chats().map(last)).toEqual([id(14)])
  })
})
