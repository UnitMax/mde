// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AutomationSaveRequest, InboxAutomation } from '../src/shared/automations'
import type { ChatOptions, InboxThread } from '../src/shared/types'
import { InboxThreadView } from '../src/renderer/components/InboxThreadView'
import { InboxSidebarTools } from '../src/renderer/components/inbox/InboxSidebarTools'
import { automationScheduleInSentence, automationTimeLabel, automationTitle, formSchedule, scheduleForm } from '../src/renderer/lib/automations'
import { automationRunViews, runToLookAt } from '../src/renderer/lib/automation-runs'
import { automationThreadToast } from '../src/renderer/lib/toasts'
import { resetInboxAutomationsFollowing, useInboxAutomations } from '../src/renderer/store/inbox-automations'
import { useInboxChat } from '../src/renderer/store/inbox-chat'
import { useInboxDrafts } from '../src/renderer/store/inbox-drafts'
import { useWorkspace } from '../src/renderer/store/workspace'
import { messageInput, setMessageText } from './helpers/chat-input'

const model = { id: 'model-1', providerId: 'provider-1' }
const options: ChatOptions = { agents: [{ id: 'build', name: 'Build' }], models: [{ ...model, name: 'Test Model', providerName: 'Test' }], defaultModel: model, defaultAgent: 'build', skills: [] }
const folder = { id: 'fld_app', name: 'app', directory: '/home/me/app', target: { kind: 'native' as const }, createdAt: 1, lastUsedAt: 1 }
const thread = (patch: Partial<InboxThread> = {}): InboxThread => ({ id: 'ses_one', title: 'Check the build', directory: folder.directory, target: folder.target, branch: 'main', model, status: 'completed', createdAt: 1, lastActivityAt: 1, readAt: 1, archived: false, folderId: folder.id, ...patch })
const NOW = new Date(2026, 10, 16, 8, 0).getTime()
const automation = (patch: Partial<InboxAutomation> = {}): InboxAutomation => ({
  id: 'aut_one', folderId: folder.id, text: 'Check the build\nand say what broke', agent: 'build', model,
  schedule: { kind: 'daily', time: 540 }, enabled: true, createdAt: NOW, nextRunAt: new Date(2026, 10, 16, 9, 0).getTime(), runs: 0, ...patch,
})

let listeners: Array<(list: InboxAutomation[]) => void> = []
let attachments: Array<{ id: string; name: string; mime: string; size: number }> = []
const api = {
  inbox: { setRead: vi.fn(async () => null), setComposer: vi.fn(async (value) => value), gitInfo: vi.fn(async () => ({ repository: false, branch: null, branches: [] })), remove: vi.fn(async () => {}) },
  chat: {
    options: vi.fn(async () => options),
    draft: vi.fn(async (request) => ({ text: request.text ?? '', revision: 1, attachments })),
    drafts: vi.fn(async () => ({ drafts: [], threads: [] })),
    create: vi.fn(async () => thread()),
    messages: vi.fn(async () => ({ messages: [], older: null, running: false })),
    requests: vi.fn(async () => ({ permissions: [], forms: [] })),
    mcp: vi.fn(async () => ({ servers: [], supported: true })),
    subscribe: vi.fn(async () => {}), unsubscribe: vi.fn(async () => {}), send: vi.fn(async () => null),
  },
  automations: {
    list: vi.fn(async (): Promise<InboxAutomation[]> => []),
    save: vi.fn(async (request: AutomationSaveRequest): Promise<InboxAutomation> => automation({ ...request, id: request.id ?? 'aut_new', permissionMode: undefined }) as InboxAutomation),
    remove: vi.fn(async () => {}),
    setEnabled: vi.fn(async ({ id, enabled }: { id: string; enabled: boolean }) => automation({ id, enabled })),
    run: vi.fn(async ({ id }: { id: string }) => automation({ id, runs: 1, lastRunAt: NOW, lastThreadId: 'ses_one' })),
    onChanged: vi.fn((listener: (list: InboxAutomation[]) => void) => { listeners.push(listener); return () => {} }),
  },
}

