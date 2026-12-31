import { describe, expect, it, vi } from 'vitest'
import type { ChiefProposalInput } from '../src/main/inbox/chief-proposals'
import { InboxDraftStore } from '../src/main/inbox/drafts'
import { InboxChatService } from '../src/main/inbox/chat'
import { InboxRecorder } from '../src/main/inbox/recorder'
import { InboxStore, validateInboxThread } from '../src/main/inbox/store'
import { ago, askedText, ChiefTools, type ChiefToolsHost } from '../src/main/mcp/chief-tools'
import { CHIEF_BRIEF_PROMPT, CHIEF_LIST_TOOL, CHIEF_MESSAGE_TOOL, CHIEF_NOTE, CHIEF_NOTES_ENTRY, CHIEF_NOTES_LIMIT, CHIEF_NOTES_TOOL, CHIEF_PROPOSAL_LIMIT, CHIEF_PROPOSAL_TEXT_LIMIT, CHIEF_READ_TOOL, CHIEF_REVIEW_FOCUS, CHIEF_REVIEW_TOOL, CHIEF_ROLE_ENTRY, CHIEF_RULES, CHIEF_START_TOOL, chiefPermissionRules } from '../src/shared/chief'
import { changeChiefNotes, cleanChiefNotes } from '../src/main/inbox/chief-notes'
import { REVIEW_CHANGES_CHARS, reviewPrompt } from '../src/main/inbox/chief-review'
import { OpenCodeServiceError } from '../src/main/opencode/service/client'
import type { ThreadPermissionMode } from '../src/shared/permission-modes'
import { MDE_MCP_TOOLS, type MdeMcpRequest } from '../src/shared/mde-mcp'
import type { ServiceOperation, ServiceRequest } from '../src/main/opencode/service/client'
import type { ChatMessage, ChatRequests, InboxThread } from '../src/shared/types'
import { memoryDatabase } from './helpers/database'

const wsl = { kind: 'wsl' as const, distro: 'Ubuntu-24.04' }
const model = { id: 'model-1', providerId: 'provider-1' }
const NOW = 10_000_000

const thread = (id: string, extra: Partial<InboxThread> = {}): InboxThread => ({
  id, title: id, directory: '/home/me/app', target: wsl, branch: 'main', status: 'completed',
  createdAt: 1, lastActivityAt: NOW - 60_000, readAt: NOW, archived: false, folderId: 'fld_app', ...extra,
})
const chief = thread('ses_chief', { chief: true, status: 'working' })
const sandboxed = thread('ses_box', {
  title: 'Secret from inside', target: { kind: 'sandbox', sandbox: 'sbx0123456789ab' }, status: 'attention', attentionReason: 'question',
  sandbox: { stack: 'node', branch: 'mde/box', base: 'main' } as InboxThread['sandbox'],
})
const user = (id: string, text: string): ChatMessage => ({ kind: 'user', id, time: NOW - 120_000, text })
const agent = (id: string, text: string, extra: object = {}): ChatMessage =>
  ({ kind: 'assistant', id, time: NOW - 60_000, agent: 'build', model, parts: text ? [{ kind: 'text', text }] : [], completed: true, ...extra }) as ChatMessage

function setup(threads: InboxThread[], options: { calling?: boolean | Error; messages?: ChatMessage[]; requests?: ChatRequests } = {}) {
  const host = {
    threads: () => threads,
    folders: () => [{ id: 'fld_app', name: 'App', directory: '/home/me/app', target: wsl, createdAt: 1, lastUsedAt: 1 }],
    requests: vi.fn(async () => options.requests ?? { permissions: [], forms: [] }),
    messages: vi.fn(async () => ({ messages: options.messages ?? [], older: null, running: false })),
    isCalling: vi.fn(async () => {
      if (options.calling instanceof Error) throw options.calling
      return options.calling ?? true
    }),
    propose: vi.fn(async (input: ChiefProposalInput) => ({ id: 'prp_1', kind: 'message' as const, threadId: 'ses_a', text: input.text, at: NOW })),
    note: vi.fn((change: { add?: string; remove?: string }) => changeChiefNotes('- Teal', change)),
    now: () => NOW,
  } satisfies ChiefToolsHost
  const tools = new ChiefTools(host)
  const call = (tool: string, args: Record<string, unknown> = {}, extra: Partial<MdeMcpRequest> = {}) =>
    tools.handle({ version: 1, token: 't', target: wsl, cwd: '/', sessionId: 'ses_chief', tool, arguments: args, ...extra })
  return { host, call }
}
const dataOf = (response: Awaited<ReturnType<ChiefTools['handle']>>): any => (response.ok ? response.data : null)

