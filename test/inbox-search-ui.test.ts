// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatSearchHit, ChatSearchRequest, ChatSearchResponse, InboxFolder, InboxThread } from '../src/shared/types'
import { searchTerms } from '../src/shared/text-search'
import { InboxPanel } from '../src/renderer/components/InboxPanel'
import { SEARCH_CONVERSATION_ROWS, SEARCH_TITLE_ROWS } from '../src/renderer/components/inbox/InboxSearchResults'
import { conversationMatches, findQuery, rowPassage, titleMatches } from '../src/renderer/lib/inbox-search'
import { useInboxChat } from '../src/renderer/store/inbox-chat'
import { useInboxDrafts } from '../src/renderer/store/inbox-drafts'
import { useInboxFind } from '../src/renderer/store/inbox-find'
import { useInboxView } from '../src/renderer/store/inbox-view'
import { useWorkspace } from '../src/renderer/store/workspace'
import { getTerminalSettings, saveTerminalSettings } from '../src/renderer/terminal/terminal-settings'
import { foundTitles, showInboxThreads } from './helpers/inbox-toolbar'

const thread = (id: string, title: string, overrides: Partial<InboxThread> = {}): InboxThread => ({
  id, title, directory: '/home/me/app', target: { kind: 'native' }, branch: null, status: 'idle', createdAt: 1,
  lastActivityAt: Date.now() - 3_600_000, readAt: Date.now(), archived: false, folderId: 'fld_app', ...overrides,
})
const folder: InboxFolder = { id: 'fld_app', name: 'app', directory: '/home/me/app', target: { kind: 'native' }, createdAt: 1, lastUsedAt: 1 }
const web: InboxFolder = { ...folder, id: 'fld_web', name: 'web', directory: '/home/me/web' }
const hit = (messageId: string, before: string, match: string, after: string, role: ChatSearchHit['role'] = 'assistant'): ChatSearchHit => ({ messageId, role, before, match, after })
const answer = (overrides: Partial<ChatSearchResponse> = {}): ChatSearchResponse => ({
  results: [], matched: 0, indexed: 3, total: 3, reading: false, unread: 0, leftOut: 0, ...overrides,
})

describe('titleMatches', () => {
  const ids = (threads: InboxThread[], query: string): string[] => titleMatches(threads, [folder, web], searchTerms(query)!).map((match) => match.thread.id)

  it('puts the best title first, then the newest, and other fields after every title', () => {
    const threads = [
      thread('ses_branch', 'Something else', { branch: 'fix/port', lastActivityAt: 90 }),
      thread('ses_inside', 'Report', { lastActivityAt: 80 }),
      thread('ses_old', 'A port', { lastActivityAt: 10 }),
      thread('ses_new', 'Port taken', { lastActivityAt: 20 }),
    ]
    expect(ids(threads, 'port')).toEqual(['ses_new', 'ses_old', 'ses_inside', 'ses_branch'])
  })

  it('takes letters only as they are typed, not spread over a title', () => {
    expect(ids([thread('ses_a', 'Speed up the panel')], 'spp')).toEqual([])
  })

  it('finds words over several fields and says which one the title lacks', () => {
    const threads = [
      thread('ses_a', 'Fix login', { folderId: 'fld_web', branch: 'main', model: { id: 'sonnet', providerId: 'anthropic' } }),
      thread('ses_named', 'Old name', { customTitle: 'Release plan' }),
    ]
    expect(titleMatches(threads, [folder, web], searchTerms('login web')!)).toEqual([{ thread: threads[0], hint: 'web' }])
    expect(titleMatches(threads, [folder, web], searchTerms('anthropic')!)[0]?.hint).toBe('anthropic/sonnet')
    expect(titleMatches(threads, [folder, web], searchTerms('release')!)[0]).toEqual({ thread: threads[1] })
    expect(titleMatches(threads, [folder, web], searchTerms('old name')!)[0]?.hint).toBe('Old name')
  })
})

describe('results in the conversations', () => {
  it('leaves out a thread that is no longer in the list', () => {
    const results = [{ threadId: 'ses_gone', hitCount: 1, hits: [hit('msg_1', '', 'a', '')] }, { threadId: 'ses_a', hitCount: 1, hits: [hit('msg_2', '', 'a', '')] }]
    expect(conversationMatches(answer({ results }), [thread('ses_a', 'A')]).map((match) => match.thread.id)).toEqual(['ses_a'])
    expect(conversationMatches(null, [])).toEqual([])
  })

  it('starts a row a few words before the match', () => {
    expect(rowPassage(hit('msg_1', 'short ', 'needle', ' here'))).toBe('short needle here')
    expect(rowPassage(hit('msg_1', '…a long way before it comes to the point of the ', 'needle', ' here'))).toBe('…comes to the point of the needle here')
  })

  it('looks in the thread for what was typed, or for the word it was found by', () => {
    expect(findQuery('  open  port ', hit('msg_1', '', 'Open port', ''))).toBe('open port')
    expect(findQuery('port open', hit('msg_1', '', 'open', ' the port'))).toBe('open')
  })
})