let root: Root
let container: HTMLDivElement
const render = () => act(async () => root.render(createElement('div', null, createElement(InboxSidebarTools), createElement(InboxThreadView))))
/** Opens the automations from their button at the foot of the thread list, as a person does. */
const openAutomations = async (): Promise<void> => {
  await act(async () => document.body.querySelector<HTMLElement>('[data-testid="inbox-automations-button"]')!.click())
}
const q = <T extends HTMLElement = HTMLElement>(selector: string) => document.body.querySelector<T>(selector)
const all = (selector: string) => Array.from(document.body.querySelectorAll<HTMLElement>(selector))
const text = (selector: string) => q(selector)?.textContent?.replace(/\s+/g, ' ').trim()
const click = (selector: string) => act(async () => q(selector)!.click())
const picker = () => q('[data-testid="automation-picker"]')!
/** Radix opens its menus on a keyboard press in happy-dom. */
const choose = async (testId: string) => {
  await act(async () => { picker().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
  await click(`[data-testid="${testId}"]`)
}
const type = (selector: string, value: string) => act(async () => {
  const input = q<HTMLInputElement | HTMLTextAreaElement>(selector)!
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
})

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  localStorage.clear()
  listeners = []
  attachments = []
  resetInboxAutomationsFollowing()
  api.automations.list.mockResolvedValue([])
  api.automations.save.mockImplementation(async (request) => automation({ ...request, id: request.id ?? 'aut_new', permissionMode: undefined }))
  api.inbox.gitInfo.mockImplementation(async () => ({ repository: false, branch: null, branches: [] }))
  api.automations.run.mockImplementation(async ({ id }: { id: string }) => automation({ id, runs: 1, lastRunAt: NOW, lastThreadId: 'ses_one' }))
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe(): void {} disconnect(): void {} })
  vi.stubGlobal('api', api)
  useWorkspace.setState({ platform: { platform: 'darwin', isWindows: false }, inboxThreads: [], selectedInboxThreadId: null, statuses: {}, exits: {}, terminalDirectories: {} })
  useInboxChat.setState({ folders: [folder], composer: { folderId: folder.id }, foldersLoaded: true, threads: {}, options: {}, recent: [], titleRegenerations: {}, draftReloads: {} })
  useInboxDrafts.setState({ page: { id: 'drf_page', opened: false }, drafts: [], threadDrafts: [] })
  useInboxAutomations.setState({ automations: [], loaded: false, manager: { open: false } })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('automation words', () => {
  it('names an automation by the first line of its message', () => {
    expect(automationTitle('> quoted\n\n  Check the build  \nmore')).toBe('quoted')
    expect(automationTitle('\n\nCheck the build')).toBe('Check the build')
    expect(automationTitle('x'.repeat(200))).toHaveLength(80)
  })

  it('says a moment from now', () => {
    const at = (day: number, hour: number, minute = 0) => new Date(2026, 10, day, hour, minute).getTime()
    expect(automationTimeLabel(at(16, 8, 12), NOW)).toBe('in 12 minutes')
    expect(automationTimeLabel(at(16, 14), NOW)).toBe('today at 14:00')
    expect(automationTimeLabel(at(17, 9), NOW)).toBe('tomorrow at 9:00')
    expect(automationTimeLabel(at(23, 9, 5), NOW)).toBe('Mon 23 Nov at 9:05')
    expect(automationTimeLabel(at(16, 7, 55), NOW)).toBe('5 minutes ago')
    expect(automationTimeLabel(at(15, 9), NOW)).toBe('yesterday at 9:00')
    expect(automationTimeLabel(NOW, NOW)).toBe('in a moment')
  })

  it('puts a schedule into a sentence', () => {
    expect(automationScheduleInSentence({ kind: 'interval', minutes: 60 })).toBe('every hour')
    expect(automationScheduleInSentence({ kind: 'daily', time: 540, days: [1, 2, 3, 4, 5] })).toBe('weekdays at 9:00')
    expect(automationScheduleInSentence({ kind: 'daily', time: 540, days: [1, 3] })).toBe('on Mon and Wed at 9:00')
  })

  it('turns the form into a schedule and back, and says what is wrong with it', () => {
    expect(formSchedule(scheduleForm({ kind: 'interval', minutes: 90 }))).toEqual({ schedule: { kind: 'interval', minutes: 90 } })
    expect(scheduleForm({ kind: 'interval', minutes: 2880 })).toMatchObject({ kind: 'interval', amount: '2', unit: 'days' })
    expect(formSchedule(scheduleForm({ kind: 'daily', time: 545, days: [5, 1] }))).toEqual({ schedule: { kind: 'daily', time: 545, days: [1, 5] } })
    expect(formSchedule({ ...scheduleForm(null), kind: 'interval', amount: '2', unit: 'minutes' })).toEqual({ problem: 'The shortest is every 5 minutes.' })
    expect(formSchedule({ ...scheduleForm(null), kind: 'interval', amount: '', unit: 'hours' })).toEqual({ problem: 'Enter a whole number.' })
    expect(formSchedule({ ...scheduleForm(null), kind: 'interval', amount: '60', unit: 'days' })).toEqual({ problem: 'The longest is every 28 days.' })
    expect(formSchedule({ ...scheduleForm(null), time: '' })).toEqual({ problem: 'Enter a time of day.' })
    expect(formSchedule({ ...scheduleForm(null), days: [0, 1, 2, 3, 4, 5, 6] })).toEqual({ schedule: { kind: 'daily', time: 540 } })
  })

  it('has a toast for a thread an automation just started, and for no other', () => {
    expect(automationThreadToast(thread({ automationId: 'aut_one', createdAt: NOW }), NOW, { project: 'app' })).toMatchObject({ label: 'Automation started a thread', title: 'Check the build', detail: 'app' })
    expect(automationThreadToast(thread({ createdAt: NOW }), NOW)).toBeNull()
    expect(automationThreadToast(thread({ automationId: 'aut_one', createdAt: NOW - 60 * 60_000 }), NOW)).toBeNull()
  })
})