describe('who the chief of staff’s tools answer', () => {
  it('answers only the recorded chief’s own session, in its own OpenCode', async () => {
    const { host, call } = setup([chief, thread('ses_other')])
    for (const extra of [{ sessionId: 'ses_other' }, { sessionId: 'ses_unknown' }, { sessionId: undefined }, { target: { kind: 'wsl' as const, distro: 'Debian' } }]) {
      await expect(call(CHIEF_LIST_TOOL, {}, extra)).rejects.toThrow('Only MDE’s chief of staff')
    }
    expect(host.isCalling).not.toHaveBeenCalled()
    await expect(setup([thread('ses_chief')]).call(CHIEF_LIST_TOOL)).rejects.toThrow('Only MDE’s chief of staff')
  })

  it('refuses a call OpenCode does not show the chief making, or cannot be asked about', async () => {
    for (const calling of [false, new Error('unreachable')]) {
      const { host, call } = setup([chief, thread('ses_other')], { calling })
      await expect(call(CHIEF_READ_TOOL, { thread: 'ses_other' })).rejects.toThrow('could not confirm')
      expect(host.isCalling).toHaveBeenCalledWith('ses_chief', CHIEF_READ_TOOL)
      expect(host.messages).not.toHaveBeenCalled()
    }
  })
})

describe('the chief of staff’s list', () => {
  it('puts what needs the person first, with what is asked, and leaves out itself and parked threads', async () => {
    const { call } = setup([
      thread('ses_seen'),
      thread('ses_working', { status: 'working', workingSince: NOW - 5 * 60_000 }),
      thread('ses_done', { readAt: 1 }),
      thread('ses_failed', { status: 'error', readAt: 1 }),
      thread('ses_parked', { archived: true }),
      thread('ses_asks', { status: 'attention', attentionReason: 'permission' }),
      chief,
    ], { requests: { permissions: [{ id: 'per_1', action: 'shell', resources: ['npm test'], revision: 'r' }], forms: [] } })
    const { threads, rules } = dataOf(await call(CHIEF_LIST_TOOL))
    expect(threads.map((item: { id: string }) => item.id)).toEqual(['ses_asks', 'ses_failed', 'ses_done', 'ses_working', 'ses_seen'])
    expect(threads[0]).toMatchObject({ project: 'App', state: 'waits for a permission', asks: ['Permission for shell: npm test'] })
    expect(threads[3]).toMatchObject({ state: 'working', started: '5 min ago' })
    expect(rules).toBe(CHIEF_RULES)
    expect(threads[0].link).toBe('[ses_asks](mde-thread:ses_asks)')
  })

  it('says how many threads a limit left out, and refuses a wrong one', async () => {
    const { call } = setup([chief, thread('ses_a'), thread('ses_b')])
    expect(dataOf(await call(CHIEF_LIST_TOOL, { limit: 1 }))).toMatchObject({ threads: [{}], notShown: 1 })
    await expect(call(CHIEF_LIST_TOOL, { limit: 0 })).rejects.toThrow('whole number')
    await expect(call(CHIEF_LIST_TOOL, { all: true })).rejects.toThrow('Unknown argument')
  })

  it('tells only the state of a sandbox thread: no title, question or conversation', async () => {
    const { host, call } = setup([chief, sandboxed])
    const response = await call(CHIEF_LIST_TOOL)
    expect(dataOf(response).threads[0]).toMatchObject({ title: 'Sandbox thread on mde/box', state: 'waits for an answer', readable: false })
    expect(JSON.stringify(response)).not.toContain('Secret')
    expect(host.requests).not.toHaveBeenCalled()
    await expect(call(CHIEF_READ_TOOL, { thread: 'ses_box' })).rejects.toThrow('stays in the sandbox')
    expect(host.messages).not.toHaveBeenCalled()
  })
})

describe('the chief of staff reading a thread', () => {
  it('gives the last messages that say something, without tool rounds', async () => {
    const { call } = setup([chief, thread('ses_a')], { messages: [
      user('u1', 'Old'), agent('a1', 'Older answer'), user('u2', 'Fix it'), agent('a2', ''), agent('a3', 'Fixed.'), agent('a4', '', { error: 'Rate limited' }),
    ] })
    const { messages } = dataOf(await call(CHIEF_READ_TOOL, { thread: 'ses_a', messages: 3 }))
    expect(messages).toEqual([
      { from: 'user', at: '2 min ago', text: 'Fix it' },
      { from: 'agent', at: '1 min ago', text: 'Fixed.' },
      { from: 'agent', at: '1 min ago', error: 'Rate limited' },
    ])
  })

  it('says why a run ended when only its end tells, and once when the reply tells it too', async () => {
    const ended = (extra: object): ChatMessage => ({ kind: 'note', id: 'n', time: NOW - 60_000, tone: 'error', text: '', ...extra }) as ChatMessage
    const read = async (...messages: ChatMessage[]): Promise<unknown> =>
      dataOf(await setup([chief, thread('ses_a')], { messages: [user('u1', 'Do it'), ...messages] }).call(CHIEF_READ_TOOL, { thread: 'ses_a' })).messages.slice(1)
    const limit = 'Response still truncated after two output token limit continuations'
    expect(await read(agent('a1', ''), ended({ runFailure: true, text: limit }))).toEqual([{ from: 'agent', at: '1 min ago', error: limit }])
    expect(await read(agent('a1', '', { error: limit }), ended({ runFailure: true, text: limit }))).toEqual([{ from: 'agent', at: '1 min ago', error: limit }])
    expect(await read(agent('a1', 'Started'), ended({ runStopped: true, text: 'Stopped' }))).toMatchObject([{ text: 'Started' }, { error: 'The run was stopped before it was done.' }])
    expect(await read(agent('a1', '', { error: 'Step interrupted' }), ended({ runStopped: true, text: 'Stopped' }))).toHaveLength(1)
    expect(await read(ended({ tone: 'info', text: 'Switched to the plan agent' }))).toEqual([])
  })

  it('cuts long messages and keeps the newest when there is too much', async () => {
    const { call } = setup([chief, thread('ses_a')], { messages: Array.from({ length: 20 }, (_, index) => agent(`a${index}`, `${index}:${'x'.repeat(9000)}`)) })
    const { messages } = dataOf(await call(CHIEF_READ_TOOL, { thread: 'ses_a', messages: 20 }))
    expect(messages.length).toBeLessThan(10)
    expect(messages.at(-1).text).toMatch(/^19:x+… \(cut\)$/)
  })

  it('reads no unknown thread, nor its own', async () => {
    const { call } = setup([chief])
    for (const id of ['ses_nope', 'ses_chief', 7]) await expect(call(CHIEF_READ_TOOL, { thread: id })).rejects.toThrow(CHIEF_LIST_TOOL)
  })

  it('words ages and questions', () => {
    expect([NOW, NOW - 90_000, NOW - 3 * 3_600_000, NOW - 72 * 3_600_000].map((at) => ago(at, NOW))).toEqual(['just now', '1 min ago', '3 h ago', '3 days ago'])
    expect(askedText({ permissions: [], forms: [{ id: 'f', title: 'Which one?', fields: [], unsupported: false }] })).toEqual(['Question: Which one?'])
  })
})

