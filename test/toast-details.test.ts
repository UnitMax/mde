// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TOAST_HOLD_MS } from '../src/renderer/components/ToastCard'
import { Toaster } from '../src/renderer/components/Toaster'
import { getAlertSettings, resetAlertSettingsCache, saveAlertSettings } from '../src/renderer/lib/alert-settings'
import { startToasts } from '../src/renderer/lib/toast-controller'
import {
  TOAST_ANSWERED_MS, allowableFromToast, answerToast, failureDetails, permissionDetails, questionDetails, replyDetails, threadAskDetails,
} from '../src/renderer/lib/toast-details'
import { useInboxChat } from '../src/renderer/store/inbox-chat'
import { useToasts } from '../src/renderer/store/toasts'
import { useWorkspace } from '../src/renderer/store/workspace'
import type { ChatForm, ChatMessage, ChatPermission, ChatRequests, InboxThread } from '../src/shared/types'

function thread(overrides: Partial<InboxThread> = {}): InboxThread {
  return {
    id: 'ses_one', title: 'Fix login', directory: '/home/me/app', target: { kind: 'native' }, branch: 'main', folderId: 'fld_app',
    createdAt: Date.now(), lastActivityAt: Date.now(), readAt: Date.now(), archived: false, status: 'working',
    ...overrides,
  }
}
const permission = (overrides: Partial<ChatPermission> = {}): ChatPermission => ({ id: 'per_1', action: 'shell', resources: ['npm test'], revision: 'rev1', ...overrides })
const form = (overrides: Partial<ChatForm> = {}): ChatForm => ({
  id: 'frm_1', title: 'Database', unsupported: false,
  fields: [{ key: 'db', type: 'string', title: 'Database', description: 'Which database?', required: true, custom: true, options: [{ value: 'sqlite', label: 'SQLite (Recommended)' }, { value: 'pg', label: 'Postgres' }] }],
  ...overrides,
})
const user = (id: string, time: number): ChatMessage => ({ kind: 'user', id, time, text: 'Go' })
const reply = (id: string, time: number, overrides: Partial<Extract<ChatMessage, { kind: 'assistant' }>> = {}): ChatMessage => ({
  kind: 'assistant', id, time, agent: 'build', model: { providerID: 'p', id: 'm' }, parts: [], completed: true, completedAt: time, ...overrides,
} as ChatMessage)
const text = (value: string) => [{ kind: 'text', text: value }] as never

let requests: ChatRequests
let messages: ChatMessage[]
const replyPermission = vi.fn(async (_req: unknown) => {})
const replyForm = vi.fn(async (_req: unknown) => {})
const decideThreadAsk = vi.fn(async (_req: unknown) => {})
const only = () => useToasts.getState().toasts.filter((toast) => !toast.leaving)
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0) })
const change = async (overrides: Partial<InboxThread>) => {
  useWorkspace.setState({ inboxThreads: [thread(overrides)] })
  await settle()
}

