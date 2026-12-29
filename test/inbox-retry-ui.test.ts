// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('../src/renderer/components/inbox/InboxTerminal', () => ({
  // The real one draws xterm.js, which needs a real browser.
  InboxTerminal: () => createElement('div'),
  focusInboxTerminalWhenShown: vi.fn(),
}))
import { InboxThreadView } from '../src/renderer/components/InboxThreadView'
import { useInboxChat } from '../src/renderer/store/inbox-chat'
import { useWorkspace } from '../src/renderer/store/workspace'
import type { ChatMessagesPage, ChatOptions, InboxThread } from '../src/shared/types'

const DOWN = 'Could not reach OpenCode.'
const model = { id: 'free-1', providerId: 'opencode' }
const thread: InboxThread = {
  id: 'ses_one', title: 'Fix login', directory: '/home/me/app', target: { kind: 'native' }, branch: null, model,
  status: 'completed', createdAt: 1, lastActivityAt: 1, readAt: 2, archived: false, folderId: 'fld_app',
}
const page: ChatMessagesPage = { messages: [], older: null, running: false }

let root: Root
let container: HTMLDivElement
const messages = vi.fn<() => Promise<ChatMessagesPage>>()
const options = vi.fn<() => Promise<ChatOptions>>()
const q = (selector: string): HTMLElement | null => container.querySelector<HTMLElement>(selector)
const retry = (): HTMLElement | null => q('[data-testid="retry"]')

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  messages.mockReset().mockRejectedValue(new Error(DOWN))
  options.mockReset().mockRejectedValue(new Error(DOWN))
  vi.stubGlobal('api', {
    paths: {},
    inbox: { setRead: vi.fn(async () => null), changes: vi.fn(async () => ({ available: false })), folders: vi.fn(async () => ({ folders: [], composer: {} })) },
    chat: {
      draft: vi.fn(async () => ({ text: '', revision: 0, attachments: [] })),
      subscribe: vi.fn(async () => undefined),
      unsubscribe: vi.fn(async () => undefined),
      messages,
      requests: vi.fn(async () => ({ permissions: [], forms: [] })),
      options,
    },
  })
  useInboxChat.setState({ folders: [], composer: {}, foldersLoaded: true, options: {}, threads: {}, recent: [], titleRegenerations: {} })
  useWorkspace.setState({ platform: { platform: 'darwin', isWindows: false }, wslAvailable: false, inboxThreads: [thread], selectedInboxThreadId: thread.id })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root.render(createElement(InboxThreadView)))
  await vi.waitFor(() => expect(retry()).not.toBeNull())
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

describe('a thread whose OpenCode cannot be reached', () => {
  it('says why once, and leaves the message box usable', async () => {
    await vi.waitFor(() => expect(q('[data-testid="chat-composer-offline"]')?.textContent).toBe('OpenCode unavailable'))
    expect(container.textContent!.split(DOWN)).toHaveLength(2)
    await vi.waitFor(() => expect(q('[data-testid="chat-input"] [contenteditable]')?.getAttribute('contenteditable')).toBe('true'))
  })

  it('shows that a clicked Retry is at work, once, and offers it again when it fails', async () => {
    let fail!: (error: Error) => void
    messages.mockImplementation(() => new Promise((_resolve, reject) => { fail = reject }))
    const [reads, asks] = [messages.mock.calls.length, options.mock.calls.length]
    await act(async () => retry()!.click())
    await act(async () => retry()!.click())
    expect(retry()!.textContent).toBe('Retrying…')
    expect(retry()!.getAttribute('aria-disabled')).toBe('true')
    expect([messages.mock.calls.length, options.mock.calls.length]).toEqual([reads + 1, asks + 1])
    await act(async () => fail(new Error(DOWN)))
    expect(retry()!.textContent).toBe('Retry')
    expect(container.textContent).toContain(DOWN)
  })

  it('does not show a reading in the background as a retry', async () => {
    let fail!: (error: Error) => void
    messages.mockImplementation(() => new Promise((_resolve, reject) => { fail = reject }))
    await act(async () => { void useInboxChat.getState().refresh(thread.id) })
    expect(retry()!.textContent).toBe('Retry')
    // The store shares a reading that is still going on, so it is ended here.
    await act(async () => fail(new Error(DOWN)))
  })

  it('clears the error once OpenCode answers, and keeps an error about the models alone in the message box', async () => {
    messages.mockResolvedValue(page)
    await act(async () => retry()!.click())
    await vi.waitFor(() => expect(retry()).toBeNull())
    expect(q('[data-testid="chat-composer-offline"]')).toBeNull()
    expect(container.textContent).toContain(DOWN)
    expect(Array.from(container.querySelectorAll('button')).some((button) => button.textContent === 'Retry')).toBe(true)
  })
})