function chatSetup(answers: Partial<Record<ServiceOperation, unknown>> = {}) {
  const db = memoryDatabase()
  const store = new InboxStore(db)
  const recorder = new InboxRecorder(store, { now: () => NOW, readBranch: async () => null, onChanged: () => {} })
  const calls: { operation: ServiceOperation; request: ServiceRequest }[] = []
  const responses: Partial<Record<ServiceOperation, unknown>> = {
    'session.create': { data: { id: 'ses_chief' } },
    'mcp.list': { data: [{ name: 'mde', status: { status: 'connected' } }] },
    ...answers,
  }
  const drafts = new InboxDraftStore(db, () => undefined)
  const service = new InboxChatService({
    client: {
      request: vi.fn(async (_target: unknown, operation: ServiceOperation, request: ServiceRequest = {}) => {
        calls.push({ operation, request })
        const response = responses[operation]
        if (response instanceof Error) throw response
        return response ?? null
      }) as never,
      openEvents: vi.fn(() => new Promise<ReadableStream<Uint8Array>>(() => {})), reset: vi.fn(), endpoint: async () => ({ url: 'http://127.0.0.1:1', password: 'x' }),
    },
    store, recorder, drafts, send: () => {}, enabled: () => true, now: () => NOW, sleep: async () => {}, home: async () => '/home/me',
  })
  const folder = service.addFolder({ directory: '/home/me/app', target: wsl })
  return { service, store, recorder, drafts, calls, start: () => service.startChief({ folderId: folder.id, model }) }
}

