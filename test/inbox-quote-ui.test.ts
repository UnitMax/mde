// @vitest-environment happy-dom

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatDraft, ChatMessage, ChatMessagesPage, ChatOptions, InboxFolder, InboxThread } from '../src/shared/types'
import { InboxThreadView } from '../src/renderer/components/InboxThreadView'
import { useInboxChat } from '../src/renderer/store/inbox-chat'
import { useWorkspace } from '../src/renderer/store/workspace'
import { sendTextToNewThread, sendTextToThread } from '../src/renderer/lib/inbox-thread-input'
import { cancel, preferences } from '../src/renderer/voice/dictation'
import { messageInput, pressMessageKey, setMessageText } from './helpers/chat-input'

const roots: Root[] = []

const folder: InboxFolder = {
  id: 'fld_app', name: 'app', directory: '/home/me/app',
  target: { kind: 'wsl', distro: 'Ubuntu' }, createdAt: 1, lastUsedAt: 1,
}
const model = { id: 'free-1', providerId: 'opencode' }
const options: ChatOptions = {
  agents: [{ id: 'build', name: 'Build' }],
  models: [{ id: 'free-1', providerId: 'opencode', providerName: 'OpenCode', name: 'Flint Free' }],
  defaultModel: model,
  defaultAgent: 'build',
  skills: [],
}

function thread(): InboxThread {
  return {
    id: 'ses_one', title: 'Fix login', directory: '/home/me/app', target: { kind: 'wsl', distro: 'Ubuntu' },
    branch: 'main', model, status: 'completed',
    createdAt: 1, lastActivityAt: Date.now(), readAt: Date.now(), archived: false, folderId: 'fld_app',
  }
}

const LONG_QUOTE = Array.from({ length: 9 }, (_, index) => `quoted line ${index + 1}`).join('\n')
const conversation: ChatMessage[] = [
  { kind: 'user', id: 'msg_1', time: 1, text: 'Fix the login' },
  {
    kind: 'assistant', id: 'msg_2', time: 2, agent: 'build', model, completed: true,
    parts: [{ kind: 'text', text: 'The token is checked twice.\n\nIt should be checked once.' }],
  },
  { kind: 'user', id: 'msg_3', time: 3, text: 'Look at this\n\n> checked twice\n\nWhy is that?' },
  { kind: 'user', id: 'msg_3b', time: 3, text: '> one\n> two\n> three\n\nthree lines' },
  { kind: 'user', id: 'msg_4', time: 4, text: `${LONG_QUOTE.replace(/^/gm, '> ')}\n\nand this too` },
  { kind: 'user', id: 'msg_5', time: 5, text: 'first line  \n\n\n\nsecond line' },
]

let page: ChatMessagesPage
let draft: (req: { action: string; text?: string }) => Promise<ChatDraft>
const api = {
  inbox: {
    setRead: vi.fn(async () => null),
    folders: vi.fn(async () => ({ folders: [folder], composer: {} })),
    gitInfo: vi.fn(async () => ({ repository: false, branch: null, branches: [] })),
  },
  clipboard: { writeText: vi.fn(async (_text: string): Promise<void> => undefined), paste: vi.fn(async () => undefined) },
  chat: {
    draft: vi.fn((req: { action: string; text?: string }) => draft(req)),
    options: vi.fn(async () => options),
    messages: vi.fn(async () => page),
    requests: vi.fn(async () => ({ permissions: [], forms: [] })),
    subscribe: vi.fn(async () => undefined),
    unsubscribe: vi.fn(async () => undefined),
    send: vi.fn(async (_request: unknown) => null),
  },
}

async function render(): Promise<HTMLElement> {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  await act(async () => root.render(createElement(InboxThreadView)))
  await vi.waitFor(() => expect(container.querySelector('[data-testid="chat-transcript"]')).not.toBeNull())
  await vi.waitFor(() => expect(container.textContent).not.toContain('Loading conversation'))
  await vi.waitFor(() => expect(container.querySelector('[data-testid="chat-input"] .cm-content')).not.toBeNull())
  // The box is switched off until the draft has loaded.
  await vi.waitFor(() => expect(messageInput(container).contentDOM.getAttribute('aria-disabled')).toBe('false'))
  return container
}

const items = (): HTMLElement[] => Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"]'))
const labels = (): string[] => items().map((item) => item.textContent?.trim() ?? '')
const quoteButton = (): HTMLElement | null => document.body.querySelector('[data-testid="chat-quote-button"]')
/** The quotes attached to the message, as the cards above the box show them. */
const cards = (view: HTMLElement): string[] =>
  Array.from(view.querySelectorAll('[data-testid="chat-quotes"] [data-testid="chat-quote-text"]'), (card) => card.textContent ?? '')
/** What the draft was last kept as. */
const kept = (): string | undefined =>
  api.chat.draft.mock.calls.map(([request]) => request as { action: string; text?: string }).filter((request) => request.action === 'text').at(-1)?.text

async function rightClick(element: Element): Promise<void> {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20, button: 2 }))
  })
}

/** Selects the text of an element, as dragging across it would, and lets the page see that it changed. */
async function select(element: Element): Promise<void> {
  // Pressing in the conversation takes the focus out of the message box, which would otherwise put its caret back
  // as the selection (CodeMirror does that on its own schedule) and race with the one made here.
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  const range = document.createRange()
  range.selectNodeContents(element)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  await act(async () => { document.dispatchEvent(new Event('selectionchange')) })
}

const press = (target: Element, type: 'pointerdown' | 'pointerup', button = 0): Promise<void> =>
  act(async () => { target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button })) })

const paragraph = (view: HTMLElement): Element => view.querySelector('[data-chat-message="msg_2"] p')!
/** Blank space in the conversation, in a message that the page leaves alone (a reply is redrawn by its editor). */
function blankSpace(view: HTMLElement): HTMLElement {
  const blank = document.createElement('span')
  blank.textContent = ' \n '
  view.querySelector('[data-chat-message="msg_1"]')!.append(blank)
  return blank
}
const box = (view: HTMLElement): string => messageInput(view).state.doc.toString()
/** The fields for the answers to the quotes attached to the message, in order. */
const notes = (view: HTMLElement): HTMLTextAreaElement[] => Array.from(view.querySelectorAll<HTMLTextAreaElement>('[data-testid="chat-quote-note"]'))

