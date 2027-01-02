import { InboxDraftStore } from '../src/main/inbox/drafts'
import { describe, expect, it, vi } from 'vitest'
import type { ChatEvent, InboxWorktreeEntry, OpenCodeTarget } from '../src/shared/types'
import { SIDE_TIMEOUT_MS, InboxChatService, TITLE_TIMEOUT_MS, type InboxChatDependencies } from '../src/main/inbox/chat'
import { SEARCH_BACKGROUND_DELAY_MS } from '../src/main/inbox/search'
import { InboxRecorder, isInboxThreadUnread } from '../src/main/inbox/recorder'
import { SUGGEST_PREAMBLE, SUGGEST_TIMEOUT_MS } from '../src/main/inbox/suggestion'
import { InboxStore } from '../src/main/inbox/store'
import type { ServiceOperation, ServiceRequest } from '../src/main/opencode/service/client'
import { OpenCodeServiceError, SERVICE_REQUEST_TIMEOUT_MS } from '../src/main/opencode/service/client'
import { parsePermissions } from '../src/main/opencode/service/parse'
import { SIDE_PREAMBLE, SideChats } from '../src/main/inbox/side-chats'
import { memoryDatabase, refuseWrites } from './helpers/database'

/** The revision MDE gives a permission request, as a card would send it back. */
const revisionOf = (request: Record<string, unknown>): string => parsePermissions({ data: [request] })[0]!.revision

const wsl = { kind: 'wsl' as const, distro: 'Ubuntu-24.04' }
const model = { id: 'model-1', providerId: 'provider-1' }

function setup(responses: Partial<Record<ServiceOperation, unknown>> = {}, drafts?: InboxDraftStore, worktrees?: InboxChatDependencies['worktrees'], sandboxes?: InboxChatDependencies['sandboxes'], reviewer?: InboxChatDependencies['reviewer'], sideChats?: InboxChatDependencies['sideChats']) {
  let now = 1_000
  let enabled = true
  let nextId = 0
  const store = new InboxStore(memoryDatabase())
  const recorder = new InboxRecorder(store, {
    now: () => now,
    readBranch: async () => 'main',
    onChanged: () => {},
  })
  const calls: { operation: ServiceOperation; request: ServiceRequest }[] = []
  const request = vi.fn(async (_target: unknown, operation: ServiceOperation, req: ServiceRequest = {}) => {
    calls.push({ operation, request: req })
    if (operation in responses) {
      const response = responses[operation]
      if (response instanceof Error) throw response
      return response
    }
    return null
  })
  const events: ChatEvent[] = []
  // The event stream never opens in these tests.
  const openEvents = vi.fn(() => new Promise<ReadableStream<Uint8Array>>(() => {}))
  const service = new InboxChatService({
    drafts,
    sideChats,
    worktrees,
    sandboxes,
    ...(reviewer ? { reviewer } : {}),
    client: { request, openEvents, reset: vi.fn(), endpoint: async () => ({ url: 'http://127.0.0.1:49374', password: 'test-password' }) },
    store,
    recorder,
    send: (event) => events.push(event),
    enabled: () => enabled,
    now: () => now,
    // The first id is the folder added below; later ones stay distinct, as real ones are.
    createId: () => (nextId++ === 0 ? 'abc' : `abc${nextId}`),
    sleep: async () => {},
  })
  const folder = service.addFolder({ directory: '/home/me/app', target: wsl })
  return {
    service, store, calls, events, folder, request, openEvents,
    advance: (ms: number) => { now += ms },
    disable: () => { enabled = false },
  }
}