describe('making an automation on the New thread page', () => {
  it('starts a thread once unless a schedule is chosen', async () => {
    await render()
    expect(picker().textContent).toBe('')
    expect(picker().hasAttribute('data-scheduled')).toBe(false)
    expect(q('[data-testid="inbox-automation-hint"]')).toBeNull()
    await setMessageText(messageInput(container), 'Check the build')
    await click('[data-testid="chat-send"]')
    expect(api.chat.create).toHaveBeenCalledWith(expect.objectContaining({ text: 'Check the build' }))
    expect(api.automations.save).not.toHaveBeenCalled()
  })

  it('saves an automation instead of starting a thread, clears the page, and says when it first runs', async () => {
    await render()
    await choose('automation-preset-daily')
    expect(picker().textContent).toBe('Every day at 9:00')
    expect(picker().hasAttribute('data-scheduled')).toBe(true)
    expect(text('[data-testid="inbox-automation-hint"]')).toBe('Sending saves an automation: a new thread starts every day at 9:00, first today at 9:00.')
    expect(text('h1')).toContain('What should run in')
    const send = q('[data-testid="chat-send"]')!
    expect(send.getAttribute('aria-label')).toBe('Schedule')
    await setMessageText(messageInput(container), 'Check the build')
    await click('[data-testid="chat-send"]')
    expect(api.chat.create).not.toHaveBeenCalled()
    expect(api.automations.save).toHaveBeenCalledWith({ folderId: folder.id, text: 'Check the build', agent: 'build', model, schedule: { kind: 'daily', time: 540 } })
    expect(api.chat.draft).toHaveBeenCalledWith({ key: 'draft:drf_page', action: 'clear' })
    expect(text('[data-testid="inbox-automation-saved"]')).toBe('Automation saved. It first runs today at 9:00. Show it')
    // The next page starts a thread once again.
    expect(useInboxDrafts.getState().page.id).not.toBe('drf_page')
    expect(picker().textContent).toBe('')
    expect(useWorkspace.getState().selectedInboxThreadId).toBeNull()
    api.automations.list.mockResolvedValue([automation({ id: 'aut_new', text: 'Check the build' })])
    await click('[data-testid="inbox-automation-saved-open"]')
    expect(q('[data-testid="automation-editor"]')).not.toBeNull()
  })

  it('goes back to running once', async () => {
    await render()
    await choose('automation-preset-1h')
    expect(picker().textContent).toBe('Every hour')
    await choose('automation-once')
    expect(picker().textContent).toBe('')
    expect(text('h1')).toContain('What should we build in')
  })

  it('makes a schedule that is not a preset', async () => {
    await render()
    await choose('automation-custom')
    expect(q('[data-testid="automation-custom-dialog"]')).not.toBeNull()
    await click('[data-testid="automation-kind-interval"]')
    await type('[data-testid="automation-amount"]', '3')
    expect(text('[data-testid="automation-schedule-problem"]')).toBeUndefined()
    await click('[data-testid="automation-unit-minutes"]')
    expect(text('[data-testid="automation-schedule-problem"]')).toBe('The shortest is every 5 minutes.')
    expect(q<HTMLButtonElement>('[data-testid="automation-custom-apply"]')!.disabled).toBe(true)
    await click('[data-testid="automation-kind-daily"]')
    await click('[data-testid="automation-day-1"]')
    await click('[data-testid="automation-day-4"]')
    expect(text('[data-testid="automation-schedule-summary"]')).toBe('Mon and Thu at 9:00 · first run today at 9:00')
    await click('[data-testid="automation-custom-apply"]')
    expect(q('[data-testid="automation-custom-dialog"]')).toBeNull()
    expect(picker().textContent).toBe('Mon and Thu at 9:00')
    await setMessageText(messageInput(container), 'Plan the week')
    await click('[data-testid="chat-send"]')
    expect(api.automations.save).toHaveBeenCalledWith(expect.objectContaining({ schedule: { kind: 'daily', time: 540, days: [1, 4] } }))
  })

  it('refuses attached files, and keeps what was written', async () => {
    attachments = [{ id: 'att_1', name: 'shot.png', mime: 'image/png', size: 10 }]
    await render()
    await choose('automation-preset-1h')
    await setMessageText(messageInput(container), 'Look at this picture')
    await click('[data-testid="chat-send"]')
    expect(api.automations.save).not.toHaveBeenCalled()
    expect(container.textContent).toContain('An automation cannot carry attached files.')
    expect(useInboxDrafts.getState().page.id).toBe('drf_page')
  })
})