describe('the search of the thread list', () => {
  let root: Root
  let container: HTMLDivElement
  const search = vi.fn(async (_request: ChatSearchRequest): Promise<ChatSearchResponse> => answer())
  const q = (testId: string): HTMLElement | null => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
  const field = (): HTMLInputElement => q('inbox-search-field') as HTMLInputElement
  const active = (): string | undefined => document.querySelector('[role="option"][aria-selected="true"]')?.id
  const rows = (): string[] => Array.from(document.querySelectorAll('[role="option"]')).map((row) => row.id)
  const render = (): Promise<void> => act(async () => root.render(createElement('div', { 'data-testid': 'sidebar' }, createElement(InboxPanel))))
  const type = (value: string): Promise<void> => act(async () => {
    field().focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), value)
    field().dispatchEvent(new Event('input', { bubbles: true }))
  })
  const key = (name: string, init: KeyboardEventInit = {}): Promise<void> =>
    act(async () => void field().dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init })))
  const needle = (): ChatSearchResponse => answer({
    matched: 2,
    results: [
      { threadId: 'ses_a', hitCount: 5, hits: [hit('msg_2', 'The ', 'needle', ' is fixed.'), hit('msg_1', 'Find the ', 'needle', '', 'user')] },
      { threadId: 'ses_b', hitCount: 1, hits: [hit('msg_9', 'a ', 'needle', ' in b', 'user')] },
    ],
  })

  beforeEach(() => {
    localStorage.clear()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('api', {
      inbox: { changes: vi.fn(async () => null), setRead: vi.fn(async () => null), previews: vi.fn(async () => undefined) },
      chat: { search, drafts: vi.fn(async () => ({ drafts: [], threads: [] })) },
    })
    search.mockReset()
    search.mockImplementation(async ({ query }) => (query === 'needle' ? needle() : answer()))
    useInboxChat.setState({ folders: [folder, web], foldersLoaded: true })
    useInboxFind.setState({ request: null })
    useInboxDrafts.setState({ drafts: [], threadDrafts: [] })
    useInboxView.setState({ projectFilter: null, threadListHidden: false })
    useWorkspace.setState({
      platform: { platform: 'darwin', isWindows: false },
      inboxThreads: [
        thread('ses_a', 'Fix login'), thread('ses_b', 'Plan', { customTitle: 'Release plan' }), thread('ses_c', 'Needle work', { folderId: 'fld_web' }),
        thread('ses_parked', 'Needle in the park', { archived: true }),
        thread('ses_snoozed', 'Sleeping needle', { snoozedUntil: Date.now() + 3_600_000, lastActivityAt: 5 }),
      ],
      selectedInboxThreadId: null,
    })
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    saveTerminalSettings({ ...getTerminalSettings(), searchParkedThreads: false })
    vi.unstubAllGlobals()
  })

  it('has the conversations read as soon as the field is entered, and lists nothing yet', async () => {
    await render()
    expect(search).not.toHaveBeenCalled()
    await act(async () => field().focus())
    expect(search).toHaveBeenCalledWith({ query: '', includeParked: false })
    expect(q('inbox-search')).toBeNull()
  })

  it('lists the titles without waiting for the conversations, which come under them', async () => {
    let give: (value: ChatSearchResponse) => void = () => undefined
    search.mockImplementation(({ query }) => (query ? new Promise((resolve) => { give = resolve }) : Promise.resolve(answer())))
    await render()
    await type('needle')
    expect(foundTitles(container)).toEqual(['ses_c', 'ses_snoozed'])
    expect(q('inbox-search-conversations')).toBeNull()
    expect(q('inbox-search-empty')).toBeNull()
    await act(async () => give(needle()))
    expect(rows()).toEqual(['inbox-search-title-ses_c', 'inbox-search-title-ses_snoozed', 'inbox-search-text-ses_a', 'inbox-search-text-ses_b'])
    expect(q('inbox-search-text-ses_a')?.textContent).toBe('The needle is fixed.')
    expect(q('inbox-search-text-ses_b')?.textContent).toBe('You: a needle in b')
    expect(q('inbox-search-text-ses_a')?.querySelector('mark')?.textContent).toBe('needle')
    expect(q('inbox-search-count-ses_a')?.textContent).toBe('5')
    expect(q('inbox-search-count-ses_b')).toBeNull()
  })

  it('asks with every letter, at once', async () => {
    await render()
    for (const query of ['n', 'ne', 'nee']) await type(query)
    expect(search.mock.calls.map(([request]) => request.query)).toEqual(['', 'n', 'ne', 'nee'])
  })

  it('goes through both tiers with the arrow keys, around the ends, and tells the field which row it is', async () => {
    await render()
    await type('needle')
    expect(active()).toBe('inbox-search-title-ses_c')
    expect(field().getAttribute('aria-activedescendant')).toBe('inbox-search-title-ses_c')
    await key('ArrowUp')
    expect(active()).toBe('inbox-search-text-ses_b')
    await key('ArrowUp')
    expect(active()).toBe('inbox-search-text-ses_a')
    expect(field().getAttribute('aria-activedescendant')).toBe('inbox-search-text-ses_a')
    // Typing on starts at the top again.
    await type('needl')
    expect(active()).toBe('inbox-search-title-ses_c')
    await type('')
    expect(field().hasAttribute('aria-activedescendant')).toBe(false)
  })

  it('opens a conversation at the message that was found, and a title just as it is', async () => {
    await render()
    await type('needle')
    await key('Enter')
    expect(useWorkspace.getState().selectedInboxThreadId).toBe('ses_c')
    expect(useInboxFind.getState().request).toBeNull()
    await key('ArrowUp')
    await key('ArrowUp')
    await key('Enter')
    expect(useWorkspace.getState().selectedInboxThreadId).toBe('ses_a')
    expect(useInboxFind.getState().request).toEqual({ threadId: 'ses_a', query: 'needle', messageId: 'msg_2' })
    // The results stay, to go on to the next one.
    expect(field().value).toBe('needle')
    expect(rows()).toHaveLength(4)
    await act(async () => q('inbox-search-hit-ses_b')!.click())
    expect(useInboxFind.getState().request).toEqual({ threadId: 'ses_b', query: 'needle', messageId: 'msg_9' })
  })

  it('does not take Enter from someone composing a letter', async () => {
    await render()
    await type('needle')
    await key('Enter', { isComposing: true })
    expect(useWorkspace.getState().selectedInboxThreadId).toBeNull()
  })

  it('shows the passages of the highlighted result beside it, each a way into the thread', async () => {
    await render()
    await type('needle')
    // Found by its title only: what the thread is.
    expect(q('inbox-search-card')?.querySelector('[data-testid="inbox-thread-hover-workspace"]')).not.toBeNull()
    await key('ArrowUp')
    await key('ArrowUp')
    const passages = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="inbox-search-passage"]'))
    expect(passages.map((passage) => passage.textContent)).toEqual(['AgentThe needle is fixed.', 'YouFind the needle'])
    expect(q('inbox-search-card')?.textContent).toContain('3 more messages in this thread')
    await act(async () => passages[1]!.click())
    expect(useInboxFind.getState().request).toEqual({ threadId: 'ses_a', query: 'needle', messageId: 'msg_1' })
    expect(q('inbox-search-card')).toBeNull()
    await key('ArrowDown')
    expect(q('inbox-search-card')).not.toBeNull()
    await act(async () => field().blur())
    expect(q('inbox-search-card')).toBeNull()
  })

  it('leaves parked threads out of both tiers unless they are wanted', async () => {
    await render()
    await type('needle')
    expect(foundTitles(container)).not.toContain('ses_parked')
    await act(async () => saveTerminalSettings({ ...getTerminalSettings(), searchParkedThreads: true }))
    expect(foundTitles(container)).toContain('ses_parked')
    expect(search).toHaveBeenLastCalledWith({ query: 'needle', includeParked: true })
  })

  it('searches only what the list is narrowed to', async () => {
    useInboxView.setState({ projectFilter: 'fld_web' })
    await render()
    await type('needle')
    expect(foundTitles(container)).toEqual(['ses_c'])
    expect(search).toHaveBeenLastCalledWith({ query: 'needle', includeParked: false, only: ['ses_c'] })
    await act(async () => useInboxView.setState({ projectFilter: null }))
    await showInboxThreads(container, 'Parked')
    expect(foundTitles(container)).toEqual(['ses_parked'])
    expect(search).toHaveBeenLastCalledWith({ query: 'needle', includeParked: true, only: ['ses_parked'] })
  })

  it('says how far the reading is, and asks again until it is done', async () => {
    let round = 0
    search.mockImplementation(async ({ query }) => {
      if (!query) return answer()
      round += 1
      return round < 3 ? answer({ indexed: round, reading: true }) : needle()
    })
    await render()
    await type('zebra')
    expect(q('inbox-search-status')?.textContent).toBe('Reading conversations1 of 3')
    // Nothing is ruled out before everything is read.
    expect(q('inbox-search-empty')).toBeNull()
    await vi.waitFor(async () => {
      await act(async () => undefined)
      expect(q('inbox-search-conversations')).not.toBeNull()
    }, { timeout: 3_000 })
    expect(q('inbox-search-status')?.textContent).toContain('choose')
  })

  it('says when nothing was found, and what was not searched', async () => {
    search.mockImplementation(async ({ query }) => answer(query === 'zebra' ? {} : { unread: 1, leftOut: 7 }))
    await render()
    await type('zebra')
    expect(q('inbox-search-empty')?.textContent).toBe('Nothing for “zebra”No title and no message has it.')
    expect(q('inbox-search-status')).toBeNull()
    await type('zebras')
    expect(q('inbox-search-status')?.textContent).toBe('1 conversation could not be read · 7 older ones not searched')
  })

  it('keeps the titles when the conversations cannot be searched, and says so', async () => {
    search.mockImplementation(async () => { throw new Error('boom') })
    await render()
    await type('needle')
    expect(foundTitles(container)).toEqual(['ses_c', 'ses_snoozed'])
    expect(document.querySelector('[role="alert"]')).not.toBeNull()
  })

  it('draws only so many titles until more are asked for', async () => {
    useWorkspace.setState({ inboxThreads: Array.from({ length: SEARCH_TITLE_ROWS + 5 }, (_, index) => thread(`ses_${index}`, `Task ${index}`)) })
    await render()
    await type('task')
    expect(foundTitles(container)).toHaveLength(SEARCH_TITLE_ROWS)
    await act(async () => Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Show 5 more')!.click())
    expect(foundTitles(container)).toHaveLength(SEARCH_TITLE_ROWS + 5)
  })

  it('draws the conversations a screenful at a time, and as far as the keys go', async () => {
    const threads = Array.from({ length: 40 }, (_, index) => thread(`ses_${index}`, `Task ${index}`))
    useWorkspace.setState({ inboxThreads: threads })
    search.mockImplementation(async () => answer({ matched: 60, results: threads.map(({ id }) => ({ threadId: id, hitCount: 1, hits: [hit(`msg_${id}`, '', 'needle', '')] })) }))
    await render()
    await type('needle')
    expect(rows()).toHaveLength(SEARCH_CONVERSATION_ROWS)
    // Without a layout here, the end of the list is always near.
    await act(async () => void q('inbox-search-results')!.dispatchEvent(new Event('scroll')))
    expect(rows()).toHaveLength(2 * SEARCH_CONVERSATION_ROWS)
    await key('ArrowUp')
    expect(rows()).toHaveLength(40)
    expect(active()).toBe('inbox-search-text-ses_39')
    expect(q('inbox-search-conversations')?.textContent).toContain('In conversations60')
    expect(q('inbox-search-conversations')?.textContent).toContain('The best 40 are shown.')
  })

  it('selects several results with Ctrl-click, and another search lets them go', async () => {
    await render()
    await type('needle')
    await act(async () => void document.getElementById('inbox-search-title-ses_c')!.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true })))
    expect(document.querySelectorAll('[data-search-row].ring-accent')).toHaveLength(1)
    expect(useWorkspace.getState().selectedInboxThreadId).toBeNull()
    await type('needl')
    expect(document.querySelectorAll('.ring-accent')).toHaveLength(0)
  })

  it('is reached with Find from the list and with no thread open, and leaves an open thread its own', async () => {
    await render()
    const find = (from: Element): Promise<boolean> => act(async () => {
      const event = new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', metaKey: true, bubbles: true, cancelable: true })
      from.dispatchEvent(event)
      return event.defaultPrevented
    })
    expect(await find(document.body)).toBe(true)
    expect(document.activeElement).toBe(field())
    await act(async () => { field().blur(); useWorkspace.setState({ selectedInboxThreadId: 'ses_a' }) })
    expect(await find(document.body)).toBe(false)
    await act(async () => q('inbox-new-thread-button')!.focus())
    expect(await find(q('inbox-new-thread-button')!)).toBe(true)
    expect(document.activeElement).toBe(field())
  })
})