describe('starting the chief of staff', () => {
  it('denies it everything but reading before its first message, in the home folder and no project', async () => {
    const { service, store, calls, start } = chatSetup()
    const made = await start()
    expect(made).toMatchObject({ id: 'ses_chief', chief: true, customTitle: 'Chief of staff', directory: '/home/me' })
    expect(store.folders()).toHaveLength(1)
    const steps = calls.filter((call) => call.operation.startsWith('session.'))
    expect(steps.map((step) => step.operation)).toEqual(['session.create', 'session.instructions.put', 'session.instructions.put', 'session.prompt'])
    expect(steps[0]!.request.body).toMatchObject({ location: { directory: '/home/me' }, permissions: chiefPermissionRules() })
    expect(steps[1]!.request).toEqual({ params: { sessionID: 'ses_chief', key: CHIEF_ROLE_ENTRY }, body: { value: CHIEF_NOTE } })
    expect(steps[2]!.request).toMatchObject({ params: { key: CHIEF_NOTES_ENTRY }, body: { value: 'Your notes are empty.' } })
    expect(steps[3]!.request.body).toMatchObject({ text: CHIEF_BRIEF_PROMPT })
    await expect(start()).rejects.toThrow('already is')
    service.stop()
  })

  it('allows no tool but its own, by the names the MDE MCP gives them', () => {
    const [first, ...rest] = chiefPermissionRules()
    expect(first).toEqual({ action: '*', resource: '*', effect: 'deny' })
    const names = MDE_MCP_TOOLS.map((tool) => `mde_${tool.name}`)
    expect(rest.map((rule) => rule.action)).toEqual(['execute', `mde_${CHIEF_LIST_TOOL}`, `mde_${CHIEF_READ_TOOL}`, `mde_${CHIEF_START_TOOL}`, `mde_${CHIEF_MESSAGE_TOOL}`, `mde_${CHIEF_REVIEW_TOOL}`, `mde_${CHIEF_NOTES_TOOL}`, 'mde_list_projects', 'mde_show_view'])
    for (const { action } of rest.slice(1)) expect(names).toContain(action)
  })

  it('makes no session without the MDE MCP, and removes one it could not instruct', async () => {
    const missing = chatSetup({ 'mcp.list': { data: [] } })
    await expect(missing.start()).rejects.toThrow('does not have the MDE MCP')
    expect(missing.calls.some((call) => call.operation === 'session.create')).toBe(false)
    missing.service.stop()
    const failing = chatSetup({ 'session.instructions.put': new Error('no') })
    await expect(failing.start()).rejects.toThrow('no')
    expect(failing.calls.at(-1)).toMatchObject({ operation: 'session.remove', request: { params: { sessionID: 'ses_chief' } } })
    expect(failing.store.list()).toEqual([])
    failing.service.stop()
    const old = chatSetup({ 'session.instructions.put': new OpenCodeServiceError('Not found', 404) })
    await expect(old.start()).rejects.toThrow('Update OpenCode')
    old.service.stop()
  })

  it('cannot be given other permissions or be forked, which would lose them', async () => {
    const { service, calls, start } = chatSetup()
    await start()
    await expect(service.setPermissionMode({ threadId: 'ses_chief', mode: 'full' })).rejects.toThrow('cannot be changed')
    await expect(service.fork({ threadId: 'ses_chief' })).rejects.toThrow('cannot be forked')
    expect(calls.some((call) => call.operation === 'session.update' || call.operation === 'session.fork')).toBe(false)
    service.stop()
  })

  it('keeps an unsent message when a briefing is asked for', async () => {
    const { service, drafts, start } = chatSetup()
    await start()
    await drafts.text('thread:ses_chief', 'Half a thought')
    await service.send({ threadId: 'ses_chief', text: CHIEF_BRIEF_PROMPT, keepDraft: true })
    expect((await drafts.get('thread:ses_chief'))?.text).toBe('Half a thought')
    await service.send({ threadId: 'ses_chief', text: 'Half a thought' })
    expect((await drafts.get('thread:ses_chief'))?.text ?? '').toBe('')
    service.stop()
  })

  it('knows a call only by OpenCode showing it running', async () => {
    const page = (tool: string, status: string) => ({ data: [{
      id: 'msg_1', type: 'assistant', agent: 'build', model: { id: 'm', providerID: 'p' }, time: { created: 1 },
      content: [{ type: 'tool', id: 'c', name: 'execute', time: { created: 1, ran: 1 }, state: { status: 'running', input: { code: 'x' }, metadata: { toolCalls: [{ tool, status }] } } }],
    }], cursor: {} })
    for (const [tool, status, expected] of [
      [`mde.${CHIEF_LIST_TOOL}`, 'running', true], [`mde.${CHIEF_LIST_TOOL}`, 'completed', false], [`other.${CHIEF_LIST_TOOL}`, 'running', false], [`mde.${CHIEF_READ_TOOL}`, 'running', false],
    ] as const) {
      const { service, start } = chatSetup({ 'session.message.list': page(tool, status) })
      await start()
      expect(await service.isCallingMdeTool('ses_chief', CHIEF_LIST_TOOL)).toBe(expected)
      service.stop()
    }
  })

  it('is kept over a restart, but never as a sandbox thread', () => {
    expect(validateInboxThread(chief)?.chief).toBe(true)
    expect(validateInboxThread({ ...chief, chief: 'yes' })).not.toHaveProperty('chief')
    expect(validateInboxThread({ ...sandboxed, chief: true })).not.toHaveProperty('chief')
  })
})

describe('the chief of staff proposing', () => {
  it('writes a proposal for a listed project or a thread it can reach, and starts nothing', async () => {
    const { host, call } = setup([chief, thread('ses_a'), sandboxed, thread('ses_far', { target: { kind: 'wsl', distro: 'Debian' } }), thread('ses_cut', { worktreeRemovedAt: 5 })])
    const answer = dataOf(await call(CHIEF_START_TOOL, { project: '/home/me/app', prompt: 'Do it', worktree: true }))
    expect(answer.status).toContain('Nothing has happened yet')
    expect(host.propose).toHaveBeenCalledWith({ kind: 'start', folder: expect.objectContaining({ id: 'fld_app' }), text: 'Do it', worktree: true })
    await call(CHIEF_MESSAGE_TOOL, { thread: 'ses_a', text: 'Go on' })
    expect(host.propose).toHaveBeenLastCalledWith({ kind: 'message', thread: expect.objectContaining({ id: 'ses_a' }), text: 'Go on' })
    host.propose.mockClear()
    for (const project of ['/home/me/other', '/home/me/app/', undefined]) await expect(call(CHIEF_START_TOOL, { project, prompt: 'x' })).rejects.toThrow('list_projects')
    await expect(call(CHIEF_START_TOOL, { project: '/home/me/app', prompt: 'x', permissions: 'root' })).rejects.toThrow('must be one of: default, read-only, ask')
    await expect(call(CHIEF_START_TOOL, { project: '/home/me/app', prompt: 'x', model: 'm' })).rejects.toThrow('Unknown argument')
    for (const id of ['ses_box', 'ses_far', 'ses_cut']) await expect(call(CHIEF_MESSAGE_TOOL, { thread: id, text: 'x' })).rejects.toThrow('cannot send')
    await expect(call(CHIEF_MESSAGE_TOOL, { thread: 'ses_chief', text: 'x' })).rejects.toThrow(CHIEF_LIST_TOOL)
    expect(host.propose).not.toHaveBeenCalled()
  })

  it('is as closed to other agents as reading is', async () => {
    const { host, call } = setup([chief, thread('ses_a')], { calling: false })
    await expect(call(CHIEF_MESSAGE_TOOL, { thread: 'ses_a', text: 'x' })).rejects.toThrow('could not confirm')
    await expect(call(CHIEF_START_TOOL, { project: '/home/me/app', prompt: 'x' }, { sessionId: 'ses_a' })).rejects.toThrow('Only MDE’s chief of staff')
    expect(host.propose).not.toHaveBeenCalled()
  })

  it('sees what still waits in its list', async () => {
    const { call } = setup([{ ...chief, proposals: [{ id: 'prp_1', kind: 'start', folderId: 'fld_app', agent: 'build', model, text: 'Do it', at: 1 }] }])
    expect(dataOf(await call(CHIEF_LIST_TOOL)).proposalsWaitingForTheUser).toEqual([{ kind: 'start a thread', project: 'App', text: 'Do it' }])
  })
})