/** Selects the text of an element and clicks the Quote button that shows for it. */
async function quote(element: Element): Promise<void> {
  await select(element)
  await vi.waitFor(() => expect(quoteButton()).not.toBeNull())
  await act(async () => quoteButton()!.click())
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('api', api)
  draft = async (req) => ({ text: req.text ?? '', revision: 1, attachments: [] })
  api.chat.draft.mockClear()
  api.chat.send.mockClear()
  page = { messages: conversation, older: null, running: false }
  useWorkspace.setState({
    platform: { platform: 'win32', isWindows: true },
    wslAvailable: true,
    inboxThreads: [thread()],
    selectedInboxThreadId: 'ses_one',
  })
  useInboxChat.setState({ folders: [folder], composer: { folderId: 'fld_app' }, foldersLoaded: true, options: {}, threads: {}, recent: [], titleRegenerations: {} })
})

afterEach(async () => {
  await act(async () => roots.splice(0).forEach((root) => root.unmount()))
  window.getSelection()?.removeAllRanges()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('the Quote button by a selection', () => {
  it('shows once text of the conversation is selected, and not before', async () => {
    const view = await render()
    expect(quoteButton()).toBeNull()
    await select(paragraph(view))
    await vi.waitFor(() => expect(quoteButton()).not.toBeNull())
    expect(quoteButton()!.textContent).toBe('QuoteQ')
    expect(quoteButton()!.querySelector('kbd')!.textContent).toBe('Q')
  })

  it('goes away with the selection', async () => {
    const view = await render()
    await select(paragraph(view))
    await vi.waitFor(() => expect(quoteButton()).not.toBeNull())
    window.getSelection()!.removeAllRanges()
    await act(async () => { document.dispatchEvent(new Event('selectionchange')) })
    await vi.waitFor(() => expect(quoteButton()).toBeNull())
  })

  it('waits for the pointer to be let go instead of following a selection that is still being made', async () => {
    const view = await render()
    await press(paragraph(view), 'pointerdown')
    await select(paragraph(view))
    // Still pressed: the selection is not finished.
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(quoteButton()).toBeNull()
    await press(document.body, 'pointerup')
    await vi.waitFor(() => expect(quoteButton()).not.toBeNull())
  })

  it('is not shown for a selection of blank space, or one outside the conversation', async () => {
    const view = await render()
    await select(blankSpace(view))
    expect(window.getSelection()!.toString()).toBe(' \n ')
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(quoteButton()).toBeNull()

    // The message box is not the conversation.
    await select(view.querySelector('[data-testid="chat-input"]')!)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(quoteButton()).toBeNull()

    // Nor is a selection that starts in the conversation and runs on out of it.
    const range = document.createRange()
    range.setStart(paragraph(view).firstChild!, 2)
    range.setEnd(view.querySelector('[data-testid="chat-input"]')!, 0)
    window.getSelection()!.removeAllRanges()
    window.getSelection()!.addRange(range)
    await act(async () => { document.dispatchEvent(new Event('selectionchange')) })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(quoteButton()).toBeNull()
  })
})

describe('attaching a quote', () => {
  it('shows the selected text as a card above the box, with the caret on the line for the answer to it', async () => {
    const view = await render()
    await select(paragraph(view))
    await vi.waitFor(() => expect(quoteButton()).not.toBeNull())
    // Pressing the button must not take the selection or the focus.
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    quoteButton()!.dispatchEvent(down)
    expect(down.defaultPrevented).toBe(true)
    await act(async () => quoteButton()!.click())

    expect(cards(view)).toEqual(['The token is checked twice.'])
    expect(box(view)).toBe('')
    expect(document.activeElement).toBe(notes(view)[0])
    expect(window.getSelection()!.isCollapsed).toBe(true)
    await vi.waitFor(() => expect(quoteButton()).toBeNull())
    // It is part of the draft, which is kept as a block quote ahead of the text.
    expect(kept()).toBe('> The token is checked twice.')
  })

  it('takes a selection of several lines tidied, with its blank line inside the card', async () => {
    const view = await render()
    await quote(view.querySelector('[data-chat-message="msg_5"]')!)
    expect(cards(view)).toEqual(['first line\n\nsecond line'])
    expect(kept()).toBe('> first line\n>\n> second line')
  })

  it('keeps what is typed apart from the quotes, and keeps the two together in the draft', async () => {
    const view = await render()
    await setMessageText(messageInput(view), 'Why is this?')
    await quote(paragraph(view))
    expect(box(view)).toBe('Why is this?')
    // What is written to the whole message comes after a rule, so it is not read as the answer to the last quote.
    expect(kept()).toBe('> The token is checked twice.\n\n---\n\nWhy is this?')

    await quote(view.querySelector('[data-chat-message="msg_1"]')!)
    expect(cards(view)).toEqual(['The token is checked twice.', 'Fix the login'])
    expect(kept()).toBe('> The token is checked twice.\n\n> Fix the login\n\n---\n\nWhy is this?')

    // Typing goes on keeping them together.
    await setMessageText(messageInput(view), 'Why is this so?')
    expect(kept()).toBe('> The token is checked twice.\n\n> Fix the login\n\n---\n\nWhy is this so?')
  })

  it('brings a card just added into view when there are many, but not for a draft just loaded', async () => {
    const shown: Element[] = []
    const scrollIntoView = vi.fn(function (this: Element) { shown.push(this) })
    Object.defineProperty(Element.prototype, 'scrollIntoView', { value: scrollIntoView, configurable: true, writable: true })
    draft = async (req) => ({ text: req.action === 'load' ? '> kept one\n\n> kept two' : (req.text ?? ''), revision: 1, attachments: [] })
    const view = await render()
    await vi.waitFor(() => expect(cards(view)).toEqual(['kept one', 'kept two']))
    expect(scrollIntoView).not.toHaveBeenCalled()
    await quote(paragraph(view))
    expect(cards(view)).toHaveLength(3)
    const pairs = view.querySelectorAll('[data-testid="chat-quote-pair"]')
    expect(shown.at(-1)).toBe(pairs[2])
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView
  })

  it('does not attach the same text twice', async () => {
    const view = await render()
    await quote(paragraph(view))
    await quote(paragraph(view))
    expect(cards(view)).toEqual(['The token is checked twice.'])
  })

  it('takes a card off with its X, and the draft goes with it', async () => {
    const view = await render()
    await setMessageText(messageInput(view), 'Why is this?')
    await quote(paragraph(view))
    await quote(view.querySelector('[data-chat-message="msg_1"]')!)
    const first = view.querySelector<HTMLElement>('[data-testid="chat-quote-remove"]')!
    expect(first.getAttribute('aria-label')).toBe('Remove quote')
    await act(async () => first.click())
    expect(cards(view)).toEqual(['Fix the login'])
    expect(kept()).toBe('> Fix the login\n\n---\n\nWhy is this?')
    expect(messageInput(view).hasFocus).toBe(true)

    await act(async () => view.querySelector<HTMLElement>('[data-testid="chat-quote-remove"]')!.click())
    expect(cards(view)).toEqual([])
    expect(view.querySelector('[data-testid="chat-quotes"]')).toBeNull()
    expect(kept()).toBe('Why is this?')
  })

  it('refuses a quote that would make the message too long, and says so', async () => {
    const view = await render()
    await setMessageText(messageInput(view), 'x'.repeat(99_990))
    await select(paragraph(view))
    await vi.waitFor(() => expect(quoteButton()).not.toBeNull())
    await act(async () => quoteButton()!.click())
    expect(cards(view)).toEqual([])
    expect(view.querySelector('[data-testid="chat-composer"]')!.parentElement!.textContent).toContain('too much text')
  })

  it('waits for the draft to load, then attaches the quote to it', async () => {
    let release: (value: ChatDraft) => void = () => undefined
    draft = (req) => (req.action === 'load'
      ? new Promise<ChatDraft>((resolve) => { release = resolve })
      : Promise.resolve({ text: req.text ?? '', revision: 1, attachments: [] }))
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    await act(async () => root.render(createElement(InboxThreadView)))
    await vi.waitFor(() => expect(container.querySelector('[data-chat-message="msg_2"] p')).not.toBeNull())
    await select(container.querySelector('[data-chat-message="msg_2"] p')!)
    await vi.waitFor(() => expect(quoteButton()).not.toBeNull())
    await act(async () => quoteButton()!.click())
    expect(cards(container)).toEqual([])
    // The quote is asked for, so the selection goes and the button with it, though the box has not taken it yet.
    expect(window.getSelection()!.isCollapsed).toBe(true)
    expect(quoteButton()).toBeNull()

    await act(async () => release({ text: 'Saved earlier', revision: 3, attachments: [] }))
    await vi.waitFor(() => expect(cards(container)).toEqual(['The token is checked twice.']))
    expect(box(container)).toBe('Saved earlier')
    expect(kept()).toBe('> The token is checked twice.\n\n---\n\nSaved earlier')
  })
})

describe('quotes in a draft', () => {
  it('come back as cards when the draft is loaded, each with its answer, leaving what follows the rule as the text', async () => {
    draft = async (req) => ({ text: req.action === 'load' ? '> kept one\n\nanswer one\n\n> kept two\n\n---\n\nand some text' : (req.text ?? ''), revision: 1, attachments: [] })
    const view = await render()
    await vi.waitFor(() => expect(cards(view)).toEqual(['kept one', 'kept two']))
    expect(notes(view).map((note) => note.value)).toEqual(['answer one', ''])
    expect(box(view)).toBe('and some text')
  })

  it('read text after the last quote, with no rule before it, as the answer to that quote', async () => {
    draft = async (req) => ({ text: req.action === 'load' ? '> kept one\n\nand some text' : (req.text ?? ''), revision: 1, attachments: [] })
    const view = await render()
    await vi.waitFor(() => expect(cards(view)).toEqual(['kept one']))
    expect(notes(view).map((note) => note.value)).toEqual(['and some text'])
    expect(box(view)).toBe('')
  })

  it('leave a quote that is not at the start in the text, where the box marks it as a quote', async () => {
    draft = async (req) => ({ text: req.action === 'load' ? 'Look:\n\n> inside' : (req.text ?? ''), revision: 1, attachments: [] })
    const view = await render()
    await vi.waitFor(() => expect(box(view)).toBe('Look:\n\n> inside'))
    expect(cards(view)).toEqual([])
    const lines = view.querySelectorAll('[data-testid="chat-input"] .chat-input-quote-line')
    expect(Array.from(lines, (line) => line.textContent)).toEqual(['> inside'])
  })

  it('are cut to two lines, with a way to open all of a long one', async () => {
    draft = async (req) => ({ text: req.action === 'load' ? `${LONG_QUOTE.replace(/^/gm, '> ')}\n\nnote` : (req.text ?? ''), revision: 1, attachments: [] })
    const view = await render()
    await vi.waitFor(() => expect(cards(view)).toEqual([LONG_QUOTE]))
    const text = view.querySelector<HTMLElement>('[data-testid="chat-quotes"] [data-testid="chat-quote-text"]')!
    expect(text.className).toContain('line-clamp-2')
    const toggle = view.querySelector<HTMLElement>('[data-testid="chat-quotes"] [data-testid="chat-quote-toggle"]')!
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.getAttribute('aria-label')).toBe('Show all of the quote')

    await act(async () => toggle.click())
    expect(text.className).not.toContain('line-clamp-2')
    expect(text.className).toContain('max-h-48')
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(toggle.getAttribute('aria-label')).toBe('Show less of the quote')
    // Both ways all of it is there; the cut is only how it is drawn.
    expect(text.textContent).toBe(LONG_QUOTE)
  })

  it('are cut at two lines in the box, so that a quote of three lines can be opened there', async () => {
    draft = async (req) => ({ text: req.action === 'load' ? '> one\n> two\n> three' : (req.text ?? ''), revision: 1, attachments: [] })
    const view = await render()
    await vi.waitFor(() => expect(cards(view)).toEqual(['one\ntwo\nthree']))
    expect(view.querySelector('[data-testid="chat-quotes"] [data-testid="chat-quote-toggle"]')).not.toBeNull()
  })

  it('give a short quote no toggle', async () => {
    const view = await render()
    await quote(paragraph(view))
    expect(view.querySelector('[data-testid="chat-quotes"] [data-testid="chat-quote-toggle"]')).toBeNull()
  })

  it('give a quote of one line a toggle too, when its width makes it wrap past the two lines it is cut to', async () => {
    // The page has no layout: the text is made to be taller than the room it has.
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.dataset.testid === 'chat-quote-text' ? 100 : 0
    })
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.dataset.testid === 'chat-quote-text' ? 40 : 0
    })
    const view = await render()
    await quote(paragraph(view))
    expect(cards(view)).toEqual(['The token is checked twice.'])
    expect(view.querySelector('[data-testid="chat-quotes"] [data-testid="chat-quote-toggle"]')).not.toBeNull()
  })

  it('put the caret in the text when a message is added to the draft from outside, such as by a revert', async () => {
    const view = await render()
    draft = async (req) => ({ text: req.action === 'load' ? '> q\n\n---\n\nHello world' : (req.text ?? ''), revision: 2, attachments: [] })
    // The caret is where the added text ends, counted in the draft, quotes included.
    await act(async () => { useInboxChat.setState({ draftReloads: { ses_one: { id: 1, caret: '> q\n\n---\n\nHello'.length } } }) })
    await vi.waitFor(() => expect(cards(view)).toEqual(['q']))
    expect(box(view)).toBe('Hello world')
    await vi.waitFor(() => expect(messageInput(view).state.selection.main.head).toBe('Hello'.length))
  })
})