describe('Inbox chat service', () => {
  it('scopes background tracking to a recorded, enabled thread', async () => {
    const { service, folder, calls, disable } = setup({
      'session.create': { data: { id: 'ses_background' } },
      'job.list': { data: [] },
    })
    await service.create({ folderId: folder.id, text: 'Start', agent: 'build', model })
    calls.length = 0
    await expect(service.backgroundTasks('ses_background')).resolves.toEqual({ supported: true, tasks: [] })
    expect(calls).toHaveLength(1)
    expect(calls[0]).toEqual({ operation: 'job.list', request: { query: { sessionID: 'ses_background', status: 'running', descendants: 'true' } } })
    await expect(service.backgroundTasks('ses_unknown')).rejects.toThrow('no longer in the Inbox')
    disable()
    await expect(service.backgroundTasks('ses_background')).rejects.toThrow('only available')
    expect(calls).toHaveLength(1)
    service.stop()
  })

  it('rechecks running jobs before quietly stopping one in this thread', async () => {
    const { service, folder, calls } = setup({
      'session.create': { data: { id: 'ses_background' } },
      'job.list': { data: [{ id: 'job_server', sessionID: 'ses_background', status: 'running', kind: 'shell' }] },
      'job.cancel': null,
    })
    await service.create({ folderId: folder.id, text: 'Start', agent: 'build', model })
    calls.length = 0
    await expect(service.stopBackgroundTask('ses_background', 'job_other')).rejects.toThrow('no longer running')
    await service.stopBackgroundTask('ses_background', 'job_server')
    expect(calls.map((call) => call.operation)).toEqual(['job.list', 'job.list', 'job.cancel'])
    expect(calls[2]?.request).toEqual({ params: { jobID: 'job_server' }, query: { quiet: 'true' } })
    service.stop()
  })

  it('stops a subagent of the thread by its own session, and no other session', async () => {
    const { service, folder, calls, request } = setup({ 'session.create': { data: { id: 'ses_parent' } } })
    await service.create({ folderId: folder.id, text: 'Start', agent: 'build', model })
    const parents: Record<string, string> = { ses_child: 'ses_parent', ses_stranger: 'ses_elsewhere' }
    const session = (id: string): object => ({ id, title: 'Look', location: { directory: '/home/me/app' }, time: { created: 1, updated: 2 }, ...(parents[id] ? { parentID: parents[id] } : {}) })
    request.mockImplementation(async (_target, operation, req = {}) => {
      calls.push({ operation, request: req })
      return operation === 'session.get' ? { data: session(req.params!.sessionID!) } : null
    })
    const interrupts = () => calls.filter((call) => call.operation === 'session.interrupt').map((call) => call.request)
    await expect(service.stopSubagent('ses_parent', 'ses_stranger')).rejects.toThrow('not from this thread')
    await expect(service.stopSubagent('ses_parent', 'ses_parent')).rejects.toThrow('the thread itself')
    expect(interrupts()).toEqual([])
    await service.stopSubagent('ses_parent', 'ses_child')
    expect(interrupts()).toEqual([{ params: { sessionID: 'ses_child' } }])
    service.stop()
  })

  it('refreshes background lists for shell lifecycle events only on the subscribed target', async () => {
    const { service, folder, events } = setup({ 'session.create': { data: { id: 'ses_background' } } })
    await service.create({ folderId: folder.id, text: 'Start', agent: 'build', model })
    service.subscribe('ses_background')
    const emit = (type: string, target = wsl) =>
      (service as unknown as { onEvent(event: { type: string; data: Record<string, unknown> }, target: typeof wsl): void }).onEvent({ type, data: {} }, target)
    for (const type of ['shell.created', 'shell.exited', 'shell.deleted', 'session.shell.started', 'session.shell.ended']) emit(type)
    expect(events).toEqual(Array.from({ length: 5 }, () => ({ type: 'background', threadId: 'ses_background' })))
    emit('shell.exited', { kind: 'wsl', distro: 'AnotherDistro' })
    service.unsubscribe('ses_background')
    emit('shell.created')
    expect(events).toHaveLength(5)
    service.stop()
  })

  it('reads conversations for the search once a service is connected and after each turn', async () => {
    vi.useFakeTimers()
    try {
      const { service, folder, calls, openEvents } = setup({
        'session.create': { data: { id: 'ses_search' } },
        'session.message.list': { data: [{ id: 'msg_1', type: 'user', text: 'Find the needle', time: { created: 1 } }] },
      })
      // The stream stays open and says nothing by itself.
      openEvents.mockImplementation(async () => new ReadableStream<Uint8Array>())
      const reads = (): number => calls.filter((call) => call.operation === 'session.message.list').length
      const emit = (type: string): void =>
        (service as unknown as { onEvent(event: { type: string; data: Record<string, unknown> }, target: typeof wsl): void }).onEvent({ type, data: { sessionID: 'ses_search' } }, wsl)
      await service.create({ folderId: folder.id, text: 'Start', agent: 'build', model })
      await vi.advanceTimersByTimeAsync(SEARCH_BACKGROUND_DELAY_MS + 50)
      expect(reads()).toBe(1)
      expect(await service.search({ query: 'needle' })).toMatchObject({ matched: 1, results: [{ threadId: 'ses_search' }] })
      emit('session.revert.committed')
      await vi.advanceTimersByTimeAsync(SEARCH_BACKGROUND_DELAY_MS + 50)
      expect(reads()).toBe(2)
      service.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([
    [undefined, 'high', true],
    ['high', 'low', true],
    ['high', undefined, true],
    ['high', 'high', false],
  ] as const)('applies effort %s → %s before sending (switch: %s)', async (before, after, switches) => {
    const { service, folder, calls, store } = setup({
      'session.create': { data: { id: 'ses_effort' } },
      'session.get': { data: { agent: 'build', model: { id: model.id, providerID: model.providerId, ...(before ? { variant: before } : {}) } } },
    })
    await service.create({ folderId: folder.id, text: 'Start', agent: 'build', model })
    calls.length = 0
    const choice = { ...model, ...(after ? { variant: after } : {}) }
    await service.send({ threadId: 'ses_effort', text: 'Continue', model: choice })
    expect(calls.map((call) => call.operation)).toEqual([
      'session.get', ...(switches ? ['session.switchModel'] : []), 'session.prompt',
    ])
    if (switches) expect(calls[1]?.request.body).toEqual({ model: { id: model.id, providerID: model.providerId, ...(after ? { variant: after } : {}) } })
    expect(store.composer().model).toEqual(choice)
    service.stop()
  })

  it('regenerates natively and reconciles the title when no event arrives, preserving metadata', async () => {
    const { service, folder, calls, store, request } = setup({
      'session.create': { data: { id: 'ses_new', title: 'Original' } },
      'session.get': { data: { title: 'New title' } },
    })
    await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
    await vi.waitFor(() => expect(store.get('ses_new')?.branch).toBe('main'))
    store.put({ ...store.get('ses_new')!, archived: true, status: 'attention', attentionReason: 'question' })
    const before = store.get('ses_new')!
    calls.length = 0
    await service.regenerateTitle('ses_new')
    expect(calls).toEqual([
      { operation: 'session.update', request: { params: { sessionID: 'ses_new' }, body: { title: '' }, timeoutMs: TITLE_TIMEOUT_MS } },
      { operation: 'session.get', request: { params: { sessionID: 'ses_new' } } },
    ])
    expect(request).toHaveBeenCalledWith(wsl, 'session.update', expect.anything())
    expect(store.get('ses_new')).toEqual({ ...before, title: 'New title' })
    service.stop()
  })

  it('coalesces regeneration and lets a rename event during readback win', async () => {
    const { service, folder, request, store } = setup({ 'session.create': { data: { id: 'ses_new' } } })
    await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
    let finish!: (value: unknown) => void
    const answer = request.getMockImplementation()!
    request.mockImplementation((target, operation, req) => operation === 'session.get'
      ? new Promise((resolve) => { finish = resolve }) : answer(target, operation, req))
    const first = service.regenerateTitle('ses_new')
    const second = service.regenerateTitle('ses_new')
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    const emit = (service as unknown as { onEvent(event: { type: string; data: Record<string, unknown> }): void })
    emit.onEvent({ type: 'session.renamed', data: { sessionID: 'ses_new', title: 'Newest title' } })
    finish({ data: { title: 'Stale snapshot' } })
    await Promise.all([first, second])
    expect(request.mock.calls.filter((call) => call[1] === 'session.update')).toHaveLength(1)
    expect(store.get('ses_new')?.title).toBe('Newest title')
    service.stop()
  })

  it('counts a rename that arrives while the update waits as done, even when the update then times out', async () => {
    const { service, folder, request } = setup({ 'session.create': { data: { id: 'ses_new', title: 'Original' } } })
    await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
    let fail!: (error: Error) => void
    const answer = request.getMockImplementation()!
    request.mockImplementation((target, operation, req) => operation === 'session.update'
      ? new Promise((_, reject) => { fail = reject }) : answer(target, operation, req))
    const run = service.regenerateTitle('ses_new')
    await vi.waitFor(() => expect(fail).toBeTypeOf('function'))
    const emit = service as unknown as { onEvent(event: { type: string; data: Record<string, unknown> }): void }
    emit.onEvent({ type: 'session.renamed', data: { sessionID: 'ses_new', title: 'Generated title' } })
    fail(new Error('The OpenCode service did not answer in time.'))
    await expect(run).resolves.toBeUndefined()
    expect(request.mock.calls.filter((call) => call[1] === 'session.get')).toHaveLength(0)
    service.stop()
  })

  it('ignores deleted threads during readback and rejects unknown or unavailable threads', async () => {
    const { service, folder, request, store, disable } = setup({ 'session.create': { data: { id: 'ses_new' } } })
    await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
    const answer = request.getMockImplementation()!
    request.mockImplementation(async (target, operation, req) => {
      if (operation !== 'session.get') return answer(target, operation, req)
      store.remove('ses_new')
      return { data: { title: 'Deleted' } }
    })
    await service.regenerateTitle('ses_new')
    expect(store.get('ses_new')).toBeUndefined()
    await expect(service.regenerateTitle('ses_new')).rejects.toThrow('no longer in the Inbox')
    disable()
    await expect(service.regenerateTitle('ses_new')).rejects.toThrow('only available on macOS')
    service.stop()
  })

  it.each([
    [new Error('Service unavailable'), 'Service unavailable'],
    [new OpenCodeServiceError('Unsupported', 405), 'does not support native title regeneration'],
  ])('keeps the title after an update failure and permits retry (%s)', async (error, message) => {
    const responses = {
      'session.create': { data: { id: 'ses_new', title: 'Original' } },
      'session.update': error,
      'session.get': { data: { title: 'Original' } },
    }
    const { service, folder, store } = setup(responses)
    await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
    await expect(service.regenerateTitle('ses_new')).rejects.toThrow(message as string)
    expect(store.get('ses_new')?.title).toBe('Original')
    delete (responses as Partial<typeof responses>)['session.update']
    await service.regenerateTitle('ses_new')
    expect(store.get('ses_new')?.title).toBe('Original')
    service.stop()
  })

  it.each(['', 'bad\u0007title', 'x'.repeat(513)])('rejects an invalid readback title', async (title) => {
    const { service, folder, store } = setup({
      'session.create': { data: { id: 'ses_new', title: 'Original' } },
      'session.get': { data: { title } },
    })
    await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
    await expect(service.regenerateTitle('ses_new')).rejects.toThrow('invalid session title')
    expect(store.get('ses_new')?.title).toBe('Original')
    service.stop()
  })

  it('adds a folder once, names it, and remembers it as the composer folder', () => {
    const { service, store, folder, advance } = setup()
    expect(folder).toEqual({
      id: 'fld_abc', name: 'app', directory: '/home/me/app', target: wsl, createdAt: 1_000, lastUsedAt: 1_000,
    })
    advance(5)
    expect(service.addFolder({ directory: '/home/me/app', target: wsl })).toMatchObject({ id: 'fld_abc', lastUsedAt: 1_005 })
    expect(store.folders()).toHaveLength(1)
    expect(service.folders().composer).toEqual({ folderId: 'fld_abc' })
    service.removeFolder('fld_abc')
    expect(service.folders()).toEqual({ folders: [], composer: {} })
  })

  it('knows a call of an MDE tool only by OpenCode showing that session at it', async () => {
    const page = (name: string, status: string, input: object) => ({ data: [{
      id: 'msg_1', type: 'assistant', agent: 'build', model: { id: 'm', providerID: 'p' }, time: { created: 1 },
      // As OpenCode 2.2 has it while a script runs: what the script calls is not listed yet.
      content: [{ type: 'tool', id: 'c', name, time: { created: 1, ran: 1 }, state: { status, input, metadata: {} } }],
    }], cursor: {} })
    const code = { code: 'return await tools.mde.list_threads({})' }
    for (const [name, status, input, expected] of [
      ['execute', 'running', code, true], ['execute', 'completed', code, false], ['mde_list_threads', 'running', {}, true],
      ['other_list_threads', 'running', {}, false], ['execute', 'running', { code: 'tools.mde.read_thread({})' }, false],
    ] as const) {
      const { service } = setup({ 'session.message.list': page(name, status, input) })
      expect(await service.isCallingMdeTool({ kind: 'native' }, 'ses_sub', 'list_threads'), `${name} ${status}`).toBe(expected)
      service.stop()
    }
  })

  describe('projects', () => {
    it('adds a project with the name and icon chosen for it, and applies them when the folder is already one', () => {
      const { service, store } = setup()
      const added = service.addFolder({
        directory: '/home/me/docs',
        target: wsl,
        name: '  Documentation  ',
        icon: { kind: 'symbol', id: 'book', color: 'teal' },
      })
      expect(added).toMatchObject({ name: 'Documentation', directory: '/home/me/docs', icon: { kind: 'symbol', id: 'book', color: 'teal' } })
      expect(store.folder(added.id)?.icon).toEqual({ kind: 'symbol', id: 'book', color: 'teal' })
      // The same folder again: still one project, with what was chosen this time.
      const again = service.addFolder({ directory: '/home/me/docs', target: wsl, icon: { kind: 'emoji', emoji: '📚' } })
      expect(again).toMatchObject({ id: added.id, name: 'Documentation', icon: { kind: 'emoji', emoji: '📚' } })
      expect(store.folders().filter((item) => item.directory === '/home/me/docs')).toHaveLength(1)
      // A blank name is the folder's own name, and no icon is the plain folder.
      expect(service.addFolder({ directory: '/home/me/blank', target: wsl, name: '   ' })).toMatchObject({ name: 'blank' })
      expect(service.addFolder({ directory: '/home/me/plain', target: wsl })).not.toHaveProperty('icon')
      expect(() => service.addFolder({ directory: '/home/me/bad', target: wsl, icon: { kind: 'emoji', emoji: 'nope' } }))
        .toThrow('That icon is not available.')
      expect(store.folders().some((item) => item.directory === '/home/me/bad')).toBe(false)
    })

    it('renames a project and changes or clears its icon without moving it or touching its threads', async () => {
      const { service, store, folder, advance } = setup({ 'session.create': { data: { id: 'ses_new', title: 'New session' } } })
      const thread = await service.create({ folderId: folder.id, text: 'Hi', agent: 'plan', model })
      const usedAt = store.folder(folder.id)!.lastUsedAt
      advance(500)
      const renamed = service.updateFolder({ id: folder.id, name: '  Main app ', icon: { kind: 'emoji', emoji: '🚀' } })
      // Editing is not using it: when it was last used, where it is and what it started stay as they were.
      expect(renamed).toEqual({ ...folder, name: 'Main app', icon: { kind: 'emoji', emoji: '🚀' }, lastUsedAt: usedAt })
      expect(store.get(thread.id)).toMatchObject({ folderId: folder.id, directory: folder.directory })
      // Only the name: the icon stays. Only the icon: the name stays.
      expect(service.updateFolder({ id: folder.id, name: 'Core' })).toMatchObject({ name: 'Core', icon: { kind: 'emoji', emoji: '🚀' } })
      expect(service.updateFolder({ id: folder.id, icon: { kind: 'symbol', id: 'code' } })).toMatchObject({ name: 'Core', icon: { kind: 'symbol', id: 'code' } })
      // null takes the icon away.
      expect(service.updateFolder({ id: folder.id, icon: null })).not.toHaveProperty('icon')
      expect(store.folder(folder.id)).not.toHaveProperty('icon')
      expect(service.folders().folders).toHaveLength(1)
    })

    it('does not change the time a project was last used when it is edited', () => {
      const { service, folder, advance } = setup()
      advance(60_000)
      expect(service.updateFolder({ id: folder.id, name: 'Renamed' }).lastUsedAt).toBe(folder.lastUsedAt)
    })

    it('refuses a blank name, an icon that is not on offer and a project that is gone, and changes nothing', () => {
      const { service, store, folder } = setup()
      const before = store.folder(folder.id)
      expect(() => service.updateFolder({ id: folder.id, name: '   ' })).toThrow('Give the project a name.')
      expect(() => service.updateFolder({ id: folder.id, icon: { kind: 'emoji', emoji: 'words' } })).toThrow('That icon is not available.')
      expect(() => service.updateFolder({ id: folder.id, icon: { kind: 'symbol', id: 'nope' as never } })).toThrow('That icon is not available.')
      expect(() => service.updateFolder({ id: 'fld_gone', name: 'Ghost' })).toThrow('That project is no longer in the Inbox.')
      expect(store.folder(folder.id)).toEqual(before)
    })
  })

  it('resolves a folder or thread ID to its directory for the file tree', async () => {
    const { service, folder } = setup({ 'session.create': { data: { id: 'ses_new', title: 'New session' } } })
    expect(service.fileRoot(folder.id)).toEqual({
      id: 'fld_abc', name: 'app', kind: 'wsl', distro: 'Ubuntu-24.04', path: '/home/me/app', createdAt: '',
    })
    await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
    expect(service.fileRoot('ses_new')).toMatchObject({ id: 'ses_new', kind: 'wsl', path: '/home/me/app' })
    expect(service.fileRoot('ses_gone')).toBeNull()
    expect(service.fileRoot('fld_gone')).toBeNull()
    expect(service.fileRoot('other')).toBeNull()
    service.stop()
  })

  it('loads agents and models for the folder and caches them', async () => {
    const { service, folder, calls } = setup({
      'agent.list': { data: [{ id: 'plan', name: 'Plan', mode: 'primary' }, { id: 'build', name: 'Build', mode: 'primary' }] },
      'provider.list': { data: [{ id: 'provider-1', name: 'Provider' }] },
      'model.list': { data: [{ id: 'model-1', providerID: 'provider-1', name: 'Model' }] },
      'model.default': { data: { id: 'model-1', providerID: 'provider-1' } },
    })
    const options = await service.chatOptions({ folderId: folder.id })
    expect(options).toEqual({
      agents: [{ id: 'plan', name: 'Plan' }, { id: 'build', name: 'Build' }],
      models: [{ id: 'model-1', providerId: 'provider-1', providerName: 'Provider', name: 'Model' }],
      defaultModel: model,
      defaultAgent: 'build',
      // OpenCode could not list skills here; the pickers work without them.
      skills: [],
    })
    expect(calls[0]?.request.query).toEqual({ 'location[directory]': '/home/me/app' })
    // The models were read twice: the first list of a new place may still miss some providers.
    expect(calls).toHaveLength(6)
    await service.chatOptions({ folderId: folder.id })
    expect(calls).toHaveLength(6)
    await expect(service.chatOptions({ folderId: 'fld_gone' })).rejects.toThrow('no longer in the Inbox')
    await expect(service.chatOptions({ threadId: 'ses_gone' })).rejects.toThrow('no longer in the Inbox')
  })

  it('asks OpenCode for agents and models again after its configuration was saved', async () => {
    const { service, folder, calls } = setup({
      'agent.list': { data: [{ id: 'build', name: 'Build', mode: 'primary' }] },
      'provider.list': { data: [{ id: 'provider-1', name: 'Provider' }] },
      'model.list': { data: [{ id: 'model-1', providerID: 'provider-1', name: 'Model' }] },
      'model.default': { data: { id: 'model-1', providerID: 'provider-1' } },
    })
    await service.chatOptions({ folderId: folder.id })
    const first = calls.length
    await service.chatOptions({ folderId: folder.id })
    expect(calls).toHaveLength(first)
    service.invalidateOptions()
    await service.chatOptions({ folderId: folder.id })
    expect(calls.length).toBeGreaterThan(first)
  })

  it('asks again when OpenCode has not loaded the folder yet and answers with no agents', async () => {
    const { service, folder, request } = setup({
      'provider.list': { data: [] },
      'model.list': { data: [{ id: 'model-1', providerID: 'provider-1', name: 'Model' }] },
      'model.default': { data: null },
    })
    const agents = [{ id: 'build', name: 'Build', mode: 'primary' }]
    let attempts = 0
    const answer = request.getMockImplementation()!
    request.mockImplementation(async (target, operation, req) => {
      if (operation !== 'agent.list') return answer(target, operation, req)
      attempts += 1
      return { data: attempts < 3 ? [] : agents }
    })
    expect((await service.chatOptions({ folderId: folder.id })).agents).toEqual([{ id: 'build', name: 'Build' }])
    expect(attempts).toBe(3)

    request.mockImplementation(async (target, operation, req) =>
      operation === 'agent.list' ? { data: [] } : answer(target, operation, req))
    const other = service.addFolder({ directory: '/home/me/other', target: wsl })
    await expect(service.chatOptions({ folderId: other.id })).rejects.toThrow('not finished loading')
  })

  it('reads the models again while a folder that has not loaded yet lists none or only some', async () => {
    const { service, folder, request } = setup({
      'agent.list': { data: [{ id: 'build', name: 'Build', mode: 'primary' }] },
      'provider.list': { data: [] },
    })
    const order: string[] = []
    const entry = (id: string) => ({ id, providerID: 'provider-1', name: id })
    const lists = [[], [entry('a')], [entry('a'), entry('b')], [entry('a'), entry('b')]]
    let reads = 0
    const answer = request.getMockImplementation()!
    request.mockImplementation(async (target, operation, req) => {
      order.push(operation)
      if (operation === 'model.list') return { data: lists[Math.min(reads++, lists.length - 1)] }
      // Before the models are complete OpenCode names a default of its own; MDE asks only afterwards.
      if (operation === 'model.default') return { data: reads < lists.length ? { id: 'wrong', providerID: 'other' } : { id: 'b', providerID: 'provider-1' } }
      return answer(target, operation, req)
    })
    const options = await service.chatOptions({ folderId: folder.id })
    expect(options.models.map((model) => model.id)).toEqual(['a', 'b'])
    expect(options.defaultModel).toEqual({ id: 'b', providerId: 'provider-1' })
    expect(reads).toBe(4)
    // The agents come first: they wait for OpenCode to load the folder.
    expect(order.indexOf('agent.list')).toBeLessThan(order.indexOf('model.list'))
  })

  it('does not believe the first list of a new place, though its agents are there, when providers are still missing', async () => {
    const { service, folder, request } = setup({
      'agent.list': { data: [{ id: 'build', name: 'Build', mode: 'primary' }] },
      'provider.list': { data: [] },
      'model.default': { data: null },
    })
    const entry = (providerID: string) => ({ id: 'm', providerID, name: 'M' })
    const all = [entry('openrouter'), entry('opencode'), entry('llama.cpp')]
    const lists = [all.slice(0, 1), all.slice(0, 2), all, all]
    let reads = 0
    const answer = request.getMockImplementation()!
    request.mockImplementation(async (target, operation, req) =>
      operation === 'model.list' ? { data: lists[Math.min(reads++, lists.length - 1)] } : answer(target, operation, req))
    const options = await service.chatOptions({ folderId: folder.id })
    expect(options.models.map((item) => item.providerId)).toEqual(['openrouter', 'opencode', 'llama.cpp'])
    service.stop()
  })

  it('reads a known place until it settles again when OpenCode had let go of it', async () => {
    const { service, folder, request, calls, advance } = setup({
      'provider.list': { data: [] },
      'model.list': { data: [{ id: 'model-1', providerID: 'provider-1', name: 'Model' }] },
      'model.default': { data: null },
    })
    const agents = [{ id: 'build', name: 'Build', mode: 'primary' }]
    let empty = 0
    const answer = request.getMockImplementation()!
    request.mockImplementation(async (target, operation, req) =>
      operation === 'agent.list' ? { data: empty-- > 0 ? [] : agents } : answer(target, operation, req))
    const modelReads = async (): Promise<number> => {
      calls.length = 0
      advance(60_000)
      await service.chatOptions({ folderId: folder.id })
      return calls.filter((call) => call.operation === 'model.list').length
    }
    expect(await modelReads()).toBe(2)
    expect(await modelReads()).toBe(1)
    empty = 1
    expect(await modelReads()).toBe(2)
    service.stop()
  })

  it.each(['model.updated', 'provider.updated'])('forgets the choices of the folder %s names, and tells the window', async (type) => {
    const { service, folder, calls, events } = setup({
      'agent.list': { data: [{ id: 'build', name: 'Build', mode: 'primary' }] },
      'provider.list': { data: [] },
      'model.list': { data: [{ id: 'model-1', providerID: 'provider-1', name: 'Model' }] },
      'model.default': { data: null },
    })
    const other = service.addFolder({ directory: '/home/me/other', target: wsl })
    const emit = (directory?: string, target = wsl) => (service as unknown as {
      onEvent(event: { type: string; data: Record<string, unknown>; directory?: string }, target: typeof wsl): void
    }).onEvent({ type, data: {}, ...(directory ? { directory } : {}) }, target)
    const asks = async (id: string): Promise<boolean> => {
      const before = calls.length
      await service.chatOptions({ folderId: id })
      return calls.length > before
    }
    await asks(folder.id)
    await asks(other.id)
    emit('/home/me/app')
    expect(events).toEqual([{ type: 'models', target: wsl, directory: '/home/me/app' }])
    expect(await asks(other.id)).toBe(false)
    expect(await asks(folder.id)).toBe(true)
    emit('/home/me/app', { kind: 'wsl', distro: 'Other' })
    expect(await asks(folder.id)).toBe(false)
    // Without a folder it is about all of them.
    emit()
    expect(events.at(-1)).toEqual({ type: 'models', target: wsl })
    expect(await asks(folder.id)).toBe(true)
    expect(await asks(other.id)).toBe(true)
    service.stop()
  })

  it('believes a first model list of a settled place, and gives up on a folder with none', async () => {
    const agents = { 'agent.list': { data: [{ id: 'build', name: 'Build', mode: 'primary' }] }, 'provider.list': { data: [] }, 'model.default': { data: null } }
    const loaded = setup({ ...agents, 'model.list': { data: [{ id: 'model-1', providerID: 'provider-1', name: 'Model' }] } })
    await loaded.service.chatOptions({ folderId: loaded.folder.id })
    expect(loaded.calls.filter((call) => call.operation === 'model.list')).toHaveLength(2)
    loaded.advance(60_000)
    await loaded.service.chatOptions({ folderId: loaded.folder.id })
    expect(loaded.calls.filter((call) => call.operation === 'model.list')).toHaveLength(3)
    const empty = setup({ ...agents, 'model.list': { data: [] } })
    expect((await empty.service.chatOptions({ folderId: empty.folder.id })).models).toEqual([])
    expect(empty.calls.filter((call) => call.operation === 'model.list')).toHaveLength(8)
  })

  describe('skills', () => {
    const skillList = (...ids: string[]) => ({ data: ids.map((id) => ({ id, name: id, path: `/home/me/${id}.md`, content: 'secret text' })) })
    const agents = { 'agent.list': { data: [{ id: 'build', name: 'Build', mode: 'primary' }] } }

    it('lists the skills of the folder next to the agents, without their text or paths', async () => {
      const { service, folder, calls } = setup({
        ...agents,
        'provider.list': { data: [] },
        'model.list': { data: [] },
        'model.default': { data: null },
        'skill.list': skillList('demo', 'review'),
      })
      const options = await service.chatOptions({ folderId: folder.id })
      expect(options.skills).toEqual([{ id: 'demo', name: 'demo' }, { id: 'review', name: 'review' }])
      expect(JSON.stringify(options)).not.toMatch(/secret text|home\/me\/demo/)
      expect(calls.find((call) => call.operation === 'skill.list')?.request.query).toEqual({ 'location[directory]': '/home/me/app' })
    })

    it('still answers with agents and models when the skills cannot be listed', async () => {
      const { service, folder } = setup({
        ...agents,
        'provider.list': { data: [] },
        'model.list': { data: [{ id: 'model-1', providerID: 'provider-1', name: 'Model' }] },
        'model.default': { data: null },
        'skill.list': new OpenCodeServiceError('Not found', 404),
      })
      const options = await service.chatOptions({ folderId: folder.id })
      expect(options.skills).toEqual([])
      expect(options.agents).toEqual([{ id: 'build', name: 'Build' }])
      expect(options.models).toHaveLength(1)
    })

    it('asks again while a folder that has not loaded yet answers with no skills', async () => {
      const { service, folder, request } = setup({ ...agents, 'provider.list': { data: [] }, 'model.list': { data: [] }, 'model.default': { data: null } })
      const answer = request.getMockImplementation()!
      let attempts = 0
      request.mockImplementation(async (target, operation, req) => {
        if (operation !== 'skill.list') return answer(target, operation, req)
        attempts += 1
        return attempts < 3 ? { data: [] } : skillList('demo')
      })
      expect((await service.chatOptions({ folderId: folder.id })).skills).toEqual([{ id: 'demo', name: 'demo' }])
      expect(attempts).toBe(3)
    })

    it('gives up quietly on a folder that really has none', async () => {
      const { service, folder, calls } = setup({ ...agents, 'provider.list': { data: [] }, 'model.list': { data: [] }, 'model.default': { data: null }, 'skill.list': { data: [] } })
      expect((await service.chatOptions({ folderId: folder.id })).skills).toEqual([])
      expect(calls.filter((call) => call.operation === 'skill.list')).toHaveLength(4)
    })

    it('sends a $skill in a follow-up as a skill, with the text unchanged', async () => {
      const { service, folder, calls } = setup({ 'session.create': { data: { id: 'ses_new' } }, 'skill.list': skillList('demo', 'review') })
      await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
      calls.length = 0
      await service.send({ threadId: 'ses_new', text: 'héllo $demo, then $review please' })
      expect(calls.map((call) => call.operation)).toEqual(['skill.list', 'session.prompt'])
      expect(calls[0]?.request.query).toEqual({ 'location[directory]': '/home/me/app' })
      expect(calls[1]?.request).toEqual({
        params: { sessionID: 'ses_new' },
        body: {
          text: 'héllo $demo, then $review please',
          skills: [
            { id: 'demo', mention: { start: 6, end: 11, text: '$demo' } },
            { id: 'review', mention: { start: 18, end: 25, text: '$review' } },
          ],
        },
      })
      service.stop()
    })

    it('names a skill once even when the message does', async () => {
      const { service, folder, calls } = setup({ 'session.create': { data: { id: 'ses_new' } }, 'skill.list': skillList('demo') })
      await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
      calls.length = 0
      await service.send({ threadId: 'ses_new', text: '$demo and again $demo' })
      expect((calls[1]?.request.body as { skills: unknown[] }).skills).toHaveLength(1)
      service.stop()
    })

    it('leaves $text that is not a known skill alone, and asks nothing when there is no $', async () => {
      const { service, folder, calls } = setup({ 'session.create': { data: { id: 'ses_new' } }, 'skill.list': skillList('demo') })
      await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
      calls.length = 0
      await service.send({ threadId: 'ses_new', text: 'echo $HOME and $nope' })
      expect(calls[1]?.request.body).toEqual({ text: 'echo $HOME and $nope' })
      calls.length = 0
      await service.send({ threadId: 'ses_new', text: 'plain words' })
      expect(calls.map((call) => call.operation)).toEqual(['session.prompt'])
      service.stop()
    })

    it('sends the message as plain text when the skills cannot be listed', async () => {
      const { service, folder, calls } = setup({ 'session.create': { data: { id: 'ses_new' } }, 'skill.list': new OpenCodeServiceError('Unavailable', 503) })
      await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
      calls.length = 0
      await service.send({ threadId: 'ses_new', text: 'use $demo' })
      expect(calls[calls.length - 1]).toEqual({ operation: 'session.prompt', request: { params: { sessionID: 'ses_new' }, body: { text: 'use $demo' } } })
      service.stop()
    })

    it('sends a $skill in the first message of a new thread', async () => {
      const { service, folder, calls } = setup({ 'session.create': { data: { id: 'ses_new' } }, 'skill.list': skillList('demo') })
      await service.create({ folderId: folder.id, text: '$demo go', agent: 'build', model })
      expect(calls.map((call) => call.operation)).toEqual(['session.create', 'skill.list', 'session.prompt'])
      expect(calls[2]?.request.body).toEqual({ text: '$demo go', skills: [{ id: 'demo', mention: { start: 0, end: 5, text: '$demo' } }] })
      service.stop()
    })

    it('lists the skills of the worktree a new thread runs in, because that is where OpenCode checks them', async () => {
      const root = '/home/me/.mde/worktrees/app-abc/1a2b3c4d'
      const worktree = { repository: '/home/me/app', root, branch: 'mde/1a2b3c4d', base: 'origin/main' }
      const worktrees = {
        info: vi.fn(), remove: vi.fn(async () => {}), discard: vi.fn(async () => {}),
        create: vi.fn(async () => ({ directory: root, worktree })),
        list: vi.fn(async () => []), removeRoot: vi.fn(async () => {}), deleteBranch: vi.fn(async () => null), status: vi.fn(),
      }
      const { service, folder, calls } = setup({ 'session.create': { data: { id: 'ses_new' } }, 'skill.list': skillList('demo') }, undefined, worktrees)
      await service.create({ folderId: folder.id, text: '$demo go', agent: 'build', model, worktree: { base: 'origin/main' } })
      expect(calls.find((call) => call.operation === 'skill.list')?.request.query).toEqual({ 'location[directory]': root })
      service.stop()
    })
  })

  describe('MCP servers', () => {
    const listing = (...servers: Array<[string, string, Record<string, unknown>?]>) => ({
      data: servers.map(([name, status, extra]) => ({ name, status: { status, ...extra } })),
    })
    const emit = (service: InboxChatService, type: string, data: Record<string, unknown> = {}) =>
      (service as unknown as { onEvent(event: { type: string; data: Record<string, unknown> }, target: unknown): void }).onEvent({ type, data }, wsl)

    it('lists the servers for the folder’s directory in name order, and asks again every time', async () => {
      const { service, folder, calls } = setup({ 'mcp.list': listing(['demo_math', 'connected'], ['Alpha', 'pending'], ['demo_display', 'disabled']) })
      const first = await service.mcpList({ folderId: folder.id })
      expect(first).toEqual({
        supported: true,
        servers: [
          { name: 'Alpha', status: 'connecting' },
          { name: 'demo_display', status: 'disabled' },
          { name: 'demo_math', status: 'connected' },
        ],
      })
      await service.mcpList({ folderId: folder.id })
      expect(calls.map((call) => call.operation)).toEqual(['mcp.list', 'mcp.list'])
      expect(calls[0]?.request.query).toEqual({ 'location[directory]': '/home/me/app' })
      service.stop()
    })

    it('passes the servers it listed on, so a failed MDE MCP bridge can be connected again', async () => {
      const { service, folder } = setup({ 'mcp.list': listing(['mde', 'failed']) })
      const onMcpServers = vi.fn()
      ;(service as unknown as { dependencies: InboxChatDependencies }).dependencies.onMcpServers = onMcpServers
      await service.mcpList({ folderId: folder.id })
      expect(onMcpServers).toHaveBeenCalledWith(wsl, '/home/me/app', [{ name: 'mde', status: 'failed' }])
      service.stop()
    })

    it('keeps only the name, title and state, and takes secrets out of an error', async () => {
      const { service, folder } = setup({
        'mcp.list': { data: [
          {
            name: 'remote',
            title: 'Remote tools',
            integrationID: 'int_1',
            command: ['node', '/home/me/secret.mjs'],
            environment: { TOKEN: 'abc' },
            status: { status: 'failed', error: 'GET https://user:pw@example.com/mcp?access_token=abcdef failed; see /home/me/.cache/log; Authorization: Bearer abcdef' },
          },
          { name: 'login', status: { status: 'needs_auth', error: 'Sign in' } },
          { name: 'odd', status: { status: 'something-new' } },
          { name: '..', status: { status: 'connected' } },
          { name: 'remote', status: { status: 'connected' } },
        ] },
      })
      const { servers } = await service.mcpList({ folderId: folder.id })
      expect(servers.map((server) => server.name)).toEqual(['login', 'odd', 'remote'])
      expect(servers.find((server) => server.name === 'odd')?.status).toBe('unknown')
      const remote = servers.find((server) => server.name === 'remote')!
      expect(remote).toEqual({ name: 'remote', title: 'Remote tools', status: 'failed', error: expect.any(String) })
      expect(remote.error).not.toMatch(/user:pw|abcdef|access_token=|\/home\/me|int_1/)
      expect(remote.error).toContain('example.com/mcp')
      expect(JSON.stringify(servers)).not.toMatch(/secret\.mjs|TOKEN/)
      service.stop()
    })

    it('asks again while a folder that has not loaded yet lists nothing, but only for the first answer of a place', async () => {
      const { service, folder, request } = setup()
      let asked = 0
      request.mockImplementation(async (_target, operation) => {
        if (operation !== 'mcp.list') return null
        asked += 1
        return asked < 3 ? { data: [] } : listing(['demo_math', 'connected'])
      })
      expect((await service.mcpList({ folderId: folder.id })).servers).toHaveLength(1)
      expect(asked).toBe(3)
      // The place has answered, so a later empty list (every server removed) is believed at once.
      request.mockImplementation(async () => { asked += 1; return { data: [] } })
      asked = 0
      expect(await service.mcpList({ folderId: folder.id })).toEqual({ servers: [], supported: true })
      expect(asked).toBe(1)
      // Another executable means another OpenCode: its first answer is waited for again.
      service.configure('/opt/opencode')
      asked = 0
      await service.mcpList({ folderId: folder.id })
      expect(asked).toBe(6)
      service.stop()
    })

    it('shares the request when several asks arrive together', async () => {
      const { service, folder, calls } = setup({ 'mcp.list': listing(['demo_math', 'connected']) })
      const [a, b] = await Promise.all([service.mcpList({ folderId: folder.id }), service.mcpList({ folderId: folder.id })])
      expect(a).toBe(b)
      expect(calls).toHaveLength(1)
      service.stop()
    })

    it('says an OpenCode without MCP routes is unsupported, but reports other failures', async () => {
      const old = setup({ 'mcp.list': new OpenCodeServiceError('Not found', 404) })
      await expect(old.service.mcpList({ folderId: old.folder.id })).resolves.toEqual({ servers: [], supported: false })
      const missing = setup({ 'mcp.list': new OpenCodeServiceError('No such folder', 404, 'LocationNotFoundError') })
      await expect(missing.service.mcpList({ folderId: missing.folder.id })).rejects.toThrow('No such folder')
      await expect(missing.service.mcpList({ folderId: 'fld_gone' })).rejects.toThrow('no longer in the Inbox')
      old.service.stop()
      missing.service.stop()
    })

    it('opens the event stream so that status changes arrive without a thread', async () => {
      const { service, folder, openEvents } = setup({ 'mcp.list': listing(['demo_math', 'connected']) })
      await service.mcpList({ folderId: folder.id })
      expect(openEvents).toHaveBeenCalledWith(wsl, expect.any(AbortSignal))
      service.stop()
    })

    it('connects a disabled server and disconnects a connected one, in the thread’s directory', async () => {
      const { service, folder, calls, store } = setup({
        'mcp.list': listing(['demo_math', 'connected'], ['context 7', 'disabled']),
        'session.create': { data: { id: 'ses_new' } },
      })
      await service.mcpSetEnabled({ folderId: folder.id, server: 'context 7', enabled: true })
      await service.mcpSetEnabled({ folderId: folder.id, server: 'demo_math', enabled: false })
      expect(calls.filter((call) => call.operation !== 'mcp.list')).toEqual([
        { operation: 'mcp.connect', request: { params: { server: 'context 7' }, query: { 'location[directory]': '/home/me/app' } } },
        { operation: 'mcp.disconnect', request: { params: { server: 'demo_math' }, query: { 'location[directory]': '/home/me/app' } } },
      ])
      await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
      const thread = store.get('ses_new')!
      calls.length = 0
      await service.mcpSetEnabled({ threadId: 'ses_new', server: 'demo_math', enabled: false })
      expect(calls[1]?.request.query).toEqual({ 'location[directory]': thread.directory })
      service.stop()
    })

    it('does nothing for a server that is already in the state asked for', async () => {
      const { service, folder, calls } = setup({ 'mcp.list': listing(['demo_math', 'connected'], ['demo_display', 'disabled'], ['slow', 'pending']) })
      await service.mcpSetEnabled({ folderId: folder.id, server: 'demo_math', enabled: true })
      await service.mcpSetEnabled({ folderId: folder.id, server: 'demo_display', enabled: false })
      await service.mcpSetEnabled({ folderId: folder.id, server: 'slow', enabled: true })
      expect(calls.map((call) => call.operation)).toEqual(['mcp.list', 'mcp.list', 'mcp.list'])
      service.stop()
    })

    it('retries a failed server by connecting it', async () => {
      const { service, folder, calls } = setup({ 'mcp.list': listing(['broken', 'failed', { error: 'exit 1' }]) })
      await service.mcpSetEnabled({ folderId: folder.id, server: 'broken', enabled: true })
      expect(calls.at(-1)?.operation).toBe('mcp.connect')
      service.stop()
    })

    it('only touches servers OpenCode lists, and leaves one that waits for a sign-in alone', async () => {
      const { service, folder, calls } = setup({ 'mcp.list': listing(['login', 'needs_auth', { error: 'Sign in' }], ['odd', 'something-new']) })
      await expect(service.mcpSetEnabled({ folderId: folder.id, server: 'gone', enabled: true })).rejects.toThrow('not configured any more')
      await expect(service.mcpSetEnabled({ folderId: folder.id, server: 'login', enabled: true })).rejects.toThrow('sign-in')
      await expect(service.mcpSetEnabled({ folderId: folder.id, server: 'odd', enabled: false })).rejects.toThrow('does not know')
      expect(calls.every((call) => call.operation === 'mcp.list')).toBe(true)
      service.stop()
    })

    it('tells a vanished server from an OpenCode that cannot toggle', async () => {
      const gone = setup({ 'mcp.list': listing(['demo_math', 'connected']), 'mcp.disconnect': new OpenCodeServiceError('x', 404, 'McpServerNotFoundError') })
      await expect(gone.service.mcpSetEnabled({ folderId: gone.folder.id, server: 'demo_math', enabled: false })).rejects.toThrow('not configured any more')
      const old = setup({ 'mcp.list': listing(['demo_math', 'connected']), 'mcp.disconnect': new OpenCodeServiceError('Not found', 404) })
      await expect(old.service.mcpSetEnabled({ folderId: old.folder.id, server: 'demo_math', enabled: false })).rejects.toThrow('Update OpenCode')
      const down = setup({ 'mcp.list': listing(['demo_math', 'connected']), 'mcp.disconnect': new OpenCodeServiceError('Boom', 500) })
      await expect(down.service.mcpSetEnabled({ folderId: down.folder.id, server: 'demo_math', enabled: false })).rejects.toThrow('Boom')
      for (const each of [gone, old, down]) each.service.stop()
    })

    it('passes MCP changes on without any thread, and ignores the ones that change nothing visible', () => {
      const { service, events } = setup()
      emit(service, 'mcp.status.changed', { server: 'demo_math' })
      emit(service, 'mcp.tools.changed', { server: 'demo_math' })
      emit(service, 'mcp.resources.changed', { server: 'demo_math' })
      expect(events).toEqual([{ type: 'mcp', target: wsl }, { type: 'mcp', target: wsl }])
      service.stop()
    })

    it('refuses where the Inbox is unavailable', async () => {
      const { service, folder, disable, calls } = setup()
      disable()
      await expect(service.mcpList({ folderId: folder.id })).rejects.toThrow('only available')
      await expect(service.mcpSetEnabled({ folderId: folder.id, server: 'demo_math', enabled: false })).rejects.toThrow('only available')
      expect(calls).toEqual([])
    })
  })

  it('creates a session in the folder, records it, and sends the first message', async () => {
    const { service, store, folder, calls, openEvents } = setup({ 'session.create': { data: { id: 'ses_new', title: 'New session' } } })
    const thread = await service.create({ folderId: folder.id, text: 'Fix the login', agent: 'plan', model })
    expect(calls.map((call) => call.operation)).toEqual(['session.create', 'session.prompt'])
    expect(calls[0]?.request.body).toEqual({
      agent: 'plan', model: { id: 'model-1', providerID: 'provider-1' }, location: { directory: '/home/me/app' },
    })
    expect(calls[1]?.request).toEqual({ params: { sessionID: 'ses_new' }, body: { text: 'Fix the login' } })
    expect(thread).toMatchObject({ id: 'ses_new', title: 'New session', folderId: 'fld_abc', status: 'working' })
    expect(store.composer()).toEqual({ folderId: 'fld_abc', agent: 'plan', model })
    expect(openEvents).toHaveBeenCalledWith(wsl, expect.any(AbortSignal))
    service.stop()
  })

  it('settles a new thread whose first message failed', async () => {
    const { service, store, folder } = setup({
      'session.create': { data: { id: 'ses_new' } },
      'session.prompt': new Error('Model unavailable'),
    })
    await expect(service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })).rejects.toThrow('Model unavailable')
    expect(store.get('ses_new')?.status).toBe('idle')
    service.stop()
  })

  it('refuses to start threads where the Inbox is unavailable or with an empty message', async () => {
    const { service, folder, disable } = setup()
    await expect(service.create({ folderId: folder.id, text: '   ', agent: 'build', model })).rejects.toThrow('Type a message first.')
    disable()
    await expect(service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })).rejects.toThrow('only available on macOS')
  })

  it('switches agent and model only when they changed, then sends', async () => {
    const { service, folder, calls } = setup({
      'session.create': { data: { id: 'ses_new' } },
      'session.get': { data: { id: 'ses_new', agent: 'build', model: { id: 'model-1', providerID: 'provider-1' } } },
    })
    await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
    calls.length = 0
    await service.send({ threadId: 'ses_new', text: 'Plan it', agent: 'plan', model })
    expect(calls.map((call) => call.operation)).toEqual(['session.get', 'session.switchAgent', 'session.prompt'])
    expect(calls[1]?.request.body).toEqual({ agent: 'plan' })
    calls.length = 0
    await service.send({ threadId: 'ses_new', text: 'Go' })
    expect(calls.map((call) => call.operation)).toEqual(['session.prompt'])
    await expect(service.send({ threadId: 'ses_unknown', text: 'Go' })).rejects.toThrow('no longer in the Inbox')
    service.stop()
  })

  it('loads the newest page with the running state, and older pages by cursor', async () => {
    const { service, folder, calls } = setup({
      'session.create': { data: { id: 'ses_new' } },
      'session.message.list': {
        data: Array.from({ length: 50 }, (_, index) => ({ id: `msg_${50 - index}`, type: 'user', text: 'Hi', time: { created: 50 - index } })),
        cursor: { next: 'older-1' },
      },
      'session.active': { data: { ses_new: { type: 'running' } } },
    })
    await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
    calls.length = 0
    const page = await service.messages({ threadId: 'ses_new' })
    expect(page.messages).toHaveLength(50)
    expect(page.messages[0]).toEqual({ kind: 'user', id: 'msg_1', time: 1, text: 'Hi' })
    expect(page).toMatchObject({ older: 'older-1', running: true })
    expect(calls.find((call) => call.operation === 'session.message.list')?.request.query).toEqual({ limit: '50', order: 'desc' })
    calls.length = 0
    await service.messages({ threadId: 'ses_new', cursor: 'older-1' })
    // An older page needs neither the running state's session lookup nor the thread's totals again.
    expect(calls.map((call) => call.operation)).toEqual(['session.message.list', 'session.active'])
    expect(calls[0]?.request.query).toEqual({ limit: '50', cursor: 'older-1' })
    service.stop()
  })

  describe('subagent models', () => {
    const message = {
      id: 'msg_agents', type: 'assistant', agent: 'build', model: { id: 'parent-model', providerID: 'provider-1' },
      content: ['call_a', 'call_b'].map((id) => ({
        type: 'tool', id, name: 'subagent',
        state: { status: 'running', input: { agent: 'explore' }, metadata: { sessionID: 'ses_child' } },
      })),
    }
    const start = async () => {
      const context = setup({
        'session.create': { data: { id: 'ses_new' } },
        'session.message.list': { data: [message] },
        'session.active': { data: {} },
      })
      await context.service.create({ folderId: context.folder.id, text: 'Hi', agent: 'build', model })
      return context
    }
    const parts = (page: Awaited<ReturnType<InboxChatService['messages']>>) => page.messages.flatMap((entry) => entry.kind === 'assistant' ? entry.parts : [])

    it('reads the child model and variant once per page, and refreshes after a model switch', async () => {
      const { service, request, events, store } = await start()
      const previous = request.getMockImplementation()!
      let selected = { id: 'child-model', providerID: 'provider-2', variant: 'high' }
      request.mockImplementation(async (target, operation, input) => {
        if (operation === 'session.get' && input?.params?.sessionID === 'ses_child') {
          return { data: { id: 'ses_child', parentID: 'ses_new', model: selected } }
        }
        return previous(target, operation, input)
      })
      service.subscribe('ses_new')
      const child = { sessionId: 'ses_child', model: { id: 'child-model', providerId: 'provider-2', variant: 'high' } }
      expect(parts(await service.messages({ threadId: 'ses_new' }))).toEqual([
        expect.objectContaining({ subagent: child }), expect.objectContaining({ subagent: child }),
      ])
      const childReads = request.mock.calls.filter(([, operation, input]) => operation === 'session.get' && input?.params?.sessionID === 'ses_child')
      expect(childReads).toHaveLength(1)
      expect(childReads[0]?.[2]?.timeoutMs).toBe(2_000)
      expect(store.get('ses_child')).toBeUndefined()
      const emit = (target = wsl) => (service as unknown as { onEvent(event: { type: string; data: Record<string, unknown> }, target: typeof wsl): void })
        .onEvent({ type: 'session.model.selected', data: { sessionID: 'ses_child' } }, target)
      emit({ kind: 'wsl', distro: 'Other' })
      expect(events).toEqual([])
      selected = { ...selected, id: 'different-model' }
      emit()
      expect(events).toEqual([{ type: 'messages', threadId: 'ses_new' }])
      expect(parts(await service.messages({ threadId: 'ses_new', cursor: 'older-1' }))[0])
        .toMatchObject({ subagent: { model: { id: 'different-model' } } })
      service.unsubscribe('ses_new')
      events.length = 0
      emit()
      expect(events).toEqual([])
      service.stop()
    })

    const runningCall = (id: string, description: string) => ({
      type: 'tool', id, name: 'subagent',
      state: { status: 'running', input: { agent: 'explore', description }, metadata: {} },
    })
    const startRunning = async (answers: Record<string, unknown>) => {
      const context = setup({
        'session.create': { data: { id: 'ses_new' } },
        'session.message.list': { data: [{ ...message, content: [runningCall('call_a', 'Look around'), runningCall('call_b', 'Same')] }] },
        'session.active': { data: {} },
        ...answers,
      })
      await context.service.create({ folderId: context.folder.id, text: 'Hi', agent: 'build', model })
      return context
    }

    it('learns a running subagent’s session from OpenCode’s progress event and shows its model', async () => {
      const { service, request, events } = await startRunning({ 'session.children': { data: [] } })
      const previous = request.getMockImplementation()!
      request.mockImplementation(async (target, operation, input) => {
        if (operation === 'session.get' && input?.params?.sessionID === 'ses_child') {
          return { data: { id: 'ses_child', parentID: 'ses_new', model: { id: 'child-model', providerID: 'p' } } }
        }
        return previous(target, operation, input)
      })
      service.subscribe('ses_new')
      expect(parts(await service.messages({ threadId: 'ses_new' }))[0]).not.toHaveProperty('subagent')
      const onEvent = (service as unknown as { onEvent(event: { type: string; data: Record<string, unknown> }, target: typeof wsl): void }).onEvent.bind(service)
      onEvent({ type: 'session.tool.progress', data: { sessionID: 'ses_new', id: 'call_a', metadata: { sessionID: 'ses_bad id' } } }, wsl)
      onEvent({ type: 'session.tool.progress', data: { sessionID: 'ses_new', id: 'call_a', metadata: { sessionID: 'ses_child', status: 'running' } } }, wsl)
      expect(events.at(-1)).toEqual({ type: 'messages', threadId: 'ses_new' })
      const page = parts(await service.messages({ threadId: 'ses_new' }))
      expect(page[0]).toMatchObject({ subagent: { sessionId: 'ses_child', model: { id: 'child-model', providerId: 'p' } } })
      expect(page[1]).not.toHaveProperty('subagent')
      service.unsubscribe('ses_new')
      service.subscribe('ses_new')
      expect(parts(await service.messages({ threadId: 'ses_new' }))[0]).not.toHaveProperty('subagent')
      service.stop()
    })

    it('finds a running subagent opened mid-run by the child session titled with its description', async () => {
      const { service, request } = await startRunning({
        'session.children': {
          data: [
            { id: 'ses_look', parentID: 'ses_new', title: 'Look around', model: { id: 'child-model', providerID: 'p', variant: 'high' } },
            { id: 'ses_same1', parentID: 'ses_new', title: 'Same', model: { id: 'm', providerID: 'p' } },
            { id: 'ses_same2', parentID: 'ses_new', title: 'Same', model: { id: 'm', providerID: 'p' } },
            { id: 'ses_stray', parentID: 'ses_other', title: 'Look around', model: { id: 'm', providerID: 'p' } },
          ],
        },
      })
      const page = parts(await service.messages({ threadId: 'ses_new' }))
      expect(page[0]).toMatchObject({ subagent: { sessionId: 'ses_look', model: { id: 'child-model', providerId: 'p', variant: 'high' } } })
      // Two children carry the same description, so neither can be told to be this call's.
      expect(page[1]).not.toHaveProperty('subagent')
      const listing = request.mock.calls.find(([, operation]) => operation === 'session.children')
      expect(listing?.[2]).toMatchObject({ query: { parentID: 'ses_new' } })
      service.stop()
    })

    it('still loads the conversation when the child sessions cannot be listed', async () => {
      const { service, request } = await startRunning({})
      const previous = request.getMockImplementation()!
      request.mockImplementation(async (target, operation, input) => {
        if (operation === 'session.children') throw new Error('No listing')
        return previous(target, operation, input)
      })
      expect(parts(await service.messages({ threadId: 'ses_new' }))).toHaveLength(2)
      service.stop()
    })

    it.each([
      new Error('Child session unavailable'),
      null,
      { data: { id: 'ses_child', parentID: 'ses_other', model: { id: 'wrong', providerID: 'p' } } },
      { data: { id: 'ses_other', parentID: 'ses_new', model: { id: 'wrong', providerID: 'p' } } },
      { data: { id: 'ses_child', parentID: 'ses_new', model: { id: 'malformed' } } },
    ])('keeps the conversation when the child cannot supply a confirmed model (%j)', async (answer) => {
      const { service, request } = await start()
      const previous = request.getMockImplementation()!
      request.mockImplementation(async (target, operation, input) => {
        if (operation === 'session.get' && input?.params?.sessionID === 'ses_child') {
          if (answer instanceof Error) throw answer
          return answer
        }
        return previous(target, operation, input)
      })
      const page = await service.messages({ threadId: 'ses_new' })
      expect(parts(page)).toHaveLength(2)
      expect(parts(page)[0]).toMatchObject({ subagent: { sessionId: 'ses_child' } })
      expect(parts(page)[0]).not.toHaveProperty('subagent.model')
      service.stop()
    })
  })

  it('adds the thread totals to the newest page only, and still loads without them', async () => {
    const totals = { cost: 0.42, tokens: { input: 1200, output: 300, reasoning: 50, cache: { read: 9000, write: 100 } } }
    const withTotals = setup({
      'session.create': { data: { id: 'ses_new' } },
      'session.message.list': { data: [], cursor: { next: 'older-1' } },
      'session.active': { data: {} },
      'session.get': { data: { id: 'ses_new', ...totals } },
    })
    await withTotals.service.create({ folderId: withTotals.folder.id, text: 'Hi', agent: 'build', model })
    expect(await withTotals.service.messages({ threadId: 'ses_new' })).toMatchObject({
      usage: { cost: 0.42, tokens: { input: 1200, output: 300, reasoning: 50, cacheRead: 9000, cacheWrite: 100 } },
    })
    expect(await withTotals.service.messages({ threadId: 'ses_new', cursor: 'older-1' })).not.toHaveProperty('usage')
    withTotals.service.stop()

    const failing = setup({
      'session.create': { data: { id: 'ses_new' } },
      'session.message.list': { data: [] },
      'session.active': { data: {} },
      'session.get': new Error('gone'),
    })
    await failing.service.create({ folderId: failing.folder.id, text: 'Hi', agent: 'build', model })
    const { timing, ...page } = await failing.service.messages({ threadId: 'ses_new' })
    expect(page).toEqual({ messages: [], older: null, running: false })
    expect(timing).toEqual({ held: expect.any(Number), conversation: expect.any(Number), subagents: expect.any(Number) })
    expect(await failing.service.messages({ threadId: 'ses_new', cursor: 'older-1' })).not.toHaveProperty('timing')
    failing.service.stop()
  })

  it('reports a staged revert with the newest page only, and says none when OpenCode has none', async () => {
    const revert = {
      messageID: 'msg_3',
      snapshot: 'abc',
      files: [{ file: 'src/a.ts', patch: 'diff --git a/src/a.ts b/src/a.ts', additions: 2, deletions: 1, status: 'modified' }],
    }
    const staged = setup({
      'session.create': { data: { id: 'ses_new' } },
      'session.message.list': { data: [], cursor: { next: 'older-1' } },
      'session.active': { data: {} },
      'session.get': { data: { id: 'ses_new', revert } },
    })
    await staged.service.create({ folderId: staged.folder.id, text: 'Hi', agent: 'build', model })
    expect(await staged.service.messages({ threadId: 'ses_new' })).toMatchObject({
      revert: { messageId: 'msg_3', files: [{ path: 'src/a.ts', status: 'modified', additions: 2, deletions: 1 }] },
    })
    // The diff stays in OpenCode; and an older page neither asks nor answers.
    expect(JSON.stringify(await staged.service.messages({ threadId: 'ses_new' }))).not.toContain('diff --git')
    expect(await staged.service.messages({ threadId: 'ses_new', cursor: 'older-1' })).not.toHaveProperty('revert')
    staged.service.stop()

    const none = setup({
      'session.create': { data: { id: 'ses_new' } },
      'session.message.list': { data: [] },
      'session.active': { data: {} },
      'session.get': { data: { id: 'ses_new' } },
    })
    await none.service.create({ folderId: none.folder.id, text: 'Hi', agent: 'build', model })
    expect(await none.service.messages({ threadId: 'ses_new' })).toHaveProperty('revert', null)
    none.service.stop()
  })

  it('refetches the conversation when a revert is staged, redone or made permanent', async () => {
    const { service, folder, events } = setup({ 'session.create': { data: { id: 'ses_new' } } })
    await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
    service.subscribe('ses_new')
    const emit = (type: string, data: Record<string, unknown>) =>
      (service as unknown as { onEvent(event: { type: string; data: Record<string, unknown> }): void }).onEvent({ type, data })
    emit('session.revert.staged', { sessionID: 'ses_new', revert: { messageID: 'msg_3', files: [] } })
    emit('session.revert.cleared', { sessionID: 'ses_new' })
    emit('session.revert.committed', { sessionID: 'ses_new', to: 'msg_3' })
    emit('session.revert.staged', { sessionID: 'ses_other', revert: { messageID: 'msg_3', files: [] } })
    expect(events).toEqual([
      { type: 'messages', threadId: 'ses_new' },
      { type: 'messages', threadId: 'ses_new' },
      { type: 'messages', threadId: 'ses_new' },
    ])
    service.stop()
  })

  describe('messages held for the agent', () => {
    /** An item of the session inbox, as the service sends it. */
    const inboxItem = (id: string, text: string, delivery: 'steer' | 'queue' = 'steer', type = 'user') =>
      ({ id, sessionID: 'ses_new', time: { created: 7 }, type, delivery, payload: { text } })
    const emit = (service: InboxChatService, type: string, data: Record<string, unknown>) =>
      (service as unknown as { onEvent(event: { type: string; data: Record<string, unknown> }): void }).onEvent({ type, data })

    it('adds what the service holds to the newest page, after reading it, and not to older pages', async () => {
      const { service, folder, calls } = setup({
        'session.create': { data: { id: 'ses_new' } },
        'session.message.list': { data: [{ id: 'msg_1', type: 'user', text: 'Hi', time: { created: 1 } }], cursor: { next: 'older-1' } },
        'session.active': { data: {} },
        'session.inbox.list': { data: [inboxItem('msg_p1', 'Also add a test'), inboxItem('msg_p2', 'Then lint', 'queue'), inboxItem('msg_p3', 'Agent note', 'steer', 'synthetic')] },
      })
      await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
      calls.length = 0
      const page = await service.messages({ threadId: 'ses_new' })
      expect(page.pending).toEqual([
        { id: 'msg_p1', delivery: 'steer', message: { kind: 'user', id: 'msg_p1', time: 7, text: 'Also add a test' } },
        { id: 'msg_p2', delivery: 'queue', message: { kind: 'user', id: 'msg_p2', time: 7, text: 'Then lint' } },
      ])
      // The inbox first: a message delivered between the two reads is then in both, never in neither.
      const operations = calls.map((call) => call.operation)
      expect(operations[0]).toBe('session.inbox.list')
      expect(operations.indexOf('session.inbox.list')).toBeLessThan(operations.indexOf('session.message.list'))
      expect(calls[0]?.request).toEqual({ params: { sessionID: 'ses_new' } })
      calls.length = 0
      const older = await service.messages({ threadId: 'ses_new', cursor: 'older-1' })
      expect(older).not.toHaveProperty('pending')
      expect(calls.map((call) => call.operation)).not.toContain('session.inbox.list')
      service.stop()
    })

    it('says an empty inbox is empty, and an inbox it could not read is unknown', async () => {
      const read = (answer: unknown) => {
        const { service, folder } = setup({
          'session.create': { data: { id: 'ses_new' } },
          'session.message.list': { data: [{ id: 'msg_1', type: 'user', text: 'Hi', time: { created: 1 } }] },
          'session.active': { data: {} },
          'session.inbox.list': answer,
        })
        return service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model }).then(() => service.messages({ threadId: 'ses_new' }))
      }
      expect((await read({ data: [] })).pending).toEqual([])
      // The conversation still loads when the inbox answers with something else, or does not answer.
      for (const answer of [null, { data: 'no' }, new OpenCodeServiceError('Not found', 404), new Error('The OpenCode service sent an invalid answer.')]) {
        const page = await read(answer)
        expect(page.messages).toHaveLength(1)
        expect(page).not.toHaveProperty('pending')
      }
    })

    it('returns the message as OpenCode took it, so that a busy agent\'s holding of it can be shown', async () => {
      const { service, folder, calls } = setup({
        'session.create': { data: { id: 'ses_new' } },
        'session.prompt': { data: inboxItem('msg_p1', 'Also add a test') },
      })
      await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
      calls.length = 0
      await expect(service.send({ threadId: 'ses_new', text: 'Also add a test' })).resolves.toEqual({
        id: 'msg_p1', delivery: 'steer', message: { kind: 'user', id: 'msg_p1', time: 7, text: 'Also add a test' },
      })
      // Left alone, the way of delivery is the service's to choose; nothing about it is sent.
      expect(calls.map((call) => call.operation)).toEqual(['session.prompt'])
      expect(calls[0]?.request.body).toEqual({ text: 'Also add a test' })
      service.stop()
    })

    it('sends the chosen way of delivery with the prompt, along with the rest of it', async () => {
      const { service, folder, calls } = setup({
        'session.create': { data: { id: 'ses_new' } },
        'session.prompt': { data: inboxItem('msg_p1', 'Then lint', 'queue') },
      })
      await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
      for (const delivery of ['queue', 'steer'] as const) {
        calls.length = 0
        const held = await service.send({ threadId: 'ses_new', text: 'Then lint', delivery })
        expect(calls.map((call) => call.operation)).toEqual(['session.prompt'])
        expect(calls[0]?.request.body).toEqual({ text: 'Then lint', delivery })
        expect(held).toMatchObject({ id: 'msg_p1', delivery: 'queue' })
      }
      service.stop()
    })

    it('does not send a way of delivery with the first message of a thread', async () => {
      const { service, folder, calls } = setup({ 'session.create': { data: { id: 'ses_new' } } })
      await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
      const prompt = calls.find((call) => call.operation === 'session.prompt')
      expect(prompt?.request.body).toEqual({ text: 'Hi' })
      service.stop()
    })

    it('still sends when the answer to the prompt cannot be read', async () => {
      const { service, folder } = setup({ 'session.create': { data: { id: 'ses_new' } }, 'session.prompt': null })
      await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
      await expect(service.send({ threadId: 'ses_new', text: 'Hello' })).resolves.toBeNull()
      service.stop()
    })

    it('takes a held message back with one DELETE on the recorded session and message', async () => {
      const { service, folder, calls, disable } = setup({ 'session.create': { data: { id: 'ses_new' } } })
      await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
      calls.length = 0
      await service.discardPending({ threadId: 'ses_new', messageId: 'msg_p1' })
      expect(calls).toEqual([{ operation: 'session.inbox.cancel', request: { params: { sessionID: 'ses_new', inboxID: 'msg_p1' } } }])
      // A thread the Inbox does not hold is not the service's to ask about, and neither is any when the Inbox is off.
      await expect(service.discardPending({ threadId: 'ses_unknown', messageId: 'msg_p1' })).rejects.toThrow()
      disable()
      calls.length = 0
      await expect(service.discardPending({ threadId: 'ses_new', messageId: 'msg_p1' })).rejects.toThrow()
      expect(calls).toEqual([])
      service.stop()
    })

    it('switches how a held message is delivered with one PATCH on the recorded session and message', async () => {
      const { service, folder, calls, disable } = setup({ 'session.create': { data: { id: 'ses_new' } } })
      await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
      calls.length = 0
      await service.setDelivery({ threadId: 'ses_new', messageId: 'msg_p1', delivery: 'queue' })
      await service.setDelivery({ threadId: 'ses_new', messageId: 'msg_p1', delivery: 'steer' })
      expect(calls).toEqual([
        { operation: 'session.inbox.update', request: { params: { sessionID: 'ses_new', inboxID: 'msg_p1' }, body: { delivery: 'queue' } } },
        { operation: 'session.inbox.update', request: { params: { sessionID: 'ses_new', inboxID: 'msg_p1' }, body: { delivery: 'steer' } } },
      ])
      await expect(service.setDelivery({ threadId: 'ses_unknown', messageId: 'msg_p1', delivery: 'queue' })).rejects.toThrow()
      disable()
      calls.length = 0
      await expect(service.setDelivery({ threadId: 'ses_new', messageId: 'msg_p1', delivery: 'queue' })).rejects.toThrow()
      expect(calls).toEqual([])
      service.stop()
    })

    it('gives the reason, that the agent may have taken the message up, when the service refuses the switch, and passes other failures on', async () => {
      const refused = setup({
        'session.create': { data: { id: 'ses_new' } },
        'session.inbox.update': new OpenCodeServiceError('Pending input cannot change to queue: msg_p1', 409, 'ConflictError'),
      })
      await refused.service.create({ folderId: refused.folder.id, text: 'Hi', agent: 'build', model })
      const failure = await refused.service.setDelivery({ threadId: 'ses_new', messageId: 'msg_p1', delivery: 'queue' }).catch((error: Error) => error)
      expect(failure).toBeInstanceOf(Error)
      expect((failure as Error).message).toBe('the agent may already have taken it up.')
      // The service's own wording, with its ID, is not what the reader sees.
      expect((failure as Error).message).not.toContain('msg_p1')
      refused.service.stop()
      const down = setup({
        'session.create': { data: { id: 'ses_new' } },
        'session.inbox.update': new OpenCodeServiceError('Session not found', 404, 'SessionNotFoundError'),
      })
      await down.service.create({ folderId: down.folder.id, text: 'Hi', agent: 'build', model })
      await expect(down.service.setDelivery({ threadId: 'ses_new', messageId: 'msg_p1', delivery: 'queue' })).rejects.toThrow('Session not found')
      down.service.stop()
    })

    describe('side chats', () => {
      const ask = { threadId: 'ses_new', chatId: 'chat-1' }
      const asking = async (responses: Parameters<typeof setup>[0] = {}) => {
        const sideChats = new SideChats(memoryDatabase(['ses_new']))
        const context = setup({ 'session.create': { data: { id: 'ses_new' } }, 'session.generate': { data: { text: 'Because.' } }, ...responses }, undefined, undefined, undefined, undefined, sideChats)
        await context.service.create({ folderId: context.folder.id, text: 'Hi', agent: 'build', model })
        context.calls.length = 0
        return { ...context, sideChats, bodies: () => context.calls.filter((call) => call.operation === 'session.generate').map((call) => call.request.body as { prompt: string; files?: unknown[] }) }
      }

      it('asks the session for text with the question behind OpenCode\'s side-question preamble, and returns the answer trimmed', async () => {
        const { service, calls } = await asking({ 'session.generate': { data: { text: '\n  **SQLite**, because it needs no server.  \n' } } })
        await expect(service.askSideChat({ ...ask, question: '  Why SQLite?\nAnd the index?  ', messageId: 'msg_2', sourceId: 'msg_1' })).resolves.toMatchObject({
          chatId: 'chat-1', question: 'Why SQLite?\nAnd the index?', answer: '**SQLite**, because it needs no server.', messageId: 'msg_2', sourceId: 'msg_1',
        })
        // The question never touches the conversation: no prompt, no message, no interrupt.
        expect(calls).toEqual([{
          operation: 'session.generate',
          request: { params: { sessionID: 'ses_new' }, body: { prompt: `${SIDE_PREAMBLE}\nWhy SQLite?\nAnd the index?` }, timeoutMs: SIDE_TIMEOUT_MS, signal: expect.any(AbortSignal) },
        }])
        service.stop()
      })

      it('goes on from what was said in the same side chat, and from nothing said in another', async () => {
        const { service, bodies } = await asking()
        await service.askSideChat({ ...ask, question: 'Why SQLite?' })
        await service.askSideChat({ ...ask, chatId: 'chat-2', question: 'What is left?' })
        await service.askSideChat({ ...ask, question: 'And the index?' })
        const [first, other, second] = bodies()
        expect(first!.prompt).not.toContain('<side-chat>')
        expect(other!.prompt).not.toContain('Why SQLite?')
        expect(second!.prompt).toMatch(/Why SQLite\?[^]*Because\.[^]*And the index\?$/)
        expect(second!.prompt).not.toContain('What is left?')
        expect(service.sideTurns({ threadId: 'ses_new' }).map((turn) => turn.question)).toEqual(['Why SQLite?', 'What is left?', 'And the index?'])
        service.stop()
      })

      it('attaches the project files a question names, and still has them for the next one', async () => {
        const { service, bodies } = await asking({ 'fs.find': { data: [{ path: 'src/a.ts', type: 'file' }] } })
        await service.askSideChat({ ...ask, question: 'What does @src/a.ts do, @alice?' })
        await service.askSideChat({ ...ask, question: 'And why?' })
        const file = { uri: 'file:///home/me/app/src/a.ts', name: 'src/a.ts' }
        expect(bodies().map((body) => body.files)).toEqual([[file], [file]])
        service.stop()
      })

      it('stops an answer, keeps nothing of it, and takes the next question at once', async () => {
        const context = await asking()
        const answer = context.request.getMockImplementation()!
        let signal: AbortSignal | undefined
        context.request.mockImplementationOnce((_target, _operation, request) => new Promise((_resolve, reject) => {
          signal = request!.signal
          signal!.addEventListener('abort', () => reject(new DOMException('Stopped', 'AbortError')))
        }))
        const stopped = context.service.askSideChat({ ...ask, question: 'Why?' })
        await vi.waitFor(() => expect(signal).toBeDefined())
        await expect(context.service.askSideChat({ ...ask, question: 'Twice?' })).rejects.toThrow('still being answered')
        context.service.stopSideChat(ask)
        context.request.mockImplementation(answer)
        const next = context.service.askSideChat({ ...ask, question: 'Better?' })
        await expect(stopped).resolves.toBeNull()
        await expect(next).resolves.toMatchObject({ question: 'Better?' })
        expect(context.sideChats.list('ses_new').map((turn) => turn.question)).toEqual(['Better?'])
        context.service.stop()
      })

      it('deletes a side chat with the answer it is waiting for', async () => {
        const context = await asking()
        await context.service.askSideChat({ ...ask, question: 'Why?' })
        let resolve: (value: unknown) => void = () => undefined
        context.request.mockImplementationOnce(() => new Promise((done) => { resolve = done }))
        const late = context.service.askSideChat({ ...ask, question: 'And then?' })
        await vi.waitFor(() => expect(context.request).toHaveBeenLastCalledWith(expect.anything(), 'session.generate', expect.anything()))
        await Promise.resolve()
        context.service.deleteSideChat(ask)
        resolve({ data: { text: 'Too late.' } })
        await expect(late).resolves.toBeNull()
        expect(context.sideChats.list('ses_new')).toEqual([])
        context.service.stop()
      })

      it('tells the model not to use tools or act, and gives it more time than a read of the service', () => {
        expect(SIDE_PREAMBLE).toMatch(/side question/)
        expect(SIDE_PREAMBLE).toMatch(/Do not call any tools and do not take any actions\./)
        expect(SIDE_TIMEOUT_MS).toBeGreaterThan(SERVICE_REQUEST_TIMEOUT_MS)
      })

      it('refuses an empty question, a thread the Inbox does not hold, and every question when the Inbox is off, without asking the service', async () => {
        const { service, folder, calls, disable } = setup({ 'session.create': { data: { id: 'ses_new' } }, 'session.generate': { data: { text: 'x' } } })
        await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
        calls.length = 0
        await expect(service.askSideChat({ ...ask, question: ' \n ' })).rejects.toThrow('Ask a question.')
        await expect(service.askSideChat({ ...ask, threadId: 'ses_unknown', question: 'Why?' })).rejects.toThrow()
        disable()
        await expect(service.askSideChat({ ...ask, question: 'Why?' })).rejects.toThrow()
        expect(calls).toEqual([])
        service.stop()
      })

      it('says so when the model answers with nothing, and when the answer is not one', async () => {
        const empty = setup({ 'session.create': { data: { id: 'ses_new' } }, 'session.generate': { data: { text: ' \n ' } } })
        await empty.service.create({ folderId: empty.folder.id, text: 'Hi', agent: 'build', model })
        await expect(empty.service.askSideChat({ ...ask, question: 'Why?' })).rejects.toThrow('OpenCode gave no answer')
        empty.service.stop()
        for (const answer of [null, {}, { data: null }, { data: { text: 7 } }, { data: [] }]) {
          const odd = setup({ 'session.create': { data: { id: 'ses_new' } }, 'session.generate': answer })
          await odd.service.create({ folderId: odd.folder.id, text: 'Hi', agent: 'build', model })
          await expect(odd.service.askSideChat({ ...ask, question: 'Why?' })).rejects.toThrow('MDE does not understand')
          odd.service.stop()
        }
      })

      it('says to update OpenCode when the service has no such route, and passes on any other refusal as it is', async () => {
        const old = setup({ 'session.create': { data: { id: 'ses_new' } }, 'session.generate': new OpenCodeServiceError('OpenCode answered with status 404.', 404) })
        await old.service.create({ folderId: old.folder.id, text: 'Hi', agent: 'build', model })
        await expect(old.service.askSideChat({ ...ask, question: 'Why?' })).rejects.toThrow('Update OpenCode and try again')
        old.service.stop()
        const gone = setup({ 'session.create': { data: { id: 'ses_new' } }, 'session.generate': new OpenCodeServiceError('Session not found: ses_new', 404, 'SessionNotFoundError') })
        await gone.service.create({ folderId: gone.folder.id, text: 'Hi', agent: 'build', model })
        await expect(gone.service.askSideChat({ ...ask, question: 'Why?' })).rejects.toThrow('Session not found')
        gone.service.stop()
        const down = setup({ 'session.create': { data: { id: 'ses_new' } }, 'session.generate': new OpenCodeServiceError('No model is available.', 503, 'ServiceUnavailableError') })
        await down.service.create({ folderId: down.folder.id, text: 'Hi', agent: 'build', model })
        await expect(down.service.askSideChat({ ...ask, question: 'Why?' })).rejects.toThrow('No model is available.')
        down.service.stop()
      })
    })

    describe('next-message suggestions', () => {
      it('asks the session for text behind the suggestion preamble only, and returns the cleaned guess', async () => {
        const { service, folder, calls } = setup({
          'session.create': { data: { id: 'ses_new' } },
          'session.generate': { data: { text: '\n  "Run the tests."  \n' } },
        })
        await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
        calls.length = 0
        await expect(service.suggest({ threadId: 'ses_new' })).resolves.toEqual({ text: 'Run the tests.' })
        // Nothing is added to the conversation: one generate, no prompt, no interrupt.
        expect(calls).toEqual([{
          operation: 'session.generate',
          request: { params: { sessionID: 'ses_new' }, body: { prompt: SUGGEST_PREAMBLE }, timeoutMs: SUGGEST_TIMEOUT_MS },
        }])
        service.stop()
      })

      it('gives null when the model has nothing to suggest, and refuses an unknown thread or a disabled Inbox without asking', async () => {
        const { service, folder, calls, disable } = setup({ 'session.create': { data: { id: 'ses_new' } }, 'session.generate': { data: { text: 'NONE' } } })
        await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
        await expect(service.suggest({ threadId: 'ses_new' })).resolves.toEqual({ text: null })
        calls.length = 0
        await expect(service.suggest({ threadId: 'ses_unknown' })).rejects.toThrow()
        disable()
        await expect(service.suggest({ threadId: 'ses_new' })).rejects.toThrow()
        expect(calls).toEqual([])
        service.stop()
      })
    })

    describe('compaction', () => {
      it('asks the service to compact the session, to wait for the agent if it is busy, and does nothing else', async () => {
        const { service, folder, calls } = setup({ 'session.create': { data: { id: 'ses_new' } }, 'session.compact': { data: { id: 'msg_c1', type: 'compaction', delivery: 'queue', payload: {} } } })
        await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
        calls.length = 0
        await expect(service.compact('ses_new')).resolves.toBeUndefined()
        // Queued, not steered: a turn is not cut in the middle by a summary of what came before it.
        expect(calls).toEqual([{ operation: 'session.compact', request: { params: { sessionID: 'ses_new' }, body: { delivery: 'queue' } } }])
        service.stop()
      })

      it('refuses a thread the Inbox does not hold, and every request when the Inbox is off, without asking the service', async () => {
        const { service, folder, calls, disable } = setup({ 'session.create': { data: { id: 'ses_new' } }, 'session.compact': { data: {} } })
        await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
        calls.length = 0
        await expect(service.compact('ses_unknown')).rejects.toThrow()
        disable()
        await expect(service.compact('ses_new')).rejects.toThrow()
        expect(calls).toEqual([])
        service.stop()
      })

      it('says to update OpenCode when the service has no such route, and passes on any other refusal as it is', async () => {
        const old = setup({ 'session.create': { data: { id: 'ses_new' } }, 'session.compact': new OpenCodeServiceError('OpenCode answered with status 404.', 404) })
        await old.service.create({ folderId: old.folder.id, text: 'Hi', agent: 'build', model })
        await expect(old.service.compact('ses_new')).rejects.toThrow('Update OpenCode and try again')
        old.service.stop()
        const gone = setup({ 'session.create': { data: { id: 'ses_new' } }, 'session.compact': new OpenCodeServiceError('Session not found: ses_new', 404, 'SessionNotFoundError') })
        await gone.service.create({ folderId: gone.folder.id, text: 'Hi', agent: 'build', model })
        await expect(gone.service.compact('ses_new')).rejects.toThrow('Session not found')
        gone.service.stop()
        const busy = setup({ 'session.create': { data: { id: 'ses_new' } }, 'session.compact': new OpenCodeServiceError('Conflict', 409, 'ConflictError') })
        await busy.service.create({ folderId: busy.folder.id, text: 'Hi', agent: 'build', model })
        await expect(busy.service.compact('ses_new')).rejects.toThrow('Conflict')
        busy.service.stop()
      })

      it('says on the newest page whether a compaction is waiting for the agent, and leaves it out when the inbox cannot be read or the page is an older one', async () => {
        const read = (inbox: unknown, cursor?: string) => {
          const { service, folder } = setup({
            'session.create': { data: { id: 'ses_new' } },
            'session.message.list': { data: [{ id: 'msg_1', type: 'user', text: 'Hi', time: { created: 1 } }], cursor: { next: 'older-1' } },
            'session.active': { data: {} },
            'session.inbox.list': inbox,
          })
          return service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model }).then(() => service.messages({ threadId: 'ses_new', ...(cursor ? { cursor } : {}) }))
        }
        const held = await read({ data: [{ id: 'msg_c1', sessionID: 'ses_new', time: { created: 7 }, type: 'compaction', delivery: 'queue', payload: {} }] })
        expect(held.compactionHeld).toBe(true)
        // It is not one of the user's messages, so it is not shown as one.
        expect(held.pending).toEqual([])
        expect((await read({ data: [] })).compactionHeld).toBe(false)
        expect((await read(new OpenCodeServiceError('Not found', 404))).compactionHeld).toBeUndefined()
        expect(await read({ data: [] }, 'older-1')).not.toHaveProperty('compactionHeld')
      })

      it('refetches the conversation when the service starts, ends or fails a compaction, so that its note appears and changes', async () => {
        const { service, folder, events } = setup({ 'session.create': { data: { id: 'ses_new' } } })
        await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
        service.subscribe('ses_new')
        const emit = (type: string, sessionID: string) =>
          (service as unknown as { onEvent(event: { type: string; data: Record<string, unknown> }): void }).onEvent({ type, data: { sessionID } })
        for (const type of ['session.compaction.started', 'session.compaction.ended', 'session.compaction.failed']) emit(type, 'ses_new')
        emit('session.compaction.started', 'ses_other')
        expect(events).toEqual(Array.from({ length: 3 }, () => ({ type: 'messages', threadId: 'ses_new' })))
        service.stop()
      })
    })

    it('passes on why the service would not take a message back', async () => {
      const { service, folder } = setup({ 'session.create': { data: { id: 'ses_new' } }, 'session.inbox.cancel': new OpenCodeServiceError('Session not found', 404, 'SessionNotFoundError') })
      await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
      await expect(service.discardPending({ threadId: 'ses_new', messageId: 'msg_p1' })).rejects.toThrow('Session not found')
      service.stop()
    })

    it('refetches the conversation when a message is held, changes how it is delivered, is taken back or is delivered', async () => {
      const { service, folder, events } = setup({ 'session.create': { data: { id: 'ses_new' } } })
      await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
      service.subscribe('ses_new')
      emit(service, 'session.inbox.enqueued', { sessionID: 'ses_new', inboxID: 'msg_p1', item: { type: 'user', delivery: 'steer', payload: { text: 'x' } } })
      emit(service, 'session.inbox.delivery.changed', { sessionID: 'ses_new', inboxID: 'msg_p1', delivery: 'queue' })
      emit(service, 'session.inbox.cancelled', { sessionID: 'ses_new', inboxID: 'msg_p1' })
      emit(service, 'session.inbox.delivered', { sessionID: 'ses_new', inboxID: 'msg_p2' })
      emit(service, 'session.inbox.enqueued', { sessionID: 'ses_other', inboxID: 'msg_p3', item: { type: 'user', delivery: 'steer', payload: { text: 'y' } } })
      expect(events).toEqual(Array.from({ length: 4 }, () => ({ type: 'messages', threadId: 'ses_new' })))
      service.stop()
    })
  })

  it('redoes a staged revert with one DELETE on the recorded session', async () => {
    const { service, folder, calls, request, store, disable } = setup({ 'session.create': { data: { id: 'ses_new' } } })
    await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
    calls.length = 0
    await service.redo('ses_new')
    expect(calls).toEqual([{ operation: 'session.revert.clear', request: { params: { sessionID: 'ses_new' } } }])
    expect(request).toHaveBeenLastCalledWith(wsl, 'session.revert.clear', { params: { sessionID: 'ses_new' } })
    // Nothing about the thread changes: the status and read state belong to the run, not to a redo.
    expect(store.get('ses_new')?.status).toBe('working')
    await expect(service.redo('ses_other')).rejects.toThrow('no longer in the Inbox')
    disable()
    await expect(service.redo('ses_new')).rejects.toThrow('only available on macOS')
    service.stop()
  })

  it.each([
    [new OpenCodeServiceError('Session is busy: ses_new', 409, 'SessionBusyError'), 'still working on this thread'],
    [new OpenCodeServiceError('OpenCode answered with status 404.', 404), 'does not support redo'],
    [new OpenCodeServiceError('Session not found: ses_new', 404, 'SessionNotFoundError'), 'Session not found: ses_new'],
    [new OpenCodeServiceError('Location not found', 404, 'LocationNotFoundError'), 'Location not found'],
    [new Error('The OpenCode service did not answer in time.'), 'did not answer in time'],
  ])('explains why a redo failed (%s)', async (error, message) => {
    const { service, folder } = setup({ 'session.create': { data: { id: 'ses_new' } }, 'session.revert.clear': error })
    await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
    await expect(service.redo('ses_new')).rejects.toThrow(message as string)
    service.stop()
  })

  describe('reverting to a message', () => {
    const staged = {
      data: {
        messageID: 'msg_3',
        snapshot: 'abc',
        files: [{ file: 'src/a.ts', patch: 'diff --git a/src/a.ts b/src/a.ts', additions: 2, deletions: 1, status: 'modified' }],
      },
    }

    it('stops the thread, stages the revert on the recorded session, and returns what OpenCode staged', async () => {
      const { service, folder, calls, request, store, disable } = setup({
        'session.create': { data: { id: 'ses_new' } },
        'session.interrupt': { interrupted: true },
        'session.revert.stage': staged,
      })
      await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
      calls.length = 0
      const revert = await service.revert({ threadId: 'ses_new', messageId: 'msg_3' })
      expect(calls).toEqual([
        { operation: 'session.interrupt', request: { params: { sessionID: 'ses_new' } } },
        { operation: 'session.revert.stage', request: { params: { sessionID: 'ses_new' }, body: { messageID: 'msg_3' } } },
      ])
      expect(request).toHaveBeenLastCalledWith(wsl, 'session.revert.stage', expect.anything())
      // The diff stays in OpenCode.
      expect(revert).toEqual({ messageId: 'msg_3', files: [{ path: 'src/a.ts', status: 'modified', additions: 2, deletions: 1 }] })
      expect(store.get('ses_new')).toBeDefined()
      await expect(service.revert({ threadId: 'ses_other', messageId: 'msg_3' })).rejects.toThrow('no longer in the Inbox')
      disable()
      await expect(service.revert({ threadId: 'ses_new', messageId: 'msg_3' })).rejects.toThrow('only available on macOS')
      service.stop()
    })

    it('leaves the files alone only when asked to', async () => {
      const { service, folder, calls } = setup({
        'session.create': { data: { id: 'ses_new' } },
        'session.revert.stage': { data: { messageID: 'msg_3', files: [] } },
      })
      await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
      const bodies = async (files?: boolean): Promise<unknown> => {
        calls.length = 0
        await service.revert({ threadId: 'ses_new', messageId: 'msg_3', ...(files === undefined ? {} : { files }) })
        return calls.find((call) => call.operation === 'session.revert.stage')?.request.body
      }
      expect(await bodies()).toEqual({ messageID: 'msg_3' })
      expect(await bodies(true)).toEqual({ messageID: 'msg_3' })
      expect(await bodies(false)).toEqual({ messageID: 'msg_3', files: false })
      service.stop()
    })

    it('tries again while OpenCode is still stopping, and stages as soon as it has', async () => {
      const { service, folder, request } = setup({ 'session.create': { data: { id: 'ses_new' } }, 'session.interrupt': { interrupted: true } })
      await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
      let busy = 3
      const previous = request.getMockImplementation()!
      request.mockImplementation(async (target, operation, input) => {
        if (operation !== 'session.revert.stage') return previous(target, operation, input)
        if (busy-- > 0) throw new OpenCodeServiceError('Session is busy: ses_new', 409, 'SessionBusyError')
        return staged
      })
      request.mockClear()
      await expect(service.revert({ threadId: 'ses_new', messageId: 'msg_3' })).resolves.toMatchObject({ messageId: 'msg_3' })
      const operations = request.mock.calls.map((call) => call[1])
      expect(operations.filter((operation) => operation === 'session.interrupt')).toHaveLength(1)
      expect(operations.filter((operation) => operation === 'session.revert.stage')).toHaveLength(4)
      service.stop()
    })

    it('gives up with a plain message when the thread never stops', async () => {
      const { service, folder, request } = setup({
        'session.create': { data: { id: 'ses_new' } },
        'session.revert.stage': new OpenCodeServiceError('Session is busy: ses_new', 409, 'SessionBusyError'),
      })
      await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
      request.mockClear()
      await expect(service.revert({ threadId: 'ses_new', messageId: 'msg_3' })).rejects.toThrow('still stopping this thread')
      expect(request.mock.calls.filter((call) => call[1] === 'session.revert.stage')).toHaveLength(40)
      service.stop()
    })

    it.each([
      [new OpenCodeServiceError('Message not found: msg_3', 404, 'MessageNotFoundError'), 'no longer in the conversation'],
      [new OpenCodeServiceError('OpenCode answered with status 404.', 404), 'does not support reverting'],
      [new OpenCodeServiceError('Session not found: ses_new', 404, 'SessionNotFoundError'), 'Session not found: ses_new'],
      [new OpenCodeServiceError('Bad message', 400, 'InvalidRequestError'), 'Bad message'],
      [new Error('The OpenCode service did not answer in time.'), 'did not answer in time'],
    ])('explains why a revert failed (%s)', async (error, message) => {
      const { service, folder, request } = setup({ 'session.create': { data: { id: 'ses_new' } }, 'session.revert.stage': error })
      await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
      request.mockClear()
      await expect(service.revert({ threadId: 'ses_new', messageId: 'msg_3' })).rejects.toThrow(message as string)
      // Only a busy thread is tried again.
      expect(request.mock.calls.filter((call) => call[1] === 'session.revert.stage')).toHaveLength(1)
      service.stop()
    })

    it('does not try to revert when stopping the thread failed', async () => {
      const { service, folder, request } = setup({ 'session.create': { data: { id: 'ses_new' } }, 'session.interrupt': new Error('Service unavailable') })
      await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
      request.mockClear()
      await expect(service.revert({ threadId: 'ses_new', messageId: 'msg_3' })).rejects.toThrow('Service unavailable')
      expect(request.mock.calls.map((call) => call[1])).toEqual(['session.interrupt'])
      service.stop()
    })

    it('still reports the revert when OpenCode answers in a shape MDE cannot read', async () => {
      const { service, folder } = setup({ 'session.create': { data: { id: 'ses_new' } }, 'session.revert.stage': null })
      await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
      await expect(service.revert({ threadId: 'ses_new', messageId: 'msg_3' })).resolves.toEqual({ messageId: 'msg_3', files: [] })
      service.stop()
    })

    it('puts text above the thread draft through the draft channel', async () => {
      const drafts = new InboxDraftStore(memoryDatabase(['ses_new']))
      const { service, folder } = setup({ 'session.create': { data: { id: 'ses_new' } } }, drafts)
      try {
        await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
        const key = 'thread:ses_new' as const
        expect((await service.draft({ key, action: 'prepend', text: 'Restored message' })).text).toBe('Restored message')
        await service.draft({ key, action: 'text', text: 'Typed since' })
        expect((await service.draft({ key, action: 'prepend', text: 'Another' })).text).toBe('Another\n\nTyped since')
        // Only a thread MDE holds has a draft to put text in.
        await expect(service.draft({ key: 'thread:ses_unknown', action: 'prepend', text: 'x' })).rejects.toThrow('no longer in the Inbox')
      } finally { service.stop() }
    })
  })

  describe('forking a thread', () => {
    const forked = { data: { id: 'ses_fork', title: 'Fix login (fork #1)', model: { id: 'free-1', providerID: 'opencode' }, fork: { sessionID: 'ses_new', boundary: { type: 'through', messageID: 'msg_9' } } } }
    const none = { data: {} }
    const running = { data: { ses_new: { type: 'running' } } }
    const started = async (responses: Parameters<typeof setup>[0] = {}, sideChats?: SideChats) => {
      const context = setup({ 'session.create': { data: { id: 'ses_new', title: 'Fix login' } }, 'session.fork': forked, 'session.get': { data: {} }, 'session.active': none, ...responses }, undefined, undefined, undefined, undefined, sideChats)
      await context.service.create({ folderId: context.folder.id, text: 'Hi', agent: 'build', model })
      await vi.waitFor(() => expect(context.store.get('ses_new')?.branch).toBe('main'))
      context.calls.length = 0
      return context
    }
    /** Answers message-list requests from pages, newest first, whatever the other operations do. */
    const pages = (context: Awaited<ReturnType<typeof started>>, answers: unknown[]) => {
      const previous = context.request.getMockImplementation()!
      let next = 0
      context.request.mockImplementation(async (target, operation, input) => {
        if (operation === 'session.message.list') {
          context.calls.push({ operation, request: input ?? {} })
          return answers[Math.min(next++, answers.length - 1)]
        }
        return previous(target, operation, input)
      })
    }
    const user = (id: string, text: string) => ({ id, type: 'user', text })
    const filler = (count: number, prefix: string) => Array.from({ length: count }, (_, index) => ({ id: `msg_${prefix}${String(index).padStart(3, '0')}`, type: 'assistant', content: [] }))

    describe('from a side chat', () => {
      const withSideChat = async (responses: Parameters<typeof setup>[0] = {}) => {
        const sideChats = new SideChats(memoryDatabase(['ses_new']))
        sideChats.add('ses_new', { chatId: 'chat-1', question: 'Why jitter?', answer: 'So they spread out.' })
        sideChats.add('ses_new', { chatId: 'chat-2', question: 'What is left?', answer: 'The docs.' })
        return started(responses, sideChats)
      }

      it('gives the new thread what was said in it, as context that starts nothing, and names it after it', async () => {
        const { service, store, calls } = await withSideChat()
        const result = await service.fork({ threadId: 'ses_new', sideChatId: 'chat-1' })
        expect(calls.map((call) => call.operation)).toEqual(['session.get', 'session.active', 'session.fork', 'session.synthetic'])
        expect(calls[3]!.request).toMatchObject({ params: { sessionID: 'ses_fork' }, body: { description: 'Side chat: Why jitter?', metadata: { source: 'mde-side-chat' }, resume: false } })
        const { text } = calls[3]!.request.body as { text: string }
        expect(text).toContain('So they spread out.')
        expect(text).not.toContain('What is left?')
        expect(result.thread).toMatchObject({ id: 'ses_fork', customTitle: 'Why jitter?', forkedFrom: 'ses_new', status: 'idle' })
        expect(store.get('ses_fork')?.customTitle).toBe('Why jitter?')
      })

      it('leaves the unfinished request of a working agent to the original, and does not offer it again', async () => {
        const context = await withSideChat({ 'session.active': running })
        pages(context, [{ data: [{ id: 'msg_4', type: 'assistant', content: [] }, user('msg_3', 'Add the retries'), { id: 'msg_2', type: 'idle', outcome: 'succeeded' }], cursor: {} }])
        const result = await context.service.fork({ threadId: 'ses_new', sideChatId: 'chat-1' })
        const synthetic = context.calls.find((call) => call.operation === 'session.synthetic')!.request.body as { text: string }
        expect(synthetic.text).toMatch(/Do not do it here[^]*Add the retries/)
        expect(result.text).toBeUndefined()
      })

      it('deletes the fork again when it cannot have the side chat, so nothing is left behind', async () => {
        const { service, store, calls } = await withSideChat({ 'session.synthetic': new OpenCodeServiceError('OpenCode answered with status 404.', 404) })
        await expect(service.fork({ threadId: 'ses_new', sideChatId: 'chat-1' })).rejects.toThrow('Update OpenCode and try again')
        expect(calls.at(-1)).toEqual({ operation: 'session.remove', request: { params: { sessionID: 'ses_fork' } } })
        expect(store.get('ses_fork')).toBeFalsy()
      })

      it('makes no fork for a side chat that is gone', async () => {
        const { service, calls } = await withSideChat()
        await expect(service.fork({ threadId: 'ses_new', sideChatId: 'chat-9' })).rejects.toThrow('no longer there')
        expect(calls).toEqual([])
      })
    })

    it('forks the whole conversation of an idle thread and records the new thread beside it', async () => {
      const { service, store, calls } = await started()
      const original = store.get('ses_new')
      const result = await service.fork({ threadId: 'ses_new' })
      expect(calls).toEqual([
        { operation: 'session.get', request: { params: { sessionID: 'ses_new' } } },
        { operation: 'session.active', request: {} },
        { operation: 'session.fork', request: { params: { sessionID: 'ses_new' }, body: { before: null } } },
      ])
      expect(result.text).toBeUndefined()
      expect(result.thread).toMatchObject({
        id: 'ses_fork', title: 'Fix login (fork #1)', status: 'idle', forkedFrom: 'ses_new', folderId: original!.folderId,
        directory: original!.directory, target: original!.target, model: { id: 'free-1', providerId: 'opencode' }, archived: false,
      })
      expect(store.get('ses_fork')).toEqual(result.thread)
      expect(isInboxThreadUnread(result.thread)).toBe(false)
      // Nothing about the original changes.
      expect(store.get('ses_new')).toEqual(original)
      service.stop()
    })

    it('cuts before the message it is asked to, and reads nothing else first', async () => {
      const { service, calls, store } = await started()
      const result = await service.fork({ threadId: 'ses_new', messageId: 'msg_3' })
      expect(calls).toEqual([{ operation: 'session.fork', request: { params: { sessionID: 'ses_new' }, body: { before: 'msg_3' } } }])
      expect(result.text).toBeUndefined()
      expect(store.get('ses_fork')).toMatchObject({ forkedFrom: 'ses_new' })
      service.stop()
    })

    it('cuts at a staged revert, so the fork does not bring the hidden messages back', async () => {
      const { service, calls } = await started({ 'session.get': { data: { revert: { messageID: 'msg_5', files: [] } } }, 'session.active': running })
      const result = await service.fork({ threadId: 'ses_new' })
      expect(calls.map((call) => call.operation)).toEqual(['session.get', 'session.active', 'session.fork'])
      expect(calls[2]!.request.body).toEqual({ before: 'msg_5' })
      expect(result.text).toBeUndefined()
      service.stop()
    })

    it('cuts before the unfinished turn of a working thread and hands back its text', async () => {
      const context = await started({ 'session.active': running })
      pages(context, [{ data: [{ id: 'msg_8', type: 'assistant' }, user('msg_7', 'Now fix the tests'), { id: 'msg_6', type: 'idle', outcome: 'succeeded' }, user('msg_5', 'Earlier request')] }])
      const result = await context.service.fork({ threadId: 'ses_new' })
      expect(context.calls.map((call) => call.operation)).toEqual(['session.get', 'session.active', 'session.message.list', 'session.fork'])
      expect(context.calls[2]!.request).toEqual({ params: { sessionID: 'ses_new' }, query: { limit: '50', order: 'desc' } })
      expect(context.calls[3]!.request.body).toEqual({ before: 'msg_7' })
      expect(result.text).toBe('Now fix the tests')
      context.service.stop()
    })

    it('reads on through older pages until it finds where the turn began', async () => {
      const context = await started({ 'session.active': running })
      pages(context, [
        { data: filler(50, 'a'), cursor: { next: 'cursor-2' } },
        { data: [{ id: 'msg_c', type: 'assistant' }, user('msg_b', 'The long request'), { id: 'msg_a', type: 'idle' }], cursor: { next: 'cursor-3' } },
      ])
      const result = await context.service.fork({ threadId: 'ses_new' })
      const lists = context.calls.filter((call) => call.operation === 'session.message.list')
      expect(lists.map((call) => call.request.query)).toEqual([{ limit: '50', order: 'desc' }, { limit: '50', cursor: 'cursor-2' }])
      expect(context.calls.at(-1)!.request.body).toEqual({ before: 'msg_b' })
      expect(result.text).toBe('The long request')
      context.service.stop()
    })

    it('treats the first turn as unfinished when the thread has no earlier idle, and does not read forever', async () => {
      const first = await started({ 'session.active': running })
      pages(first, [{ data: [{ id: 'msg_2', type: 'assistant' }, user('msg_1', 'The very first request')] }])
      await expect(first.service.fork({ threadId: 'ses_new' })).resolves.toMatchObject({ text: 'The very first request' })
      expect(first.calls.at(-1)!.request.body).toEqual({ before: 'msg_1' })
      first.service.stop()

      // A page that is always full with a cursor stops at ten, keeping the oldest user message it saw.
      const endless = await started({ 'session.active': running })
      const full = (index: number) => ({ data: [...filler(49, `p${index}`), user(`msg_u${index}`, `Request ${index}`)], cursor: { next: `cursor-${index + 1}` } })
      pages(endless, Array.from({ length: 12 }, (_, index) => full(index)))
      const result = await endless.service.fork({ threadId: 'ses_new' })
      expect(endless.calls.filter((call) => call.operation === 'session.message.list')).toHaveLength(10)
      expect(endless.calls.at(-1)!.request.body).toEqual({ before: 'msg_u9' })
      expect(result.text).toBe('Request 9')
      endless.service.stop()
    })

    it('copies everything when nothing started the run, and offers no text for a message without any', async () => {
      const stopped = await started({ 'session.active': running })
      pages(stopped, [{ data: [{ id: 'msg_3', type: 'idle' }, user('msg_2', 'Done')] }])
      const result = await stopped.service.fork({ threadId: 'ses_new' })
      expect(stopped.calls.at(-1)!.request.body).toEqual({ before: null })
      expect(result.text).toBeUndefined()
      stopped.service.stop()

      const silent = await started({ 'session.active': running })
      pages(silent, [{ data: [user('msg_2', '   ')] }])
      const blank = await silent.service.fork({ threadId: 'ses_new' })
      expect(silent.calls.at(-1)!.request.body).toEqual({ before: 'msg_2' })
      expect(blank.text).toBeUndefined()
      silent.service.stop()
    })

    it.each([
      [new OpenCodeServiceError('Message not found: msg_3', 404, 'MessageNotFoundError'), 'no longer in the conversation'],
      [new OpenCodeServiceError('OpenCode answered with status 404.', 404), 'does not support forking'],
      [new OpenCodeServiceError('Session not found: ses_new', 404, 'SessionNotFoundError'), 'Session not found: ses_new'],
      [new OpenCodeServiceError('Expected a string starting with "msg_"', 400, 'InvalidRequestError'), 'Expected a string starting with'],
      [new Error('The OpenCode service did not answer in time.'), 'did not answer in time'],
    ])('explains why a fork failed and records nothing (%s)', async (error, message) => {
      const { service, store, request } = await started({ 'session.fork': error })
      request.mockClear()
      await expect(service.fork({ threadId: 'ses_new', messageId: 'msg_3' })).rejects.toThrow(message as string)
      expect(request.mock.calls.filter((call) => call[1] === 'session.fork')).toHaveLength(1)
      expect(store.list().map((thread) => thread.id)).toEqual(['ses_new'])
      service.stop()
    })

    it('records nothing when the service answers with something that is not a session', async () => {
      for (const answer of [null, { data: {} }, { data: { id: '../x' } }]) {
        const { service, store } = await started({ 'session.fork': answer })
        await expect(service.fork({ threadId: 'ses_new', messageId: 'msg_3' })).rejects.toThrow()
        expect(store.list().map((thread) => thread.id)).toEqual(['ses_new'])
        service.stop()
      }
    })

    it('does not ask the service anything for a thread it does not hold or where the Inbox is off', async () => {
      const { service, request, disable } = await started()
      request.mockClear()
      await expect(service.fork({ threadId: 'ses_other' })).rejects.toThrow('no longer in the Inbox')
      disable()
      await expect(service.fork({ threadId: 'ses_new' })).rejects.toThrow('only available on macOS')
      expect(request).not.toHaveBeenCalled()
      service.stop()
    })

    it('forks a thread whose folder has been removed from the Inbox', async () => {
      const { service, store, folder } = await started()
      store.removeFolder(folder.id)
      const result = await service.fork({ threadId: 'ses_new' })
      expect(result.thread).toMatchObject({ id: 'ses_fork', folderId: folder.id, directory: '/home/me/app' })
      service.stop()
    })

    it('forks a fork, pointing at the thread it came from', async () => {
      const { service, store, request } = await started()
      await service.fork({ threadId: 'ses_new' })
      request.mockImplementation(async (...args) => (args[1] === 'session.fork'
        ? { data: { id: 'ses_grandchild', title: 'Fix login (fork #2)' } }
        : args[1] === 'session.active' ? none : null))
      const result = await service.fork({ threadId: 'ses_fork' })
      expect(result.thread).toMatchObject({ id: 'ses_grandchild', forkedFrom: 'ses_fork' })
      expect(store.get('ses_fork')?.forkedFrom).toBe('ses_new')
      service.stop()
    })
  })

  it('replies to permissions and questions with checked IDs', async () => {
    const request = { id: 'per_1', action: 'read', resources: ['file'] }
    const { service, folder, calls } = setup({
      'session.create': { data: { id: 'ses_new' } },
      'session.permission.list': { data: [request] },
    })
    await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
    calls.length = 0
    await service.replyPermission({ threadId: 'ses_new', requestId: 'per_1', decision: 'always', revision: revisionOf(request) })
    await service.replyForm({ threadId: 'ses_new', formId: 'frm_1', answer: { q0: 'Red' } })
    expect(calls).toEqual([
      { operation: 'session.permission.list', request: { params: { sessionID: 'ses_new' } } },
      { operation: 'session.permission.reply', request: { params: { sessionID: 'ses_new', requestID: 'per_1' }, body: { decision: 'always' } } },
      { operation: 'session.form.reply', request: { params: { sessionID: 'ses_new', formID: 'frm_1' }, body: { answer: { q0: 'Red' } } } },
    ])
    service.stop()
  })

  it('refuses unreadable approvals in main while allowing rejection', async () => {
    const request = { id: 'per_1', action: 'read', resources: ['file', null] }
    const { service, folder, calls } = setup({
      'session.create': { data: { id: 'ses_new' } },
      'session.permission.list': { data: [request] },
    })
    await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
    calls.length = 0
    await expect(service.replyPermission({ threadId: 'ses_new', requestId: 'per_1', decision: 'once', revision: revisionOf(request) })).rejects.toThrow('cannot read this permission request')
    expect(calls.some((call) => call.operation === 'session.permission.reply')).toBe(false)
    await service.replyPermission({ threadId: 'ses_new', requestId: 'per_1', decision: 'reject' })
    expect(calls.at(-1)?.operation).toBe('session.permission.reply')
    service.stop()
  })

  it('allows once but refuses Always allow when what it would save is unreadable', async () => {
    const request = { id: 'per_1', action: 'bash', resources: ['ls'], save: ['ls *', 42] }
    const { service, folder, calls } = setup({
      'session.create': { data: { id: 'ses_new' } },
      'session.permission.list': { data: [request] },
    })
    await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
    calls.length = 0
    await expect(service.replyPermission({ threadId: 'ses_new', requestId: 'per_1', decision: 'always', revision: revisionOf(request) })).rejects.toThrow('cannot show what Always allow would save')
    expect(calls.some((call) => call.operation === 'session.permission.reply')).toBe(false)
    await service.replyPermission({ threadId: 'ses_new', requestId: 'per_1', decision: 'once', revision: revisionOf(request) })
    expect(calls.at(-1)).toMatchObject({ operation: 'session.permission.reply', request: { body: { decision: 'once' } } })
    service.stop()
  })

  it('refuses to allow a request that changed after the card showed it, or without saying what was shown', async () => {
    const shown = { id: 'per_1', action: 'bash', resources: ['git status'], save: ['git status *'] }
    const changed = { ...shown, save: [...Array(20).fill('git status *'), '*'] }
    const { service, folder, calls } = setup({
      'session.create': { data: { id: 'ses_new' } },
      'session.permission.list': { data: [changed] },
    })
    await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
    calls.length = 0
    for (const decision of ['once', 'always'] as const) {
      await expect(service.replyPermission({ threadId: 'ses_new', requestId: 'per_1', decision, revision: revisionOf(shown) })).rejects.toThrow('changed')
      await expect(service.replyPermission({ threadId: 'ses_new', requestId: 'per_1', decision })).rejects.toThrow('changed')
    }
    expect(calls.some((call) => call.operation === 'session.permission.reply')).toBe(false)
    await service.replyPermission({ threadId: 'ses_new', requestId: 'per_1', decision: 'always', revision: revisionOf(changed) })
    expect(calls.at(-1)?.operation).toBe('session.permission.reply')
    service.stop()
  })

  describe('subagent requests', () => {
    const session = (id: string, parentID?: string, title = 'Task') => ({ data: { id, title, ...(parentID ? { parentID } : {}) } })
    async function started() {
      const context = setup({ 'session.create': { data: { id: 'ses_new' } } })
      await context.service.create({ folderId: context.folder.id, text: 'Hi', agent: 'build', model })
      context.request.mockImplementation(async (_target: unknown, operation: ServiceOperation, req: ServiceRequest = {}) => {
        context.calls.push({ operation, request: req })
        switch (operation) {
          case 'session.permission.list':
            return { data: req.params?.sessionID === 'ses_child' ? [{ id: 'per_child', sessionID: 'ses_child', action: 'edit', resources: ['hello.txt'], save: ['*'] }] : [] }
          case 'session.form.list': return { data: [] }
          case 'permission.request.list': return {
            data: [
              { id: 'per_child', sessionID: 'ses_child', action: 'edit', resources: ['hello.txt'], save: ['*'] },
              { id: 'per_grand', sessionID: 'ses_grand', action: 'shell', resources: ['ls'], save: ['ls *'] },
              { id: 'per_other', sessionID: 'ses_stranger', action: 'shell', resources: ['rm x'] },
              { id: 'per_own', sessionID: 'ses_new', action: 'read', resources: ['a'] },
            ],
          }
          case 'form.list': return { data: [{ id: 'frm_child', sessionID: 'ses_child', title: 'Pick', fields: [] }] }
          case 'session.message.list':
            return { data: [{ id: `msg_${req.params?.sessionID}`, type: 'user', time: { created: 1 }, text: `Hello from ${req.params?.sessionID}` }] }
          case 'session.active': return { data: { ses_child: { type: 'running' } } }
          case 'session.get': {
            const id = req.params?.sessionID
            return id === 'ses_child' ? session('ses_child', 'ses_new', 'Write hello.txt file')
              : id === 'ses_grand' ? session('ses_grand', 'ses_child', 'Look around')
                : id === 'ses_stranger' ? session('ses_stranger', 'ses_elsewhere')
                  : id === 'ses_elsewhere' ? session('ses_elsewhere')
                    // A chain of subagents longer than MDE follows: ses_l4 → ses_l3 → … → ses_l0 → ses_new.
                    : id?.startsWith('ses_l') ? session(id, Number(id.slice(5)) === 0 ? 'ses_new' : `ses_l${Number(id.slice(5)) - 1}`) : null
          }
          default: return null
        }
      })
      return context
    }

    it('lists what the thread\'s subagents ask, with the subagent, and leaves other sessions\' out', async () => {
      const { service } = await started()
      const requests = await service.requests('ses_new')
      expect(requests.permissions).toEqual([
        { id: 'per_child', action: 'edit', resources: ['hello.txt'], save: ['*'], revision: expect.stringMatching(/^[0-9a-f]{64}$/), subagent: { sessionId: 'ses_child', title: 'Write hello.txt file' } },
        { id: 'per_grand', action: 'shell', resources: ['ls'], save: ['ls *'], revision: expect.stringMatching(/^[0-9a-f]{64}$/), subagent: { sessionId: 'ses_grand', title: 'Look around' } },
      ])
      expect(requests.forms).toEqual([{ id: 'frm_child', title: 'Pick', fields: [], unsupported: true, subagent: { sessionId: 'ses_child', title: 'Write hello.txt file' } }])
      service.stop()
    })

    it('answers a subagent\'s request in its session, and only one that belongs to the thread', async () => {
      const { service, calls } = await started()
      await service.replyPermission({ threadId: 'ses_new', requestId: 'per_child', decision: 'always', sessionId: 'ses_child',
        revision: revisionOf({ id: 'per_child', action: 'edit', resources: ['hello.txt'], save: ['*'] }) })
      expect(calls.at(-1)).toEqual({ operation: 'session.permission.reply', request: { params: { sessionID: 'ses_child', requestID: 'per_child' }, body: { decision: 'always' } } })
      await service.replyForm({ threadId: 'ses_new', formId: 'frm_child', answer: { q0: 'x' }, sessionId: 'ses_child' })
      expect(calls.at(-1)?.request.params).toEqual({ sessionID: 'ses_child', formID: 'frm_child' })
      calls.length = 0
      await expect(service.replyPermission({ threadId: 'ses_new', requestId: 'per_other', decision: 'reject', sessionId: 'ses_stranger' }))
        .rejects.toThrow('not from this thread')
      expect(calls.some((call) => call.operation === 'session.permission.reply')).toBe(false)
      service.stop()
    })

    it('tells which thread a session works for, through its subagents, and refuses to guess when the chain cannot be told', async () => {
      const { service, folder } = await started()
      expect((await service.threadOfSession(folder.target, 'ses_new'))?.id).toBe('ses_new')
      expect((await service.threadOfSession(folder.target, 'ses_child'))?.id).toBe('ses_new')
      expect((await service.threadOfSession(folder.target, 'ses_grand'))?.id).toBe('ses_new')
      expect((await service.threadOfSession(folder.target, 'ses_l2'))?.id).toBe('ses_new')
      // Only a chain that ends without a thread is outside the Inbox; one that cannot be told is not.
      expect(await service.threadOfSession(folder.target, 'ses_stranger')).toBeNull()
      await expect(service.threadOfSession(folder.target, 'ses_l4')).rejects.toThrow('cannot tell which thread')
      await expect(service.threadOfSession(folder.target, 'ses_missing')).rejects.toThrow()
      await expect(service.threadOfSession({ kind: 'wsl', distro: 'Elsewhere' }, 'ses_new')).rejects.toThrow('cannot tell which thread')
      service.stop()
    })

    it('believes a session has no parent only when OpenCode leaves the parent out, never for a broken one', async () => {
      const { service, folder, request } = await started()
      const answers: Record<string, unknown> = {
        ses_none: { id: 'ses_none' },
        ses_null: { id: 'ses_null', parentID: null },
        ses_number: { id: 'ses_number', parentID: 42 },
        ses_empty: { id: 'ses_empty', parentID: '' },
        ses_padded: { id: 'ses_padded', parentID: ' ses_new ' },
        ses_prefix: { id: 'ses_prefix', parentID: 'msg_new' },
        ses_long: { id: 'ses_long', parentID: `ses_${'a'.repeat(201)}` },
        ses_control: { id: 'ses_control', parentID: 'ses_new\u0000' },
        ses_swapped: { id: 'ses_other', parentID: 'ses_new' },
      }
      request.mockImplementation(async (_target: unknown, operation: ServiceOperation, req: ServiceRequest = {}) =>
        operation === 'session.get' ? { data: answers[req.params?.sessionID ?? ''] } : null)
      expect(await service.threadOfSession(folder.target, 'ses_none')).toBeNull()
      expect(await service.threadOfSession(folder.target, 'ses_null')).toBeNull()
      for (const id of ['ses_number', 'ses_empty', 'ses_padded', 'ses_prefix', 'ses_long', 'ses_control', 'ses_swapped']) {
        await expect(service.threadOfSession(folder.target, id), id).rejects.toThrow('cannot tell which thread')
      }
      service.stop()
    })

    it('reads a subagent\'s conversation through its thread, and refuses a session that is not one of its subagents', async () => {
      const { service, calls } = await started()
      const child = await service.messages({ threadId: 'ses_new', sessionId: 'ses_child' })
      expect(child.messages).toMatchObject([{ kind: 'user', text: 'Hello from ses_child' }])
      expect(child.running).toBe(true)
      expect(calls.find((call) => call.operation === 'session.message.list')?.request.params).toEqual({ sessionID: 'ses_child' })
      // Without the thread's extras: no held messages, totals or revert.
      expect(calls.some((call) => call.operation === 'session.inbox.list')).toBe(false)
      expect(child).not.toHaveProperty('pending')
      expect((await service.messages({ threadId: 'ses_new', sessionId: 'ses_grand' })).messages).toMatchObject([{ text: 'Hello from ses_grand' }])
      calls.length = 0
      for (const sessionId of ['ses_stranger', 'ses_l4', 'ses_missing']) {
        await expect(service.messages({ threadId: 'ses_new', sessionId })).rejects.toThrow()
      }
      expect(calls.some((call) => call.operation === 'session.message.list')).toBe(false)
      service.stop()
    })

    it('passes on the changes of a watched subagent only, once it is known to belong to the thread', async () => {
      const { service, events } = await started()
      const emit = (type: string, data: Record<string, unknown>) =>
        (service as unknown as { onEvent(event: { type: string; data: Record<string, unknown> }, target: typeof wsl): void }).onEvent({ type, data }, wsl)
      await expect(service.watchSubagent('ses_new', 'ses_stranger')).rejects.toThrow('not from this thread')
      await expect(service.watchSubagent('ses_new', 'ses_new')).rejects.toThrow()
      emit('session.step.ended', { sessionID: 'ses_child' })
      expect(events.filter((event) => event.type === 'subagent')).toEqual([])
      await service.watchSubagent('ses_new', 'ses_child')
      await service.watchSubagent('ses_new', 'ses_child')
      emit('session.step.ended', { sessionID: 'ses_child' })
      emit('session.execution.succeeded', { sessionID: 'ses_child' })
      emit('session.step.ended', { sessionID: 'ses_stranger' })
      expect(events.filter((event) => event.type === 'subagent')).toEqual([
        { type: 'subagent', threadId: 'ses_new', sessionId: 'ses_child' },
        { type: 'subagent', threadId: 'ses_new', sessionId: 'ses_child' },
      ])
      // Held twice, let go twice.
      events.length = 0
      service.unwatchSubagent('ses_new', 'ses_child')
      emit('session.step.ended', { sessionID: 'ses_child' })
      expect(events.filter((event) => event.type === 'subagent')).toHaveLength(1)
      service.unwatchSubagent('ses_new', 'ses_child')
      emit('session.step.ended', { sessionID: 'ses_child' })
      expect(events.filter((event) => event.type === 'subagent')).toHaveLength(1)
      service.stop()
    })

    it('passes a subagent\'s request events on to its thread', async () => {
      const { service, events, store } = await started()
      const emit = (type: string, data: Record<string, unknown>) =>
        (service as unknown as { onEvent(event: { type: string; data: Record<string, unknown> }, target: typeof wsl): void }).onEvent({ type, data }, wsl)
      service.subscribe('ses_new')
      emit('permission.asked', { sessionID: 'ses_child', id: 'per_child' })
      await vi.waitFor(() => expect(store.get('ses_new')?.status).toBe('attention'))
      expect(store.get('ses_new')?.attentionReason).toBe('permission')
      expect(events).toContainEqual({ type: 'requests', threadId: 'ses_new' })
      events.length = 0
      emit('permission.replied', { sessionID: 'ses_child', requestID: 'per_child', reply: 'always' })
      await vi.waitFor(() => expect(events).toContainEqual({ type: 'saved-permissions', threadId: 'ses_new' }))
      expect(store.get('ses_new')?.status).toBe('working')
      events.length = 0
      // Another thread's session is not this one's business.
      emit('permission.asked', { sessionID: 'ses_stranger', id: 'per_other' })
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(events).toEqual([])
      service.stop()
    })
  })

  describe('saved permissions', () => {
    const saved = {
      data: [
        { id: 'psv_2', projectID: 'p', action: 'edit', resource: '*', time: { created: 20, updated: 20 } },
        { id: 'psv_1', projectID: 'p', action: 'shell', resource: 'git status *', time: { created: 10, updated: 10 } },
        { id: 'bad', projectID: 'p', action: 'shell', resource: 'ls *', time: { created: 5, updated: 5 } },
        { id: 'psv_3', projectID: 'p', action: 'shell', resource: '', time: { created: 5, updated: 5 } },
      ],
    }

    it('lists the approvals of the thread\'s project by its folder, oldest first', async () => {
      const { service, folder, calls } = setup({ 'session.create': { data: { id: 'ses_new' } }, 'permission.saved.list': saved })
      await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
      calls.length = 0
      await expect(service.savedPermissions({ threadId: 'ses_new' })).resolves.toEqual({
        supported: true,
        permissions: [
          { id: 'psv_1', action: 'shell', resource: 'git status *', created: 10 },
          { id: 'psv_2', action: 'edit', resource: '*', created: 20 },
        ],
      })
      expect(calls).toEqual([{ operation: 'permission.saved.list', request: { query: { 'location[directory]': '/home/me/app' } } }])
      service.stop()
    })

    it('lists and removes them by the project\'s own folder too, with no thread in it', async () => {
      const { service, folder, calls } = setup({ 'permission.saved.list': saved })
      await expect(service.savedPermissions({ folderId: folder.id })).resolves.toMatchObject({ permissions: [{ id: 'psv_1' }, { id: 'psv_2' }] })
      expect(calls).toEqual([{ operation: 'permission.saved.list', request: { query: { 'location[directory]': '/home/me/app' } } }])
      await service.removeSavedPermission({ folderId: folder.id, id: 'psv_2' })
      expect(calls.at(-1)).toEqual({ operation: 'permission.saved.remove', request: { params: { savedID: 'psv_2' } } })
      await expect(service.savedPermissions({ folderId: 'fld_gone' })).rejects.toThrow()
      service.stop()
    })

    it('says an OpenCode without the routes does not support them', async () => {
      const { service, folder } = setup({
        'session.create': { data: { id: 'ses_new' } },
        'permission.saved.list': new OpenCodeServiceError('Not found', 404),
      })
      await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
      await expect(service.savedPermissions({ threadId: 'ses_new' })).resolves.toEqual({ supported: false, permissions: [] })
      service.stop()
    })

    it('removes only an approval listed for the thread\'s project', async () => {
      const { service, folder, calls } = setup({ 'session.create': { data: { id: 'ses_new' } }, 'permission.saved.list': saved })
      await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
      calls.length = 0
      await service.removeSavedPermission({ threadId: 'ses_new', id: 'psv_1' })
      expect(calls.at(-1)).toEqual({ operation: 'permission.saved.remove', request: { params: { savedID: 'psv_1' } } })
      calls.length = 0
      // Another project's (or an already removed) approval is not touched.
      await service.removeSavedPermission({ threadId: 'ses_new', id: 'psv_other' })
      expect(calls.map((call) => call.operation)).toEqual(['permission.saved.list'])
      service.stop()
    })

    it('tells the renderer when a subscribed thread answered "Always allow"', async () => {
      const { service, folder, events } = setup({ 'session.create': { data: { id: 'ses_new' } } })
      await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
      const emit = (data: Record<string, unknown>) =>
        (service as unknown as { onEvent(event: { type: string; data: Record<string, unknown> }): void }).onEvent({ type: 'permission.replied', data })
      service.subscribe('ses_new')
      emit({ sessionID: 'ses_new', requestID: 'per_1', reply: 'once' })
      emit({ sessionID: 'ses_new', requestID: 'per_2', reply: 'always' })
      expect(events).toEqual([
        { type: 'requests', threadId: 'ses_new' },
        { type: 'requests', threadId: 'ses_new' },
        { type: 'saved-permissions', threadId: 'ses_new' },
      ])
      service.stop()
    })
  })

  it('tells the live view what a thread nobody opened does, while the view is open', async () => {
    const { service, folder } = setup({ 'session.create': { data: { id: 'ses_new' } } })
    await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
    const sendLive = vi.fn()
    const inside = service as unknown as { dependencies: { sendLive: typeof sendLive }; onEvent(event: { type: string; data: Record<string, unknown> }, target: OpenCodeTarget): void }
    inside.dependencies.sendLive = sendLive
    const { target } = folder
    const called = (id: string): void => inside.onEvent({ type: 'session.tool.called', data: { sessionID: 'ses_new', id, input: { command: 'npm test' } } }, target)
    called('call_1')
    service.watchLive(true)
    called('call_2')
    await vi.waitFor(() => expect(sendLive).toHaveBeenCalledTimes(1))
    expect(sendLive).toHaveBeenCalledWith({ type: 'started', threadId: 'ses_new', callId: 'call_2', kind: 'run', label: 'npm test', agentId: null })
    service.stop()
  })

  it('pushes live changes only for subscribed threads', async () => {
    const { service, folder, events, store } = setup({ 'session.create': { data: { id: 'ses_new' } } })
    await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
    const emit = (type: string, data: Record<string, unknown>) =>
      (service as unknown as { onEvent(event: { type: string; data: Record<string, unknown> }): void }).onEvent({ type, data })
    emit('session.text.delta', { sessionID: 'ses_new', assistantMessageID: 'msg_1', ordinal: 0, delta: 'Hel' })
    expect(events).toEqual([])
    service.subscribe('ses_new')
    emit('session.text.delta', { sessionID: 'ses_new', assistantMessageID: 'msg_1', ordinal: 0, delta: 'Hel' })
    emit('session.reasoning.delta', { sessionID: 'ses_new', assistantMessageID: 'bad id', ordinal: 0, delta: 'x' })
    emit('session.tool.called', { sessionID: 'ses_new' })
    emit('form.created', { form: { sessionID: 'ses_new' } })
    emit('session.execution.succeeded', { sessionID: 'ses_new' })
    expect(events).toEqual([
      { type: 'delta', threadId: 'ses_new', messageId: 'msg_1', part: 'text', ordinal: 0, delta: 'Hel' },
      { type: 'messages', threadId: 'ses_new' },
      { type: 'requests', threadId: 'ses_new' },
      { type: 'running', threadId: 'ses_new', running: false },
      { type: 'messages', threadId: 'ses_new' },
    ])
    // The recorder saw them too.
    expect(store.get('ses_new')?.status).toBe('completed')
    service.unsubscribe('ses_new')
    events.length = 0
    emit('session.tool.called', { sessionID: 'ses_new' })
    expect(events).toEqual([])
    service.stop()
  })
})


