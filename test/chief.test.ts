import { describe, expect, it, vi } from 'vitest'
import { InboxDraftStore } from '../src/main/inbox/drafts'
import { InboxChatService } from '../src/main/inbox/chat'
import { InboxRecorder } from '../src/main/inbox/recorder'
import { InboxStore, validateInboxThread } from '../src/main/inbox/store'
import { ago, askedText, ChiefTools, type ChiefToolsHost } from '../src/main/mcp/chief-tools'
import { CHIEF_BRIEF_PROMPT, CHIEF_LIST_TOOL, CHIEF_NOTE, CHIEF_READ_TOOL, CHIEF_RULES, chiefPermissionRules } from '../src/shared/chief'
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
      { from: 'person', at: '2 min ago', text: 'Fix it' },
      { from: 'agent', at: '1 min ago', text: 'Fixed.' },
      { from: 'agent', at: '1 min ago', error: 'Rate limited' },
    ])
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
  return { service, store, drafts, calls, start: () => service.startChief({ folderId: folder.id, model }) }
}

describe('starting the chief of staff', () => {
  it('denies it everything but reading before its first message, in the home folder and no project', async () => {
    const { service, store, calls, start } = chatSetup()
    const made = await start()
    expect(made).toMatchObject({ id: 'ses_chief', chief: true, customTitle: 'Chief of staff', directory: '/home/me' })
    expect(store.folders()).toHaveLength(1)
    const steps = calls.filter((call) => call.operation.startsWith('session.'))
    expect(steps.map((step) => step.operation)).toEqual(['session.create', 'session.synthetic', 'session.prompt'])
    expect(steps[0]!.request.body).toMatchObject({ location: { directory: '/home/me' }, permissions: chiefPermissionRules() })
    expect(steps[1]!.request.body).toMatchObject({ text: CHIEF_NOTE, resume: false })
    expect(steps[2]!.request.body).toMatchObject({ text: CHIEF_BRIEF_PROMPT })
    await expect(start()).rejects.toThrow('already is')
    service.stop()
  })

  it('allows no tool but its own, by the names the MDE MCP gives them', () => {
    const [first, ...rest] = chiefPermissionRules()
    expect(first).toEqual({ action: '*', resource: '*', effect: 'deny' })
    const names = MDE_MCP_TOOLS.map((tool) => `mde_${tool.name}`)
    expect(rest.map((rule) => rule.action)).toEqual(['execute', `mde_${CHIEF_LIST_TOOL}`, `mde_${CHIEF_READ_TOOL}`, 'mde_show_view'])
    for (const { action } of rest.slice(1)) expect(names).toContain(action)
  })

  it('makes no session without the MDE MCP, and removes one it could not instruct', async () => {
    const missing = chatSetup({ 'mcp.list': { data: [] } })
    await expect(missing.start()).rejects.toThrow('does not have the MDE MCP')
    expect(missing.calls.some((call) => call.operation === 'session.create')).toBe(false)
    missing.service.stop()
    const failing = chatSetup({ 'session.synthetic': new Error('no') })
    await expect(failing.start()).rejects.toThrow('no')
    expect(failing.calls.at(-1)).toMatchObject({ operation: 'session.remove', request: { params: { sessionID: 'ses_chief' } } })
    expect(failing.store.list()).toEqual([])
    failing.service.stop()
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