describe('deciding on a proposal', () => {
  async function proposed(answers: Partial<Record<ServiceOperation, unknown>> = {}) {
    const setup = chatSetup(answers)
    await setup.start()
    const folder = setup.store.folders()[0]!
    setup.store.put(thread('ses_a', { folderId: folder.id, status: 'idle' }))
    setup.calls.length = 0
    const propose = (input: { text: string; worktree?: boolean; permissionMode?: ThreadPermissionMode }) => setup.service.chief.propose({ kind: 'start', folder, worktree: false, ...input })
    const message = (text: string) => setup.service.chief.propose({ kind: 'message', thread: setup.store.get('ses_a')!, text })
    return { ...setup, folder, propose, message, chiefRecord: () => setup.store.get('ses_chief')! }
  }

  it('sends nothing to OpenCode until it is approved, then exactly what was approved', async () => {
    const { service, calls, message, chiefRecord } = await proposed()
    const proposal = await message('Go\u202e on\u200b')
    expect(calls).toEqual([])
    // What is not visible on the card is not in it.
    expect(chiefRecord().proposals).toEqual([{ id: proposal.id, kind: 'message', threadId: 'ses_a', text: 'Go on', at: NOW }])
    await service.chief.decide({ proposalId: proposal.id, approve: true, text: 'Go on, please' })
    expect(calls.filter((call) => call.operation === 'session.prompt')).toMatchObject([{ request: { params: { sessionID: 'ses_a' }, body: { text: 'Go on, please' } } }])
    expect(chiefRecord().proposals).toBeUndefined()
    expect(chiefRecord().outcomes).toMatchObject([{ kind: 'message', decision: 'approved', threadId: 'ses_a', edited: true }])
    await expect(service.chief.decide({ proposalId: proposal.id, approve: true })).rejects.toThrow('no longer waiting')
    service.stop()
  })

  it('keeps a message for a busy agent until it is done, and the person’s unsent draft', async () => {
    const { service, store, drafts, calls, message } = await proposed()
    store.put({ ...store.get('ses_a')!, status: 'working' })
    await drafts.text('thread:ses_a', 'Half a thought')
    const { id } = await message('Next')
    await service.chief.decide({ proposalId: id, approve: true })
    expect(calls.find((call) => call.operation === 'session.prompt')!.request.body).toMatchObject({ delivery: 'queue' })
    expect((await drafts.get('thread:ses_a'))?.text).toBe('Half a thought')
    service.stop()
  })

  it('starts a thread as the card showed it, in the permission mode the person chose', async () => {
    const { service, store, calls, propose, chiefRecord } = await proposed()
    const { id } = await propose({ text: 'Fix the tests' })
    expect(chiefRecord().proposals).toMatchObject([{ kind: 'start', model, agent: 'build' }])
    const create = vi.spyOn(service, 'create').mockResolvedValue(thread('ses_new'))
    await service.chief.decide({ proposalId: id, approve: true, permissionMode: 'ask' })
    expect(create).toHaveBeenCalledWith({ folderId: store.folders()[0]!.id, text: 'Fix the tests', agent: 'build', model, permissionMode: 'ask' }, { spawnedBy: { threadId: 'ses_chief' } })
    expect(chiefRecord().outcomes).toMatchObject([{ kind: 'start', decision: 'approved', threadId: 'ses_new' }])
    expect(calls).toEqual([])
    service.stop()
  })

  it('starts with the permissions that were asked for, unless the card was changed, and takes a second try as a change', async () => {
    const { service, propose, chiefRecord } = await proposed()
    const create = vi.spyOn(service, 'create').mockResolvedValue(thread('ses_new'))
    await propose({ text: 'Look around' })
    const { id } = await propose({ text: 'Look around', permissionMode: 'read-only' })
    expect(chiefRecord().proposals).toMatchObject([{ id, permissionMode: 'read-only' }])
    expect(validateInboxThread(chiefRecord())?.proposals).toMatchObject([{ permissionMode: 'read-only' }])
    await expect(propose({ text: 'Look around', permissionMode: 'read-only' })).rejects.toThrow('already waits')
    await service.chief.decide({ proposalId: id, approve: true })
    expect(create.mock.lastCall![0]).toMatchObject({ permissionMode: 'read-only' })
    const second = await propose({ text: 'Again', permissionMode: 'full' })
    await service.chief.decide({ proposalId: second.id, approve: true, permissionMode: 'default' })
    expect(create.mock.lastCall![0]).toMatchObject({ permissionMode: 'default' })
    service.stop()
  })

  it('never calls the user anything but “you” in what it is told to say', () => {
    for (const text of [CHIEF_NOTE.replace(/never "the user" or "the person"/, ''), CHIEF_RULES]) expect(text).not.toMatch(/\bperson\b/i)
  })

  it('carries one out once however often it is clicked, and keeps one that failed', async () => {
    const { service, propose, chiefRecord } = await proposed()
    const { id } = await propose({ text: 'Do it' })
    const create = vi.spyOn(service, 'create').mockRejectedValueOnce(new Error('Offline')).mockResolvedValue(thread('ses_new'))
    await expect(service.chief.decide({ proposalId: id, approve: true })).rejects.toThrow('Offline')
    expect(chiefRecord().proposals).toHaveLength(1)
    const answers = await Promise.allSettled([1, 2, 3].map(() => service.chief.decide({ proposalId: id, approve: true })))
    expect(answers.map((answer) => answer.status)).toEqual(['fulfilled', 'rejected', 'rejected'])
    expect(create).toHaveBeenCalledTimes(2)
    service.stop()
  })

  it('refuses the same one twice, too many, too long ones, and a worktree without a branch', async () => {
    const { service, propose, chiefRecord } = await proposed()
    await propose({ text: 'Same' })
    await expect(propose({ text: ' Same ' })).rejects.toThrow('already waits')
    await expect(propose({ text: '\u200b' })).rejects.toThrow('must say')
    await expect(propose({ text: 'x'.repeat(CHIEF_PROPOSAL_TEXT_LIMIT + 1) })).rejects.toThrow('longer than')
    vi.spyOn(service, 'gitInfo').mockResolvedValue({ repository: false, branch: null, branches: [] } as never)
    await expect(propose({ text: 'Apart', worktree: true })).rejects.toThrow('no current branch')
    const more = await Promise.allSettled(Array.from({ length: CHIEF_PROPOSAL_LIMIT }, (_, index) => propose({ text: `Job ${index}` })))
    expect(more.filter((item) => item.status === 'rejected')).toHaveLength(1)
    expect(chiefRecord().proposals).toHaveLength(CHIEF_PROPOSAL_LIMIT)
    service.stop()
  })

  it('tells the chief with the next message, once, and gives it its role and notes each time', async () => {
    const { service, store, calls, message, propose, chiefRecord } = await proposed()
    store.put({ ...chiefRecord(), chiefNotes: '- Teal' })
    await service.chief.decide({ proposalId: (await message('Go on')).id, approve: false })
    const waiting = await propose({ text: 'Later' })
    calls.length = 0
    await service.send({ threadId: 'ses_chief', text: 'And now?' })
    expect(calls.map((call) => call.operation)).toEqual(['session.update', 'session.instructions.put', 'session.instructions.put', 'session.synthetic', 'session.prompt'])
    expect(calls[0]!.request.body).toEqual({ permissions: chiefPermissionRules() })
    expect(calls[2]!.request.body).toEqual({ value: expect.stringContaining('- Teal') })
    expect(calls[3]!.request.body).toMatchObject({ text: expect.stringContaining('Rejected: the message to thread ses_a'), resume: false })
    expect(chiefRecord()).toMatchObject({ chiefNotes: '- Teal', proposals: [{ id: waiting.id }] })
    expect(chiefRecord().outcomes).toBeUndefined()
    calls.length = 0
    await service.send({ threadId: 'ses_chief', text: 'Thanks' })
    expect(calls.map((call) => call.operation)).toEqual(['session.update', 'session.instructions.put', 'session.instructions.put', 'session.prompt'])
    service.stop()
  })

  it('follows what was approved, and is woken with its instructions and the decision first', async () => {
    const { service, store, calls, message, chiefRecord } = await proposed()
    await service.chief.decide({ proposalId: (await message('Go on')).id, approve: true })
    expect(chiefRecord().chiefWatch?.follows).toEqual([{ threadId: 'ses_a', at: NOW }])
    store.put({ ...store.get('ses_a')!, status: 'completed', lastActivityAt: NOW + 1 })
    store.put({ ...chiefRecord(), status: 'completed', chiefWatch: { ...chiefRecord().chiefWatch, briefedOn: '1970-01-01', muted: ['morning'] } })
    calls.length = 0
    const wake = { text: '[MDE] ses_a has finished', description: 'A thread you sent off has news', quiet: true, state: { follows: [], told: [] } }
    await (service as unknown as { wakeChief: (chief: InboxThread, next: typeof wake) => Promise<void> }).wakeChief(chiefRecord(), wake)
    expect(calls.map((call) => call.operation)).toEqual(['session.update', 'session.instructions.put', 'session.instructions.put', 'session.synthetic', 'session.synthetic'])
    expect(calls[4]!.request.body).toEqual({ text: wake.text, description: wake.description, metadata: { source: 'mde-chief' }, resume: true })
    expect(chiefRecord()).toMatchObject({ status: 'working', chiefQuiet: true, chiefWatch: { follows: [], muted: ['morning'] } })
    await service.send({ threadId: 'ses_chief', text: 'Thanks' })
    expect(chiefRecord()).not.toHaveProperty('chiefQuiet')
    expect(service.muteChief({ muted: ['alerts'] })!.chiefWatch!.muted).toEqual(['alerts'])
    service.stop()
  })

  it('keeps whole proposals over a restart and drops the rest', () => {
    const start = { id: 'prp_1', kind: 'start', folderId: 'fld_app', agent: 'build', model, text: 'Do it', at: 5, base: 'main' }
    const kept = validateInboxThread({ ...chief, folderId: 'fld_app', proposals: [start, { ...start, base: 7 }, { ...start, model: null }, { ...start, text: '' }, null, { id: 'prp_2', kind: 'message', text: 'x', at: 5 }], outcomes: [{ id: 'prp_0', kind: 'start', decision: 'maybe', at: 1 }] })
    expect(kept?.proposals).toEqual([start])
    expect(kept).not.toHaveProperty('outcomes')
    expect(validateInboxThread({ ...thread('ses_a'), proposals: [start] })).not.toHaveProperty('proposals')
  })
})