describe('sending with quotes', () => {
  const ready = async (view: HTMLElement): Promise<void> => {
    await vi.waitFor(() => expect(view.querySelector('[data-testid="chat-model-picker"]')?.textContent).toContain('Flint Free'))
  }

  it('sends the quotes as block quotes ahead of the text, and clears the cards', async () => {
    const view = await render()
    await ready(view)
    await quote(paragraph(view))
    await setMessageText(messageInput(view), 'Why is that?')
    await pressMessageKey(messageInput(view), 'Enter')
    await vi.waitFor(() => expect(api.chat.send).toHaveBeenCalledTimes(1))
    expect(api.chat.send.mock.calls[0]![0]).toMatchObject({ threadId: 'ses_one', text: '> The token is checked twice.\n\n---\n\nWhy is that?' })
    await vi.waitFor(() => expect(cards(view)).toEqual([]))
    expect(box(view)).toBe('')
  })

  it('can send quotes alone', async () => {
    const view = await render()
    await ready(view)
    await quote(paragraph(view))
    await pressMessageKey(messageInput(view), 'Enter')
    await vi.waitFor(() => expect(api.chat.send).toHaveBeenCalledTimes(1))
    expect(api.chat.send.mock.calls[0]![0]).toMatchObject({ text: '> The token is checked twice.' })
  })

  it('shows Send, not Stop, while the agent works and quotes are attached to an empty box', async () => {
    page = { messages: conversation, older: null, running: true }
    const view = await render()
    await ready(view)
    await vi.waitFor(() => expect(view.querySelector('button[aria-label="Stop"]')).not.toBeNull())
    await quote(paragraph(view))
    expect(view.querySelector('button[aria-label="Stop"]')).toBeNull()
    await pressMessageKey(messageInput(view), 'Enter')
    await vi.waitFor(() => expect(api.chat.send).toHaveBeenCalledTimes(1))
  })

  it('does not send an empty message', async () => {
    const view = await render()
    await ready(view)
    await pressMessageKey(messageInput(view), 'Enter')
    expect(api.chat.send).not.toHaveBeenCalled()
  })

  it('brings a recalled message back with its quotes as cards', async () => {
    const view = await render()
    await ready(view)
    // The newest message is msg_5; the one before it is msg_4, which starts with a long quote.
    await pressMessageKey(messageInput(view), 'ArrowUp')
    await vi.waitFor(() => expect(box(view)).toBe('first line  \n\n\n\nsecond line'))
    await pressMessageKey(messageInput(view), 'ArrowUp')
    await vi.waitFor(() => expect(cards(view)).toEqual([LONG_QUOTE]))
    // Text after the quote with no rule before it is the answer to it.
    expect(notes(view).map((note) => note.value)).toEqual(['and this too'])
    expect(box(view)).toBe('')
    expect(kept()).toBe(`${LONG_QUOTE.replace(/^/gm, '> ')}\n\nand this too`)
  })

  it('does not recall a message while quotes are attached to an empty box, but goes up to the last answer', async () => {
    const view = await render()
    await ready(view)
    await quote(paragraph(view))
    messageInput(view).focus()
    await pressMessageKey(messageInput(view), 'ArrowUp')
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(cards(view)).toEqual(['The token is checked twice.'])
    expect(box(view)).toBe('')
    expect(document.activeElement).toBe(notes(view)[0])
  })
})