describe('Inbox native attachments', () => {
  it('sends copied bytes natively and keeps a failed initial prompt on its created thread', async () => {
    const db = memoryDatabase(['ses_new'])
    const drafts = new InboxDraftStore(db)
    const { service, folder, calls, request } = setup({
      'session.create': { data: { id: 'ses_new' } },
      'session.prompt': new Error('Unavailable'),
    }, drafts)
    try {
      const key = 'draft:drf_one' as const
      await drafts.add(key, 'notes.txt', 'text/plain', new Uint8Array([65, 66]), { folderId: folder.id })
      const draft = await drafts.get(key)
      const attachmentIds = draft.attachments.map((file) => file.id)
      const thread = await service.create({ folderId: folder.id, text: '', agent: 'build', model, draftId: 'drf_one', attachmentIds, draftRevision: draft.revision })
      expect(thread.sendError).toContain('draft has been kept')
      expect(calls.find((call) => call.operation === 'session.prompt')?.request.body).toEqual({ text: '', files: [{ name: 'notes.txt', uri: 'data:application/octet-stream;base64,QUI=' }] })
      expect((await drafts.get(key)).attachments).toHaveLength(0)
      const retained = await drafts.get('thread:ses_new')
      expect(retained.attachments).toHaveLength(1)
      request.mockResolvedValue(null)
      await service.send({ threadId: thread.id, text: '', attachmentIds, draftRevision: retained.revision })
      expect((await drafts.get('thread:ses_new')).attachments).toHaveLength(0)
      expect(db.all('SELECT id FROM attachment')).toEqual([])
    } finally { service.stop() }
  })

  it('reduces oversized history pages while preserving their cursor and pagination', async () => {
    const { service, folder, request } = setup({ 'session.create': { data: { id: 'ses_new' } }, 'session.active': { data: {} } })
    await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
    const previous = request.getMockImplementation()!
    const limits: string[] = []
    request.mockImplementation(async (target, operation, input) => {
      if (operation !== 'session.message.list') return previous(target, operation, input)
      limits.push(input!.query!.limit!)
      expect(input!.query!.cursor).toBe('older-page')
      if (input!.query!.limit === '50') throw new Error('The OpenCode service sent more data than MDE accepts.')
      return { data: Array.from({ length: 25 }, (_, index) => ({ type: 'user', id: `msg_${index}`, text: 'Hello', time: { created: index } })), cursor: { next: 'next-page' } }
    })
    const page = await service.messages({ threadId: 'ses_new', cursor: 'older-page' })
    expect(limits).toEqual(['50', '25'])
    expect(page.older).toBe('next-page')
    service.stop()
  })
})

