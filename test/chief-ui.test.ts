// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChiefProposals } from '../src/renderer/components/inbox/ChiefProposals'
import { ChiefNotesDialog } from '../src/renderer/components/inbox/ChiefNotes'
import { InboxChiefRow } from '../src/renderer/components/inbox/InboxChief'
import { briefMe, useProposalEdits } from '../src/renderer/lib/chief'
import { threadActions } from '../src/renderer/lib/go-anywhere-actions'
import { TOAST_HOLD_MS } from '../src/renderer/components/ToastCard'
import { InboxNeedsYou } from '../src/renderer/components/inbox/InboxNeedsYou'
import { startsTurn, turnStats } from '../src/renderer/lib/chat'
import { parseMessage } from '../src/main/opencode/service/parse'
import { linkedThread } from '../src/renderer/lib/markdown-extensions'
import { countUnreadInboxThreads } from '../src/renderer/lib/inbox'
import { needsYou, needsYouCount, needsYouWords } from '../src/renderer/lib/needs-you'
import { useInboxChat } from '../src/renderer/store/inbox-chat'
import { useInboxChanges } from '../src/renderer/store/inbox-changes'
import { useInboxDialogs } from '../src/renderer/store/inbox-dialogs'
import { useWorkspace } from '../src/renderer/store/workspace'
import type { InboxThread } from '../src/shared/types'

const model = { id: 'model-1', providerId: 'provider-1' }
const thread = (id: string, extra: Partial<InboxThread> = {}): InboxThread => ({
  id, title: id, directory: '/home/me/app', target: { kind: 'native' }, branch: 'main', folderId: 'fld_app',
  createdAt: 1, lastActivityAt: 100, readAt: 100, archived: false, status: 'completed', ...extra,
})
const chief = thread('ses_chief', { chief: true, title: 'x', customTitle: 'Chief of staff', readAt: 1 })

describe('the chief of staff’s row', () => {
  let root: Root
  let container: HTMLElement
  const status = vi.fn(async () => ({ state: 'missing', file: '~/.config/opencode/opencode.json', parseError: null }))
  const install = vi.fn(async () => ({ state: 'installed', file: '~/.config/opencode/opencode.json', parseError: null }))
  const startChief = vi.fn(async () => chief)
  const send = vi.fn(async (_request: unknown) => null)
  const settle = () => act(async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve() })
  const find = (id: string) => document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)
  const click = async (id: string) => { await act(async () => find(id)!.click()); await settle() }
  const show = async (threads: InboxThread[]) => {
    useWorkspace.setState({ ready: true, inboxThreads: threads, selectedInboxThreadId: null, fileTreeCollapsed: false })
    await act(async () => root.render(createElement(InboxChiefRow, { threads, now: 200 })))
    await settle()
  }

  beforeEach(() => {
    for (const mock of [status, install, startChief, send]) mock.mockClear()
    useInboxDialogs.setState({ chief: false })
    useInboxChat.setState({
      folders: [{ id: 'fld_app', name: 'App', directory: '/home/me/app', target: { kind: 'native' }, createdAt: 1, lastUsedAt: 1 }],
      composer: { model }, threads: {},
      options: { 'folder:fld_app': { status: 'ready', value: { agents: [], models: [] } } } as never,
      loadOptions: async () => {},
    })
    vi.stubGlobal('api', {
      mdeMcp: { status, install },
      chat: { startChief, send, messages: vi.fn(async () => ({ messages: [], older: null, running: false })), subscribe: vi.fn(async () => {}), requests: vi.fn(async () => ({ permissions: [], forms: [] })) },
      inbox: { setRead: vi.fn(async () => chief) },
    })
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
  })

  it('is set up in a dialog that installs the MDE MCP before it can start', async () => {
    await show([thread('a')])
    expect(find('inbox-chief')!.textContent).toContain('Set up')
    await click('inbox-chief')
    expect(find('chief-dialog')!.textContent).toContain('its model’s provider gets what it reads')
    expect(find('chief-start')!.disabled).toBe(true)
    await click('chief-install')
    expect(install).toHaveBeenCalledWith({ kind: 'native' })
    expect(find('chief-start')!.disabled).toBe(false)
    await click('chief-start')
    expect(startChief).toHaveBeenCalledWith({ folderId: 'fld_app', model })
    expect(useWorkspace.getState().selectedInboxThreadId).toBe('ses_chief')
    expect(find('chief-dialog')).toBeNull()
  })

  it('tells why it could not start and stays open', async () => {
    status.mockResolvedValueOnce({ state: 'installed', file: 'f', parseError: null })
    startChief.mockRejectedValueOnce(new Error('OpenCode does not have the MDE MCP server yet.'))
    await show([])
    await click('inbox-chief')
    await click('chief-start')
    expect(find('chief-error')!.textContent).toContain('does not have the MDE MCP server yet')
    expect(find('chief-start')!.disabled).toBe(false)
  })

  it('opens the thread once there is one, and beside it what needs the person', async () => {
    await show([chief, thread('asks', { status: 'attention', attentionReason: 'question' })])
    expect(find('inbox-chief-needs')!.title).toBe('Needs you: 1 waiting')
    await click('inbox-chief-needs')
    expect(useInboxChanges.getState().tab).toBe('needs')
    await click('inbox-chief')
    expect(useWorkspace.getState().selectedInboxThreadId).toBe('ses_chief')
    expect(find('chief-dialog')).toBeNull()
  })

  it('asks for a briefing without touching an unsent message, and not while it works', async () => {
    await show([chief])
    await act(async () => briefMe())
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ threadId: 'ses_chief', keepDraft: true }))
    send.mockClear()
    await show([{ ...chief, status: 'working' }])
    await act(async () => briefMe())
    expect(send).not.toHaveBeenCalled()
  })

  it('counts nowhere as one of the threads, and offers nothing a project’s thread has', () => {
    expect(countUnreadInboxThreads([chief])).toBe(0)
    expect(needsYouCount(needsYou([chief]))).toBe(0)
    expect(threadActions(chief, () => {}).map((action) => action.id)).toEqual(['find', 'rename'])
  })
})