describe('Quote in the right-click menu', () => {
  it('is offered with Copy for selected text under the pointer, and attaches the quote once the menu has closed', async () => {
    const view = await render()
    await select(paragraph(view))
    await rightClick(paragraph(view))
    expect(labels().slice(0, 2)).toEqual(['Copy', 'Quote'])
    // The button by the selection steps aside for the menu.
    expect(quoteButton()).toBeNull()

    await act(async () => items().find((item) => item.textContent?.trim() === 'Quote')!.click())
    await vi.waitFor(() => expect(cards(view)).toEqual(['The token is checked twice.']))
    await vi.waitFor(() => expect(document.activeElement).toBe(notes(view)[0]))
  })

  it('is not offered for a selection of only blank space, which has nothing to quote', async () => {
    const view = await render()
    const blank = blankSpace(view)
    await select(blank)
    await rightClick(blank)
    expect(labels()).toContain('Copy')
    expect(labels()).not.toContain('Quote')
  })

  it('is not offered without a selection, or when the pointer is not on it', async () => {
    const view = await render()
    await rightClick(paragraph(view))
    expect(labels()).not.toContain('Quote')
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })

    await select(paragraph(view))
    await rightClick(view.querySelector('[data-chat-message="msg_1"]')!)
    expect(labels()).not.toContain('Quote')
  })
})

describe('quote marks typed in the message box', () => {
  it('are drawn as quotes, apart from code fences and a > in the middle of a line', async () => {
    const view = await render()
    await setMessageText(messageInput(view), '> one\n> two\n\na > b\n\n```\n> code\n```')
    const lines = view.querySelectorAll('[data-testid="chat-input"] .chat-input-quote-line')
    expect(Array.from(lines, (line) => line.textContent)).toEqual(['> one', '> two'])
    const marks = view.querySelectorAll('[data-testid="chat-input"] .chat-input-quote-mark')
    expect(Array.from(marks, (mark) => mark.textContent)).toEqual(['> ', '> '])
  })

  it('stop being drawn as quotes once the mark is taken off', async () => {
    const view = await render()
    await setMessageText(messageInput(view), '> one')
    expect(view.querySelectorAll('[data-testid="chat-input"] .chat-input-quote-line')).toHaveLength(1)
    await setMessageText(messageInput(view), 'one')
    expect(view.querySelectorAll('[data-testid="chat-input"] .chat-input-quote-line')).toHaveLength(0)
  })
})