let stop: () => void
beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  resetAlertSettingsCache()
  requests = { permissions: [], forms: [] }
  messages = []
  replyPermission.mockReset().mockResolvedValue(undefined)
  replyForm.mockReset().mockResolvedValue(undefined)
  useToasts.setState({ toasts: [] })
  useInboxChat.setState({ folders: [], threads: {} })
  vi.stubGlobal('api', { chat: { requests: vi.fn(async () => requests), messages: vi.fn(async () => ({ messages, older: null, running: false })), replyPermission, replyForm, decideThreadAsk } })
  useWorkspace.setState({ ready: true, inboxThreads: [thread()], selectedInboxThreadId: null })
  stop = startToasts()
})
afterEach(() => {
  stop()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('what a toast says of a turn', () => {
  it('takes the reply, its time and its changes from the last turn only', () => {
    const edit = { kind: 'tool', id: 'c1', name: 'write', status: 'completed', input: JSON.stringify({ filePath: '/home/me/app/a.ts', content: 'one\ntwo\n' }), existed: false }
    const details = replyDetails([user('u1', 1000), reply('a1', 2000, { parts: text('Old') }), user('u2', 10_000), reply('a2', 75_000, { parts: [edit, ...text('**All** done.')] as never })], '/home/me/app')
    expect(details).toMatchObject({ text: 'All done.', duration: '1m 5s', changes: { files: 1, additions: 2, deletions: 0 } })
    expect(replyDetails([user('u1', 1000), reply('a1', 2000, { parts: text('Old') }), user('u2', 3000), reply('a2', 4000)], '/')).toBeNull()
  })

  it('leaves the counts out when the start of the turn is not loaded', () => {
    expect(replyDetails([reply('a1', 2000, { parts: text('Done') })], '/')).toEqual({ text: 'Done' })
  })

  it('says why a turn failed', () => {
    expect(failureDetails([user('u1', 1), reply('a1', 2, { error: 'Rate limit' })])).toEqual({ text: 'Rate limit' })
    expect(failureDetails([reply('a0', 1, { error: 'Old' }), user('u1', 2)], 'Not sent')).toEqual({ text: 'Not sent' })
    expect(failureDetails([user('u1', 1)])).toBeNull()
  })
})

describe('what can be allowed from a toast', () => {
  it('is a request that is all in sight', () => {
    expect(permissionDetails(permission())).toEqual({ code: ['npm test'], actions: [{ id: 'once', label: 'Allow once', primary: true }, { id: 'reject', label: 'Reject' }] })
  })

  it.each([
    ['long', permission({ resources: ['x'.repeat(201)] })],
    ['of many lines', permission({ resources: ['a\nb\nc\nd\ne\nf'] })],
    ['of many parts', permission({ resources: ['a', 'b', 'c', 'd'] })],
    ['with nothing named', permission({ resources: [] })],
    ['with hidden characters', permission({ resources: ['npm test\u202e'] })],
    ['that cannot be read', permission({ incomplete: true })],
    ['the reviewer finds risky', permission({ review: { state: 'asked', risk: 'high', reason: 'Deletes files', by: 'rules' } as never })],
  ])('is not one %s, which can only be rejected or opened', (_name, request) => {
    expect(allowableFromToast(request)).toBe(false)
    const details = permissionDetails(request)
    expect(details.actions).toEqual([{ id: 'reject', label: 'Reject' }])
    expect(details.openThread).toBe(true)
  })

  it('names what is not a command, who asks and why', () => {
    expect(permissionDetails(permission({ action: 'edit', resources: ['src/a.ts'], message: 'To fix it.', subagent: { sessionId: 'ses_sub', title: 'Fixer' } })))
      .toMatchObject({ ask: 'Edit files', text: 'Subagent “Fixer” asks. To fix it.', code: ['src/a.ts'] })
  })

  it('shows a hidden character as its code', () => {
    expect(permissionDetails(permission({ resources: ['a\u202eb'] })).code).toEqual(['aU+202Eb'])
  })
})

describe('what question a toast can answer', () => {
  it('offers the options of a single question with a few short ones', () => {
    const { details, values } = questionDetails(form())
    expect(details).toEqual({ ask: 'Which database?', actions: [{ id: 'choice-0', label: 'SQLite' }, { id: 'choice-1', label: 'Postgres' }], openThread: true })
    expect(values).toEqual({ 'choice-0': 'sqlite', 'choice-1': 'pg' })
  })

  it('only opens the thread for anything more', () => {
    const field = form().fields[0]!
    for (const other of [
      form({ fields: [field, field] }),
      form({ unsupported: true }),
      form({ fields: [{ ...field, type: 'multiselect' }] }),
      form({ fields: [{ ...field, options: Array.from({ length: 4 }, (_, index) => ({ value: `${index}`, label: `${index}` })) }] }),
      form({ fields: [{ ...field, options: [{ value: 'a', label: 'a'.repeat(40) }] }] }),
    ]) {
      expect(questionDetails(other).details.actions).toBeUndefined()
      expect(questionDetails(other).details.openThread).toBe(true)
    }
  })
})

describe('the details of a thread\'s toast', () => {
  it('come onto the toast already shown', async () => {
    messages = [user('u1', 1000), reply('a1', 3000, { parts: text('All good.') })]
    await change({ status: 'completed' })
    expect(only()).toMatchObject([{ label: 'Done', details: { text: 'All good.', duration: '2s' } }])
  })

  it('are not read with the setting off, and go when it is turned off', async () => {
    messages = [user('u1', 1000), reply('a1', 3000, { parts: text('All good.') })]
    await change({ status: 'completed' })
    saveAlertSettings({ ...getAlertSettings(), toastDetails: false })
    expect(only()[0]!.details).toBeUndefined()
    vi.mocked(window.api.chat.messages).mockClear()
    await change({ status: 'working' })
    await change({ status: 'completed' })
    expect(window.api.chat.messages).not.toHaveBeenCalled()
    expect(only()).toHaveLength(1)
  })

  it('leave the toast as it is when they cannot be read', async () => {
    vi.mocked(window.api.chat.messages).mockRejectedValue(new Error('Gone'))
    await change({ status: 'error' })
    expect(only()).toMatchObject([{ label: 'Failed' }])
    expect(only()[0]!.details).toBeUndefined()
  })

  it('answer a permission with what was shown, say so, and go', async () => {
    requests.permissions = [permission({ subagent: { sessionId: 'ses_sub' } })]
    await change({ status: 'attention', attentionReason: 'permission' })
    await act(async () => { await answerToast(only()[0]!.id, 'once') })
    expect(replyPermission).toHaveBeenCalledWith({ threadId: 'ses_one', requestId: 'per_1', decision: 'once', revision: 'rev1', sessionId: 'ses_sub' })
    // The thread goes on at once; the toast still says what was answered.
    await change({ status: 'working' })
    expect(only()[0]!.details).toMatchObject({ state: 'answered', said: 'Allowed once' })
    await vi.advanceTimersByTimeAsync(TOAST_ANSWERED_MS)
    expect(only()).toEqual([])
  })

  it('go on to the next request when several wait', async () => {
    requests.permissions = [permission(), permission({ id: 'per_2', resources: ['npm run lint'], revision: 'rev2' })]
    await change({ status: 'attention', attentionReason: 'permission' })
    await act(async () => { await answerToast(only()[0]!.id, 'reject') })
    expect(replyPermission).toHaveBeenCalledWith({ threadId: 'ses_one', requestId: 'per_1', decision: 'reject' })
    await vi.advanceTimersByTimeAsync(TOAST_ANSWERED_MS)
    expect(only()).toMatchObject([{ label: 'Needs permission', details: { code: ['npm run lint'] } }])
    await act(async () => { await answerToast(only()[0]!.id, 'once') })
    expect(replyPermission).toHaveBeenLastCalledWith({ threadId: 'ses_one', requestId: 'per_2', decision: 'once', revision: 'rev2' })
  })

  it('go on when the one shown was answered in the conversation', async () => {
    const both = { permissions: [permission(), permission({ id: 'per_2', resources: ['npm run lint'], revision: 'rev2' })], forms: [] }
    requests = both
    await change({ status: 'attention', attentionReason: 'permission' })
    useInboxChat.setState({ threads: { ses_one: { requests: both } as never } })
    requests = { ...both, permissions: both.permissions.slice(1) }
    useInboxChat.setState({ threads: { ses_one: { requests } as never } })
    await settle()
    expect(only()).toMatchObject([{ requestId: 'per_2', details: { code: ['npm run lint'] } }])
  })

  it('answer a question with the option\'s value', async () => {
    requests.forms = [form()]
    await change({ status: 'attention', attentionReason: 'question' })
    await act(async () => { await answerToast(only()[0]!.id, 'choice-0') })
    expect(replyForm).toHaveBeenCalledWith({ threadId: 'ses_one', formId: 'frm_1', answer: { db: 'sqlite' } })
    expect(only()[0]!.details?.said).toBe('Answered “SQLite”')
  })

  it('say when an answer was refused, and offer the thread', async () => {
    replyPermission.mockRejectedValue(new Error('This permission request changed.'))
    requests.permissions = [permission()]
    await change({ status: 'attention', attentionReason: 'permission' })
    await act(async () => { await answerToast(only()[0]!.id, 'once') })
    expect(only()[0]!.details).toMatchObject({ problem: 'This permission request changed.', openThread: true, actions: [{ id: 'reject', label: 'Reject' }] })
    expect(only()[0]!.details?.state).toBeUndefined()
  })

  it('go when the request was answered elsewhere', async () => {
    requests.permissions = [permission()]
    await change({ status: 'attention', attentionReason: 'permission' })
    requests = { permissions: [], forms: [] }
    await change({ status: 'working' })
    expect(only()).toEqual([])
  })

  it('stay for what still waits when the first of several was answered elsewhere', async () => {
    requests.permissions = [permission(), permission({ id: 'per_2', resources: ['npm run lint'], revision: 'rev2' })]
    await change({ status: 'attention', attentionReason: 'permission' })
    requests = { permissions: requests.permissions.slice(1), forms: [] }
    // OpenCode says the agent works again after any answer.
    await change({ status: 'working' })
    expect(only()).toMatchObject([{ requestId: 'per_2', details: { code: ['npm run lint'] } }])
  })

  it('offer what an agent asks about another thread, also once its turn has ended', async () => {
    const links = { asks: [{ kind: 'read' as const, id: 'ask_1', at: 1, threadId: 'ses_other' }] }
    const other = thread({ id: 'ses_other', title: 'Shell sleep' })
    const show = async (overrides: Partial<InboxThread>) => {
      useWorkspace.setState({ inboxThreads: [thread(overrides), other] })
      await settle()
    }
    await show({})
    await show({ links })
    expect(only()).toMatchObject([{ label: 'Needs permission', details: { ask: 'Read “Shell sleep”?', actions: [{ id: 'allow' }, { id: 'deny' }] } }])
    await show({ status: 'completed', links })
    expect(only()).toMatchObject([{ label: 'Needs permission', requestId: 'ask_1' }])
    await act(async () => { await answerToast(only()[0]!.id, 'allow') })
    expect(decideThreadAsk).toHaveBeenCalledWith({ threadId: 'ses_one', askId: 'ask_1', decision: 'allow' })
    await vi.advanceTimersByTimeAsync(TOAST_ANSWERED_MS)
    expect(only()).toEqual([])
  })

  it('let a message to another thread be sent only when all of it is in sight', () => {
    const ask = { kind: 'message' as const, id: 'ask_1', at: 1, threadId: 'ses_other', text: 'Please rebase.' }
    expect(threadAskDetails(ask, 'Other').actions?.map((action) => action.id)).toEqual(['allow', 'deny'])
    for (const details of [threadAskDetails({ ...ask, text: 'x'.repeat(500) }, 'Other'), threadAskDetails(ask, null)]) {
      expect(details).toMatchObject({ actions: [{ id: 'deny' }], openThread: true })
    }
  })

  it('wait for the reviewer to be done with a request', async () => {
    requests.permissions = [permission({ review: { state: 'reviewing' } as never })]
    await change({ status: 'attention', attentionReason: 'permission' })
    expect(only()[0]!.details).toBeUndefined()
  })
})

describe('the buttons drawn', () => {
  let root: Root
  let container: HTMLDivElement
  const button = (testId: string): HTMLButtonElement => container.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)!

  beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    await act(async () => root.render(createElement(Toaster)))
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it('take clicks only themselves: the rest of the details lets them through to the card, which opens the thread', async () => {
    requests.permissions = [permission()]
    await change({ status: 'attention', attentionReason: 'permission' })
    // Everything from the text up to the card itself, or one of them swallows the click.
    const takesClicks = (element: Element): boolean => {
      for (let at: Element | null = element; at && at.getAttribute('data-testid') !== 'toast'; at = at.parentElement) {
        if (at.classList.contains('pointer-events-auto')) return true
        if (at.classList.contains('pointer-events-none')) return false
      }
      return true
    }
    const card = button('toast')
    const details = card.querySelector('.mde-toast-details')!
    expect([details, ...Array.from(details.querySelectorAll('*'))].filter((element) => takesClicks(element) && !element.matches('button, :has(> button)'))).toEqual([])
    expect(takesClicks(button('toast-action-once'))).toBe(true)
    await act(async () => { await vi.advanceTimersByTimeAsync(TOAST_HOLD_MS) })
    await act(async () => button('toast-open').click())
    expect(useWorkspace.getState().selectedInboxThreadId).toBe('ses_one')
  })

  it('hold off every answer after the card came or moved', async () => {
    requests.permissions = [permission()]
    await change({ status: 'attention', attentionReason: 'permission' })
    expect(button('toast-action-once').disabled).toBe(true)
    expect(button('toast-action-reject').disabled).toBe(true)
    await act(async () => { await vi.advanceTimersByTimeAsync(TOAST_HOLD_MS) })
    expect(button('toast-action-once').disabled).toBe(false)
    // Another toast comes in below and pushes it up.
    await act(async () => { useToasts.getState().show({ tone: 'ok', icon: 'done', label: 'Done', title: 'Other' }) })
    expect(button('toast-action-once').disabled).toBe(true)
    await act(async () => { await vi.advanceTimersByTimeAsync(TOAST_HOLD_MS) })
    await act(async () => button('toast-action-once').click())
    expect(replyPermission).toHaveBeenCalledTimes(1)
    expect(container.querySelector('[data-testid="toast-said"]')?.textContent).toBe('Allowed once')
  })

  it('do not open the thread when the answer is clicked twice, or a click lands on a card that just moved', async () => {
    requests.permissions = [permission()]
    await change({ status: 'attention', attentionReason: 'permission' })
    const other = vi.fn()
    await act(async () => { await vi.advanceTimersByTimeAsync(TOAST_HOLD_MS) })
    await act(async () => { useToasts.getState().show({ tone: 'ok', icon: 'done', label: 'Done', title: 'Other', onOpen: other }) })
    const cards = (): HTMLButtonElement[] => Array.from(container.querySelectorAll<HTMLButtonElement>('[data-testid="toast-open"]'))
    await act(async () => cards()[1]!.click())
    expect(other).not.toHaveBeenCalled()
    await act(async () => { await vi.advanceTimersByTimeAsync(TOAST_HOLD_MS) })
    await act(async () => button('toast-action-once').click())
    await act(async () => cards()[0]!.click())
    expect(useWorkspace.getState().selectedInboxThreadId).toBeNull()
  })
})
