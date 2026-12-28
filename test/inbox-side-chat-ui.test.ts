// @vitest-environment happy-dom

import { act, createElement, Fragment } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatMessage, ChatMessagesPage, ChatSideAskRequest, ChatSideTurn, InboxFolder, InboxThread } from '../src/shared/types'
import { InboxSidebar } from '../src/renderer/components/inbox/InboxChanges'
import { InboxThreadView } from '../src/renderer/components/InboxThreadView'
import { movedOn, sideChatList } from '../src/renderer/lib/side-chats'
import { useInboxChanges } from '../src/renderer/store/inbox-changes'
import { useInboxChat } from '../src/renderer/store/inbox-chat'
import { hideSideChats, resetSideChatLoads, useSideChats } from '../src/renderer/store/side-chats'
import { useWorkspace } from '../src/renderer/store/workspace'
import { cancel, preferences } from '../src/renderer/voice/dictation'
import { messageInput, pressMessageKey, setMessageText } from './helpers/chat-input'

const roots: Root[] = []
const target = { kind: 'wsl' as const, distro: 'Ubuntu' }
const folder: InboxFolder = { id: 'fld_app', name: 'app', directory: '/home/me/app', target, createdAt: 1, lastUsedAt: 1 }
const model = { id: 'free-1', providerId: 'opencode' }
const thread = (id = 'ses_one', more: Partial<InboxThread> = {}): InboxThread => ({
  id, title: 'Fix login', directory: '/home/me/app', target, branch: 'main', model, status: 'idle',
  createdAt: 1, lastActivityAt: Date.now(), readAt: Date.now(), archived: false, folderId: 'fld_app', ...more,
})
const reply = (id: string, text: string): ChatMessage => ({ kind: 'assistant', id, time: 2, agent: 'build', model, completed: true, parts: [{ kind: 'text', text }] })
const conversation: ChatMessage[] = [{ kind: 'user', id: 'msg_1', time: 1, text: 'Fix the login' }, reply('msg_2', 'Fixed it.')]
const turn = (chatId: string, question: string, more: Partial<ChatSideTurn> = {}): ChatSideTurn => ({ id: `${chatId}:${question}`, chatId, question, answer: 'Because.', askedAt: 1, ...more })

let page: ChatMessagesPage
let answer: (request: ChatSideAskRequest) => Promise<string | null>
let kept = 0
const askSideChat = vi.fn(async (request: ChatSideAskRequest): Promise<ChatSideTurn | null> => {
  const text = await answer(request)
  const { threadId: _thread, ...rest } = request
  return text === null ? null : { ...rest, id: `turn_${kept += 1}`, answer: text, askedAt: Date.now() }
})
const stopSideChat = vi.fn(async () => undefined)
const deleteSideChat = vi.fn(async () => undefined)
const sideTurns = vi.fn(async (_request: { threadId: string }): Promise<ChatSideTurn[]> => [])
const fork = vi.fn(async (_request: unknown) => ({ thread: thread('ses_fork', { customTitle: 'Why?' }) }))
const send = vi.fn(async (_request: unknown) => null)
const writeText = vi.fn(async (_text: string) => undefined)
const files = vi.fn(async (_request: { query: string }) => [{ path: 'src/login.ts', directory: false }])
const voice = {
  start: vi.fn(async () => undefined),
  level: vi.fn(async () => ({ level: 0.4, streams: true, committed: 'why', tentative: ' did' })),
  stop: vi.fn(async () => ({ text: 'why did it break?', backend: 'Vulkan' })),
  cancel: vi.fn(async () => undefined),
}
const api = {
  voice,
  inbox: {
    setRead: vi.fn(async () => null),
    folders: vi.fn(async () => ({ folders: [folder], composer: {} })),
    gitInfo: vi.fn(async () => ({ repository: false, branch: null, branches: [] })),
    changes: vi.fn(async () => ({ available: false })),
  },
  files: { list: vi.fn(async () => ({ entries: [] })) },
  clipboard: { writeText, paste: vi.fn(async () => undefined) },
  chat: {
    draft: vi.fn(async (req: { text?: string }) => ({ text: req.text ?? '', revision: 1, attachments: [] })),
    options: vi.fn(async () => ({ agents: [{ id: 'build', name: 'build' }], models: [], defaultModel: model, defaultAgent: 'build', skills: [] })),
    messages: vi.fn(async (): Promise<ChatMessagesPage> => page),
    send, askSideChat, stopSideChat, deleteSideChat, sideTurns, fork, files,
    checkFiles: vi.fn(async () => []),
    mcp: vi.fn(async () => ({ servers: [] })),
    requests: vi.fn(async () => ({ permissions: [], forms: [] })),
    subscribe: vi.fn(async () => undefined),
    unsubscribe: vi.fn(async () => undefined),
  },
}