describe('Inbox new-thread drafts', () => {
  async function withDrafts(responses: Partial<Record<ServiceOperation, unknown>> = {}) {
    const db = memoryDatabase(['ses_new'])
    const drafts = new InboxDraftStore(db)
    const made = setup(responses, drafts)
    return { ...made, drafts, db, done: async () => { made.service.stop() } }
  }

  it('saves what is typed under the folder it was written for, and lists it', async () => {
    const { service, folder, done } = await withDrafts()
    try {
      expect((await service.drafts()).drafts).toEqual([])
      const draft = await service.draft({ key: 'draft:drf_one', action: 'text', text: 'Fix the login', folderId: folder.id })
      expect(draft).toEqual({ revision: 1, text: 'Fix the login', attachments: [] })
      expect((await service.drafts()).drafts).toEqual([expect.objectContaining({ id: 'drf_one', folderId: folder.id, preview: 'Fix the login', attachments: 0 })])
    } finally { await done() }
  })

  it('refuses to dispatch a sandbox draft to a host, another sandbox or a different project', async () => {
    const { service, folder, request, done } = await withDrafts()
    try {
      const sandbox = { existing: 'sbx0123456789ab' }
      const second = service.addFolder({ directory: '/home/me/other', target: wsl })
      const key = 'draft:drf_one'
      await service.draft({ key, action: 'text', text: 'Isolate', folderId: folder.id, choice: { sandbox } })
      const start = { draftId: 'drf_one', text: 'Isolate', agent: 'build', model, folderId: folder.id }
      await expect(service.create(start)).rejects.toThrow(/sandbox selection/)
      await expect(service.create({ ...start, goal: true })).rejects.toThrow(/sandbox selection/)
      await expect(service.create({ ...start, sandbox: { base: 'main', stack: 'base' } })).rejects.toThrow(/sandbox selection/)
      await expect(service.create({ ...start, sandbox, folderId: second.id })).rejects.toThrow(/sandbox selection/)
      expect(request).not.toHaveBeenCalled()
    } finally { await done() }
  })

  it('needs the folder to start or change a new thread’s draft, and one that is in the Inbox', async () => {
    const { service, folder, done } = await withDrafts()
    try {
      for (const request of [
        { key: 'draft:drf_one', action: 'text', text: 'Hi' },
        { key: 'draft:drf_one', action: 'prepend', text: 'Hi' },
        { key: 'draft:drf_one', action: 'add', name: 'a.txt', mime: 'text/plain', data: new Uint8Array([1]) },
      ] as const) await expect(service.draft(request)).rejects.toThrow('needs its folder')
      await expect(service.draft({ key: 'draft:drf_one', action: 'text', text: 'Hi', folderId: 'fld_gone' })).rejects.toThrow('no longer in the Inbox')
      expect((await service.drafts()).drafts).toEqual([])
      // Reading it, or taking a file off it, needs no folder.
      await service.draft({ key: 'draft:drf_one', action: 'text', text: 'Hi', folderId: folder.id })
      await expect(service.draft({ key: 'draft:drf_one', action: 'load' })).resolves.toMatchObject({ text: 'Hi' })
    } finally { await done() }
  })

  it('moves the draft along when the page is given another folder, however it asks', async () => {
    const { service, folder, drafts, done } = await withDrafts()
    try {
      const second = service.addFolder({ directory: '/home/me/other', target: wsl })
      await service.draft({ key: 'draft:drf_one', action: 'text', text: 'Hi', folderId: folder.id })
      await service.draft({ key: 'draft:drf_one', action: 'flush', folderId: second.id })
      expect(((await service.drafts()).drafts)[0]?.folderId).toBe(second.id)
      await service.draft({ key: 'draft:drf_one', action: 'load', folderId: folder.id })
      expect(((await service.drafts()).drafts)[0]?.folderId).toBe(folder.id)
      // A draft that is not there is not made by asking.
      await service.draft({ key: 'draft:drf_two', action: 'load', folderId: folder.id })
      expect(((await service.drafts()).drafts).map((draft) => draft.id)).toEqual(['drf_one'])
      expect(await drafts.get('draft:drf_two')).toMatchObject({ text: '', revision: 0 })
    } finally { await done() }
  })

  it('deletes a draft, and its files, with clear', async () => {
    const { service, folder, db, done } = await withDrafts()
    try {
      await service.draft({ key: 'draft:drf_one', action: 'add', name: 'a.txt', mime: 'text/plain', data: new Uint8Array([1]), folderId: folder.id })
      expect(db.all('SELECT id FROM attachment')).toHaveLength(1)
      const allow = refuseWrites(db)
      await expect(service.draft({ key: 'draft:drf_one', action: 'clear' })).rejects.toThrow()
      expect((await service.drafts()).drafts).toHaveLength(1)
      expect(db.all('SELECT id FROM attachment')).toHaveLength(1)
      allow()
      await service.draft({ key: 'draft:drf_one', action: 'clear' })
      expect((await service.drafts()).drafts).toEqual([])
      expect(db.all('SELECT id FROM attachment')).toEqual([])
    } finally { await done() }
  })

  it('starts a thread from a draft, sends its files and leaves no draft behind', async () => {
    const { service, folder, calls, drafts, done } = await withDrafts({ 'session.create': { data: { id: 'ses_new' } } })
    try {
      await service.draft({ key: 'draft:drf_one', action: 'add', name: 'notes.txt', mime: 'text/plain', data: new Uint8Array([65, 66]), folderId: folder.id })
      const { text, revision, attachments } = await service.draft({ key: 'draft:drf_one', action: 'text', text: 'Read these', folderId: folder.id })
      await service.create({ folderId: folder.id, text, agent: 'build', model, draftId: 'drf_one', attachmentIds: attachments.map((file) => file.id), draftRevision: revision })
      expect(calls.find((call) => call.operation === 'session.prompt')?.request.body).toEqual({ text: 'Read these', files: [{ name: 'notes.txt', uri: 'data:application/octet-stream;base64,QUI=' }] })
      expect((await service.drafts()).drafts).toEqual([])
      expect(await drafts.get('thread:ses_new')).toMatchObject({ text: '', attachments: [] })
    } finally { await done() }
  })

  it('starts a thread with a goal instead of a message, and leaves the draft’s files in the new thread’s box', async () => {
    const { service, folder, calls, drafts, store, done } = await withDrafts({ 'session.create': { data: { id: 'ses_new' } }, 'session.command': null })
    try {
      await service.draft({ key: 'draft:drf_one', action: 'add', name: 'notes.txt', mime: 'text/plain', data: new Uint8Array([65]), folderId: folder.id })
      // The box gave the command up when it ran it.
      await service.draft({ key: 'draft:drf_one', action: 'text', text: '', folderId: folder.id })
      const thread = await service.create({ folderId: folder.id, text: '  Make the tests pass.  ', goal: true, agent: 'build', model, draftId: 'drf_one' })
      expect(thread.sendError).toBeUndefined()
      expect(calls.map((call) => call.operation)).not.toContain('session.prompt')
      expect(calls.find((call) => call.operation === 'session.command')?.request).toEqual({ params: { sessionID: 'ses_new' }, body: { name: 'goal', text: 'Make the tests pass.' } })
      expect(store.get('ses_new')?.status).toBe('working')
      expect((await service.drafts()).drafts).toEqual([])
      expect(await drafts.get('thread:ses_new')).toMatchObject({ text: '', attachments: [{ name: 'notes.txt' }] })
    } finally { await done() }
  })

  it('starts a goal thread with nothing left behind when the draft was only the command', async () => {
    const { service, folder, drafts, done } = await withDrafts({ 'session.create': { data: { id: 'ses_new' } }, 'session.command': null })
    try {
      await service.draft({ key: 'draft:drf_one', action: 'text', text: '/goal Ship it', folderId: folder.id })
      await service.draft({ key: 'draft:drf_one', action: 'text', text: '', folderId: folder.id })
      await service.create({ folderId: folder.id, text: 'Ship it', goal: true, agent: 'build', model, draftId: 'drf_one' })
      expect((await service.drafts()).threads).toEqual([])
      expect(await drafts.get('thread:ses_new')).toMatchObject({ text: '', attachments: [] })
    } finally { await done() }
  })

  it('keeps a goal that could not be set as /goal in the new thread’s box, and says why', async () => {
    const { service, folder, drafts, store, done } = await withDrafts({
      'session.create': { data: { id: 'ses_new' } },
      'session.command': new OpenCodeServiceError('Command not found: goal', 404, 'CommandNotFoundError'),
    })
    try {
      const thread = await service.create({ folderId: folder.id, text: 'Ship it', goal: true, agent: 'build', model, draftId: 'drf_one' })
      expect(thread.sendError).toMatch(/does not support goals/)
      expect(store.get('ses_new')?.status).toBe('idle')
      expect(await drafts.get('thread:ses_new')).toMatchObject({ text: '/goal Ship it' })
    } finally { await done() }
    const other = await withDrafts({ 'session.create': { data: { id: 'ses_new' } }, 'session.command': new Error('Unavailable') })
    try {
      const thread = await other.service.create({ folderId: other.folder.id, text: 'Ship it', goal: true, agent: 'build', model })
      expect(thread.sendError).toBe('Could not set the goal. Run /goal in this thread to try again.')
    } finally { await other.done() }
  })

  it('refuses a goal OpenCode would refuse, or one with files, before making anything', async () => {
    const { service, folder, calls, done } = await withDrafts({ 'session.create': { data: { id: 'ses_new' } }, 'session.command': null })
    try {
      await expect(service.create({ folderId: folder.id, text: 'pause', goal: true, agent: 'build', model })).rejects.toThrow()
      await expect(service.create({ folderId: folder.id, text: '  ', goal: true, agent: 'build', model })).rejects.toThrow('Say what the goal is.')
      await expect(service.create({ folderId: folder.id, text: 'Ship it', goal: true, agent: 'build', model, draftId: 'drf_one', attachmentIds: ['a'] })).rejects.toThrow('cannot carry attached files')
      expect(calls).toEqual([])
    } finally { await done() }
  })

  it('keeps the draft listed when the thread could not be created at all', async () => {
    const { service, folder, done } = await withDrafts({ 'session.create': new Error('Unavailable') })
    try {
      await service.draft({ key: 'draft:drf_one', action: 'text', text: 'Hello', folderId: folder.id })
      await expect(service.create({ folderId: folder.id, text: 'Hello', agent: 'build', model, draftId: 'drf_one' })).rejects.toThrow('Unavailable')
      expect(((await service.drafts()).drafts).map((draft) => draft.id)).toEqual(['drf_one'])
    } finally { await done() }
  })

  it('does not take files that are not from a draft, or from another draft', async () => {
    const { service, folder, done } = await withDrafts({ 'session.create': { data: { id: 'ses_new' } } })
    try {
      await service.draft({ key: 'draft:drf_one', action: 'add', name: 'a.txt', mime: 'text/plain', data: new Uint8Array([1]), folderId: folder.id })
      const { revision, attachments } = await service.draft({ key: 'draft:drf_one', action: 'load' })
      const ids = attachments.map((file) => file.id)
      await expect(service.create({ folderId: folder.id, text: '', agent: 'build', model, attachmentIds: ids, draftRevision: revision })).rejects.toThrow('do not belong to a draft')
      await expect(service.create({ folderId: folder.id, text: '', agent: 'build', model, draftId: 'drf_other', attachmentIds: ids, draftRevision: revision })).rejects.toThrow('draft changed')
      expect(((await service.drafts()).drafts).map((draft) => draft.id)).toEqual(['drf_one'])
    } finally { await done() }
  })

  it('keeps a thread’s draft under the thread, with no folder to name', async () => {
    const { service, folder, done } = await withDrafts({ 'session.create': { data: { id: 'ses_new' } } })
    try {
      await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
      await service.draft({ key: 'thread:ses_new', action: 'text', text: 'And then' })
      expect((await service.drafts()).drafts).toEqual([])
    } finally { await done() }
  })

  it('names the threads with an unsent message, but only the ones the Inbox has, and not once it is sent or emptied', async () => {
    const { service, folder, drafts, done } = await withDrafts({ 'session.create': { data: { id: 'ses_new' } } })
    try {
      expect((await service.drafts()).threads).toEqual([])
      await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
      await service.draft({ key: 'thread:ses_new', action: 'text', text: 'And then' })
      // A box left behind by a thread that is no longer listed is not worth a mark.
      await drafts.text('thread:ses_gone', 'Orphaned')
      // A new thread is a draft of its own, not a thread.
      await service.draft({ key: 'draft:drf_one', action: 'text', text: 'Fresh', folderId: folder.id })
      expect(await service.drafts()).toEqual({ drafts: [expect.objectContaining({ id: 'drf_one' })], threads: ['ses_new'] })
      await service.draft({ key: 'thread:ses_new', action: 'text', text: '' })
      expect((await service.drafts()).threads).toEqual([])
    } finally { await done() }
  })

  it('remembers how a new thread would start, and lists it with the draft', async () => {
    const { service, folder, done } = await withDrafts()
    try {
      const choice = { agent: 'plan', model, worktree: { base: 'main', branch: 'topic/x' } }
      await service.draft({ key: 'draft:drf_one', action: 'text', text: 'Try it', folderId: folder.id, choice })
      expect((await service.drafts()).drafts).toEqual([expect.objectContaining({ id: 'drf_one', choice })])
      // The text goes on being saved with the choice left out, as before the options are known.
      await service.draft({ key: 'draft:drf_one', action: 'text', text: 'Try it more', folderId: folder.id })
      expect((await service.drafts()).drafts[0]).toMatchObject({ preview: 'Try it more', choice })
    } finally { await done() }
  })

  it('changes the choice of an existing draft when the page loads or flushes it, and starts none that way', async () => {
    const { service, folder, done } = await withDrafts()
    try {
      await service.draft({ key: 'draft:drf_one', action: 'text', text: 'Try it', folderId: folder.id, choice: { agent: 'build', model, worktree: { base: 'main' } } })
      await service.draft({ key: 'draft:drf_one', action: 'flush', folderId: folder.id, choice: { agent: 'plan', model } })
      expect((await service.drafts()).drafts[0]!.choice).toEqual({ agent: 'plan', model })
      await service.draft({ key: 'draft:drf_one', action: 'load', folderId: folder.id, choice: { agent: 'build', model, worktree: { base: 'dev' } } })
      expect((await service.drafts()).drafts[0]!.choice).toEqual({ agent: 'build', model, worktree: { base: 'dev' } })
      await service.draft({ key: 'draft:drf_two', action: 'load', folderId: folder.id, choice: { agent: 'plan', model } })
      await service.draft({ key: 'draft:drf_two', action: 'flush', folderId: folder.id, choice: { agent: 'plan', model } })
      expect((await service.drafts()).drafts.map((draft) => draft.id)).toEqual(['drf_one'])
    } finally { await done() }
  })

  it('is not there where the Inbox is not', async () => {
    const { service, disable, done } = await withDrafts()
    try {
      disable()
      await expect(service.drafts()).rejects.toThrow()
    } finally { await done() }
  })
})