describe('the runs of an automation', () => {
  const views = (patch: Partial<InboxAutomation>, threads: InboxThread[] = []) => automationRunViews(automation(patch), threads)

  it('shows how the threads of its runs are now, newest first', () => {
    const runs = views({
      history: [
        { at: 60, skipped: 3 },
        { at: 50, threadId: 'ses_ask' },
        { at: 40, error: 'OpenCode is not running.' },
        { at: 30, threadId: 'ses_gone' },
        { at: 20, threadId: 'ses_done' },
      ],
    }, [
      thread({ id: 'ses_done', title: 'All green', lastActivityAt: 2 }),
      thread({ id: 'ses_ask', title: 'Which fix?', status: 'attention' }),
      // From before runs were remembered, and one that is not its own.
      thread({ id: 'ses_old', title: 'Older', automationId: 'aut_one', createdAt: 10 }),
      thread({ id: 'ses_other', automationId: 'aut_two', createdAt: 15 }),
    ])
    expect(runs.map((run) => [run.state, run.title, run.word, run.threadId])).toEqual([
      ['skipped', 'Skipped 3 times: the run before was still going', undefined, undefined],
      ['attention', 'Which fix?', 'Needs input', 'ses_ask'],
      ['failed', 'OpenCode is not running.', 'Failed', undefined],
      ['gone', 'Its thread is no longer in the Inbox', undefined, undefined],
      ['done', 'All green', undefined, 'ses_done'],
      ['done', 'Older', undefined, 'ses_old'],
    ])
    expect(runs[4]!.unread).toBe(true)
    // The run that was left out hides nothing: the one before it waits for an answer.
    expect(runToLookAt(runs)?.threadId).toBe('ses_ask')
  })

  it('wants a look at a failure until it was seen, or the thread went on', () => {
    expect(runToLookAt(views({ history: [{ at: 9, error: 'No.' }] }))?.title).toBe('No.')
    expect(runToLookAt(views({ lastRunAt: 9, lastError: 'Old.' }))?.title).toBe('Old.')
    const unsent = { history: [{ at: 9, threadId: 'ses_one', error: 'Not sent.' }] }
    expect(runToLookAt(views(unsent, [thread({ status: 'idle', lastActivityAt: 2 })]))?.threadId).toBe('ses_one')
    expect(runToLookAt(views(unsent, [thread({ status: 'idle' })]))).toBeUndefined()
    expect(views(unsent, [thread({ status: 'completed' })])[0]).toMatchObject({ state: 'done', title: 'Check the build' })
    expect(runToLookAt(views({}))).toBeUndefined()
  })
})