describe('the chief of staff’s notes', () => {
  it('change a line at a time, and never lose one that was not named', () => {
    expect(changeChiefNotes('', { add: 'Use worktrees\n- Use worktrees' })).toBe('- Use worktrees')
    expect(changeChiefNotes('- Use worktrees\n- Teal', { add: 'No worktrees', remove: 'use worktrees' })).toBe('- Teal\n- No worktrees')
    expect(changeChiefNotes('- Use worktrees\n- Teal', { remove: 'worktree' })).toBe('- Teal')
    expect(() => changeChiefNotes('- Red car\n- Red bike', { remove: 'red' })).toThrow('More than one note')
    expect(() => changeChiefNotes('- Red car', { remove: 'blue' })).toThrow('No note says')
    expect(() => changeChiefNotes('', { add: 'x'.repeat(401) })).toThrow('one short line')
    expect(() => cleanChiefNotes('x'.repeat(CHIEF_NOTES_LIMIT + 1))).toThrow('longer than')
    expect(changeChiefNotes('', { add: 'Hid\u200bden\u202e' })).toBe('- Hidden')
  })

  it('come back with the tool’s answer, which says what was wrong', async () => {
    const { host, call } = setup([chief])
    expect(dataOf(await call(CHIEF_NOTES_TOOL, { add: 'Orange' })).notes).toBe('- Teal\n- Orange')
    expect(host.note).toHaveBeenCalledWith({ add: 'Orange' })
    await expect(call(CHIEF_NOTES_TOOL, {})).rejects.toThrow('Give `add`')
    await expect(call(CHIEF_NOTES_TOOL, { remove: 'Blue' })).rejects.toThrow('No note says')
    await expect(setup([chief, thread('ses_a')]).call(CHIEF_NOTES_TOOL, { add: 'x' }, { sessionId: 'ses_a' })).rejects.toThrow('Only MDE’s chief of staff')
  })

  it('are saved by the person only over what they saw, and outlast a restart', async () => {
    const { service, store, start } = chatSetup()
    await start()
    expect(service.changeChiefNotes({ add: 'Teal' })).toBe('- Teal')
    expect(() => service.saveChiefNotes({ notes: 'Mine', base: '' })).toThrow('in the meantime')
    expect(service.saveChiefNotes({ notes: '- Mine\n', base: '- Teal' })!.chiefNotes).toBe('- Mine')
    expect(validateInboxThread(store.get('ses_chief'))!.chiefNotes).toBe('- Mine')
    expect(service.saveChiefNotes({ notes: '', base: '- Mine' })).not.toHaveProperty('chiefNotes')
    expect(validateInboxThread({ ...chief, chiefNotes: 'x'.repeat(CHIEF_NOTES_LIMIT + 1) })).not.toHaveProperty('chiefNotes')
    service.stop()
  })
})