describe('quotes in a sent message', () => {
  it('are shown as quote cards among the text, without their marks', async () => {
    const view = await render()
    const bubble = view.querySelector('[data-chat-message="msg_3"]')!
    expect(Array.from(bubble.querySelectorAll('[data-testid="chat-quote"]'), (card) => card.textContent)).toEqual(['checked twice'])
    expect(bubble.textContent).toBe('Look at thischecked twiceWhy is that?')
    expect(bubble.textContent).not.toContain('>')
  })

  it('leave a message without a quote as the plain text it is', async () => {
    const view = await render()
    const bubble = view.querySelector('[data-chat-message="msg_1"]')!
    expect(bubble.querySelector('[data-testid="chat-quote"]')).toBeNull()
    expect(bubble.textContent).toBe('Fix the login')
  })

  it('cut a long quote to three lines and open it on request', async () => {
    const view = await render()
    const bubble = view.querySelector('[data-chat-message="msg_4"]')!
    const text = bubble.querySelector<HTMLElement>('[data-testid="chat-quote-text"]')!
    expect(text.className).toContain('line-clamp-3')
    // Shut, its lines run on, so that the three lines shown are full ones.
    expect(text.className).toContain('whitespace-normal')
    const toggle = bubble.querySelector<HTMLElement>('[data-testid="chat-quote-toggle"]')!
    expect(toggle.getAttribute('aria-label')).toBe('Show all of the quote')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')

    await act(async () => toggle.click())
    expect(text.className).not.toContain('line-clamp-3')
    expect(text.className).toContain('whitespace-pre-wrap')
    expect(toggle.getAttribute('aria-label')).toBe('Show less of the quote')
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    // All of it is there either way; the cut is only how it is drawn.
    expect(text.textContent).toBe(LONG_QUOTE)
  })

  it('open and shut a long quote with a click on its text, but not when the click ends a selection', async () => {
    const view = await render()
    const bubble = view.querySelector('[data-chat-message="msg_4"]')!
    const text = bubble.querySelector<HTMLElement>('[data-testid="chat-quote-text"]')!
    const toggle = bubble.querySelector<HTMLElement>('[data-testid="chat-quote-toggle"]')!
    await act(async () => text.click())
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    await act(async () => text.click())
    expect(toggle.getAttribute('aria-expanded')).toBe('false')

    const range = document.createRange()
    range.selectNodeContents(text)
    window.getSelection()!.addRange(range)
    await act(async () => text.click())
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    window.getSelection()!.removeAllRanges()
    // A short quote has nothing to open.
    const short = view.querySelector<HTMLElement>('[data-chat-message="msg_3"] [data-testid="chat-quote-text"]')!
    expect(short.className).not.toContain('cursor-pointer')
  })

  it('are cut at three lines in a message, so that a quote of three lines is shown whole', async () => {
    const view = await render()
    const bubble = view.querySelector('[data-chat-message="msg_3b"]')!
    expect(bubble.querySelector('[data-testid="chat-quote-text"]')!.textContent).toBe('one\ntwo\nthree')
    expect(bubble.querySelector('[data-testid="chat-quote-toggle"]')).toBeNull()
  })

  it('give a short quote no toggle, and none of them a remove button', async () => {
    const view = await render()
    expect(view.querySelector('[data-chat-message="msg_3"] [data-testid="chat-quote-toggle"]')).toBeNull()
    expect(view.querySelector('[data-chat-message] [data-testid="chat-quote-remove"]')).toBeNull()
  })
})

describe('text sent from the Inbox terminal', () => {
  it('is attached to the open thread as a quote, as a selection of the conversation is', async () => {
    const view = await render()
    expect(sendTextToThread('ses_one', 'Error: boom\n    at fn (a.js:1)')).toBe(true)
    await vi.waitFor(() => expect(cards(view)).toEqual(['Error: boom\n    at fn (a.js:1)']))
    expect(box(view)).toBe('')
  })

  it('has nowhere to go once the thread is closed', async () => {
    await render()
    await act(async () => roots.splice(0).forEach((root) => root.unmount()))
    expect(sendTextToThread('ses_one', 'text')).toBe(false)
  })

  it('starts the new-thread page with it as a quote, whether it was sent before the page opened or after', async () => {
    useWorkspace.setState({ selectedInboxThreadId: null })
    sendTextToNewThread('sent before')
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    await act(async () => root.render(createElement(InboxThreadView)))
    await vi.waitFor(() => expect(cards(container)).toEqual(['sent before']))
    sendTextToNewThread('sent after')
    await vi.waitFor(() => expect(cards(container)).toEqual(['sent before', 'sent after']))
  })
})