describe('the automations dialog', () => {
  /** Opens a menu of the sentence and picks something in it. */
  const pick = async (trigger: string, item: string) => {
    await act(async () => { q(`[data-testid="automation-editor"] [data-testid="${trigger}"]`)!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    await click(`[data-testid="${item}"]`)
  }
  const leaveField = (selector: string) => act(async () => {
    q(selector)!.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
  })
  const escape = () => act(async () => { (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
  const openPage = async (item: InboxAutomation) => {
    api.automations.list.mockResolvedValue([item])
    await render()
    await openAutomations()
    await click('[data-testid="automation-row"]')
  }
  const same = { id: 'aut_one', folderId: folder.id, text: 'Check the build\nand say what broke', agent: 'build', model, schedule: { kind: 'daily', time: 540 } }

  it('makes one, starting from an idea, when there is none yet', async () => {
    await render()
    await openAutomations()
    expect(q('[data-testid="inbox-automations-empty"]')).not.toBeNull()
    expect(q<HTMLButtonElement>('[data-testid="automation-create"]')!.disabled).toBe(true)
    await click('[data-testid="automation-idea"]')
    // The idea only fills in the form.
    expect(api.automations.save).not.toHaveBeenCalled()
    expect(text('[data-testid="automation-schedule"]')).toBe('Weekdays at 9:00')
    await type('[data-testid="automation-new-text"]', 'Read the new issues')
    // Closed and opened again, what was written is still there.
    await act(async () => useInboxAutomations.getState().closeManager())
    await openAutomations()
    expect(q<HTMLTextAreaElement>('[data-testid="automation-new-text"]')!.value).toBe('Read the new issues')
    await click('[data-testid="automation-create"]')
    expect(api.automations.save).toHaveBeenCalledWith({ name: 'Morning triage', folderId: folder.id, text: 'Read the new issues', agent: 'build', model, schedule: { kind: 'daily', time: 540, days: [1, 2, 3, 4, 5] } })
    expect(q('[data-testid="automation-editor"]')).not.toBeNull()
    expect(q<HTMLInputElement>('[data-testid="automation-name"]')!.value).toBe('Morning triage')
  })

  it('opens on what comes up and what wants a look, and follows what the main process says', async () => {
    api.automations.list.mockResolvedValue([
      automation({ name: 'Watch CI', history: [{ at: NOW - 60_000, threadId: 'ses_one' }] }),
      automation({ id: 'aut_two', text: 'Tidy the branches', enabled: false, schedule: { kind: 'interval', minutes: 240 } }),
    ])
    useWorkspace.setState({ inboxThreads: [thread({ status: 'attention', title: 'Which fix?' })] })
    await render()
    // The button says how many are on, with a dot.
    expect(q('[data-testid="inbox-automations-button"]')!.getAttribute('aria-label')).toBe('Automations (1 on)')
    await click('[data-testid="inbox-automations-button"]')
    expect(all('[data-testid="automation-row-name"]').map((row) => row.textContent)).toEqual(['Watch CI', 'Tidy the branches'])
    expect(all('[data-testid="inbox-automation-list"] [role="group"]').map((group) => group.getAttribute('aria-label'))).toEqual(['On', 'Paused'])
    expect(text('[data-testid="automation-overview-next"]')).toBe('Watch CI runs today at 9:00. Automations run while MDE is open.')
    expect(all('[data-testid="automation-lane"]').map((lane) => lane.getAttribute('aria-label'))).toEqual(['Watch CI, next run today at 9:00'])
    expect(text('[data-testid="automation-look"]')).toBe('Which fix?Watch CI · 1 minute agoNeeds input')
    expect(text('[data-testid="automation-axis"]')).toBe('Now12:0018:000:006:00')
    await click('[data-testid="automation-span-week"]')
    expect(text('[data-testid="automation-axis"]')).toBe('NowTueWedThuFriSatSun')
    // A run in the main process arrives as a new list.
    await act(async () => listeners[0]!([automation({ name: 'Watch CI', nextRunAt: new Date(2026, 10, 17, 9, 0).getTime() })]))
    expect(all('[data-testid="automation-row"]')).toHaveLength(1)
    expect(q('[data-testid="automation-look"]')).toBeNull()
    expect(text('[data-testid="automation-overview-next"]')).toContain('Watch CI runs tomorrow at 9:00.')
    await click('[data-testid="automation-lane"]')
    expect(q('[data-testid="automation-editor"]')).not.toBeNull()
  })

  it('goes from a run that wants a look to its thread', async () => {
    api.automations.list.mockResolvedValue([automation({ history: [{ at: NOW, threadId: 'ses_one' }] })])
    useWorkspace.setState({ inboxThreads: [thread({ status: 'attention' })] })
    await render()
    await openAutomations()
    await click('[data-testid="automation-look"]')
    expect(useWorkspace.getState().selectedInboxThreadId).toBe('ses_one')
    expect(q('[data-testid="inbox-automations"]')).toBeNull()
  })

  it('pauses, runs now and opens the thread a run started', async () => {
    useWorkspace.setState({ inboxThreads: [thread()] })
    await openPage(automation())
    await click('[data-testid="automation-enabled"]')
    expect(api.automations.setEnabled).toHaveBeenCalledWith({ id: 'aut_one', enabled: false })
    expect(text('[data-testid="automation-next"]')).toBe('Paused')
    api.automations.run.mockResolvedValueOnce(automation({ runs: 1, history: [{ at: NOW, threadId: 'ses_one' }] }))
    await click('[data-testid="automation-run"]')
    expect(api.automations.run).toHaveBeenCalledWith({ id: 'aut_one' })
    await click('[data-testid="automation-run-row"]')
    expect(useWorkspace.getState().selectedInboxThreadId).toBe('ses_one')
    expect(q('[data-testid="inbox-automations"]')).toBeNull()
  })

  it('shows why a run could not be started', async () => {
    api.automations.run.mockRejectedValueOnce(new Error('OpenCode is not running.'))
    await openPage(automation())
    await click('[data-testid="automation-run"]')
    expect(text('[data-testid="automation-error"]')).toContain('OpenCode is not running.')
  })

  it('lists the runs, the first eight at first', async () => {
    await openPage(automation({ runs: 12, history: Array.from({ length: 12 }, (_, index) => ({ at: NOW - index * 60_000, error: `Problem ${index}` })) }))
    expect(all('[data-testid="automation-run-row"]')).toHaveLength(8)
    await click('[data-testid="automation-runs-more"]')
    expect(all('[data-testid="automation-run-row"]')).toHaveLength(12)
    expect(q('[data-testid="automation-rhythm"]')!.getAttribute('aria-label')).toMatch(/^The last 10 runs: failed, .*Next today at 9:00\.$/)
  })

  it('saves the message when the field is left, before a run, and keeps how it runs', async () => {
    await openPage(automation({ permissionMode: 'read-only', worktree: { base: 'main' } }))
    await type('[data-testid="automation-text"]', 'Check the build and the tests')
    expect(api.automations.save).not.toHaveBeenCalled()
    await leaveField('[data-testid="automation-text"]')
    await click('[data-testid="automation-run"]')
    expect(api.automations.save).toHaveBeenCalledExactlyOnceWith({ ...same, text: 'Check the build and the tests', permissionMode: 'read-only', worktree: { base: 'main' } })
    expect(api.automations.save.mock.invocationCallOrder[0]!).toBeLessThan(api.automations.run.mock.invocationCallOrder[0]!)
  })

  it('does not run what could not be saved', async () => {
    api.automations.save.mockRejectedValueOnce(new Error('The disk is full.'))
    await openPage(automation())
    await act(async () => {
      const { change, run } = useInboxAutomations.getState()
      await Promise.allSettled([change('aut_one', { text: 'New' }), run('aut_one')])
    })
    expect(api.automations.run).not.toHaveBeenCalled()
    await click('[data-testid="automation-run"]')
    expect(api.automations.run).toHaveBeenCalledOnce()
  })

  it('saves what is still in the message when the dialog closes, but never an empty one', async () => {
    await openPage(automation())
    await type('[data-testid="automation-text"]', '   ')
    expect(q('[data-testid="automation-text-empty"]')).not.toBeNull()
    await leaveField('[data-testid="automation-text"]')
    expect(q<HTMLTextAreaElement>('[data-testid="automation-text"]')!.value).toBe('Check the build\nand say what broke')
    expect(api.automations.save).not.toHaveBeenCalled()
    await type('[data-testid="automation-text"]', 'Later')
    await act(async () => useInboxAutomations.getState().closeManager())
    expect(api.automations.save).toHaveBeenCalledExactlyOnceWith({ ...same, text: 'Later' })
  })

  it('gives it a name, and its message\'s first line again when that is cleared', async () => {
    await openPage(automation())
    const field = '[data-testid="automation-name"]'
    expect(q<HTMLInputElement>(field)!.value).toBe('Check the build')
    await type(field, ' Watch CI ')
    await leaveField(field)
    expect(api.automations.save).toHaveBeenLastCalledWith({ ...same, name: 'Watch CI' })
    expect(text('[data-testid="automation-row-name"]')).toBe('Watch CI')
    await type(field, '')
    await leaveField(field)
    expect(api.automations.save).toHaveBeenLastCalledWith(same)
    expect(q<HTMLInputElement>(field)!.value).toBe('Check the build')
  })

  it('changes the schedule in place, and saves it at the latest when the editor closes', async () => {
    await openPage(automation())
    expect(text('[data-testid="automation-schedule"]')).toBe('Every day at 9:00')
    await click('[data-testid="automation-schedule"]')
    expect(text('[data-testid="automation-schedule-summary"]')).toBe('Every day at 9:00 · next run today at 9:00')
    await click('[data-testid="automation-days-weekdays"]')
    await click('[data-testid="automation-schedule"]')
    expect(q('[data-testid="automation-schedule-editor"]')).toBeNull()
    expect(api.automations.save).toHaveBeenCalledExactlyOnceWith({ ...same, schedule: { kind: 'daily', time: 540, days: [1, 2, 3, 4, 5] } })
    expect(text('[data-testid="automation-schedule"]')).toBe('Weekdays at 9:00')
    // Half a schedule is not one.
    await click('[data-testid="automation-schedule"]')
    await click('[data-testid="automation-kind-interval"]')
    await type('[data-testid="automation-amount"]', '')
    await click('[data-testid="automation-schedule"]')
    expect(api.automations.save).toHaveBeenCalledOnce()
  })

  it('changes where and with what it runs, and takes the other project\'s branch with it', async () => {
    const other = { ...folder, id: 'fld_docs', name: 'docs', directory: '/home/me/docs' }
    useInboxChat.setState({ folders: [folder, other] })
    api.inbox.gitInfo.mockImplementation((async ({ folderId }: { folderId: string }) => ({ repository: true, branch: folderId === 'fld_docs' ? 'trunk' : 'main', branches: [{ name: folderId === 'fld_docs' ? 'trunk' : 'main', remote: false }] })) as never)
    api.automations.save.mockImplementation(async (request) => ({ ...automation(), worktree: undefined, ...request }) as InboxAutomation)
    await openPage(automation())
    await pick('automation-place', 'automation-place-worktree')
    expect(api.automations.save).toHaveBeenLastCalledWith({ ...same, worktree: { base: 'main' } })
    await pick('automation-project', 'automation-project-fld_docs')
    expect(api.automations.save).toHaveBeenLastCalledWith({ ...same, folderId: 'fld_docs', worktree: { base: 'trunk' } })
    await pick('permission-mode-picker', 'permission-mode-read-only')
    expect(api.automations.save).toHaveBeenLastCalledWith({ ...same, folderId: 'fld_docs', worktree: { base: 'trunk' }, permissionMode: 'read-only' })
    await pick('automation-place', 'automation-place-folder')
    expect(api.automations.save).toHaveBeenLastCalledWith({ ...same, folderId: 'fld_docs', permissionMode: 'read-only' })
    await pick('automation-thread', 'automation-thread-same')
    expect(api.automations.save).toHaveBeenLastCalledWith({ ...same, folderId: 'fld_docs', permissionMode: 'read-only', sameThread: true })
    await pick('automation-thread', 'automation-thread-new')
    expect(api.automations.save).toHaveBeenLastCalledWith({ ...same, folderId: 'fld_docs', permissionMode: 'read-only' })
  })

  it('says when the agent or the model is not there any more, or the project', async () => {
    await openPage(automation({ agent: 'gone', model: { id: 'old', providerId: 'provider-1' } }))
    expect(text('[data-testid="automation-missing"]')).toBe('The agent and the model are not offered in this project. Choose another.')
    await act(async () => useInboxChat.setState({ folders: [] }))
    expect(text('[data-testid="automation-project"]')).toBe('Removed project')
  })

  it('deletes after asking, and Escape takes one step back at a time', async () => {
    await openPage(automation())
    await click('[data-testid="automation-schedule"]')
    await click('[data-testid="automation-remove"]')
    expect(api.automations.remove).not.toHaveBeenCalled()
    await escape()
    expect(q('[data-testid="automation-remove-ask"]')).toBeNull()
    expect(q('[data-testid="automation-schedule-editor"]')).not.toBeNull()
    await escape()
    expect(q('[data-testid="automation-schedule-editor"]')).toBeNull()
    await escape()
    expect(q('[data-testid="inbox-automations"]')).toBeNull()
    await openAutomations()
    await click('[data-testid="automation-row"]')
    await click('[data-testid="automation-remove"]')
    await click('[data-testid="automation-remove-confirm"]')
    expect(api.automations.remove).toHaveBeenCalledWith({ id: 'aut_one' })
    expect(q('[data-testid="inbox-automations-empty"]')).not.toBeNull()
  })
})

describe('a thread an automation started', () => {
  it('says so in its header and leads to the automation while it exists', async () => {
    api.automations.list.mockResolvedValue([automation()])
    useWorkspace.setState({ inboxThreads: [thread({ automationId: 'aut_one' })], selectedInboxThreadId: 'ses_one' })
    await render()
    expect(q('[data-testid="inbox-thread-origin-badge"]')?.getAttribute('title')).toBe('Started by an automation')
    await act(async () => q<HTMLButtonElement>('[data-testid="inbox-thread-capsule"]')!.click())
    const mark = q('[data-testid="inbox-started-by-automation"] button')!
    expect(mark.textContent).toBe('Started by an automation')
    await act(async () => mark.click())
    expect(q('[data-testid="automation-editor"]')).not.toBeNull()
  })

  it('only says so once the automation is gone', async () => {
    useWorkspace.setState({ inboxThreads: [thread({ automationId: 'aut_gone' })], selectedInboxThreadId: 'ses_one' })
    await render()
    await act(async () => q<HTMLButtonElement>('[data-testid="inbox-thread-capsule"]')!.click())
    expect(q('[data-testid="inbox-started-by-automation"] button')).toBeNull()
    expect(q('[data-testid="inbox-started-by-automation"]')!.textContent).toBe('Started by an automation that was deleted')
  })
})