describe('Inbox chat service worktrees', () => {
  const worktree = { repository: '/home/me/app', root: '/home/me/.mde/worktrees/app-abc/1a2b3c4d', branch: 'mde/1a2b3c4d', base: 'origin/main' }
  const made = { directory: worktree.root, worktree }

  function fake() {
    return {
      info: vi.fn(async () => ({ repository: true, branch: 'main', branches: [{ name: 'main', remote: false }] })),
      create: vi.fn(async () => made),
      remove: vi.fn(async () => {}),
      discard: vi.fn(async () => {}),
      list: vi.fn(async (): Promise<InboxWorktreeEntry[]> => []),
      removeRoot: vi.fn(async () => {}),
      deleteBranch: vi.fn(async (): Promise<string | null> => null),
      status: vi.fn(async () => ({ repository: true, branch: 'main', changes: 2 })),
    }
  }

  it('starts the session in a new worktree and records the thread there', async () => {
    const worktrees = fake()
    const { service, store, folder, calls } = setup({ 'session.create': { data: { id: 'ses_new', title: 'New session' } } }, undefined, worktrees)
    const thread = await service.create({ folderId: folder.id, text: 'Fix the login', agent: 'plan', model, worktree: { base: 'origin/main' } })
    expect(worktrees.create).toHaveBeenCalledWith(expect.objectContaining({ id: folder.id, directory: '/home/me/app' }), 'origin/main', undefined)
    expect(calls[0]?.request.body).toEqual({
      agent: 'plan', model: { id: 'model-1', providerID: 'provider-1' }, location: { directory: worktree.root },
    })
    expect(thread).toMatchObject({ id: 'ses_new', directory: worktree.root, folderId: folder.id, worktree })
    expect(store.get('ses_new')).toMatchObject({ directory: worktree.root, worktree })
    expect(worktrees.discard).not.toHaveBeenCalled()
    service.stop()
  })

  it('passes a chosen branch name on to the worktree', async () => {
    const worktrees = fake()
    const { service, folder } = setup({ 'session.create': { data: { id: 'ses_new' } } }, undefined, worktrees)
    await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model, worktree: { base: 'main', branch: 'feature/dark-mode' } })
    expect(worktrees.create).toHaveBeenLastCalledWith(expect.objectContaining({ id: folder.id }), 'main', 'feature/dark-mode')
    service.stop()
  })

  it('leaves a thread without a worktree request in the folder, without touching Git', async () => {
    const worktrees = fake()
    const { service, folder, calls } = setup({ 'session.create': { data: { id: 'ses_new' } } }, undefined, worktrees)
    const thread = await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
    expect(calls[0]?.request.body).toMatchObject({ location: { directory: '/home/me/app' } })
    expect(thread.directory).toBe('/home/me/app')
    expect(thread.worktree).toBeUndefined()
    expect(worktrees.create).not.toHaveBeenCalled()
    service.stop()
  })

  it('removes the new worktree when the session cannot be created', async () => {
    const worktrees = fake()
    const { service, store, folder } = setup({ 'session.create': new Error('Service unavailable') }, undefined, worktrees)
    await expect(service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model, worktree: { base: 'main' } })).rejects.toThrow('Service unavailable')
    expect(worktrees.discard).toHaveBeenCalledWith(wsl, worktree)
    expect(store.list()).toEqual([])
    service.stop()
  })

  it('keeps the worktree when only the first message fails, because the thread exists and its draft is kept', async () => {
    const worktrees = fake()
    const { service, store, folder } = setup({
      'session.create': { data: { id: 'ses_new' } },
      'session.prompt': new Error('Model unavailable'),
    }, undefined, worktrees)
    await expect(service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model, worktree: { base: 'main' } })).rejects.toThrow('Model unavailable')
    expect(worktrees.discard).not.toHaveBeenCalled()
    expect(store.get('ses_new')?.worktree).toEqual(worktree)
    service.stop()
  })

  it('does not start a session when the worktree cannot be made', async () => {
    const worktrees = fake()
    worktrees.create.mockRejectedValue(new Error('Could not create the worktree: no space left'))
    const { service, folder, calls } = setup({}, undefined, worktrees)
    await expect(service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model, worktree: { base: 'main' } })).rejects.toThrow('no space left')
    expect(calls).toEqual([])
    expect(worktrees.discard).not.toHaveBeenCalled()
  })

  describe('worktree folders', () => {
    it('lists a new worktree as a folder of its own, cut from the folder it was started in', async () => {
      const worktrees = fake()
      const { service, store, folder } = setup({ 'session.create': { data: { id: 'ses_new' } } }, undefined, worktrees)
      const thread = await service.create({ folderId: folder.id, text: 'Fix the login', agent: 'plan', model, worktree: { base: 'origin/main' } })
      const listed = store.folders().filter((item) => item.worktree)
      expect(listed).toEqual([{
        id: expect.stringMatching(/^fld_/), name: 'app · mde/1a2b3c4d', directory: worktree.root, target: wsl,
        createdAt: expect.any(Number), lastUsedAt: expect.any(Number), worktree,
      }])
      expect(listed[0]!.id).not.toBe(folder.id)
      // The thread itself belongs to the folder it was started in, and the composer stays there.
      expect(thread.folderId).toBe(folder.id)
      expect(store.composer()).toMatchObject({ folderId: folder.id })
      expect(service.folders().folders.map((item) => item.id)).toContain(listed[0]!.id)
      service.stop()
    })

    it('lists no folder when there is no worktree, or when the thread could not be started', async () => {
      const plain = setup({ 'session.create': { data: { id: 'ses_one' } } }, undefined, fake())
      await plain.service.create({ folderId: plain.folder.id, text: 'Hi', agent: 'build', model })
      expect(plain.store.folders()).toHaveLength(1)
      plain.service.stop()

      const failing = setup({ 'session.create': new Error('Service unavailable') }, undefined, fake())
      await expect(failing.service.create({ folderId: failing.folder.id, text: 'Hi', agent: 'build', model, worktree: { base: 'main' } })).rejects.toThrow('Service unavailable')
      expect(failing.store.folders()).toHaveLength(1)
      failing.service.stop()
    })

    const listedTree = { id: 'fld_tree', name: 'app · mde/1a2b3c4d', directory: worktree.root, target: wsl, createdAt: 1, lastUsedAt: 1, worktree }

    it('starts a thread in a worktree folder inside it, with its worktree record and without making another', async () => {
      const worktrees = fake()
      const { service, store, calls } = setup({ 'session.create': { data: { id: 'ses_second' } } }, undefined, worktrees)
      store.putFolder(listedTree)
      const thread = await service.create({ folderId: 'fld_tree', text: 'Second', agent: 'build', model })
      expect(worktrees.create).not.toHaveBeenCalled()
      expect(calls[0]?.request.body).toMatchObject({ location: { directory: worktree.root } })
      expect(thread).toMatchObject({ id: 'ses_second', directory: worktree.root, folderId: 'fld_tree', worktree })
      expect(store.get('ses_second')?.worktree).toEqual(worktree)
      // Using it counts as use, and it is what the composer comes back to.
      expect(store.folder('fld_tree')!.lastUsedAt).toBe(1_000)
      expect(store.composer()).toMatchObject({ folderId: 'fld_tree' })
      expect(store.folders().filter((item) => item.worktree)).toHaveLength(1)
      service.stop()
    })

    it('does not cut a worktree from a worktree folder', async () => {
      const worktrees = fake()
      const { service, store, calls } = setup({}, undefined, worktrees)
      store.putFolder(listedTree)
      await expect(service.create({ folderId: 'fld_tree', text: 'Hi', agent: 'build', model, worktree: { base: 'main' } })).rejects.toThrow('already a worktree')
      expect(worktrees.create).not.toHaveBeenCalled()
      expect(calls).toEqual([])
      service.stop()
    })

    it('drops the folder, its draft and a composer pointing at it when the worktree is removed', async () => {
      const worktrees = fake()
      const { service, store, folder } = setup({ 'session.create': { data: { id: 'ses_new' } } }, undefined, worktrees)
      await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model, worktree: { base: 'main' } })
      const listed = store.folders().find((item) => item.worktree)!
      service.setComposer({ folderId: listed.id })
      await service.removeThreadWorktree('ses_new')
      expect(store.folder(listed.id)).toBeUndefined()
      expect(store.folder(folder.id)).toBeDefined()
      expect(store.composer().folderId).toBeUndefined()
      service.stop()
    })

    it('deletes a conversation from OpenCode by its thread, and takes one that is gone there for deleted', async () => {
      const { service, store, request, folder } = setup({ 'session.create': { data: { id: 'ses_new' } } })
      await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
      request.mockClear()
      await service.deleteConversation('ses_new')
      expect(request.mock.calls).toEqual([[wsl, 'session.remove', { params: { sessionID: 'ses_new' } }]])
      expect(store.get('ses_new')).toBeDefined()
      request.mockRejectedValueOnce(new OpenCodeServiceError('Session not found', 404, 'SessionNotFoundError'))
      await expect(service.deleteConversation('ses_new')).resolves.toBeUndefined()
      const missingLocation = new OpenCodeServiceError('Location not found', 404, 'LocationNotFoundError')
      request.mockRejectedValueOnce(missingLocation)
      await expect(service.deleteConversation('ses_new')).rejects.toBe(missingLocation)
      expect(store.get('ses_new')).toBeDefined()
      request.mockRejectedValueOnce(new OpenCodeServiceError('OpenCode answered with status 404.', 404))
      await expect(service.deleteConversation('ses_new')).rejects.toThrow('Update OpenCode')
      request.mockRejectedValueOnce(new Error('Could not reach the OpenCode background service.'))
      await expect(service.deleteConversation('ses_new')).rejects.toThrow('Could not reach')
      await expect(service.deleteConversation('ses_unknown')).rejects.toThrow()
      service.stop()
    })

    it('keeps the folder when the worktree cannot be removed, and leaves other worktrees alone', async () => {
      const worktrees = fake()
      const { service, store, folder } = setup({ 'session.create': { data: { id: 'ses_new' } } }, undefined, worktrees)
      await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model, worktree: { base: 'main' } })
      store.putFolder({ id: 'fld_other', name: 'app · mde/other', directory: '/home/me/.mde/worktrees/app-abc/other', target: wsl, createdAt: 1, lastUsedAt: 1, worktree: { ...worktree, root: '/home/me/.mde/worktrees/app-abc/other' } })
      worktrees.remove.mockRejectedValueOnce(new Error('Could not remove the worktree: it has changes'))
      await expect(service.removeThreadWorktree('ses_new')).rejects.toThrow('it has changes')
      expect(store.folders().filter((item) => item.worktree)).toHaveLength(2)
      await service.removeThreadWorktree('ses_new')
      expect(store.folders().filter((item) => item.worktree).map((item) => item.id)).toEqual(['fld_other'])
      service.stop()
    })

    describe('from the worktree manager', () => {
      const entry = { target: wsl, root: worktree.root, repository: worktree.repository, branch: worktree.branch, missing: false, changes: 0, unmerged: 0 }

      async function started(worktrees: ReturnType<typeof fake>) {
        const made = setup({ 'session.create': { data: { id: 'ses_new' } } }, undefined, worktrees)
        await made.service.create({ folderId: made.folder.id, text: 'Hi', agent: 'build', model, worktree: { base: 'main' } })
        const idle = (id: string) => made.store.put({ ...made.store.get(id)!, status: 'idle' })
        return { ...made, idle }
      }

      it('lists from the projects’ own folders and from what MDE recorded, with what is in each', async () => {
        const worktrees = fake()
        worktrees.list.mockResolvedValue([entry])
        const { service, folder } = await started(worktrees)
        await expect(service.worktreeList()).resolves.toEqual([entry])
        const [repositories, records, options] = worktrees.list.mock.calls[0] as unknown as Parameters<NonNullable<InboxChatDependencies['worktrees']>['list']>
        expect(repositories).toEqual([{ target: wsl, directory: folder.directory }])
        expect(records).toEqual(expect.arrayContaining([expect.objectContaining({ target: wsl, root: worktree.root, base: worktree.base })]))
        expect(options).toEqual({ status: true })
        service.stop()
      })

      it('removes it, drops its folder entry and keeps its threads to be read only', async () => {
        const worktrees = fake()
        worktrees.list.mockResolvedValue([entry])
        const { service, store, idle } = await started(worktrees)
        idle('ses_new')
        store.put({ ...store.get('ses_new')!, pinned: true })
        await expect(service.removeWorktree({ target: wsl, root: worktree.root, force: true })).resolves.toEqual({ threads: ['ses_new'] })
        expect(worktrees.removeRoot).toHaveBeenCalledWith(wsl, worktree.repository, worktree.root, { force: true })
        expect(worktrees.deleteBranch).not.toHaveBeenCalled()
        expect(store.folders().filter((item) => item.worktree)).toEqual([])
        expect(store.get('ses_new')).toMatchObject({ archived: true, worktreeRemovedAt: expect.any(Number), worktree })
        expect(store.get('ses_new')?.pinned).toBeUndefined()
        // Nothing runs in a folder that is gone.
        await expect(service.send({ threadId: 'ses_new', text: 'More' })).rejects.toThrow('can only be read')
        await expect(service.fork({ threadId: 'ses_new' })).rejects.toThrow('can only be read')
        await expect(service.redo('ses_new')).rejects.toThrow('can only be read')
        service.stop()
      })

      it('deletes the branch only when asked, and says when Git refused', async () => {
        const worktrees = fake()
        worktrees.list.mockResolvedValue([entry])
        worktrees.deleteBranch.mockResolvedValue('Could not delete the branch mde/1a2b3c4d: it is checked out')
        const { service, idle } = await started(worktrees)
        idle('ses_new')
        await expect(service.removeWorktree({ target: wsl, root: worktree.root, deleteBranch: true }))
          .resolves.toEqual({ threads: ['ses_new'], branchError: 'Could not delete the branch mde/1a2b3c4d: it is checked out' })
        expect(worktrees.deleteBranch).toHaveBeenCalledWith(wsl, worktree.repository, worktree.branch)
        service.stop()
      })

      it('refuses while a thread runs in it, and a worktree MDE does not list', async () => {
        const worktrees = fake()
        worktrees.list.mockResolvedValue([entry])
        const { service, store } = await started(worktrees)
        await expect(service.removeWorktree({ target: wsl, root: worktree.root })).rejects.toThrow('Stop it first')
        await expect(service.removeWorktree({ target: wsl, root: '/home/me/app' })).rejects.toThrow('did not make')
        await expect(service.removeWorktree({ target: { kind: 'native' }, root: worktree.root })).rejects.toThrow('did not make')
        expect(worktrees.removeRoot).not.toHaveBeenCalled()
        expect(store.get('ses_new')?.worktreeRemovedAt).toBeUndefined()
        service.stop()
      })

      it('leaves the threads as they were when Git refuses', async () => {
        const worktrees = fake()
        worktrees.list.mockResolvedValue([entry])
        worktrees.removeRoot.mockRejectedValue(new Error('Could not remove the worktree: it has changes'))
        const { service, store, idle } = await started(worktrees)
        idle('ses_new')
        await expect(service.removeWorktree({ target: wsl, root: worktree.root })).rejects.toThrow('it has changes')
        expect(store.get('ses_new')).toMatchObject({ archived: false })
        expect(store.folders().filter((item) => item.worktree)).toHaveLength(1)
        service.stop()
      })
    })
  })

  describe('goals (/goal)', () => {
    const active = { id: 'goal-1', objective: 'Make the tests pass', status: 'active', rounds: 2, maxRounds: 50, boot: 'boot-1', updatedAt: 1_700_000_000_000, reason: 'The typecheck still fails.' }
    const created = { 'session.create': { data: { id: 'ses_new' } } } as const
    const emit = (service: unknown, type: string, data: Record<string, unknown>) =>
      (service as { onEvent(event: { type: string; data: Record<string, unknown> }): void }).onEvent({ type, data })

    it('reads the goal from the plugin with the thread and the folder it runs in, and nothing else', async () => {
      const { service, folder, calls } = setup({ ...created, 'goal.get': { output: active } })
      await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
      calls.length = 0
      await expect(service.goal('ses_new')).resolves.toEqual({
        id: 'goal-1', objective: 'Make the tests pass', status: 'active', rounds: 2, maxRounds: 50, updatedAt: 1_700_000_000_000, reason: 'The typecheck still fails.',
      })
      expect(calls).toEqual([{ operation: 'goal.get', request: { query: { 'location[directory]': folder.directory }, body: { input: { sessionID: 'ses_new' } } } }])
      service.stop()
    })

    it('says there is no goal when the plugin has none, or when this OpenCode has no goal plugin, and passes other failures on', async () => {
      const none = setup({ ...created, 'goal.get': { output: null } })
      await none.service.create({ folderId: none.folder.id, text: 'Hi', agent: 'build', model })
      await expect(none.service.goal('ses_new')).resolves.toBeNull()
      const old = setup({ ...created, 'goal.get': new OpenCodeServiceError('OpenCode answered with status 404.', 404) })
      await old.service.create({ folderId: old.folder.id, text: 'Hi', agent: 'build', model })
      await expect(old.service.goal('ses_new')).resolves.toBeNull()
      const unavailable = setup({ ...created, 'goal.get': new OpenCodeServiceError('RPC is unavailable: opencode.goal', 400, 'RpcError') })
      await unavailable.service.create({ folderId: unavailable.folder.id, text: 'Hi', agent: 'build', model })
      await expect(unavailable.service.goal('ses_new')).resolves.toBeNull()
      const down = setup({ ...created, 'goal.get': new Error('Could not reach the OpenCode background service.') })
      await down.service.create({ folderId: down.folder.id, text: 'Hi', agent: 'build', model })
      await expect(down.service.goal('ses_new')).rejects.toThrow('Could not reach')
      const odd = setup({ ...created, 'goal.get': { data: 'surprise' } })
      await odd.service.create({ folderId: odd.folder.id, text: 'Hi', agent: 'build', model })
      await expect(odd.service.goal('ses_new')).rejects.toThrow('does not understand')
      for (const each of [none, old, unavailable, down, odd]) each.service.stop()
    })

    it('refuses a thread the Inbox does not hold, and every request when the Inbox is off, without asking the service', async () => {
      const { service, folder, calls, disable } = setup({ ...created, 'goal.get': { output: null }, 'session.command': null })
      await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
      calls.length = 0
      await expect(service.goal('ses_unknown')).rejects.toThrow()
      await expect(service.setGoal({ threadId: 'ses_unknown', action: 'pause' })).rejects.toThrow()
      disable()
      await expect(service.goal('ses_new')).rejects.toThrow('only available')
      await expect(service.setGoal({ threadId: 'ses_new', action: 'pause' })).rejects.toThrow('only available')
      expect(calls).toEqual([])
      service.stop()
    })

    it('sets a goal by running /goal with the objective, which starts the thread working', async () => {
      const { service, folder, calls, store } = setup({ ...created, 'session.command': null })
      await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
      store.put({ ...store.get('ses_new')!, status: 'completed' })
      calls.length = 0
      await service.setGoal({ threadId: 'ses_new', action: 'set', objective: '  Make the tests pass.\nThen the typecheck.  ' })
      expect(calls).toEqual([{ operation: 'session.command', request: { params: { sessionID: 'ses_new' }, body: { name: 'goal', text: 'Make the tests pass.\nThen the typecheck.' } } }])
      expect(store.get('ses_new')?.status).toBe('working')
      service.stop()
    })

    it('switches to the agent and model the box shows before it starts the goal, as a message would, and remembers them', async () => {
      const { service, folder, calls, store } = setup({
        ...created,
        'session.get': { data: { id: 'ses_new', agent: 'build', model: { id: 'model-1', providerID: 'provider-1' } } },
        'session.command': null,
      })
      await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
      calls.length = 0
      const other = { id: 'free-2', providerId: 'opencode' }
      await service.setGoal({ threadId: 'ses_new', action: 'set', objective: 'Ship it', agent: 'plan', model: other })
      expect(calls.map((call) => call.operation)).toEqual(['session.get', 'session.switchAgent', 'session.switchModel', 'session.command'])
      expect(calls[1]!.request).toEqual({ params: { sessionID: 'ses_new' }, body: { agent: 'plan' } })
      expect(calls[2]!.request).toEqual({ params: { sessionID: 'ses_new' }, body: { model: { id: 'free-2', providerID: 'opencode' } } })
      expect(store.composer()).toMatchObject({ agent: 'plan', model: other })
      service.stop()
    })

    it('does not touch the agent or model when the box shows the ones the thread has', async () => {
      const { service, folder, calls } = setup({
        ...created,
        'session.get': { data: { id: 'ses_new', agent: 'build', model: { id: 'model-1', providerID: 'provider-1' } } },
        'session.command': null,
      })
      await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
      calls.length = 0
      await service.setGoal({ threadId: 'ses_new', action: 'set', objective: 'Ship it', agent: 'build', model })
      expect(calls.map((call) => call.operation)).toEqual(['session.get', 'session.command'])
      service.stop()
    })

    it('pauses, resumes and clears by running /goal with that word and nothing else; only pause and clear leave the thread as it is', async () => {
      const { service, folder, calls, store } = setup({ ...created, 'session.command': null })
      await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
      store.put({ ...store.get('ses_new')!, status: 'completed' })
      for (const action of ['pause', 'clear'] as const) {
        calls.length = 0
        await service.setGoal({ threadId: 'ses_new', action })
        expect(calls).toEqual([{ operation: 'session.command', request: { params: { sessionID: 'ses_new' }, body: { name: 'goal', text: action } } }])
      }
      expect(store.get('ses_new')?.status).toBe('completed')
      calls.length = 0
      await service.setGoal({ threadId: 'ses_new', action: 'resume' })
      expect(calls).toEqual([{ operation: 'session.command', request: { params: { sessionID: 'ses_new' }, body: { name: 'goal', text: 'resume' } } }])
      expect(store.get('ses_new')?.status).toBe('working')
      service.stop()
    })

    it('refuses an objective OpenCode would read as an action, or reject, without asking the service anything', async () => {
      const { service, folder, calls } = setup({ ...created, 'session.command': null })
      await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
      calls.length = 0
      await expect(service.setGoal({ threadId: 'ses_new', action: 'set', objective: ' Pause ' })).rejects.toThrow('would be read as /goal pause')
      await expect(service.setGoal({ threadId: 'ses_new', action: 'set', objective: '"clear"' })).rejects.toThrow('would be read as /goal clear')
      await expect(service.setGoal({ threadId: 'ses_new', action: 'set', objective: '   ' })).rejects.toThrow('Say what the goal is.')
      await expect(service.setGoal({ threadId: 'ses_new', action: 'set', objective: 'x'.repeat(4001), agent: 'plan' })).rejects.toThrow('at most 4,000 characters')
      expect(calls).toEqual([])
      service.stop()
    })

    it('passes OpenCode’s reason on when it refuses, and says to update OpenCode when it has no goal command', async () => {
      const refuse = setup({ ...created, 'session.command': new OpenCodeServiceError('No active goal to pause.', 500, 'CommandExecutionError') })
      await refuse.service.create({ folderId: refuse.folder.id, text: 'Hi', agent: 'build', model })
      await expect(refuse.service.setGoal({ threadId: 'ses_new', action: 'pause' })).rejects.toThrow('No active goal to pause.')
      const old = setup({ ...created, 'session.command': new OpenCodeServiceError('Command not found: goal', 404, 'CommandNotFoundError') })
      await old.service.create({ folderId: old.folder.id, text: 'Hi', agent: 'build', model })
      await expect(old.service.setGoal({ threadId: 'ses_new', action: 'pause' })).rejects.toThrow('does not support goals. Update OpenCode')
      const bare = setup({ ...created, 'session.command': new OpenCodeServiceError('OpenCode answered with status 404.', 404) })
      await bare.service.create({ folderId: bare.folder.id, text: 'Hi', agent: 'build', model })
      await expect(bare.service.setGoal({ threadId: 'ses_new', action: 'pause' })).rejects.toThrow('does not support goals')
      const gone = setup({ ...created, 'session.command': new OpenCodeServiceError('Session not found: ses_new', 404, 'SessionNotFoundError') })
      await gone.service.create({ folderId: gone.folder.id, text: 'Hi', agent: 'build', model })
      await expect(gone.service.setGoal({ threadId: 'ses_new', action: 'pause' })).rejects.toThrow('Session not found')
      // A refused start leaves the thread's status alone.
      refuse.store.put({ ...refuse.store.get('ses_new')!, status: 'completed' })
      await expect(refuse.service.setGoal({ threadId: 'ses_new', action: 'set', objective: 'Do it' })).rejects.toThrow('No active goal')
      expect(refuse.store.get('ses_new')?.status).toBe('completed')
      for (const each of [refuse, old, bare, gone]) each.service.stop()
    })

    it('tells a subscribed thread when its goal is set, changed or cleared, and ignores other threads and goals it cannot read', async () => {
      const { service, folder, events } = setup(created)
      await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
      service.subscribe('ses_new')
      emit(service, 'rpc.opencode.goal.changed', { sessionID: 'ses_new', goal: active })
      emit(service, 'rpc.opencode.goal.changed', { sessionID: 'ses_new', goal: { ...active, status: 'complete', reason: 'All green.' } })
      emit(service, 'rpc.opencode.goal.changed', { sessionID: 'ses_new', goal: null })
      emit(service, 'rpc.opencode.goal.changed', { sessionID: 'ses_other', goal: active })
      emit(service, 'rpc.opencode.goal.changed', { sessionID: 'ses_new', goal: { ...active, status: 'exploded' } })
      emit(service, 'rpc.opencode.goal.changed', { sessionID: 'ses_new' })
      emit(service, 'rpc.opencode.goal.changed', { goal: active })
      const goals = events.filter((event) => event.type === 'goal')
      expect(goals).toEqual([
        { type: 'goal', threadId: 'ses_new', goal: expect.objectContaining({ id: 'goal-1', status: 'active', rounds: 2 }) },
        { type: 'goal', threadId: 'ses_new', goal: expect.objectContaining({ status: 'complete', reason: 'All green.' }) },
        { type: 'goal', threadId: 'ses_new', goal: null },
      ])
      // A goal change is not a change to the messages; the conversation is not read again for it.
      expect(events.filter((event) => event.type === 'messages')).toEqual([])
      service.stop()
    })

    it('reads the conversation again when the goal writes into it', async () => {
      const { service, folder, events } = setup(created)
      await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model })
      service.subscribe('ses_new')
      emit(service, 'session.synthetic', { sessionID: 'ses_new' })
      expect(events).toEqual([{ type: 'messages', threadId: 'ses_new' }])
      service.stop()
    })
  })

  it('refuses a worktree request when worktrees are unavailable', async () => {
    const { service, folder, calls } = setup()
    await expect(service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model, worktree: { base: 'main' } })).rejects.toThrow('Git worktrees are unavailable.')
    expect(calls).toEqual([])
  })

  it('reports Git details for a folder, and none when worktrees are unavailable', async () => {
    const worktrees = fake()
    const { service, folder } = setup({}, undefined, worktrees)
    await expect(service.gitInfo({ folderId: folder.id })).resolves.toEqual({ repository: true, branch: 'main', branches: [{ name: 'main', remote: false }] })
    expect(worktrees.info).toHaveBeenCalledWith(expect.objectContaining({ id: folder.id }))
    const bare = setup()
    await expect(bare.service.gitInfo({ folderId: bare.folder.id })).resolves.toEqual({ repository: false, branch: null, branches: [] })
    await expect(service.gitInfo({ folderId: 'fld_gone' })).rejects.toThrow('no longer in the Inbox')
  })

  it('removes a thread’s worktree with the other threads in view, and passes Git’s refusal on', async () => {
    const worktrees = fake()
    const { service, store, folder } = setup({ 'session.create': { data: { id: 'ses_new' } } }, undefined, worktrees)
    await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model, worktree: { base: 'main' } })
    await service.removeThreadWorktree('ses_new')
    expect(worktrees.remove).toHaveBeenCalledWith(expect.objectContaining({ id: 'ses_new' }), store.list())
    worktrees.remove.mockRejectedValue(new Error('Could not remove the worktree: it has changes'))
    await expect(service.removeThreadWorktree('ses_new')).rejects.toThrow('it has changes')
    await expect(service.removeThreadWorktree('ses_gone')).rejects.toThrow('no longer in the Inbox')
    service.stop()
  })
})