/** Types into a field the way React sees typing: the value changes, then an input event. */
async function typeInto(field: HTMLTextAreaElement, value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function keyIn(target: Element, key: string, init: KeyboardEventInit = {}): Promise<KeyboardEvent> {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  await act(async () => { target.dispatchEvent(event) })
  return event
}

/** Paints of the Custom Highlight API, which happy-dom lacks: each name with the text of its ranges. */
function stubHighlights(): Map<string, string[]> {
  const painted = new Map<string, string[]>()
  // happy-dom's CSS takes no new properties, so it is stood in for (only `escape` of it is used elsewhere).
  vi.stubGlobal('CSS', {
    escape: (value: string) => value,
    highlights: { set: (name: string, value: { ranges: Range[] }) => painted.set(name, value.ranges.map((range) => range.toString())), delete: (name: string) => painted.delete(name) },
  })
  vi.stubGlobal('Highlight', class { ranges: Range[]; constructor(...ranges: Range[]) { this.ranges = ranges } })
  return painted
}

describe('answering each quote', () => {
  const ready = async (view: HTMLElement): Promise<void> => {
    await vi.waitFor(() => expect(view.querySelector('[data-testid="chat-model-picker"]')?.textContent).toContain('Flint Free'))
  }

  it('keeps each answer after its quote in the draft, and sends them that way', async () => {
    const view = await render()
    await ready(view)
    await quote(paragraph(view))
    await typeInto(notes(view)[0]!, 'Only once, please.')
    expect(kept()).toBe('> The token is checked twice.\n\nOnly once, please.')

    await quote(view.querySelector('[data-chat-message="msg_1"]')!)
    expect(document.activeElement).toBe(notes(view)[1])
    await setMessageText(messageInput(view), 'Thanks')
    expect(kept()).toBe('> The token is checked twice.\n\nOnly once, please.\n\n> Fix the login\n\n---\n\nThanks')
    expect(view.querySelector('[data-testid="chat-quotes-head"]')!.textContent).toContain('2 quotes')
    expect(view.querySelector('[data-testid="chat-quotes-answered"]')!.textContent).toBe('1 answered')

    // Enter in an answer sends the message, as from the box.
    await keyIn(notes(view)[1]!, 'Enter')
    await vi.waitFor(() => expect(api.chat.send).toHaveBeenCalledTimes(1))
    expect(api.chat.send.mock.calls[0]![0]).toMatchObject({ text: '> The token is checked twice.\n\nOnly once, please.\n\n> Fix the login\n\n---\n\nThanks' })
    await vi.waitFor(() => expect(cards(view)).toEqual([]))
  })

  it('goes from answer to answer with Tab, Shift+Tab, the arrows at the ends and Backspace in an empty one', async () => {
    const view = await render()
    await quote(paragraph(view))
    await quote(view.querySelector('[data-chat-message="msg_1"]')!)
    const [first, second] = notes(view)

    await keyIn(second!, 'Tab', { shiftKey: true })
    expect(document.activeElement).toBe(first)
    await keyIn(first!, 'Tab')
    expect(document.activeElement).toBe(second)
    // Tab from the last answer goes on to the message.
    await keyIn(second!, 'Tab')
    expect(messageInput(view).hasFocus).toBe(true)

    // Backspace in an empty answer goes back to the one before; Down at the end of one goes to the next.
    second!.focus()
    await keyIn(second!, 'Backspace')
    expect(document.activeElement).toBe(first)
    await keyIn(first!, 'ArrowDown')
    expect(document.activeElement).toBe(second)
    await keyIn(second!, 'ArrowUp')
    expect(document.activeElement).toBe(first)
  })

  it('moves a quote with Alt+Up and Alt+Down, its answer and the focus with it', async () => {
    const view = await render()
    await quote(paragraph(view))
    await typeInto(notes(view)[0]!, 'answer one')
    await quote(view.querySelector('[data-chat-message="msg_1"]')!)
    await keyIn(notes(view)[1]!, 'ArrowUp', { altKey: true })
    expect(cards(view)).toEqual(['Fix the login', 'The token is checked twice.'])
    expect(notes(view).map((note) => note.value)).toEqual(['', 'answer one'])
    expect(document.activeElement).toBe(notes(view)[0])
    expect(kept()).toBe('> Fix the login\n\n> The token is checked twice.\n\nanswer one')
    expect(Array.from(view.querySelectorAll('[data-testid="chat-quotes"] [data-testid="chat-quote-number"]'), (number) => number.textContent)).toEqual(['1', '2'])
  })

  it('folds the quotes not being answered to one line each when there are more than three, and opens one on a click', async () => {
    draft = async (req) => ({ text: req.action === 'load' ? '> one\n\nfirst\n\n> two\n\n> three\n\n> four' : (req.text ?? ''), revision: 1, attachments: [] })
    const view = await render()
    await vi.waitFor(() => expect(view.querySelectorAll('[data-testid="chat-quote-folded"]')).toHaveLength(4))
    const folded = Array.from(view.querySelectorAll<HTMLElement>('[data-testid="chat-quote-folded"]'))
    expect(folded[0]!.textContent).toContain('first')
    expect(folded[1]!.textContent).toContain('No answer')
    await act(async () => folded[2]!.click())
    expect(notes(view)).toHaveLength(1)
    expect(document.activeElement).toBe(notes(view)[0])
    expect(view.querySelector('[data-quote-id] textarea')!.getAttribute('aria-label')).toBe('Answer to quote 3')

    // Writing in the box, no answer is being written: all of them fold.
    messageInput(view).focus()
    await vi.waitFor(() => expect(notes(view)).toHaveLength(0))

    await act(async () => view.querySelector<HTMLElement>('[data-testid="chat-quotes-fold"]')!.click())
    expect(notes(view)).toHaveLength(4)
    await act(async () => view.querySelector<HTMLElement>('[data-testid="chat-quotes-clear"]')!.click())
    expect(cards(view)).toEqual([])
    expect(kept()).toBe('')
  })

  it('folds all but the answer being written with Fold, and that one too once the box is written in', async () => {
    const view = await render()
    await quote(paragraph(view))
    await quote(view.querySelector('[data-chat-message="msg_1"]')!)
    expect(document.activeElement).toBe(notes(view)[1])
    await act(async () => view.querySelector<HTMLElement>('[data-testid="chat-quotes-fold"]')!.click())
    expect(view.querySelectorAll('[data-testid="chat-quote-folded"]')).toHaveLength(1)
    expect(notes(view)).toHaveLength(1)
    await keyIn(notes(view)[0]!, 'Tab')
    await vi.waitFor(() => expect(view.querySelectorAll('[data-testid="chat-quote-folded"]')).toHaveLength(2))
  })

  it('says where a quote was taken from', async () => {
    const view = await render()
    await quote(paragraph(view))
    expect(view.querySelector('[data-testid="chat-quotes"] [data-testid="chat-quote-source"]')!.textContent).toMatch(/^Reply · /)
    sendTextToThread('ses_one', 'from the terminal')
    await vi.waitFor(() => expect(cards(view)).toHaveLength(2))
    expect(Array.from(view.querySelectorAll('[data-testid="chat-quotes"] [data-testid="chat-quote-source"]'), (label) => label.textContent).at(-1)).toBe('Terminal')
    // Only the one from the conversation can be shown there.
    expect(Array.from(view.querySelectorAll('[data-testid="chat-quotes"] [data-testid="chat-quote"]'), (card) => card.querySelector('[data-testid="chat-quote-reveal"]') !== null)).toEqual([true, false])
  })

  it('marks where each quote came from in the conversation, in its colour', async () => {
    const painted = stubHighlights()
    try {
      const view = await render()
      await quote(paragraph(view))
      await vi.waitFor(() => expect(painted.get('chat-quote-1')).toEqual(['The token is checked twice.']))
      // Text of a message around a quote card is found outside the card, and a quote of a quote inside it.
      await quote(view.querySelector('[data-chat-message="msg_3"] [data-testid="chat-quote-text"]')!)
      await vi.waitFor(() => expect(painted.get('chat-quote-2')).toEqual(['checked twice']))
      await act(async () => view.querySelector<HTMLElement>('[data-testid="chat-quotes-clear"]')!.click())
      await vi.waitFor(() => expect(painted.has('chat-quote-1')).toBe(false))
    } finally {
      vi.unstubAllGlobals()
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
      vi.stubGlobal('api', api)
    }
  })
})

describe('the Q key', () => {
  it('quotes the text selected in the conversation, and puts the caret on the line for the answer', async () => {
    const view = await render()
    await select(paragraph(view))
    const event = await keyIn(document.body, 'q')
    expect(event.defaultPrevented).toBe(true)
    expect(cards(view)).toEqual(['The token is checked twice.'])
    expect(document.activeElement).toBe(notes(view)[0])
    expect(window.getSelection()!.isCollapsed).toBe(true)
  })

  it('is only a letter while typing, or with nothing selected in the conversation', async () => {
    const view = await render()
    const event = await keyIn(document.body, 'q')
    expect(event.defaultPrevented).toBe(false)
    await quote(paragraph(view))
    await select(view.querySelector('[data-chat-message="msg_1"]')!)
    notes(view)[0]!.focus()
    const typed = await keyIn(notes(view)[0]!, 'q')
    expect(typed.defaultPrevented).toBe(false)
    expect(cards(view)).toEqual(['The token is checked twice.'])
  })
})

describe('dictating the answer to a quote', () => {
  let words = { committed: 'checked', tentative: ' in' }
  const voice = {
    start: vi.fn(async () => undefined),
    level: vi.fn(async () => ({ level: 0.4, streams: true, ...words })),
    stop: vi.fn(async () => ({ text: 'checked in two places', backend: 'Vulkan' })),
    cancel: vi.fn(async () => undefined),
  }
  const mics = (view: HTMLElement): HTMLButtonElement[] => Array.from(view.querySelectorAll<HTMLButtonElement>('[data-testid="chat-quote-dictate"]'))
  const live = (view: HTMLElement): HTMLElement | null => view.querySelector('[data-testid="chat-dictation"]')
  const pair = (element: Element | null): Element | null => element?.closest('[data-testid="chat-quote-pair"]') ?? null
  const press = (element: HTMLElement): Promise<void> => act(async () => element.click())
  const mainMic = (view: HTMLElement): HTMLButtonElement => view.querySelector('button[aria-label="Dictate"]')!
  /** Two quotes in the box, the caret in the answer to the second. */
  const two = async (): Promise<HTMLElement> => {
    draft = async (req) => ({ text: req.action === 'load' ? '> The token is checked twice.\n\nIt is\n\n> Fix the login' : req.text ?? '', revision: 1, attachments: [] })
    const view = await render()
    await vi.waitFor(() => expect(notes(view)).toHaveLength(2))
    await vi.waitFor(() => expect(view.querySelector('[data-testid="chat-model-picker"]')?.textContent).toContain('Flint Free'))
    await act(async () => notes(view)[1]!.focus())
    return view
  }
  beforeEach(() => {
    vi.stubGlobal('api', { ...api, voice })
    // happy-dom has none: types the text at the caret of the field, as a browser does.
    Object.assign(document, { execCommand: (_command: string, _ui: boolean, text: string) => {
      const field = document.activeElement as HTMLTextAreaElement
      const at = field.selectionEnd
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, field.value.slice(0, at) + text + field.value.slice(at))
      field.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    } })
    vi.clearAllMocks()
    preferences.setState({ enabled: true })
  })
  afterEach(async () => {
    await act(async () => cancel())
    preferences.setState({ enabled: false })
    Reflect.deleteProperty(document, 'execCommand')
  })

  it('shows the words in the answer whose microphone was pressed, and leaves them there', async () => {
    const view = await two()
    await press(mics(view)[0]!)
    await vi.waitFor(() => expect(live(view)?.textContent).toBe(' checked in'))
    expect(pair(live(view))).toBe(pair(notes(view)[0]!))
    expect(pair(view.querySelector('[data-testid="voice-stop"]'))).toBe(pair(notes(view)[0]!))
    // One at a time.
    expect(mics(view).map((mic) => mic.disabled)).toEqual([true])
    expect(mainMic(view).disabled).toBe(true)
    await press(view.querySelector<HTMLElement>('[data-testid="voice-stop"]')!)
    await vi.waitFor(() => expect(notes(view).map((note) => note.value)).toEqual(['It is checked in two places ', '']))
    expect(live(view)).toBeNull()
    expect(messageInput(view).state.doc.toString()).toBe('')
  })

  it('goes where the caret is from the message box’s microphone too', async () => {
    const view = await two()
    await press(mainMic(view))
    await vi.waitFor(() => expect(pair(live(view))).toBe(pair(notes(view)[1]!)))
    await act(async () => cancel())
    await act(async () => messageInput(view).focus())
    await press(mainMic(view))
    await vi.waitFor(() => expect(live(view)).not.toBeNull())
    expect(pair(live(view))).toBeNull()
  })

  it('sends the message with the words in one press of Enter, or of the send button', async () => {
    const view = await two()
    for (const send of [() => keyIn(notes(view)[0]!, 'Enter'), () => press(view.querySelector<HTMLElement>('[data-testid="chat-send"]')!)]) {
      if (notes(view).length === 0) await quote(paragraph(view))
      await press(mics(view)[0]!)
      await vi.waitFor(() => expect(live(view)).not.toBeNull())
      api.chat.send.mockClear()
      await act(async () => { await send() })
      await vi.waitFor(() => expect(api.chat.send).toHaveBeenCalledTimes(1))
      expect((api.chat.send.mock.calls[0]![0] as { text: string }).text).toMatch(/^> The token is checked twice\.\n\n(It is )?checked in two places/)
      await vi.waitFor(() => expect(notes(view)).toHaveLength(0))
    }
  })

  it('keeps the card open while it is dictated into, wherever the caret goes', async () => {
    const view = await two()
    await press(mics(view)[0]!)
    await vi.waitFor(() => expect(live(view)).not.toBeNull())
    await act(async () => messageInput(view).focus())
    await press(view.querySelector<HTMLElement>('[data-testid="chat-quotes-fold"]')!)
    expect(notes(view)).toHaveLength(1)
    expect(live(view)).not.toBeNull()
    expect(voice.cancel).not.toHaveBeenCalled()
  })

  it('offers the way to a quote of a kept draft only when it is in the conversation', async () => {
    draft = async (req) => ({ text: req.action === 'load' ? '> The token is checked twice.\n\n> Said in a side chat.' : req.text ?? '', revision: 1, attachments: [] })
    const view = await render()
    await vi.waitFor(() => expect(notes(view)).toHaveLength(2))
    for (const note of notes(view)) await act(async () => note.focus())
    expect(notes(view).map((note) => pair(note)!.querySelector('[data-testid="chat-quote-reveal"]') !== null)).toEqual([true, false])
  })
})