describe('shortening the chief of staff’s conversation', () => {
  const usage = (estimatedTotal: number) => ({ 'session.contextUsage': { data: { estimatedTotal, window: { limit: 1000 } } } })
  type Inside = { wakeChief(chief: InboxThread, wake: object): Promise<void>; tidyChief(chief: InboxThread, share: number): Promise<boolean> }

  it('comes before the morning briefing when there is enough of it, and never stops the briefing', async () => {
    const wake = { text: '[MDE] morning', description: 'Morning briefing', quiet: true, fresh: true, state: {} }
    for (const [answers, shortened] of [[usage(400), true], [usage(100), false], [{ 'session.contextUsage': new Error('no') }, false], [{}, false]] as const) {
      const { service, store, calls, start } = chatSetup(answers)
      await start()
      calls.length = 0
      await (service as unknown as Inside).wakeChief(store.get('ses_chief')!, wake)
      const operations = calls.map((call) => call.operation)
      expect(operations.includes('session.compact')).toBe(shortened)
      expect(operations.at(-1)).toBe('session.synthetic')
      service.stop()
    }
  })

  it('is no news in a quiet moment, but a message sent meanwhile is', async () => {
    const { service, store, recorder, start } = chatSetup(usage(900))
    await start()
    const event = (type: string) => recorder.applyServiceEvent({ type, data: { sessionID: 'ses_chief' } } as never)
    event('session.execution.succeeded')
    const before = store.get('ses_chief')!
    expect(before.status).toBe('completed')
    expect(await (service as unknown as Inside).tidyChief(before, 0.5)).toBe(true)
    event('session.execution.started')
    expect(store.get('ses_chief')).toEqual(before)
    event('session.execution.succeeded')
    expect(store.get('ses_chief')).toEqual(before)
    await (service as unknown as Inside).tidyChief(before, 0.5)
    event('session.execution.started')
    await service.send({ threadId: 'ses_chief', text: 'Hello' })
    expect(store.get('ses_chief')!.status).toBe('working')
    event('session.execution.failed')
    expect(store.get('ses_chief')!.status).toBe('error')
    service.stop()
  })
})

