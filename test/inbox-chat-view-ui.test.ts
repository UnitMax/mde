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
import { getInboxExpandFileChanges, getInboxGroupSteps, getInboxTurnChanges, INBOX_TURN_CHANGES_STORAGE_KEY } from '../src/renderer/lib/inbox-settings'
import { useInboxChat } from '../src/renderer/store/inbox-chat'
import { useInboxView } from '../src/renderer/store/inbox-view'
import { useWorkspace } from '../src/renderer/store/workspace'
import type { ChatMessage, ChatMessagesPage, ChatPart, ChatRequests, InboxThread } from '../src/shared/types'
import { parseMessage } from '../src/main/opencode/service/parse'

const MODEL = { id: 'free-1', providerId: 'opencode' }
const MENU = '[data-testid="chat-view-menu"]'

function thread(overrides: Partial<InboxThread> = {}): InboxThread {
  return {
    id: 'ses_one', title: 'Fix login', directory: '/home/me/app', target: { kind: 'native' }, branch: null, model: MODEL,
    status: 'completed', createdAt: 1, lastActivityAt: Date.now() - 60_000, readAt: Date.now(), archived: false, folderId: 'fld_app',
    ...overrides,
  }
}

let counter = 0
const tool = (name: string, input: unknown, extra: Record<string, unknown> = {}): ChatPart =>
  ({ kind: 'tool', id: `call_${++counter}`, name, status: 'completed', input: JSON.stringify(input), ...extra }) as ChatPart
const shell = (command: string, extra: Record<string, unknown> = {}): ChatPart => tool('shell', { command }, { exitCode: 0, output: 'ok', ...extra })
const read = (name: string): ChatPart => tool('read', { path: `/home/me/app/${name}` }, { output: '1: x' })
const edit = (): ChatPart =>
  tool('edit', { filePath: '/home/me/app/a.ts', oldString: 'a', newString: 'b' }, { patches: [{ path: '/home/me/app/a.ts', patch: '@@ -1,2 +1,2 @@\n keep\n-old\n+new\n' }] })
const step = (id: string, parts: ChatPart[], completed = true): ChatMessage =>
  ({ kind: 'assistant', id, time: 2, agent: 'build', model: MODEL, parts, completed }) as ChatMessage
const prompt: ChatMessage = { kind: 'user', id: 'u1', time: 1, text: 'Fix the login redirect' } as ChatMessage

/** A turn of the agent as OpenCode writes it: a new step for every round of tool calls. */
const turn = (): ChatMessage[] => [
  prompt,
  step('a1', [{ kind: 'text', text: 'I will check the failing test.' }, shell('npm test'), shell('git status')]),
  step('a2', [{ kind: 'reasoning', text: 'The redirect is wrong.' }, read('login.ts')]),
  step('a3', [shell('npm test -- login')]),
  step('a4', [{ kind: 'text', text: 'All fixed.' }]),
]

let page: ChatMessagesPage
let root: Root
let container: HTMLDivElement
const api = {
  paths: { revealInbox: vi.fn(async () => undefined), openInboxInVsCode: vi.fn(async () => undefined) },
  inbox: { setRead: vi.fn(async () => null), changes: vi.fn(async () => ({ available: false })), folders: vi.fn(async () => ({ folders: [], composer: {} })) },
  chat: {
    draft: vi.fn(async () => ({ text: '', revision: 0, attachments: [] })),
    subscribe: vi.fn(async () => undefined),
    unsubscribe: vi.fn(async () => undefined),
    messages: vi.fn(async () => page),
    requests: vi.fn(async (): Promise<ChatRequests> => ({ permissions: [], forms: [] })),
    options: vi.fn(() => new Promise(() => {})),
  },
}

const q = (selector: string): HTMLElement | null => container.querySelector<HTMLElement>(selector)
const all = (selector: string): HTMLElement[] => Array.from(container.querySelectorAll<HTMLElement>(selector))
const text = (element: Element | null | undefined): string => (element?.textContent ?? '').replace(/\s+/g, ' ').trim()
const click = (element: HTMLElement | null): Promise<void> => act(async () => element!.click())