describe('the chief of staff’s proposals', () => {
  let root: Root
  let container: HTMLElement
  const decideChief = vi.fn(async (_request: unknown): Promise<InboxThread | null> => null)
  const wait = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  const all = <T extends HTMLElement = HTMLButtonElement>(id: string) => Array.from(container.querySelectorAll<T>(`[data-testid="${id}"]`))
  const start = { id: 'prp_1', kind: 'start' as const, folderId: 'fld_app', agent: 'build', model, text: 'Fix the tests', at: 1, base: 'main' }
  const message = { id: 'prp_2', kind: 'message' as const, threadId: 'busy', text: 'Go on', at: 2 }
  const show = async (extra: Partial<InboxThread>) => {
    const record = { ...chief, ...extra }
    useWorkspace.setState({ ready: true, inboxThreads: [record, thread('busy', { status: 'working' })], selectedInboxThreadId: null })
    // The thread and the sidebar's Needs you, side by side as in the window.
    await act(async () => root.render(createElement('div', null, createElement(ChiefProposals, { chief: record }), createElement(InboxNeedsYou))))
    await wait()
  }
  const type = async (field: HTMLTextAreaElement, value: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }

  beforeEach(() => {
    vi.useFakeTimers()
    decideChief.mockReset().mockResolvedValue(null)
    useProposalEdits.setState({}, true)
    useInboxChat.setState({
      folders: [{ id: 'fld_app', name: 'App', directory: '/home/me/app', target: { kind: 'native' }, createdAt: 1, lastUsedAt: 1 }], threads: {},
      options: { 'folder:fld_app': { status: 'ready', value: { agents: [], models: [] } } } as never, loadOptions: async () => {},
    })
    vi.stubGlobal('api', { chat: { decideChief } })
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

  it('show in the thread and in Needs you, and take no click right after they came', async () => {
    await show({ proposals: [start, message] })
    expect(needsYouWords(needsYou(useWorkspace.getState().inboxThreads))).toBe('2 proposed')
    expect(all('chief-proposal')).toHaveLength(4)
    expect(all('chief-proposal-worktree')[0]!.textContent).toContain('New worktree from main')
    expect(all('chief-proposal-busy')[0]!.textContent).toContain('when it is done')
    expect(all('chief-proposal-approve')[0]!.disabled).toBe(true)
    await wait(TOAST_HOLD_MS)
    expect(all('chief-proposal-approve')[0]!.disabled).toBe(false)
  })

  it('approve the text as changed on either card', async () => {
    await show({ proposals: [start] })
    await wait(TOAST_HOLD_MS)
    const fields = all<HTMLTextAreaElement>('chief-proposal-text')
    await type(fields[0]!, 'Fix one test')
    expect(fields[1]!.value).toBe('Fix one test')
    await act(async () => all('chief-proposal-approve')[1]!.click())
    expect(decideChief).toHaveBeenCalledWith({ proposalId: 'prp_1', approve: true, text: 'Fix one test' })
  })

  it('send no text along when nothing was changed or it is rejected, and say why one failed', async () => {
    decideChief.mockRejectedValueOnce(new Error('This project is no longer in the Inbox.'))
    await show({ proposals: [start] })
    await wait(TOAST_HOLD_MS)
    await act(async () => all('chief-proposal-approve')[0]!.click())
    expect(decideChief).toHaveBeenLastCalledWith({ proposalId: 'prp_1', approve: true })
    expect(all('chief-proposal-error')[0]!.textContent).toContain('no longer in the Inbox')
    await type(all<HTMLTextAreaElement>('chief-proposal-text')[0]!, 'Other')
    await act(async () => all('chief-proposal-reject')[0]!.click())
    expect(decideChief).toHaveBeenLastCalledWith({ proposalId: 'prp_1', approve: false })
  })

  it('start a review only with a model, and say when it is the thread’s own', async () => {
    const review = { id: 'prp_3', kind: 'review' as const, threadId: 'done', text: 'Look', at: 3 }
    const showReview = async (extra: object) => {
      const record = { ...chief, proposals: [{ ...review, ...extra }] }
      useWorkspace.setState({ ready: true, inboxThreads: [record, thread('done', { model })], selectedInboxThreadId: null })
      await act(async () => root.render(createElement(ChiefProposals, { chief: record })))
      await wait(TOAST_HOLD_MS)
    }
    await showReview({})
    expect(all('chief-proposal-approve')[0]!.disabled).toBe(true)
    await showReview({ model })
    expect(all('chief-proposal-same-model')).toHaveLength(1)
    await act(async () => { useProposalEdits.setState({ prp_3: { model: { id: 'model-2', providerId: 'provider-1' } } }) })
    expect(all('chief-proposal-same-model')).toHaveLength(0)
    await act(async () => all('chief-proposal-approve')[0]!.click())
    expect(decideChief).toHaveBeenCalledWith({ proposalId: 'prp_3', approve: true, model: { id: 'model-2', providerId: 'provider-1' } })
  })

  it('leave the notes to the person, who sees what the chief added meanwhile before replacing it', async () => {
    const saveChiefNotes = vi.fn(async () => null)
    vi.stubGlobal('api', { chat: { saveChiefNotes } })
    const onClose = vi.fn()
    const page = async (chiefNotes: string) => { await act(async () => root.render(createElement(ChiefNotesDialog, { chief: { ...chief, chiefNotes }, onClose }))) }
    const find = <T extends HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`)
    await page('- Teal')
    await page('- Teal\n- Orange')
    expect(find<HTMLTextAreaElement>('chief-notes-text')!.value).toBe('- Teal\n- Orange')
    expect(find<HTMLButtonElement>('chief-notes-save')!.disabled).toBe(true)
    await type(find<HTMLTextAreaElement>('chief-notes-text')!, '- Mine')
    expect(find('chief-notes-moved')).toBeNull()
    await page('- Red')
    expect(find<HTMLTextAreaElement>('chief-notes-text')!.value).toBe('- Mine')
    expect(find('chief-notes-moved')!.textContent).toContain('- Red')
    await act(async () => find<HTMLButtonElement>('chief-notes-save')!.click())
    expect(saveChiefNotes).toHaveBeenCalledWith({ notes: '- Mine', base: '- Red' })
    expect(onClose).toHaveBeenCalled()
  })

  it('leave a line behind, and cannot be approved for a thread that is gone', async () => {
    await show({ outcomes: [{ id: 'prp_0', kind: 'message', decision: 'approved', threadId: 'busy', at: 1 }], proposals: [{ ...message, threadId: 'gone' }] })
    await wait(TOAST_HOLD_MS)
    expect(all('chief-outcome')[0]!.textContent).toBe('Sent tobusy')
    expect(all('chief-proposal-approve')[0]!.disabled).toBe(true)
    expect(all('chief-proposal-reject')[0]!.disabled).toBe(false)
  })
})

describe('a link to a thread', () => {
  it('names a thread and nothing else', () => {
    expect(linkedThread('mde-thread:ses_abc')).toBe('ses_abc')
    for (const url of ['mde-thread:', 'mde-thread:https://example.com', 'mde-thread:ses_a/../b', 'https://example.com', 'javascript:alert(1)']) expect(linkedThread(url)).toBeNull()
  })
})

describe('what the chief of staff writes by itself', () => {
  it('is a turn of its own, so that the answer before it stays in sight', () => {
    const wake = parseMessage({ id: 'msg_1', type: 'synthetic', time: { created: 5000 }, text: '[MDE] news', description: 'A thread you sent off has news', metadata: { source: 'mde-chief' } })!
    expect(wake).toMatchObject({ kind: 'note', wake: true, text: 'A thread you sent off has news' })
    expect(startsTurn(wake)).toBe(true)
    const other = parseMessage({ id: 'msg_2', type: 'synthetic', time: { created: 5000 }, text: '[MDE] news', description: 'x' })!
    expect(startsTurn(other)).toBe(false)
    const reply = { kind: 'assistant' as const, id: 'msg_3', time: 6000, agent: 'build', model, completed: true, completedAt: 8000, parts: [] }
    expect(turnStats([{ kind: 'user', id: 'msg_0', time: 1000, text: 'Hi' }, { ...reply, id: 'msg_0a', completedAt: 2000 }, wake, reply] as never, false).finished.get('msg_3')?.ms).toBe(3000)
  })
})