describe('threads an agent starts through the MDE MCP', () => {
  it('marks the thread and leaves the new-thread page’s choices alone', async () => {
    const { service, store, folder } = setup({ 'session.create': { data: { id: 'ses_child', title: 'Child' } } })
    const before = store.composer()
    const thread = await service.create({ folderId: folder.id, text: 'Write the tests', agent: 'build', model }, { spawnedBy: { threadId: 'ses_parent' } })
    expect(thread).toMatchObject({ id: 'ses_child', spawnedBy: { threadId: 'ses_parent' }, status: 'working' })
    expect(store.get('ses_child')?.spawnedBy).toEqual({ threadId: 'ses_parent' })
    expect(store.composer()).toEqual(before)
    service.stop()
  })

  it('keeps the agent’s prompt as the thread’s draft when it could not be sent', async () => {
    const drafts = new InboxDraftStore(memoryDatabase(['ses_child']))
    const { service, store, folder } = setup({
      'session.create': { data: { id: 'ses_child' } },
      'session.prompt': new Error('Model unavailable'),
    }, drafts)
    try {
      const thread = await service.create({ folderId: folder.id, text: 'Write the tests', agent: 'build', model }, { spawnedBy: {} })
      expect(thread.sendError).toBeTruthy()
      expect(store.get('ses_child')).toMatchObject({ status: 'idle', spawnedBy: {} })
      await expect(service.draft({ key: 'thread:ses_child', action: 'load' })).resolves.toMatchObject({ text: 'Write the tests' })
    } finally {
      service.stop()
    }
  })

  it('adds a folder without making it the page’s project', () => {
    const { service, store, folder } = setup()
    const added = service.addFolder({ directory: '/home/me/other', target: wsl, select: false })
    expect(added.id).not.toBe(folder.id)
    expect(store.composer().folderId).toBe(folder.id)
  })
})