async function render(): Promise<void> {
  await act(async () => root.render(createElement(InboxThreadView)))
  await vi.waitFor(() => expect(q('[data-testid="inbox-thread-view"]')).not.toBeNull())
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('api', api)
  try {
    for (const key of ['mde.inbox-group-steps', 'mde.inbox-expand-file-changes', 'mde.inbox-command-names', INBOX_TURN_CHANGES_STORAGE_KEY]) localStorage.removeItem(key)
  } catch { /* nothing saved */ }
  useInboxView.setState({ groupSteps: true, expandFileChanges: false, commandNames: true, turnChanges: true })
  page = { messages: turn(), older: null, running: false }
  useInboxChat.setState({ folders: [], composer: {}, foldersLoaded: true, options: {}, threads: {}, recent: [], titleRegenerations: {} })
  useWorkspace.setState({
    platform: { platform: 'darwin', isWindows: false },
    wslAvailable: false,
    inboxThreads: [thread()],
    selectedInboxThreadId: 'ses_one',
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

describe('the view options', () => {
  const openMenu = () => act(async () => { q(MENU)!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
  const options = (): string[] => Array.from(document.body.querySelectorAll('[role="menuitemcheckbox"]')).map((item) => item.getAttribute('data-testid')!.replace('inbox-setting-', ''))
  const entry = (id: string): HTMLElement => document.body.querySelector<HTMLElement>(`[data-testid="inbox-setting-${id}"]`)!

  it('has three switches, and under the one for grouping the one that goes with its state', async () => {
    await render()
    expect(q(`[data-testid="inbox-thread-view"] ${MENU}`)!.getAttribute('aria-label')).toBe('View options')
    await openMenu()
    expect(options()).toEqual(['group-steps', 'command-names', 'turn-changes'])
    expect(['group-steps', 'command-names', 'turn-changes'].map((id) => entry(id).getAttribute('aria-checked'))).toEqual(['true', 'true', 'true'])
    // The menu stays open, so the other switch comes in where the first one was.
    await click(entry('group-steps'))
    expect(options()).toEqual(['group-steps', 'expand-file-changes', 'turn-changes'])
    expect(entry('expand-file-changes').getAttribute('aria-checked')).toBe('false')
    expect(localStorage.getItem('mde.inbox-group-steps')).toBe('off')
  })

  it('keeps the choice of a switch while it is left out', async () => {
    await render()
    await openMenu()
    await click(entry('command-names'))
    expect(localStorage.getItem('mde.inbox-command-names')).toBe('off')
    await click(entry('group-steps'))
    await click(entry('expand-file-changes'))
    expect(localStorage.getItem('mde.inbox-expand-file-changes')).toBe('on')
    await click(entry('group-steps'))
    expect(entry('command-names').getAttribute('aria-checked')).toBe('false')
    await click(entry('group-steps'))
    expect(entry('expand-file-changes').getAttribute('aria-checked')).toBe('true')
    await click(entry('turn-changes'))
    expect(useInboxView.getState().turnChanges).toBe(false)
    expect(localStorage.getItem(INBOX_TURN_CHANGES_STORAGE_KEY)).toBe('off')
  })

  it('groups steps and leaves diffs shut when nothing was saved, and when storage cannot be read', () => {
    expect([getInboxGroupSteps(), getInboxExpandFileChanges()]).toEqual([true, false])
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked') } })
    expect([getInboxGroupSteps(), getInboxExpandFileChanges()]).toEqual([true, false])
  })
})

describe('a conversation with its steps grouped', () => {
  it('folds a command, its process notification and later thinking into one activity line', async () => {
    const notice = parseMessage({
      id: 'n_process', type: 'synthetic', description: 'python3 server.py',
      text: 'The background command received SIGTERM and exited cleanly.',
    })!
    page = {
      messages: [
        prompt,
        step('a_command', [shell('kill "$SERVER_PID"')]),
        notice,
        step('a_answer', [{ kind: 'reasoning', text: 'The server has stopped.' }, { kind: 'text', text: 'The server has been stopped. Port 8000 is now free.' }]),
      ], older: null, running: false,
    }
    await render()
    await vi.waitFor(() => expect(q('[data-testid="chat-message-a_answer"]')).not.toBeNull())
    expect(all('[data-testid="chat-activity"]')).toHaveLength(1)
    expect(text(q('[data-testid="chat-activity-summary"]'))).toBe('kill received 1 update')
    expect(q('[data-testid="chat-message-n_process"]')).toBeNull()
    expect(q('[data-testid="chat-reasoning"]')).toBeNull()
    expect(text(q('[data-testid="chat-message-a_answer"]'))).toContain('Port 8000 is now free.')
    await click(q('[data-testid="chat-activity"] button'))
    expect(all('[data-testid^="chat-tool-"]')).toHaveLength(1)
    expect(q('[data-testid="chat-reasoning"]')).not.toBeNull()
    const row = q('[data-testid="chat-note-n_process"]')!
    expect(text(row)).toContain('python3 server.py')
    await click(row.querySelector('button'))
    expect(text(row)).toContain('received SIGTERM and exited cleanly')
    await act(async () => useInboxView.getState().setGroupSteps(false))
    expect(all('[data-testid="chat-activity"]')).toHaveLength(0)
    expect(q('[data-testid="chat-message-n_process"]')).not.toBeNull()
    expect(q('[data-testid="chat-reasoning"]')).not.toBeNull()
  })

  it('can start an activity group with a notification before the next assistant step', async () => {
    page = {
      messages: [prompt, parseMessage({ id: 'n_context', type: 'system', text: 'Background job finished.', description: 'Job finished' })!, step('a_answer', [{ kind: 'text', text: 'Ready.' }])],
      older: null, running: false,
    }
    await render()
    // One step is drawn as its own row, rather than as a line that opens onto it.
    await vi.waitFor(() => expect(q('[data-testid="chat-note-n_context"]')).not.toBeNull())
    expect(q('[data-testid="chat-activity"]')).toBeNull()
    expect(text(q('[data-testid="chat-message-a_answer"]'))).toBe('Ready.')
    expect(text(q('[data-testid="chat-note-n_context"]'))).toBe('Job finished')
  })

  it('shows every step as a row of its own with grouping off', async () => {
    useInboxView.setState({ groupSteps: false })
    await render()
    await vi.waitFor(() => expect(q('[data-testid="chat-message-a4"]')).not.toBeNull())
    // Each step has its own message, and two commands are two rows, not a group.
    for (const id of ['a1', 'a2', 'a3', 'a4']) expect(q(`[data-testid="chat-message-${id}"]`)).not.toBeNull()
    expect(all('[data-testid="chat-activity"]')).toHaveLength(0)
  })

  it('folds the work between the words into lines, across the steps of the turn', async () => {
    await render()
    await vi.waitFor(() => expect(q('[data-testid="chat-message-a4"]')).not.toBeNull())
    const groups = all('[data-testid="chat-activity"]')
    expect(groups).toHaveLength(1)
    expect(text(q('[data-testid="chat-activity-summary"]'))).toBe('npm test ×2 git status read 1 file')
    expect(groups[0]!.querySelector('button')!.getAttribute('aria-expanded')).toBe('false')
    expect(text(q('[data-testid="chat-message-a1"]'))).toContain('I will check the failing test.')
    expect(all('[data-testid^="chat-tool-"]')).toHaveLength(0)
    expect(q('[data-testid="chat-reasoning"]')).toBeNull()
    // The steps that only did work have nothing left to draw.
    expect(q('[data-testid="chat-message-a2"]')).toBeNull()
    expect(q('[data-testid="chat-message-a3"]')).toBeNull()
    expect(text(q('[data-testid="chat-message-a4"]'))).toBe('All fixed.')

    // Opening the line shows every step, from all the messages that did them.
    await click(groups[0]!.querySelector('button'))
    expect(all('[data-testid^="chat-tool-"]')).toHaveLength(4)
    expect(q('[data-testid="chat-reasoning"]')).not.toBeNull()
  })

  it('draws the words being written as they are, while no more work has followed them', async () => {
    page = { messages: [prompt, step('a1', [shell('npm test'), { kind: 'text', text: 'The test fails because' }], false)], older: null, running: true }
    useWorkspace.setState({ inboxThreads: [thread({ status: 'working' })] })
    await render()
    await vi.waitFor(() => expect(q('[data-testid="chat-message-a1"]')).not.toBeNull())
    expect(text(q('[data-testid="chat-message-a1"]'))).toContain('The test fails because')
    // The command before the words is over: its line says how it ended, and nothing on it is under way.
    expect(q('[data-testid="chat-activity"]')!.hasAttribute('data-live')).toBe(false)
    expect(text(q('[data-testid="chat-activity-summary"]'))).toBe('npm test')
    expect(q('[data-testid="chat-activity-now"]')).toBeNull()
  })

  it('keeps the words the agent writes on its way between the work before and after them', async () => {
    const words = { kind: 'text', text: 'The test fails because the redirect is wrong.' } as const
    page = {
      messages: [prompt, step('a1', [shell('npm test'), words, shell('git diff', { status: 'running', exitCode: undefined, output: undefined })], false)],
      older: null,
      running: true,
    }
    useWorkspace.setState({ inboxThreads: [thread({ status: 'working' })] })
    await render()
    await vi.waitFor(() => expect(q('[data-testid="chat-message-a1"]')).not.toBeNull())
    // While it works the words stay where they were written, between the work before and after them (the
    // one that is over as its line, the one that runs as its row).
    const message = q('[data-testid="chat-message-a1"]')!
    expect(text(message)).toContain('The test fails')
    expect(all('[data-testid="chat-activity-summary"]').map((line) => text(line))).toEqual(['npm test'])
    const rows = all('[data-testid^="chat-tool-"][data-status]')
    expect(rows.map((row) => row.getAttribute('data-status'))).toEqual(['running'])
    expect(text(message).indexOf('npm test')).toBeLessThan(text(message).indexOf('The test fails'))
    expect(text(message).indexOf('The test fails')).toBeLessThan(text(message).indexOf('git diff'))
  })

  it('gives every step its row when grouping is turned off, and folds them again when it is turned on', async () => {
    await render()
    await vi.waitFor(() => expect(q('[data-testid="chat-message-a4"]')).not.toBeNull())
    expect(all('[data-testid="chat-activity"]')).toHaveLength(1)

    await act(async () => useInboxView.getState().setGroupSteps(false))
    expect(all('[data-testid="chat-activity"]')).toHaveLength(0)
    for (const id of ['a1', 'a2', 'a3']) expect(q(`[data-testid="chat-message-${id}"]`)).not.toBeNull()

    await act(async () => useInboxView.getState().setGroupSteps(true))
    expect(all('[data-testid="chat-activity"]')).toHaveLength(1)
    expect(q('[data-testid="chat-message-a2"]')).toBeNull()
  })

  it('starts a file change shut, as a line with its counts, and opens it when asked', async () => {
    page = { messages: [prompt, step('a1', [{ kind: 'text', text: 'Fixing it.' }, edit(), read('a.ts')]), step('a2', [{ kind: 'text', text: 'Done.' }])], older: null, running: false }
    await render()
    await vi.waitFor(() => expect(q('[data-testid="chat-activity"]')).not.toBeNull())
    expect(q('[data-testid="chat-diff"]')).toBeNull()
    expect(text(q('[data-testid="chat-activity-summary"]'))).toBe('Edited 1 file and read 1 file')
    await click(q('[data-testid="chat-activity"] button'))
    const row = q('[data-testid="chat-diff"]')!
    expect(row.querySelector('button')!.getAttribute('aria-expanded')).toBe('false')
    expect(text(q('[data-testid="chat-diff-stats"]'))).toBe('+1−1')
    expect(all('.file-diff-row')).toHaveLength(0)

    await click(row.querySelector('button'))
    expect(all('.file-diff-row')).toHaveLength(3)

    // Expanding them is for steps that are not grouped.
    await act(async () => useInboxView.getState().setExpandFileChanges(true))
    await click(q('[data-testid="chat-activity"] button'))
    await click(q('[data-testid="chat-activity"] button'))
    expect(all('.file-diff-row')).toHaveLength(0)
    await act(async () => useInboxView.getState().setGroupSteps(false))
    expect(all('.file-diff-row')).toHaveLength(3)
  })

  it('folds thinking, a file write, a patch, a notification and a test command into one line', async () => {
    const write = tool('write', { filePath: '/home/me/app/server.py', content: 'print("Hello World")' }, { existed: false })
    const patch = tool('patch', { patchText: '*** Begin Patch\n*** Add File: README.md\n+Run python3 server.py\n*** End Patch' })
    page = {
      messages: [
        prompt,
        step('a1', [{ kind: 'reasoning', text: 'I will create the server.' }, write]),
        step('a2', [patch]),
        parseMessage({ id: 'n_process', type: 'synthetic', description: 'python3 server.py', text: 'Process started.' })!,
        step('a3', [{ kind: 'reasoning', text: 'Now test it.' }, shell('curl http://localhost:8000')]),
        step('a4', [{ kind: 'text', text: 'Done! The server works.' }]),
      ], older: null, running: false,
    }
    await render()
    await vi.waitFor(() => expect(q('[data-testid="chat-message-a4"]')).not.toBeNull())
    expect(all('[data-testid="chat-activity"]')).toHaveLength(1)
    expect(text(q('[data-testid="chat-activity-summary"]')))
      .toBe('curl wrote 1 file, applied 1 patch and received 1 update')
    expect(q('[data-testid="chat-diff"]')).toBeNull()
    expect(q('[data-testid="chat-reasoning"]')).toBeNull()
    expect(text(q('[data-testid="chat-message-a4"]'))).toBe('Done! The server works.')
    await click(q('[data-testid="chat-activity"] button'))
    expect(all('[data-testid="chat-diff"]')).toHaveLength(2)
    expect(all('[data-testid="chat-reasoning"]')).toHaveLength(2)
    expect(q('[data-testid="chat-note-n_process"]')).not.toBeNull()
  })

  it('draws subagents as their cards between the lines, with their model', async () => {
    const subagent = (id: string) => tool('subagent', { agent: 'general', description: `Review ${id}`, prompt: 'Check the server.' }, {
      status: 'running', subagent: { sessionId: `ses_${id}`, model: { id: 'review-model', providerId: 'p', variant: 'high' } },
    })
    page = { messages: [prompt, step('a1', [read('server.py'), subagent('one'), subagent('two')]), step('a2', [shell('npm test'), { kind: 'text', text: 'All done.' }])], older: null, running: false }
    await render()
    await vi.waitFor(() => expect(q('[data-testid="chat-message-a2"]')).not.toBeNull())
    expect(all('[data-testid="chat-subagents"]')).toHaveLength(1)
    expect(all('[data-testid^="chat-subagent-"]')).toHaveLength(2)
    expect(all('[aria-label="Model: review-model · high"]')).toHaveLength(2)
    expect(q('[data-testid="chat-activity"] [data-testid="chat-subagents"]')).toBeNull()
    await act(async () => useInboxView.getState().setGroupSteps(false))
    expect(all('[data-testid="chat-subagents"]')).toHaveLength(1)
  })

  it('shows a question with the words that lead up to it, and starts a new line for the work after the answer', async () => {
    const question = tool('question', { questions: [{ question: 'Which port?' }] }, { answers: [['8000']] })
    page = {
      messages: [
        prompt,
        step('a1', [{ kind: 'text', text: 'I will check the config.' }, read('server.py'), { kind: 'text', text: 'The server can listen on 8000 or 9000.' }, question]),
        step('a2', [shell('python3 server.py'), shell('npm test')]),
        step('a3', [{ kind: 'text', text: 'Running on 8000.' }]),
      ],
      older: null,
      running: false,
    }
    await render()
    await vi.waitFor(() => expect(q('[data-testid="chat-message-a3"]')).not.toBeNull())
    const groups = all('[data-testid="chat-activity"]')
    // The read before the question is a row, as a step alone is.
    expect(groups.map((group) => text(group.querySelector('button')))).toEqual(['python3 npm test'])
    const message = q('[data-testid="chat-message-a1"]')!
    expect(text(message)).toContain('The server can listen on 8000 or 9000.')
    expect(text(message)).toContain('I will check the config.')
    const answered = q('[data-testid="chat-answered-question"]')!
    expect(text(answered)).toContain('Which port?')
    expect(text(answered)).toContain('8000')
    expect(groups.some((group) => group.contains(answered))).toBe(false)
  })

  it('leaves active permission and question requests outside the collapsed activity', async () => {
    const answer: ChatRequests = {
      permissions: [{ id: 'per_active', revision: 'rev-per_active', action: 'shell', resources: ['python3 server.py'] }],
      forms: [{ id: 'form_active', title: 'Which port?', unsupported: false, fields: [{ key: 'port', type: 'string', title: 'Port', required: true, options: [], custom: true }] }],
    }
    api.chat.requests.mockResolvedValueOnce(answer)
    page = { messages: [prompt, step('a1', [tool('write', { filePath: '/home/me/app/server.py' }, { status: 'running' }), tool('question', {}, { status: 'running' })], false)], older: null, running: true }
    useWorkspace.setState({ inboxThreads: [thread({ status: 'attention', attentionReason: 'question' })] })
    await render()
    await vi.waitFor(() => expect(q('[data-testid="chat-question-form_active"]')).not.toBeNull())
    // The write alone is its own row, and starts shut.
    const group = q('[data-testid="chat-message-a1"] [data-testid^="chat-tool-"]')!
    expect(group.querySelector('button')?.getAttribute('aria-expanded') ?? 'false').toBe('false')
    expect(q('[data-testid="chat-permission-per_active"]')).not.toBeNull()
    expect(group.contains(q('[data-testid="chat-permission-per_active"]'))).toBe(false)
    expect(group.contains(q('[data-testid="chat-question-form_active"]'))).toBe(false)
    expect(q('[data-testid="chat-permission-per_active"] button')?.hasAttribute('disabled')).toBe(false)
  })

  it.each(['write', 'edit'])('shows a failed %s alone as its own row, shut and marked failed', async (name) => {
    page = { messages: [prompt, step('a1', [tool(name, {}, { status: 'error', error: 'Operation failed.' })]), step('a2', [{ kind: 'text', text: 'It failed.' }])], older: null, running: false }
    await render()
    await vi.waitFor(() => expect(q('[data-testid="chat-message-a1"] [data-testid^="chat-tool-"]')).not.toBeNull())
    expect(q('[data-testid="chat-activity"]')).toBeNull()
    const row = q('[data-testid="chat-message-a1"] [data-testid^="chat-tool-"]')!
    expect(row.hasAttribute('data-failed')).toBe(true)
    expect(row.querySelector('button')?.getAttribute('aria-expanded') ?? 'false').toBe('false')
  })

  it('starts a file change shut with grouping off, and open when file changes are expanded', async () => {
    useInboxView.setState({ groupSteps: false })
    page = { messages: [prompt, step('a1', [edit()])], older: null, running: false }
    await render()
    await vi.waitFor(() => expect(q('[data-testid="chat-diff"]')).not.toBeNull())
    expect(q('[data-testid="chat-diff"] button')!.getAttribute('aria-expanded')).toBe('false')
    expect(all('.file-diff-row')).toHaveLength(0)
    await act(async () => root.unmount())
    root = createRoot(container)
    useInboxView.setState({ expandFileChanges: true })
    await render()
    await vi.waitFor(() => expect(q('[data-testid="chat-diff"]')).not.toBeNull())
    expect(q('[data-testid="chat-diff"] button')!.getAttribute('aria-expanded')).toBe('true')
    expect(all('.file-diff-row')).toHaveLength(3)
  })

  it('keeps the line working in the pause between two steps', async () => {
    page = { messages: [prompt, step('a1', [shell('npm test')]), step('a2', [shell('npm run build')])], older: null, running: true }
    useWorkspace.setState({ inboxThreads: [thread({ status: 'working' })] })
    await render()
    await vi.waitFor(() => expect(q('[data-testid="chat-activity"]')).not.toBeNull())
    expect(q('[data-testid="chat-activity"]')!.hasAttribute('data-live')).toBe(true)
    // What the commands came to, and under it that the model is thinking, as nothing runs between the steps.
    expect(text(q('[data-testid="chat-activity-summary"]'))).toBe('npm test npm run build')
    expect(all('[data-testid="chat-activity"] [data-testid="work-mark"]').map((mark) => mark.getAttribute('data-pattern'))).toEqual(['think'])
    expect(text(q('[data-testid="chat-activity-now"]'))).toBe('Thinking')
  })

  it('draws a single finished step as the spinning line while the agent works on', async () => {
    page = { messages: [prompt, step('a1', [shell('npm test')])], older: null, running: true }
    useWorkspace.setState({ inboxThreads: [thread({ status: 'working' })] })
    await render()
    await vi.waitFor(() => expect(q('[data-testid="chat-activity"]')).not.toBeNull())
    expect(q('[data-testid="chat-activity"]')!.hasAttribute('data-live')).toBe(true)
    expect(all('[data-testid^="chat-tool-"]')).toHaveLength(0)
  })

  it('shows the work in progress under the results so far, shut, not as the rows of each step', async () => {
    page = {
      messages: [prompt, step('a1', [shell('npm test')]), step('a2', [shell('npm run build', { status: 'running', exitCode: undefined, output: undefined })], false)],
      older: null,
      running: true,
    }
    useWorkspace.setState({ inboxThreads: [thread({ status: 'working' })] })
    await render()
    await vi.waitFor(() => expect(q('[data-testid="chat-activity"]')).not.toBeNull())
    const group = q('[data-testid="chat-activity"]')!
    expect(group.hasAttribute('data-live')).toBe(true)
    expect(text(q('[data-testid="chat-activity-summary"]'))).toBe('npm test')
    expect(text(q('[data-testid="chat-activity-now"]'))).toBe('Running npm run build')
    expect(group.querySelector('button')!.getAttribute('aria-expanded')).toBe('false')
    expect(all('[data-testid^="chat-tool-"]')).toHaveLength(0)
  })

  it('keeps a failure in sight on the shut line', async () => {
    page = { messages: [prompt, step('a1', [shell('npm test', { exitCode: 1 }), read('a.ts')]), step('a2', [{ kind: 'text', text: 'It failed.' }])], older: null, running: false }
    await render()
    await vi.waitFor(() => expect(q('[data-testid="chat-activity"]')).not.toBeNull())
    expect(text(q('[data-testid="chat-activity"] button'))).toBe('npm test exit 1 read 1 file')
  })

  it('still shows an error a step ended with, when that step has no activity of its own', async () => {
    page = { messages: [prompt, step('a1', [shell('npm test')]), { ...step('a2', [shell('npm run build')]), error: 'The provider closed the connection.' } as ChatMessage], older: null, running: false }
    await render()
    await vi.waitFor(() => expect(q('[data-testid="chat-message-a2"]')).not.toBeNull())
    expect(text(q('[data-testid="chat-error-a2-text"]'))).toBe('The provider closed the connection.')
    // A failure: red, announced, and marked as OpenCode's.
    expect(q('[data-testid="chat-error-a2"]')!.getAttribute('role')).toBe('alert')
    expect(text(q('[data-testid="chat-error-a2-source"]'))).toBe('OpenCode')
    expect(text(q('[data-testid="chat-activity-summary"]'))).toBe('npm test npm run build')
  })
})

describe('run failure messages', () => {
  it.each([true, false])('shows the boxed error once with grouping %s', async (groupSteps) => {
    const failure = parseMessage({ id: 'n1', type: 'idle', outcome: 'failed', error: { message: 'Rate limited' }, time: { created: 3 } })!
    page = {
      messages: [prompt, { ...step('a1', []), error: 'Rate limited' } as ChatMessage, failure],
      older: null, running: false,
    }
    useInboxView.setState({ groupSteps })
    await render()
    await vi.waitFor(() => expect(text(q('[data-testid="chat-error-a1-text"]'))).toBe('Rate limited'))
    expect(q('[data-testid="chat-message-n1"]')).toBeNull()
    expect(useInboxChat.getState().threads.ses_one?.messages).toContainEqual(failure)
  })

  it('retains a failure note until its matching assistant error has loaded', async () => {
    const failure = parseMessage({ id: 'n1', type: 'idle', outcome: 'failed', error: { message: 'Rate limited' }, time: { created: 3 } })!
    page = { messages: [failure], older: 'older-page', running: false }
    await render()
    await vi.waitFor(() => expect(text(q('[data-testid="chat-note-n1-text"]'))).toBe('Rate limited'))
    await act(async () => useInboxChat.setState((state) => ({ threads: {
      ...state.threads,
      ses_one: { ...state.threads.ses_one!, messages: [prompt, { ...step('a1', []), error: 'Rate limited' } as ChatMessage, failure], older: null },
    } })))
    await vi.waitFor(() => expect(text(q('[data-testid="chat-error-a1-text"]'))).toBe('Rate limited'))
    expect(q('[data-testid="chat-message-n1"]')).toBeNull()
  })
})

describe('notices at the end of a turn', () => {
  const providerFailure = (raw?: { name: string; message: string }) => {
    const message = raw ? 'Provider returned error' : 'API key expired.'
    const error = {
      type: 'provider.internal', message, status: 503,
      response: { body: JSON.stringify({ error: { message, ...(raw && { metadata: {
        provider_name: raw.name, raw: JSON.stringify({ error: { message: raw.message } }),
      } }) } }) },
    }
    return [
      parseMessage({ id: 'a1', type: 'assistant', model: { providerID: 'openrouter', id: 'nvidia/m' }, content: [], time: { created: 1, completed: 2 }, error })!,
      parseMessage({ id: 'n1', type: 'idle', outcome: 'failed', time: { created: 3 }, error })!,
    ]
  }

  it('says what the upstream provider said once, and opens onto what is known about it', async () => {
    page = { messages: [prompt, ...providerFailure({ name: 'Nvidia', message: 'Screening is unavailable' })], older: null, running: false }
    await render()
    await vi.waitFor(() => expect(text(q('[data-testid="chat-error-a1-text"]'))).toBe('Screening is unavailable'))
    expect(q('[data-testid="chat-message-n1"]')).toBeNull()
    expect(text(q('[data-testid="chat-error-a1-source"]'))).toMatch(/^Nvidia via openrouter$/i)
    const facts = () => q('[data-testid="chat-error-a1-facts"]')
    expect(facts()).toBeNull()
    await act(async () => q('[data-testid="chat-error-a1-text"]')!.click())
    expect(all('[data-testid="chat-error-a1-facts"] dt').map(text)).toEqual(['Provider', 'Upstream provider', 'Model', 'HTTP status', 'Error type', 'OpenCode message'])
    expect(text(facts())).toContain('nvidia/m')
    const chevron = q('[data-testid="chat-error-a1"] button[aria-expanded]')!
    expect(chevron.getAttribute('aria-expanded')).toBe('true')
    await act(async () => chevron.click())
    expect(facts()).toBeNull()
  })

  it('names no upstream provider that was not reported', async () => {
    page = { messages: [prompt, ...providerFailure()], older: null, running: false }
    await render()
    await vi.waitFor(() => expect(text(q('[data-testid="chat-error-a1-source"]'))).toMatch(/^openrouter$/i))
    await act(async () => q('[data-testid="chat-error-a1-text"]')!.click())
    expect(text(q('[data-testid="chat-error-a1-facts"]'))).not.toContain('Upstream')
  })

  it('shows a stop as two quiet lines, OpenCode’s and MDE’s, neither of them an alert', async () => {
    const stopped = parseMessage({ id: 'n1', type: 'idle', outcome: 'interrupted', time: { created: 3 } })!
    page = {
      messages: [prompt, { ...step('a1', []), error: 'Step interrupted', errorTone: 'quiet' } as ChatMessage, stopped],
      older: null, running: false,
    }
    await render()
    await vi.waitFor(() => expect(q('[data-testid="chat-note-n1"]')).not.toBeNull())
    expect(q('[data-testid="chat-error-a1"]')!.dataset.notice).toBe('quiet')
    expect(text(q('[data-testid="chat-error-a1-source"]'))).toBe('OpenCode')
    expect(q('[data-testid="chat-note-n1"]')!.dataset.notice).toBe('quiet')
    expect(text(q('[data-testid="chat-note-n1-text"]'))).toBe('Stopped')
    expect(text(q('[data-testid="chat-note-n1-source"]'))).toBe('MDE')
    expect(q('[role="alert"]')).toBeNull()
    // Both are rows of the flow, so their icons line up with each other and with the words.
    expect(q('[data-testid="chat-error-a1"]')!.parentElement!.hasAttribute('data-flow-row')).toBe(true)
    expect(q('[data-testid="chat-message-n1"]')!.hasAttribute('data-flow-row')).toBe(true)
  })

  it('shows a usage limit in amber, without an alert', async () => {
    const limited = parseMessage({ id: 'n1', type: 'idle', outcome: 'failed', error: { type: 'provider.free-limit', message: 'Free usage limit reached.' }, time: { created: 3 } })!
    page = { messages: [prompt, step('a1', []), limited], older: null, running: false }
    await render()
    await vi.waitFor(() => expect(q('[data-testid="chat-note-n1"]')).not.toBeNull())
    expect(q('[data-testid="chat-note-n1"]')!.dataset.notice).toBe('warn')
    expect(q('[role="alert"]')).toBeNull()
  })
})

describe('the changes after each turn', () => {
  const PANEL = '[data-testid="chat-turn-changes"]'
  const write = (name: string, content: string, existed = false): ChatPart =>
    tool('write', { filePath: `/home/me/app/${name}`, content }, { existed })
  const removal = (name: string): ChatPart => tool('patch', { patchText: `*** Begin Patch\n*** Delete File: ${name}\n*** End Patch` })
  const changedTurn = (): ChatMessage[] => [
    prompt,
    step('a1', [{ kind: 'text', text: 'Fixing it.' }, edit(), write('new.ts', 'one\ntwo\n')]),
    step('a2', [edit(), removal('old.ts')]),
    step('a3', [{ kind: 'text', text: 'Done.' }]),
  ]

  it('ends a turn with one shut line of how many files changed and the lines that came and went', async () => {
    page = { messages: changedTurn(), older: null, running: false }
    await render()
    await vi.waitFor(() => expect(q(PANEL)).not.toBeNull())
    // Under the turn's last message, after its answer.
    expect(q(`[data-testid="chat-message-a3"] + ${PANEL}`)).not.toBeNull()
    expect(text(q('[data-testid="chat-turn-changes-toggle"]'))).toBe('Changed a.ts, new.ts and 1 more+4−2')
    expect(q('[data-testid="chat-turn-changes-toggle"]')!.getAttribute('aria-expanded')).toBe('false')
    expect(q('[data-testid="chat-turn-change"]')).toBeNull()
  })

  it('lists each file once with what happened to it, and opens a file onto all its diffs', async () => {
    page = { messages: changedTurn(), older: null, running: false }
    await render()
    await vi.waitFor(() => expect(q(PANEL)).not.toBeNull())
    await click(q('[data-testid="chat-turn-changes-toggle"]'))
    const rows = all('[data-testid="chat-turn-change"]')
    expect(rows.map((row) => row.getAttribute('aria-label'))).toEqual(['Edited a.ts', 'Created new.ts', 'Deleted old.ts'])
    expect(all('.file-diff-row')).toHaveLength(0)
    // Open, the names are in the list, so the line only counts them.
    expect(text(q('[data-testid="chat-turn-changes-toggle"]'))).toBe('Changed 3 files+4−2')
    expect(rows.map((row) => text(row.querySelector('[data-testid="chat-turn-change-tag"]')))).toEqual(['', 'New', 'Deleted'])

    // The file edited twice shows both edits, one after the other.
    await click(rows[0]!.querySelector('button'))
    expect(text(rows[0]!.querySelector('[data-testid="chat-diff-stats"]'))).toBe('+2−2')
    expect(all('.file-diff-row')).toHaveLength(6)
    expect(all('.file-diff-gap')).toHaveLength(1)
  })

  it('names the file of a turn that changed only one, and opens straight onto its diff', async () => {
    page = { messages: [prompt, step('a1', [write('src/new.ts', 'one\ntwo\n'), { kind: 'text', text: 'Done.' }])], older: null, running: false }
    await render()
    await vi.waitFor(() => expect(q(PANEL)).not.toBeNull())
    const toggle = q('[data-testid="chat-turn-changes-toggle"]')!
    expect(text(toggle)).toBe('Created new.ts+2')
    expect(toggle.title).toBe('src/new.ts')
    expect(q('[data-testid="chat-turn-change-open"]')).toBeNull()
    await click(toggle)
    expect(all('.file-diff-row')).toHaveLength(2)
    expect(q('[data-testid="chat-turn-change"]')).toBeNull()
    expect(q('[data-testid="chat-turn-change-open"]')).not.toBeNull()
    await click(toggle)
    expect(all('.file-diff-row')).toHaveLength(0)
  })

  it('opens a file in the viewer from its row, beside the conversation with the middle button, but not a deleted one', async () => {
    const openFile = vi.fn()
    const original = useWorkspace.getState().openFile
    useWorkspace.setState({ openFile })
    try {
      page = { messages: changedTurn(), older: null, running: false }
      await render()
      await vi.waitFor(() => expect(q(PANEL)).not.toBeNull())
      await click(q('[data-testid="chat-turn-changes-toggle"]'))
      const buttons = all('[data-testid="chat-turn-change"]').map((row) => row.querySelector<HTMLElement>('[data-testid="chat-turn-change-open"]'))
      expect(buttons.map(Boolean)).toEqual([true, true, false])
      await click(buttons[1]!)
      expect(openFile).toHaveBeenLastCalledWith('ses_one', 'new.ts', undefined)
      await act(async () => { buttons[0]!.dispatchEvent(new MouseEvent('auxclick', { button: 1, bubbles: true })) })
      expect(openFile).toHaveBeenLastCalledWith('ses_one', 'a.ts', true)
      // The row itself stayed shut.
      expect(all('.file-diff-row')).toHaveLength(0)
    } finally {
      useWorkspace.setState({ openFile: original })
    }
  })

  it('leaves out turns that changed nothing and the turn still going', async () => {
    page = { messages: [...changedTurn(), { ...prompt, id: 'u2' } as ChatMessage, step('b1', [edit()], false)], older: null, running: true }
    await render()
    await vi.waitFor(() => expect(q(PANEL)).not.toBeNull())
    expect(all(PANEL)).toHaveLength(1)

    page = { messages: turn(), older: null, running: false }
    useInboxChat.setState({ threads: {} })
    await act(async () => root.unmount())
    root = createRoot(container)
    await render()
    await vi.waitFor(() => expect(q('[data-testid="chat-message-a4"]')).not.toBeNull())
    expect(q(PANEL)).toBeNull()
  })

  it('is there with grouping on or off, and goes when the setting is turned off', async () => {
    page = { messages: changedTurn(), older: null, running: false }
    await render()
    await vi.waitFor(() => expect(q('[data-testid="chat-message-a3"]')).not.toBeNull())
    expect(q(PANEL)).not.toBeNull()

    await act(async () => useInboxView.getState().setGroupSteps(false))
    expect(q(PANEL)).not.toBeNull()
    await act(async () => useInboxView.getState().setTurnChanges(false))
    expect(q(PANEL)).toBeNull()
    expect(localStorage.getItem(INBOX_TURN_CHANGES_STORAGE_KEY)).toBe('off')
    expect(getInboxTurnChanges()).toBe(false)
    localStorage.removeItem(INBOX_TURN_CHANGES_STORAGE_KEY)
    expect(getInboxTurnChanges()).toBe(true)
  })
})

describe('a finished turn', () => {
  const timed = (id: string, parts: ChatPart[], time: number, completedAt: number): ChatMessage =>
    ({ kind: 'assistant', id, time, agent: 'build', model: MODEL, parts, completed: true, completedAt }) as ChatMessage
  const finished = (): ChatMessage[] => [
    { kind: 'user', id: 'u1', time: 1_000, text: 'Fix the login redirect' } as ChatMessage,
    timed('a1', [{ kind: 'text', text: 'I will check the failing test.' }, shell('npm test'), shell('git status')], 1_010, 4_000),
    timed('a2', [{ kind: 'reasoning', text: 'The redirect is wrong.' }, read('login.ts')], 4_010, 9_000),
    timed('a3', [{ kind: 'text', text: 'All fixed.' }], 9_010, 11_000),
  ]

  const transcript = (): string => text(q('[data-testid="chat-transcript"]'))

  it('is shut under its line, which counts the tool calls, and opens onto what it drew while the agent worked', async () => {
    page = { messages: finished(), older: null, running: false }
    await render()
    await vi.waitFor(() => expect(q('[data-testid="chat-turn-toggle"]')).not.toBeNull())
    const toggle = q('[data-testid="chat-turn-toggle"]')!
    expect(text(toggle)).toBe('Worked for 10s·3 tool calls')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    // Shut: the answer alone, no line of work, no words written on the way.
    expect(transcript()).toContain('All fixed.')
    expect(transcript()).not.toContain('I will check the failing test.')
    expect(all('[data-testid="chat-activity"]')).toHaveLength(0)

    await click(toggle)
    expect(q('[data-testid="chat-turn-toggle"]')!.getAttribute('aria-expanded')).toBe('true')
    expect(transcript()).toContain('I will check the failing test.')
    expect(all('[data-testid="chat-activity-summary"]').map(text)).toEqual(['npm test git status read 1 file'])
    expect(all('[data-testid^="chat-tool-"]')).toHaveLength(0)
    expect(transcript()).toContain('All fixed.')
  })

  it('is shut with grouping off too, and opens onto a row for every step', async () => {
    page = { messages: finished(), older: null, running: false }
    useInboxView.setState({ groupSteps: false })
    await render()
    await vi.waitFor(() => expect(q('[data-testid="chat-turn-toggle"]')).not.toBeNull())
    expect(transcript()).not.toContain('I will check the failing test.')
    expect(all('[data-testid^="chat-tool-"]')).toHaveLength(0)
    await click(q('[data-testid="chat-turn-toggle"]'))
    expect(transcript()).toContain('I will check the failing test.')
    expect(all('[data-testid="chat-activity"]')).toHaveLength(0)
    expect(all('[data-testid^="chat-tool-"]')).toHaveLength(3)
    expect(q('[data-testid="chat-reasoning"]')).not.toBeNull()
  })

  it('hides its subagents with the rest, and has them as cards when opened', async () => {
    const subagent = tool('subagent', { agent: 'general', description: 'Review', prompt: 'Check.' }, { output: 'Fine.', subagent: { sessionId: 'ses_sub' } })
    const messages = finished()
    page = { messages: [messages[0]!, timed('a1', [subagent, shell('npm test')], 1_010, 4_000), messages[3]!], older: null, running: false }
    await render()
    await vi.waitFor(() => expect(q('[data-testid="chat-turn-toggle"]')).not.toBeNull())
    expect(q('[data-testid="chat-subagents"]')).toBeNull()
    await click(q('[data-testid="chat-turn-toggle"]'))
    expect(q('[data-testid="chat-subagents"]')).not.toBeNull()
  })

  it('keeps its last words when it was stopped before an answer', async () => {
    const stopped = parseMessage({ id: 'n1', type: 'idle', outcome: 'interrupted', time: { created: 9_500 } })!
    page = { messages: [...finished().slice(0, 3), stopped], older: null, running: false }
    await render()
    await vi.waitFor(() => expect(q('[data-testid="chat-turn-toggle"]')).not.toBeNull())
    expect(transcript()).toContain('I will check the failing test.')
    expect(all('[data-testid="chat-activity"]')).toHaveLength(0)
    expect(text(q('[data-testid="chat-note-n1-text"]'))).toBe('Stopped')
  })
})