describe('a quote that is Markdown', () => {
  const MARKDOWN = '**Summary:**\n\n- Ran `sleep 5`\n- See [the docs](https://example.com/a) and [this](javascript:alert(1))\n\n<img src="https://example.com/x.png" onerror="alert(1)">'
  const quoted = MARKDOWN.replace(/^/gm, '> ')
  const text = (root: Element): HTMLElement => root.querySelector('[data-testid="chat-quote-text"]')!
  const toggle = (root: Element): Promise<void> => act(async () => root.querySelector<HTMLElement>('[data-testid="chat-quote-toggle"]')!.click())

  it('shows its first words without the marks, and all of it as a reply once opened', async () => {
    page = { messages: [...conversation, { kind: 'user', id: 'msg_6', time: 6, text: `${quoted}\n\nDo it` }], older: null, running: false }
    const view = await render()
    const card = view.querySelector('[data-chat-message="msg_6"]')!
    expect(text(card).textContent).toMatch(/^Summary: Ran sleep 5 · See the docs and this/)
    expect(text(card).querySelector('strong')!.textContent).toBe('Summary:')
    expect(text(card).querySelector('code')!.textContent).toBe('sleep 5')
    expect(text(card).querySelector('a, img')).toBeNull()

    await toggle(card)
    expect(text(card).querySelectorAll('li')).toHaveLength(2)
    expect(text(card).textContent).not.toContain('**')
    // Links go through the check of a reply's; HTML and other schemes are never more than text.
    expect(Array.from(text(card).querySelectorAll('a'), (link) => link.getAttribute('href')).filter(Boolean)).toEqual(['https://example.com/a'])
    expect(text(card).querySelector('img')).toBeNull()
    // Found once by the search in the conversation, which looks through the message already.
    expect(text(card).querySelector('[data-chat-searchable]')).toBeNull()

    // A press on a link is not one on the card.
    await act(async () => text(card).querySelector<HTMLElement>('a[href^="https"]')!.click())
    expect(text(card).querySelector('li')).not.toBeNull()
    await act(async () => text(card).querySelector<HTMLElement>('strong')!.click())
    expect(text(card).querySelector('li')).toBeNull()
  })

  it('is the same card in the message box, and is sent as it was written', async () => {
    draft = async (req) => ({ text: req.action === 'load' ? `${quoted}\n\nDo it` : req.text ?? '', revision: 1, attachments: [] })
    const view = await render()
    await vi.waitFor(() => expect(cards(view)).toHaveLength(1))
    await vi.waitFor(() => expect(view.querySelector('[data-testid="chat-model-picker"]')?.textContent).toContain('Flint Free'))
    expect(cards(view)[0]).toMatch(/^Summary: Ran sleep 5/)
    await toggle(view.querySelector('[data-testid="chat-quotes"]')!)
    expect(view.querySelectorAll('[data-testid="chat-quotes"] li')).toHaveLength(2)
    await act(async () => view.querySelector<HTMLElement>('[data-testid="chat-send"]')!.click())
    await vi.waitFor(() => expect(api.chat.send).toHaveBeenCalled())
    expect((api.chat.send.mock.calls[0]![0] as { text: string }).text).toBe(`${quoted.replace(/^> $/gm, '>')}\n\nDo it`)
  })
})