describe('having a second model check a thread', () => {
  const reviewer = { providerId: 'provider-2', id: 'model-2' }
  const page = { messages: [user('msg_1', 'Fix ```it```'), agent('a1', 'Fixed.'), user('msg_2', 'And test it'), agent('a2', 'Done.')], older: null, running: false }

  it('is proposed for a finished thread the chief can reach', async () => {
    const { host, call } = setup([chief, thread('ses_a'), sandboxed])
    await call(CHIEF_REVIEW_TOOL, { thread: 'ses_a' })
    expect(host.propose).toHaveBeenCalledWith({ kind: 'review', thread: expect.objectContaining({ id: 'ses_a' }), text: CHIEF_REVIEW_FOCUS })
    await expect(call(CHIEF_REVIEW_TOOL, { thread: 'ses_box' })).rejects.toThrow('cannot be reviewed')
    await expect(call(CHIEF_REVIEW_TOOL, { thread: 'ses_chief' })).rejects.toThrow(CHIEF_LIST_TOOL)
  })

  it('starts read-only in the thread’s own folder with the chosen model, and offers that model next time', async () => {
    const { service, store, calls, start } = chatSetup({ 'session.diff': { data: [{ file: 'a.ts', status: 'modified', additions: 1, deletions: 0, patch: '+ok' }] } })
    await start()
    const [folder] = store.folders()
    const add = (id: string, extra: Partial<InboxThread> = {}) => { store.put(thread(id, { folderId: folder!.id, ...extra })); return store.get(id)! }
    vi.spyOn(service, 'messages').mockResolvedValue(page as never)
    const create = vi.spyOn(service, 'create').mockResolvedValue(thread('ses_review'))
    await expect(service.chief.propose({ kind: 'review', thread: add('ses_busy', { status: 'working' }), text: 'x' })).rejects.toThrow('still at work')
    await expect(service.chief.propose({ kind: 'review', thread: add('ses_away', { directory: '/home/me/gone' }), text: 'x' })).rejects.toThrow('no longer in the Inbox')
    const target = add('ses_a')
    await service.chief.propose({ kind: 'review', thread: target, text: 'Look' })
    const { id } = await service.chief.propose({ kind: 'review', thread: target, text: 'Look closely' })
    expect(store.get('ses_chief')!.proposals).toEqual([{ id, kind: 'review', threadId: 'ses_a', text: 'Look closely', at: NOW }])
    expect(validateInboxThread(store.get('ses_chief'))!.proposals).toHaveLength(1)
    await expect(service.chief.decide({ proposalId: id, approve: true })).rejects.toThrow('Choose the model')
    await service.chief.decide({ proposalId: id, approve: true, model: reviewer })
    expect(create).toHaveBeenCalledWith({ folderId: folder!.id, text: expect.stringContaining('+ok'), agent: 'build', model: reviewer, permissionMode: 'read-only' }, { spawnedBy: { threadId: 'ses_chief' } })
    expect(calls.find((call) => call.operation === 'session.diff')!.request).toEqual({ params: { sessionID: 'ses_a' }, query: { from: 'msg_1', to: 'msg_2', context: '5' } })
    const record = validateInboxThread(store.get('ses_chief'))!
    expect(record).toMatchObject({ chiefReviewer: reviewer, outcomes: [{ kind: 'review', reviewOf: 'ses_a', threadId: 'ses_review' }], chiefWatch: { follows: [{ threadId: 'ses_review' }] } })
    expect(service.chief.outcomeNote(record.outcomes!)).toContain('the review of thread ses_a. The reviewer is thread ses_review')
    expect(await service.chief.propose({ kind: 'review', thread: target, text: 'Again' })).toMatchObject({ model: reviewer })
    service.stop()
  })

  it('is given the work as material that cannot end its own block, and told what did not fit', () => {
    const change = (file: string, patch: string) => ({ file, patch, status: 'modified', additions: 1, deletions: 1 })
    const text = reviewPrompt('Look', page as never, [change('big.ts', 'x'.repeat(REVIEW_CHANGES_CHARS + 1)), change('a.ts', '+ok')])
    expect(text).toContain('````\nFix ```it```\n\n---\n\nAnd test it\n````')
    expect(text).toContain('Done.')
    expect(text).not.toContain('Fixed.')
    expect(text).toContain('read them yourself: big.ts')
    expect(text).toContain('+ok')
    expect(reviewPrompt('Look', page as never, null)).toContain('could not tell the changes')
  })
})