describe('Inbox chat service reviews and permission modes', () => {
  type Verdict = { verdict: string; risk: string; reason: string }
  const deferred = <T = void>() => {
    let resolve!: (value: T) => void
    const promise = new Promise<T>((done) => { resolve = done })
    return { promise, resolve }
  }
  /** Lets everything that waits on nothing but promises run. */
  const flush = async () => { for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve)) }
  const endpoint = { baseUrl: 'https://reviewer.example/v1', model: 'm', askMediumRisk: true }
  const own = { id: 'per_1', sessionID: 'ses_new', action: 'shell', resources: ['npm test'] }
  const child = { ...own, id: 'per_child', sessionID: 'ses_child' }

  /** A thread in "Auto (reviewed)" with one open request of its own and one of its subagent's; `before` can hold a call back. */
  async function started(options: {
    before?: (operation: ServiceOperation, request: ServiceRequest) => Promise<void> | void
    endpoint?: () => Promise<typeof endpoint>
    answer?: () => Promise<Response>
  } = {}) {
    const allow: Verdict = { verdict: 'allow', risk: 'low', reason: 'Runs the tests.' }
    const reviewer = {
      endpoint: vi.fn(options.endpoint ?? (async () => endpoint)),
      fetch: vi.fn(options.answer ?? (async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(allow) } }] })))),
    }
    const context = setup({ 'session.create': { data: { id: 'ses_new' } } }, undefined, undefined, undefined, reviewer as unknown as InboxChatDependencies['reviewer'])
    await context.service.create({ folderId: context.folder.id, text: 'Hi', agent: 'build', model, permissionMode: 'reviewed' })
    context.request.mockImplementation(async (_target: unknown, operation: ServiceOperation, req: ServiceRequest = {}) => {
      context.calls.push({ operation, request: req })
      await options.before?.(operation, req)
      switch (operation) {
        case 'session.permission.list': return { data: req.params?.sessionID === 'ses_child' ? [child] : [own] }
        case 'permission.request.list': return { data: [own, child] }
        case 'session.get': return { data: { id: 'ses_child', title: 'Task', parentID: 'ses_new' } }
        case 'session.form.list': case 'form.list': case 'session.message.list': return { data: [] }
        default: return null
      }
    })
    const { service, calls, store } = context
    return {
      ...context,
      reviewer,
      ask: (request: { id: string; sessionID: string }) =>
        (service as unknown as { onEvent(event: { type: string; data: Record<string, unknown> }, target: typeof wsl): void })
          .onEvent({ type: 'permission.asked', data: { id: request.id, sessionID: request.sessionID } }, wsl),
      switchTo: (mode: 'read-only' | 'reviewed' | 'ask') => service.setPermissionMode({ threadId: 'ses_new', mode }),
      replies: () => calls.filter((call) => call.operation === 'session.permission.reply'),
      status: () => store.get('ses_new')?.status,
    }
  }

  it.each([['its own', own], ['a subagent\'s', child]])('does not review or approve %s request once the thread has left the mode', async (_, request) => {
    const lookup = deferred<typeof endpoint>()
    const { service, reviewer, ask, switchTo, replies, status } = await started({ endpoint: () => lookup.promise })
    ask(request)
    await vi.waitFor(() => expect(reviewer.endpoint).toHaveBeenCalled())
    await switchTo('read-only')
    // The request is the person's now, whatever the lookup does.
    expect(status()).toBe('attention')
    lookup.resolve(endpoint)
    await flush()
    expect(reviewer.fetch).not.toHaveBeenCalled()
    expect(replies()).toEqual([])
    const open = (await service.requests('ses_new')).permissions.find((permission) => permission.id === request.id)!
    expect(open.review).toEqual({ state: 'unavailable', reason: expect.stringContaining('permission mode') })
    await service.replyPermission({
      threadId: 'ses_new', requestId: request.id, decision: 'once', revision: open.revision,
      ...(request === child ? { sessionId: 'ses_child' } : {}),
    })
    expect(replies()).toHaveLength(1)
    service.stop()
  })

  it('drops the reviewer\'s answer to a request that was already sent, and stops waiting for it', async () => {
    const answer = deferred<Response>()
    const { service, reviewer, ask, switchTo, replies } = await started({ answer: () => answer.promise })
    ask(own)
    await vi.waitFor(() => expect(reviewer.fetch).toHaveBeenCalled())
    await switchTo('ask')
    const [, init] = reviewer.fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(init.signal?.aborted).toBe(true)
    answer.resolve(new Response(JSON.stringify({ choices: [{ message: { content: '{"verdict":"allow","risk":"low","reason":"ok"}' } }] })))
    await flush()
    expect(replies()).toEqual([])
    service.stop()
  })

  it('does not ask the reviewer a second time without a response format after the switch', async () => {
    const answer = deferred<Response>()
    const { service, reviewer, ask, switchTo, replies } = await started({ answer: () => answer.promise })
    ask(own)
    await vi.waitFor(() => expect(reviewer.fetch).toHaveBeenCalled())
    await switchTo('read-only')
    answer.resolve(new Response('{}', { status: 400 }))
    await flush()
    expect(reviewer.fetch).toHaveBeenCalledTimes(1)
    expect(replies()).toEqual([])
    service.stop()
  })

  it('does not send an approval that was still being checked at the switch', async () => {
    const check = deferred()
    let lists = 0
    // The first list is the gate reading the request, the second the approval checking that it is unchanged.
    const { service, ask, switchTo, replies } = await started({
      before: (operation) => operation === 'session.permission.list' && ++lists === 2 ? check.promise : undefined,
    })
    ask(own)
    await vi.waitFor(() => expect(lists).toBe(2))
    await switchTo('read-only')
    check.resolve()
    await flush()
    expect(replies()).toEqual([])
    expect((await service.requests('ses_new')).permissions.find((permission) => permission.id === 'per_1')?.review)
      .toMatchObject({ state: 'unavailable', reason: expect.stringContaining('permission mode') })
    service.stop()
  })

  it('does not take a dropped review up again when the thread returns to the mode, but reviews new requests', async () => {
    const lookup = deferred<typeof endpoint>()
    const { service, reviewer, ask, switchTo, replies } = await started({ endpoint: () => lookup.promise })
    ask(own)
    await vi.waitFor(() => expect(reviewer.endpoint).toHaveBeenCalled())
    await switchTo('read-only')
    await switchTo('reviewed')
    lookup.resolve(endpoint)
    ask(own)
    await flush()
    expect(reviewer.fetch).not.toHaveBeenCalled()
    expect(replies()).toEqual([])
    ask(child)
    await vi.waitFor(() => expect(replies()).toHaveLength(1))
    expect(replies()[0]?.request.params).toEqual({ sessionID: 'ses_child', requestID: 'per_child' })
    service.stop()
  })

  it('reviews nothing while the switch is on its way to OpenCode, and leaves it to the person if the switch fails', async () => {
    const update = deferred()
    const { service, reviewer, ask, switchTo, replies, status, store } = await started({
      before: async (operation) => {
        if (operation !== 'session.update') return
        await update.promise
        throw new Error('offline')
      },
    })
    const switching = switchTo('read-only')
    ask(own)
    await flush()
    expect(status()).toBe('attention')
    update.resolve()
    await expect(switching).rejects.toThrow('offline')
    await flush()
    expect(reviewer.fetch).not.toHaveBeenCalled()
    expect(replies()).toEqual([])
    // The mode stands, so what is asked from now on is reviewed again.
    expect(store.get('ses_new')?.permissionMode).toBe('reviewed')
    ask(child)
    await vi.waitFor(() => expect(replies()).toHaveLength(1))
    service.stop()
  })

  it('leaves a subagent\'s request to the person when the mode changed while its thread was looked up', async () => {
    const lookup = deferred()
    const { service, reviewer, ask, switchTo, replies, status } = await started({
      before: (operation) => operation === 'session.get' ? lookup.promise : undefined,
    })
    ask(child)
    await switchTo('read-only')
    await switchTo('reviewed')
    lookup.resolve()
    await vi.waitFor(() => expect(status()).toBe('attention'))
    await flush()
    expect(reviewer.fetch).not.toHaveBeenCalled()
    expect(replies()).toEqual([])
    service.stop()
  })
})