describe('a sent message with answered quotes', () => {
  const sent: ChatMessage = { kind: 'user', id: 'msg_6', time: 6, text: '> The token is checked twice.\n\nWhy twice?\n\n> Fix the login\n\n---\n\nThanks' }

  it('shows each answer under its numbered quote, and the rest after a line', async () => {
    page = { messages: [...conversation, sent], older: null, running: false }
    const view = await render()
    const bubble = view.querySelector('[data-chat-message="msg_6"]')!
    const pairs = bubble.querySelectorAll('[data-testid="chat-sent-pair"]')
    expect(pairs).toHaveLength(2)
    expect(pairs[0]!.querySelector('[data-testid="chat-quote-number"]')!.textContent).toBe('1')
    expect(pairs[0]!.querySelector('[data-testid="chat-sent-note"]')!.textContent).toBe('Why twice?')
    expect(pairs[1]!.querySelector('[data-testid="chat-sent-note"]')).toBeNull()
    expect(bubble.querySelector('[data-testid="chat-sent-body"]')!.textContent).toBe('Thanks')
    expect(bubble.textContent).not.toContain('---')
  })

  it('offers no way to a quote that is not in the conversation', async () => {
    page = { messages: [...conversation, { ...sent, text: '> The token is checked twice.\n\nWhy?\n\n> Said in a side chat.\n\nDo that.' } as ChatMessage], older: null, running: false }
    const view = await render()
    const pairs = Array.from(view.querySelectorAll('[data-chat-message="msg_6"] [data-testid="chat-sent-pair"]'))
    await act(async () => { for (const pair of pairs) pair.dispatchEvent(new PointerEvent('pointerover', { bubbles: true })) })
    expect(pairs.map((pair) => pair.querySelector('[data-testid="chat-quote-reveal"]') !== null)).toEqual([true, false])
  })

  it('jumps to where a quote was taken from, before the message, and flashes it', async () => {
    const painted = stubHighlights()
    try {
      page = { messages: [...conversation, sent], older: null, running: false }
      const view = await render()
      const reveal = view.querySelector<HTMLElement>('[data-chat-message="msg_6"] [data-testid="chat-quote-reveal"]')!
      await act(async () => reveal.click())
      expect(painted.get('chat-quote-flash')).toEqual(['The token is checked twice.'])
    } finally {
      vi.unstubAllGlobals()
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
      vi.stubGlobal('api', api)
    }
  })
})