function App(): JSX.Element {
  const selected = useWorkspace((state) => state.selectedInboxThreadId)!
  return createElement(Fragment, null,
    createElement('main', null, createElement(InboxThreadView)),
    createElement(InboxSidebar, { session: { id: selected, name: 'app', kind: 'wsl', distro: 'Ubuntu', path: '/home/me/app', createdAt: '' }, threadId: selected }))
}
async function render(): Promise<HTMLElement> {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  await act(async () => root.render(createElement(App)))
  await vi.waitFor(() => expect(container.querySelector('[data-testid="chat-transcript"]')).not.toBeNull())
  await vi.waitFor(() => expect(container.textContent).not.toContain('Loading conversation'))
  return container
}

const all = (id: string): HTMLElement[] => Array.from(document.body.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`))
const byId = (id: string): HTMLElement | null => all(id)[0] ?? null
const panel = (): HTMLElement | null => byId('inbox-side-panel')
const questions = (): string[] => all('side-chat-question').map((element) => element.textContent ?? '')
const click = (id: string): Promise<void> => act(async () => { byId(id)!.click() })
const collapsed = (): boolean => useWorkspace.getState().fileTreeCollapsed
const state = () => useSideChats.getState().threads.ses_one!

/** Types into a box and presses Enter. */
async function submit(box: ReturnType<typeof messageInput>, value: string): Promise<void> {
  await setMessageText(box, value)
  await pressMessageKey(box, 'Enter')
}
const sideBox = (): ReturnType<typeof messageInput> => messageInput(byId('side-chat-box')!)
const answered = (count: number): Promise<void> => vi.waitFor(() => expect(all('side-chat-turn')).toHaveLength(count))
/** Radix menus open on pointerdown. */
async function menu(id: string, item: string): Promise<void> {
  await act(async () => { byId(id)!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })) })
  await click(item)
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('api', api)
  vi.clearAllMocks()
  answer = async () => '**Because** the hashes were made without trimming.'
  sideTurns.mockResolvedValue([])
  page = { messages: conversation, older: null, running: false, pending: [] }
  useWorkspace.setState({ platform: { platform: 'win32', isWindows: true }, wslAvailable: true, inboxThreads: [thread()], selectedInboxThreadId: 'ses_one', fileTreeCollapsed: true })
  useInboxChat.setState({ folders: [folder], composer: { folderId: 'fld_app' }, foldersLoaded: true, options: {}, threads: {}, recent: [], titleRegenerations: {} })
  useInboxChanges.setState({ tab: 'files' })
  resetSideChatLoads()
  useSideChats.setState({ threads: {} })
})
afterEach(async () => {
  await act(async () => cancel())
  preferences.setState({ enabled: false })
  for (const root of roots.splice(0)) await act(async () => root.unmount())
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('a side chat', () => {
  it('opens beside the conversation with /btw, and leaves the conversation alone', async () => {
    const container = await render()
    expect(panel()).toBeNull()
    await submit(messageInput(container), '/btw why did the login break?')
    await answered(1)
    expect(askSideChat).toHaveBeenCalledExactlyOnceWith({ threadId: 'ses_one', chatId: expect.any(String), question: 'why did the login break?', messageId: 'msg_2' })
    expect(byId('side-chat-title')!.textContent).toBe('why did the login break?')
    // Rendered, not shown as source.
    expect(byId('side-chat-turn')!.querySelector('strong')?.textContent).toBe('Because')
    expect(send).not.toHaveBeenCalled()
    expect(byId('chat-transcript')!.textContent).not.toContain('why did the login break?')
    expect(messageInput(container).state.doc.toString()).toBe('')
    // The next thing typed is a follow-up.
    await vi.waitFor(() => expect(byId('side-chat-box')!.contains(document.activeElement)).toBe(true))
  })

  it('goes on in its own box, in the same side chat', async () => {
    const container = await render()
    await submit(messageInput(container), '/side why?')
    await answered(1)
    await submit(sideBox(), 'And then?')
    await answered(2)
    const [first, second] = askSideChat.mock.calls.map(([request]) => request)
    expect(second).toMatchObject({ chatId: first!.chatId, question: 'And then?' })
    expect(questions()).toEqual(['why?', 'And then?'])
    expect(sideBox().state.doc.toString()).toBe('')
    // Another /btw is another side chat, and the title leads back to the first.
    await submit(messageInput(container), '/btw something else')
    await answered(1)
    expect(askSideChat.mock.calls[2]![0].chatId).not.toBe(first!.chatId)
    expect(byId('inbox-thread-side-chats')!.textContent).toBe('2')
    await act(async () => { byId('side-chat-title')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })) })
    expect(all('side-chat-option').map((item) => item.textContent)).toEqual(['something else1 question', 'why?2 questions'])
    await act(async () => { all('side-chat-option')[1]!.click() })
    expect(questions()).toEqual(['why?', 'And then?'])
  })

  it('opens with /btw alone on the last side chat, or on a new one with something to ask', async () => {
    const container = await render()
    await submit(messageInput(container), '/btw ')
    expect(byId('side-chat-blank')).not.toBeNull()
    expect(askSideChat).not.toHaveBeenCalled()
    await act(async () => { byId('side-chat-blank')!.querySelector('button')!.click() })
    await answered(1)
    expect(askSideChat.mock.calls[0]![0].question).toBe('What has changed so far?')
    await click('inbox-sidebar-tab-side')
    expect(panel()).toBeNull()
    await submit(messageInput(container), '/btw ')
    expect(questions()).toEqual(['What has changed so far?'])
  })

  it('hides the sidebar when it is closed, whatever that showed before', async () => {
    useWorkspace.setState({ fileTreeCollapsed: false })
    useInboxChanges.setState({ tab: 'todo' })
    await render()
    act(() => useSideChats.getState().start('ses_one', { question: 'why?' }))
    await answered(1)
    await click('inbox-thread-side-chats')
    expect([collapsed(), panel()]).toEqual([true, null])
    await click('inbox-sidebar-tab-side')
    expect(questions()).toEqual(['why?'])
    await pressMessageKey(sideBox(), 'Escape')
    expect([collapsed(), panel()]).toEqual([true, null])
  })

  it('names the side chats in a row of their own, once there is one', async () => {
    await render()
    act(() => useSideChats.getState().start('ses_one'))
    for (const id of ['side-chat-title', 'side-chat-new', 'side-chat-more']) expect(byId(id)).toBeNull()
    await submit(sideBox(), 'why?')
    await answered(1)
    for (const id of ['side-chat-title', 'side-chat-new', 'side-chat-more']) expect(byId(id)).not.toBeNull()
    await click('side-chat-new')
    // A new one can be left for the first again.
    expect(byId('side-chat-title')!.textContent).toBe('New side chat')
    expect(byId('side-chat-new')).toBeNull()
  })

  it('closes with Escape, which closes the list of files first', async () => {
    await render()
    act(() => useSideChats.getState().start('ses_one'))
    await setMessageText(sideBox(), 'What does @log')
    await vi.waitFor(() => expect(byId('side-file-picker')).not.toBeNull())
    await pressMessageKey(sideBox(), 'Escape')
    expect(byId('side-file-picker')).toBeNull()
    expect(panel()).not.toBeNull()
    await pressMessageKey(sideBox(), 'Escape')
    expect(panel()).toBeNull()
  })

  it('is dictated into, with the words shown as they come, and asks them with one press of Enter', async () => {
    const container = await render()
    act(() => useSideChats.getState().start('ses_one'))
    expect(byId('side-chat-dictate')).toBeNull()
    act(() => preferences.setState({ enabled: true }))
    await click('side-chat-dictate')
    await vi.waitFor(() => expect(byId('chat-dictation')?.textContent).toBe('why did'))
    // Only the box it was started in shows it.
    expect(byId('side-chat-box')!.contains(byId('chat-dictation'))).toBe(true)
    expect(all('voice-stop')).toHaveLength(1)
    expect(byId('side-chat-box')!.hasAttribute('data-dictating')).toBe(true)
    await pressMessageKey(sideBox(), 'Enter')
    await answered(1)
    expect(askSideChat).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ question: 'why did it break?' }))
    expect(sideBox().state.doc.toString()).toBe('')
    expect(messageInput(container).state.doc.toString()).toBe('')
    expect(byId('side-chat-dictate')).not.toBeNull()
  })

  it('puts dictated words in the box when it is stopped, and drops the recording when another side chat is shown', async () => {
    preferences.setState({ enabled: true })
    await render()
    act(() => useSideChats.getState().start('ses_one'))
    await setMessageText(sideBox(), 'So')
    await click('side-chat-dictate')
    await vi.waitFor(() => expect(byId('chat-dictation')).not.toBeNull())
    await click('voice-stop')
    await vi.waitFor(() => expect(sideBox().state.doc.toString()).toBe('So why did it break? '))
    expect(askSideChat).not.toHaveBeenCalled()
    await click('side-chat-dictate')
    await vi.waitFor(() => expect(byId('voice-stop')).not.toBeNull())
    voice.cancel.mockClear()
    await act(async () => useSideChats.getState().start('ses_one'))
    expect(voice.cancel).toHaveBeenCalled()
    expect(byId('voice-stop')).toBeNull()
    expect(sideBox().state.doc.toString()).toBe('')
  })

  it('names a file of the project with @', async () => {
    await render()
    act(() => useSideChats.getState().start('ses_one'))
    await setMessageText(sideBox(), 'What does @log')
    await vi.waitFor(() => expect(byId('side-file-picker')).not.toBeNull())
    await pressMessageKey(sideBox(), 'Enter')
    expect(sideBox().state.doc.toString()).toBe('What does @src/login.ts ')
    expect(askSideChat).not.toHaveBeenCalled()
  })

  it('says why there is no answer, and asks again', async () => {
    answer = async () => { throw new Error('No model is available.') }
    const container = await render()
    await submit(messageInput(container), '/btw why?')
    await vi.waitFor(() => expect(byId('side-chat-failed')?.textContent).toContain('No model is available.'))
    answer = async () => 'Because.'
    await click('side-chat-retry')
    await answered(1)
    expect(byId('side-chat-failed')).toBeNull()
    expect(questions()).toEqual(['why?'])
  })

  it('can be stopped, which puts the question back in its box', async () => {
    let finish: (text: string | null) => void = () => undefined
    answer = () => new Promise((resolve) => { finish = resolve })
    await render()
    act(() => useSideChats.getState().start('ses_one', { question: 'why?' }))
    await vi.waitFor(() => expect(byId('side-chat-waiting')).not.toBeNull())
    // One question at a time.
    await submit(sideBox(), 'twice?')
    expect(askSideChat).toHaveBeenCalledOnce()
    await setMessageText(sideBox(), '')
    await click('side-chat-stop')
    expect(stopSideChat).toHaveBeenCalledWith({ threadId: 'ses_one', chatId: askSideChat.mock.calls[0]![0].chatId })
    expect(byId('side-chat-waiting')).toBeNull()
    expect(sideBox().state.doc.toString()).toBe('why?')
    await act(async () => finish('Too late.'))
    expect(all('side-chat-turn')).toHaveLength(0)
  })

  it('asks about the text selected in the conversation, with a button and the S key', async () => {
    await render()
    const select = (): void => { window.getSelection()!.selectAllChildren(byId('chat-message-msg_2')!.querySelector('p')!) }
    select()
    await act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', bubbles: true, cancelable: true })) })
    expect(byId('side-chat-box')!.querySelector('[data-testid="chat-quote-text"]')?.textContent).toBe('Fixed it.')
    // Nothing is asked until the question is there, and the message to the agent is not touched.
    expect(askSideChat).not.toHaveBeenCalled()
    expect(byId('chat-composer')!.querySelector('[data-testid="chat-quote-text"]')).toBeNull()
    await submit(sideBox(), 'How?')
    await answered(1)
    expect(askSideChat.mock.calls[0]![0]).toMatchObject({ question: '> Fixed it.\n\n---\n\nHow?', sourceId: 'msg_2', messageId: 'msg_2' })
    expect(byId('side-chat-title')!.textContent).toBe('How?')
    expect(byId('side-chat-question')!.querySelector('[data-testid="chat-quote-text"]')?.textContent).toBe('Fixed it.')
  })

  it('gives an answer back to the message box as a quote, and nothing is sent', async () => {
    const container = await render()
    await submit(messageInput(container), '/btw why?')
    await answered(1)
    await click('side-chat-add')
    const card = byId('chat-composer')!.querySelector<HTMLElement>('[data-testid="chat-quote"]')!
    expect(card.textContent).toContain('the hashes were made without trimming.')
    expect(card.textContent).toContain('Side chat')
    // It is nowhere in the conversation, so there is no way there to offer.
    expect(card.querySelector('[data-testid="chat-quote-reveal"]')).toBeNull()
    expect(send).not.toHaveBeenCalled()
    await click('side-chat-copy')
    expect(writeText).toHaveBeenCalledWith('**Because** the hashes were made without trimming.')
  })

  it('goes on as a thread, which is opened with the side chat put away', async () => {
    const container = await render()
    await submit(messageInput(container), '/btw why?')
    await answered(1)
    const { chatId } = askSideChat.mock.calls[0]![0]
    await menu('side-chat-more', 'side-chat-fork')
    await vi.waitFor(() => expect(useWorkspace.getState().selectedInboxThreadId).toBe('ses_fork'))
    expect(fork).toHaveBeenCalledExactlyOnceWith({ threadId: 'ses_one', sideChatId: chatId })
    await vi.waitFor(() => expect(panel()).toBeNull())
  })

  it('says when it cannot become a thread, and stays', async () => {
    fork.mockRejectedValueOnce(new Error('No service.'))
    const container = await render()
    await submit(messageInput(container), '/btw why?')
    await answered(1)
    await menu('side-chat-more', 'side-chat-fork')
    await vi.waitFor(() => expect(byId('side-chat-error')?.textContent).toBe('No service.'))
    expect(useWorkspace.getState().selectedInboxThreadId).toBe('ses_one')
    expect(questions()).toEqual(['why?'])
  })

  it('is deleted after a question, and the one before it shows', async () => {
    sideTurns.mockResolvedValue([turn('a', 'First?'), turn('b', 'Second?')])
    await render()
    await vi.waitFor(() => expect(byId('inbox-thread-side-chats')?.textContent).toBe('2'))
    await click('inbox-thread-side-chats')
    expect(questions()).toEqual(['Second?'])
    await menu('side-chat-more', 'side-chat-delete')
    expect(deleteSideChat).not.toHaveBeenCalled()
    await click('side-chat-delete-confirm')
    expect(deleteSideChat).toHaveBeenCalledWith({ threadId: 'ses_one', chatId: 'b' })
    expect(questions()).toEqual(['First?'])
  })

  it('marks its icon when an answer comes while it is not on screen', async () => {
    let finish: (text: string) => void = () => undefined
    answer = () => new Promise((resolve) => { finish = resolve })
    await render()
    act(() => useSideChats.getState().start('ses_one', { question: 'why?' }))
    act(hideSideChats)
    await act(async () => finish('Because.'))
    expect(state().unseen).toHaveLength(1)
    expect(byId('inbox-sidebar-tab-side')!.getAttribute('aria-label')).toBe('Side chats, 1, new answer')
    await click('inbox-sidebar-tab-side')
    expect(questions()).toEqual(['why?'])
    expect(state().unseen).toEqual([])
  })

  it('can only be read once the thread\'s worktree is deleted', async () => {
    useWorkspace.setState({ inboxThreads: [thread('ses_one', { worktreeRemovedAt: 5 })] })
    sideTurns.mockResolvedValue([turn('a', 'First?')])
    await render()
    await vi.waitFor(() => expect(byId('inbox-thread-side-chats')).not.toBeNull())
    await click('inbox-thread-side-chats')
    expect(questions()).toEqual(['First?'])
    for (const id of ['side-chat-box', 'side-chat-new', 'side-chat-add']) expect(byId(id)).toBeNull()
  })

  it('says where the thread moved on between two questions', async () => {
    sideTurns.mockResolvedValue([turn('a', 'First?', { messageId: 'msg_2' }), turn('a', 'Same?', { messageId: 'msg_2' }), turn('a', 'Now?', { messageId: 'msg_4' })])
    page = { ...page, messages: [...conversation, reply('msg_3', 'More.'), reply('msg_4', 'Done.')] }
    await render()
    await vi.waitFor(() => expect(byId('inbox-thread-side-chats')).not.toBeNull())
    await click('inbox-thread-side-chats')
    expect(all('side-chat-seam').map((element) => element.textContent)).toEqual(['The thread moved on: 2 more steps'])
  })

  it('tells a thread that was continued from one that its agent will read it', async () => {
    page = { ...page, sideChatHeld: true }
    await render()
    expect(byId('chat-side-chat-held')?.textContent).toContain('with your next message')
  })
})

describe('the side chats of a thread', () => {
  it('are in the order of their newest question', () => {
    expect(sideChatList([turn('a', 'One'), turn('b', 'Two'), turn('a', 'Three')], {}).map((chat) => [chat.id, chat.title, chat.turns.length])).toEqual([['b', 'Two', 1], ['a', 'One', 2]])
    expect(sideChatList([turn('a', 'One'), turn('b', 'Two')], { a: { question: 'More', error: null } }).map((chat) => chat.id)).toEqual(['b', 'a'])
  })

  it('know how far the thread went on only from messages that are loaded', () => {
    const messages = [...conversation, reply('msg_3', 'More.')]
    expect(movedOn(messages, 'msg_2', 'msg_3')).toBe(1)
    expect(movedOn(messages, 'msg_2', 'msg_2')).toBe(false)
    expect(movedOn(messages, 'msg_3', 'msg_2')).toBe(false)
    expect(movedOn(messages, 'msg_0', 'msg_3')).toBeNull()
    expect(movedOn(messages, undefined, 'msg_3')).toBe(false)
  })
})