describe('Inbox chat service sandboxes', () => {
  const fake = () => ({
    withThread: <T>(_: string, work: () => Promise<T>) => work(),
    start: vi.fn(async () => undefined),
    create: vi.fn(async () => ({ record: { id: 'sbx0123456789ab', stack: 'python' as const, branch: 'mde/sandbox-01234567', base: 'main' }, directory: '/workspace' })),
    join: vi.fn(async (id: string) => ({ record: { id, stack: 'rust' as const, branch: 'mde/sandbox-aaaabbbb', base: 'develop' }, directory: '/workspace/app' })),
    remove: vi.fn(async () => {}),
    // Only a reviewer on the sandbox's model host may judge its threads.
    reviewerProblem: vi.fn(async (url: string | null) => url && !url.startsWith('https://llm.example/') ? 'In a sandbox, the tool reviewer must run on one of the sandbox\'s model endpoints.' : null),
    sendReviewer: vi.fn(async (_id: string, _url: string, _bytes: number) => undefined),
  })
  const reviewerAt = (baseUrl: string): InboxChatDependencies['reviewer'] => ({
    endpoint: async () => ({ baseUrl, model: 'm', askMediumRisk: true }),
  })

  it('refuses "Auto (reviewed)" in a sandbox while the reviewer is outside its model endpoints, on creation and on change', async () => {
    const sandboxes = fake()
    const outside = setup({ 'session.create': { data: { id: 'ses_box' } } }, undefined, undefined, sandboxes, reviewerAt('https://cloud.example/v1'))
    await expect(outside.service.create({ folderId: outside.folder.id, text: 'Hi', agent: 'build', model, sandbox: { base: 'main', stack: 'base' }, permissionMode: 'reviewed' }))
      .rejects.toThrow(/model endpoints/)
    expect(sandboxes.create).not.toHaveBeenCalled()
    await outside.service.create({ folderId: outside.folder.id, text: 'Hi', agent: 'build', model, sandbox: { base: 'main', stack: 'base' } })
    await expect(outside.service.setPermissionMode({ threadId: 'ses_box', mode: 'reviewed' })).rejects.toThrow(/model endpoints/)
    outside.service.stop()

    const inside = setup({ 'session.create': { data: { id: 'ses_ok' } } }, undefined, undefined, fake(), reviewerAt('https://llm.example/v1'))
    await expect(inside.service.create({ folderId: inside.folder.id, text: 'Hi', agent: 'build', model, sandbox: { base: 'main', stack: 'base' }, permissionMode: 'reviewed' })).resolves.toBeTruthy()
    inside.service.stop()
  })

  it('has the sandbox allow and count every review request of its threads, and refuses one of a thread that is gone', async () => {
    const sandboxes = fake()
    const { service, folder, store } = setup({ 'session.create': { data: { id: 'ses_box' } } }, undefined, undefined, sandboxes, reviewerAt('https://llm.example/v1'))
    await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model, sandbox: { base: 'main', stack: 'base' } })
    const checkOf = (threadId: string) => (service as unknown as { reviewSendCheck(id: string): (url: string, bytes: number) => Promise<void> }).reviewSendCheck(threadId)
    await expect(checkOf('ses_unknown')('https://llm.example/v1/chat/completions', 1)).rejects.toThrow(/no longer in the Inbox/)
    const check = checkOf('ses_box')
    await check('https://llm.example/v1/chat/completions', 321)
    expect(sandboxes.sendReviewer).toHaveBeenCalledWith('sbx0123456789ab', 'https://llm.example/v1/chat/completions', 321)
    // A reviewer moved outside after the thread began is refused before anything is sent.
    await expect(check('https://cloud.example/v1/chat/completions', 10)).rejects.toThrow(/model endpoints/)
    expect(sandboxes.sendReviewer).toHaveBeenCalledTimes(1)
    sandboxes.sendReviewer.mockRejectedValueOnce(new Error('The sandbox refused it: upload limit reached.'))
    await expect(check('https://llm.example/v1/chat/completions', 10)).rejects.toThrow(/upload limit/)
    // A thread outside a sandbox has none to ask.
    store.put({ ...store.get('ses_box')!, id: 'ses_host', target: wsl })
    await checkOf('ses_host')('https://cloud.example/v1/chat/completions', 10)
    expect(sandboxes.sendReviewer).toHaveBeenCalledTimes(2)
    service.stop()
  })

  describe('reviews of a thread that is deleted', () => {
    const deferred = <T = void>() => {
      let resolve!: (value: T) => void
      const promise = new Promise<T>((done) => { resolve = done })
      return { promise, resolve }
    }
    const flush = async () => { for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve)) }
    const own = { id: 'per_1', sessionID: 'ses_box', action: 'shell', resources: ['npm test'] }
    const child = { ...own, id: 'per_child', sessionID: 'ses_child' }
    const allowed = () => new Response(JSON.stringify({ choices: [{ message: { content: '{"verdict":"allow","risk":"low","reason":"Runs the tests."}' } }] }))

    /** A reviewed sandbox thread; `before` can hold an OpenCode call back, `answer` the reviewer. */
    async function started(options: { before?: (operation: ServiceOperation) => Promise<void> | undefined; answer?: () => Promise<Response>; drafts?: { remove: () => Promise<void>; removeThread: (id: string, remove: () => void) => Promise<void> } } = {}) {
      const sandboxes = fake()
      const fetcher = vi.fn(options.answer ?? (async () => allowed()))
      const reviewer = { ...reviewerAt('https://llm.example/v1')!, fetch: fetcher as unknown as typeof fetch }
      const context = setup({ 'session.create': { data: { id: 'ses_box' } } }, options.drafts as unknown as InboxDraftStore, undefined, sandboxes, reviewer)
      await context.service.create({ folderId: context.folder.id, text: 'Hi', agent: 'build', model, sandbox: { base: 'main', stack: 'base' }, permissionMode: 'reviewed' })
      context.request.mockImplementation(async (_target: unknown, operation: ServiceOperation, req: ServiceRequest = {}) => {
        context.calls.push({ operation, request: req })
        await options.before?.(operation)
        switch (operation) {
          case 'session.permission.list': return { data: req.params?.sessionID === 'ses_child' ? [child] : [own] }
          case 'permission.request.list': return { data: [own, child] }
          case 'session.get': return { data: { id: 'ses_child', title: 'Task', parentID: 'ses_box' } }
          case 'session.message.list': return { data: [] }
          default: return null
        }
      })
      return {
        ...context,
        sandboxes,
        fetcher,
        ask: (request: { id: string; sessionID: string }) =>
          (context.service as unknown as { onEvent(event: { type: string; data: Record<string, unknown> }, target: unknown): void })
            .onEvent({ type: 'permission.asked', data: { id: request.id, sessionID: request.sessionID } }, { kind: 'sandbox', sandbox: 'sbx0123456789ab' }),
        asked: (operation: ServiceOperation) => context.calls.some((call) => call.operation === operation),
        replies: () => context.calls.filter((call) => call.operation === 'session.permission.reply'),
      }
    }

    it.each([['its own', own], ['a subagent\'s', child]])('sends nothing for %s request once the thread is gone', async (_, request) => {
      const messages = deferred()
      const { service, store, sandboxes, fetcher, ask, asked, replies } = await started({
        before: (operation) => operation === 'session.message.list' ? messages.promise : undefined,
      })
      ask(request)
      await vi.waitFor(() => expect(asked('session.message.list')).toBe(true))
      await service.forgetThread('ses_box')
      expect(store.get('ses_box')).toBeUndefined()
      messages.resolve()
      await flush()
      expect({ fetches: fetcher.mock.calls.length, sandboxChecks: sandboxes.sendReviewer.mock.calls.length }).toEqual({ fetches: 0, sandboxChecks: 0 })
      expect(replies()).toEqual([])
      service.stop()
    })

    it('sends nothing when the thread goes while its sandbox decides', async () => {
      const decision = deferred()
      const { service, sandboxes, fetcher, ask, replies } = await started()
      sandboxes.sendReviewer.mockImplementationOnce(() => decision.promise as Promise<undefined>)
      ask(own)
      await vi.waitFor(() => expect(sandboxes.sendReviewer).toHaveBeenCalled())
      await service.forgetThread('ses_box')
      decision.resolve()
      await flush()
      expect(fetcher).not.toHaveBeenCalled()
      expect(replies()).toEqual([])
      service.stop()
    })

    it.each([
      ['asks again without a response format', () => new Response('{}', { status: 400 })],
      ['approves on a late answer', allowed],
    ])('gives up a request on its way and never %s', async (_, late) => {
      const answer = deferred<Response>()
      const { service, sandboxes, fetcher, ask, replies } = await started({ answer: () => answer.promise })
      ask(own)
      await vi.waitFor(() => expect(fetcher).toHaveBeenCalled())
      await service.forgetThread('ses_box')
      const [, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit]
      expect(init.signal?.aborted).toBe(true)
      answer.resolve(late())
      await flush()
      expect(fetcher).toHaveBeenCalledTimes(1)
      expect(sandboxes.sendReviewer).toHaveBeenCalledTimes(1)
      expect(replies()).toEqual([])
      service.stop()
    })

    it('refuses the retry of a thread that dropped out of the Inbox without being deleted', async () => {
      const answer = deferred<Response>()
      const { service, store, sandboxes, fetcher, ask } = await started({ answer: () => answer.promise })
      ask(own)
      await vi.waitFor(() => expect(fetcher).toHaveBeenCalled())
      store.remove('ses_box')
      answer.resolve(new Response('{}', { status: 400 }))
      await flush()
      expect(fetcher).toHaveBeenCalledTimes(1)
      expect(sandboxes.sendReviewer).toHaveBeenCalledTimes(1)
      service.stop()
    })

    it('deletes the draft too, and keeps the thread and its review when that fails', async () => {
      const drafts = { remove: vi.fn(async () => {}), removeThread: vi.fn(async (_id: string, remove: () => void) => remove()) }
      const answer = deferred<Response>()
      const { service, store, fetcher, ask, replies } = await started({ answer: () => answer.promise, drafts })
      ask(own)
      await vi.waitFor(() => expect(fetcher).toHaveBeenCalled())
      drafts.removeThread.mockRejectedValueOnce(new Error('disk'))
      await expect(service.forgetThread('ses_box')).rejects.toThrow('disk')
      expect(store.get('ses_box')).toBeDefined()
      answer.resolve(allowed())
      await vi.waitFor(() => expect(replies()).toHaveLength(1))
      await service.forgetThread('ses_box')
      expect(drafts.removeThread).toHaveBeenLastCalledWith('ses_box', expect.any(Function))
      expect(store.get('ses_box')).toBeUndefined()
      service.stop()
    })

    it('has the sandbox check both the request and its retry while the thread is there', async () => {
      const { service, sandboxes, fetcher, ask, replies } = await started()
      fetcher.mockImplementationOnce(async () => new Response('{}', { status: 400 }))
      ask(own)
      await vi.waitFor(() => expect(replies()).toHaveLength(1))
      expect(fetcher).toHaveBeenCalledTimes(2)
      expect(sandboxes.sendReviewer.mock.calls.map(([id]) => id)).toEqual(['sbx0123456789ab', 'sbx0123456789ab'])
      service.stop()
    })
  })

  it('starts a thread in an existing sandbox of the project, beside its other threads', async () => {
    const sandboxes = fake()
    const { service, folder, calls, request } = setup({ 'session.create': { data: { id: 'ses_joined' } } }, undefined, undefined, sandboxes)
    const thread = await service.create({ folderId: folder.id, text: 'More', agent: 'build', model, sandbox: { existing: 'sbxaaaabbbb0000' } })
    expect(sandboxes.join).toHaveBeenCalledWith('sbxaaaabbbb0000', folder.id)
    expect(sandboxes.create).not.toHaveBeenCalled()
    expect(request.mock.calls[0]?.[0]).toEqual({ kind: 'sandbox', sandbox: 'sbxaaaabbbb0000' })
    expect(calls[0]?.request.body).toMatchObject({ location: { directory: '/workspace/app' } })
    expect(thread).toMatchObject({ directory: '/workspace/app', sandbox: { stack: 'rust', branch: 'mde/sandbox-aaaabbbb', base: 'develop' } })
    service.stop()
  })

  it('keeps an existing sandbox when the new thread’s session cannot be made', async () => {
    const sandboxes = fake()
    const { service, folder } = setup({ 'session.create': new Error('no') }, undefined, undefined, sandboxes)
    await expect(service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model, sandbox: { existing: 'sbxaaaabbbb0000' } })).rejects.toThrow()
    expect(sandboxes.remove).not.toHaveBeenCalled()
    service.stop()
  })

  it('starts the session in the sandbox and records the thread there', async () => {
    const sandboxes = fake()
    const { service, store, folder, calls, request } = setup({ 'session.create': { data: { id: 'ses_box' } } }, undefined, undefined, sandboxes)
    const thread = await service.create({ folderId: folder.id, text: 'Fix it', agent: 'build', model, sandbox: { base: 'main', stack: 'python' } })
    expect(sandboxes.create).toHaveBeenCalledWith(expect.objectContaining({ id: folder.id }), 'main', 'python')
    expect(request.mock.calls[0]?.[0]).toEqual({ kind: 'sandbox', sandbox: 'sbx0123456789ab' })
    expect(calls[0]?.request.body).toMatchObject({ location: { directory: '/workspace' } })
    expect(thread).toMatchObject({ target: { kind: 'sandbox', sandbox: 'sbx0123456789ab' }, directory: '/workspace', branch: 'mde/sandbox-01234567', sandbox: { stack: 'python', branch: 'mde/sandbox-01234567', base: 'main' } })
    expect(store.get('ses_box')?.sandbox).toEqual({ stack: 'python', branch: 'mde/sandbox-01234567', base: 'main' })
    service.stop()
  })

  it('remembers a sandbox thread\'s agent and model apart from the host\'s', async () => {
    const { service, store, folder } = setup({ 'session.create': { data: { id: 'ses_box' } } }, undefined, undefined, fake())
    store.setComposer({ agent: 'plan', model })
    const boxModel = { id: 'box-model', providerId: 'sandbox-endpoint' }
    await service.create({ folderId: folder.id, text: 'Fix it', agent: 'build', model: boxModel, sandbox: { base: 'main', stack: 'python' } })
    expect(store.composer()).toEqual({ folderId: folder.id, agent: 'plan', model, sandbox: { agent: 'build', model: boxModel } })
    service.stop()
  })

  it('keeps the completed sandbox when the first session cannot be made', async () => {
    const sandboxes = fake()
    const { service, folder } = setup({ 'session.create': new Error('no') }, undefined, undefined, sandboxes)
    await expect(service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model, sandbox: { base: 'main', stack: 'base' } })).rejects.toThrow()
    expect(sandboxes.remove).not.toHaveBeenCalled()
    service.stop()
  })

  it('forgets cached sandbox models on agent restart without dropping host models', async () => {
    const { service, folder, calls } = setup({
      'session.create': { data: { id: 'ses_box' } },
      'agent.list': { data: [{ id: 'build', name: 'Build', mode: 'primary' }] },
      'provider.list': { data: [{ id: 'provider-1', name: 'Provider' }] },
      'model.list': { data: [{ id: 'model-1', providerID: 'provider-1', name: 'Model' }] },
      'model.default': { data: { id: 'model-1', providerID: 'provider-1' } },
    }, undefined, undefined, fake())
    await service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model, sandbox: { existing: 'sbxaaaabbbb0000' } })
    await service.chatOptions({ folderId: folder.id })
    await service.chatOptions({ threadId: 'ses_box' })
    service.sandboxStopped('sbxaaaabbbb0000')
    const before = calls.length
    await service.chatOptions({ folderId: folder.id })
    expect(calls).toHaveLength(before)
    await service.chatOptions({ threadId: 'ses_box' })
    expect(calls.length).toBeGreaterThan(before)
    service.stop()
  })

  it('stops listening to a stopped sandbox, and listens again once it runs', async () => {
    const sandboxes = fake()
    const { service, folder, events } = setup({ 'session.create': { data: { id: 'ses_box' } } }, undefined, undefined, sandboxes)
    await service.create({ folderId: folder.id, text: 'Fix it', agent: 'build', model, sandbox: { existing: 'sbxaaaabbbb0000' } })
    const target = { kind: 'sandbox' as const, sandbox: 'sbxaaaabbbb0000' }
    const streams = (service as unknown as { streams: { isOpen(target: unknown): boolean } }).streams
    service.subscribe('ses_box')
    expect(streams.isOpen(target)).toBe(true)
    service.sandboxStopped('sbxaaaabbbb0000')
    expect(streams.isOpen(target)).toBe(false)
    events.length = 0
    service.sandboxRunning('sbxaaaabbbb0000')
    expect(streams.isOpen(target)).toBe(true)
    expect(events).toEqual([{ type: 'reconnected', threadId: 'ses_box' }])
    service.stop()
  })

  it('starts a stopped sandbox before sending, and only then', async () => {
    const sandboxes = fake()
    const { service, folder, request } = setup({ 'session.create': { data: { id: 'ses_box' } } }, undefined, undefined, sandboxes)
    await service.create({ folderId: folder.id, text: 'Fix it', agent: 'build', model, sandbox: { existing: 'sbxaaaabbbb0000' } })
    await service.messages({ threadId: 'ses_box' }).catch(() => undefined)
    expect(sandboxes.start).not.toHaveBeenCalled()
    request.mockClear()
    await service.send({ threadId: 'ses_box', text: 'Again' })
    expect(sandboxes.start).toHaveBeenCalledWith('sbxaaaabbbb0000')
    expect(sandboxes.start.mock.invocationCallOrder[0]).toBeLessThan(request.mock.invocationCallOrder[0]!)
    service.stop()
  })

  it('refuses a worktree and a sandbox at once', async () => {
    const sandboxes = fake()
    const { service, folder } = setup({}, undefined, undefined, sandboxes)
    await expect(service.create({ folderId: folder.id, text: 'Hi', agent: 'build', model, worktree: { base: 'main' }, sandbox: { base: 'main', stack: 'base' } })).rejects.toThrow(/not both/)
    expect(sandboxes.create).not.toHaveBeenCalled()
    service.stop()
  })
})
