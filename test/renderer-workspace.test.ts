import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  InboxThread,
  Session
} from '../src/shared/types'

vi.mock('../src/renderer/terminal/sessions', () => ({ disposeSession: vi.fn() }))

import { useWorkspace } from '../src/renderer/store/workspace'
import { getWorkspaceNavigation, WORKSPACE_NAVIGATION_STORAGE_KEY } from '../src/renderer/lib/workspace-navigation'

describe('renderer workspace event bridge', () => {
  const navigationStorage = new Map<string, string>()
  const directoryListeners: Array<(update: { terminalId: string; directory: string | null }) => void> = []
  const inboxListeners: Array<(thread: InboxThread) => void> = []
  const api = {
    inbox: {
      list: vi.fn(async (): Promise<InboxThread[]> => []),
      setRead: vi.fn(async ({ id, read }: { id: string; read: boolean }) => {
        const thread = useWorkspace.getState().inboxThreads.find((item) => item.id === id)
        return thread ? { ...thread, readAt: read ? thread.lastActivityAt : 0 } : null
      }),
      setArchived: vi.fn(async ({ id, archived }: { id: string; archived: boolean }) => {
        const thread = useWorkspace.getState().inboxThreads.find((item) => item.id === id)
        return thread ? { ...thread, archived } : null
      }),
      remove: vi.fn(async () => undefined),
      onChanged: vi.fn((listener: (thread: InboxThread) => void) => {
        inboxListeners.push(listener)
        return vi.fn()
      })
    },
    platform: { info: vi.fn(async () => ({ platform: 'linux', arch: 'x64' })) },
    workspace: {
      list: vi.fn(async () => ({ todoProjects: [], todoTasks: [], sessions: [] }))
    },
    todoProjects: {
      create: vi.fn(),
      update: vi.fn(),
      remove: vi.fn()
    },
    todoTasks: {
      create: vi.fn(),
      update: vi.fn(),
      move: vi.fn(),
      remove: vi.fn()
    },
    sessions: {
      create: vi.fn(),
      duplicate: vi.fn(),
      update: vi.fn(async ({ id, patch }: { id: string; patch: Partial<Session> }) => ({
        id,
        name: 'App',
        kind: 'native' as const,
        createdAt: '2026-01-01T00:00:00.000Z',
        ...patch
      })),
      reorder: vi.fn()
    },
    pty: {
      statuses: vi.fn(async () => ({})),
      directories: vi.fn(async () => ({})),
      onExit: vi.fn(() => vi.fn()),
      onDirectory: vi.fn((listener: (update: { terminalId: string; directory: string | null }) => void) => {
        directoryListeners.push(listener)
        return vi.fn()
      })
    },
    wsl: {
      available: vi.fn(async () => false),
      distros: vi.fn(async () => [])
    },
  }

  beforeEach(() => {
    directoryListeners.length = 0
    vi.stubGlobal('window', { api })
    navigationStorage.clear()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => navigationStorage.get(key) ?? null,
      setItem: (key: string, value: string) => navigationStorage.set(key, value),
    })
    useWorkspace.setState({
      ready: false,
      todoProjects: [],
      todoTasks: [],
      selectedTodoProjectId: null,
      activeWorkspaceView: 'inbox',
      inboxThreads: [],
      selectedInboxThreadId: null,
      settingsDialog: { open: false, section: 'appearance' },
      opencodeConfigDialog: { open: false }
    })
    api.inbox.list.mockClear()
    api.inbox.setRead.mockClear()
    api.inbox.setArchived.mockClear()
    api.inbox.remove.mockClear()
    api.pty.onExit.mockClear()
    api.todoProjects.create.mockReset()
    api.todoProjects.update.mockReset()
    api.todoProjects.remove.mockReset()
    api.todoTasks.create.mockReset()
    api.todoTasks.update.mockReset()
    api.todoTasks.move.mockReset()
    api.todoTasks.remove.mockReset()
  })

  it('tracks exits by runtime terminal ID, including split panes', () => {
    useWorkspace.setState({ statuses: {}, exits: {} })

    useWorkspace.getState().noteExit({
      sessionId: 'session-1',
      terminalId: 'session-1:split:1',
      exitCode: 0
    })
    expect(useWorkspace.getState().statuses).toEqual({ 'session-1:split:1': 'exited' })
    expect(useWorkspace.getState().exits['session-1:split:1']).toMatchObject({ exitCode: 0 })

    useWorkspace.getState().noteExit({ sessionId: 'session-1', terminalId: 'session-1', exitCode: 1 })
    expect(useWorkspace.getState().statuses['session-1']).toBe('exited')
    expect(useWorkspace.getState().exits['session-1']).toMatchObject({ exitCode: 1 })
  })

  it('keeps split terminal statuses addressable by runtime terminal ID', () => {
    useWorkspace.setState({ statuses: {} })

    useWorkspace.getState().setStatus('session-1', 'running')
    useWorkspace.getState().setStatus('session-1:split:1', 'running')

    expect(useWorkspace.getState().statuses).toEqual({
      'session-1': 'running',
      'session-1:split:1': 'running'
    })
  })

  it('creates, selects, renames, and removes independent To Do projects', async () => {
    const first = {
      id: 'todo-1',
      name: 'Release plan',
      shorthand: 'REL',
      nextTaskNumber: 1,
      columns: [
        { id: 'todo', name: 'To Do' },
        { id: 'in-progress', name: 'In Progress' },
        { id: 'done', name: 'Done' }
      ],
      createdAt: '2026-01-01T00:00:00.000Z'
    }
    const second = {
      id: 'todo-2',
      name: 'Roadmap',
      shorthand: 'ROAD',
      nextTaskNumber: 1,
      columns: [
        { id: 'todo', name: 'To Do' },
        { id: 'in-progress', name: 'In Progress' },
        { id: 'done', name: 'Done' }
      ],
      createdAt: '2026-01-02T00:00:00.000Z'
    }
    useWorkspace.setState({
      todoProjects: [first],
      selectedTodoProjectId: first.id,
      activeWorkspaceView: 'todo'
    })
    api.todoProjects.create.mockResolvedValue(second)

    await useWorkspace.getState().addTodoProject({ name: second.name, shorthand: second.shorthand })

    expect(useWorkspace.getState()).toMatchObject({
      todoProjects: [first, second],
      selectedTodoProjectId: second.id,
      activeWorkspaceView: 'todo'
    })

    const renamed = { ...second, name: 'Product roadmap' }
    api.todoProjects.update.mockResolvedValue(renamed)
    await useWorkspace.getState().renameTodoProject(second.id, renamed.name)
    expect(useWorkspace.getState().todoProjects[1]).toEqual(renamed)

    api.todoProjects.remove.mockResolvedValue(undefined)
    await useWorkspace.getState().removeTodoProject(second.id)
    expect(useWorkspace.getState().todoProjects).toEqual([first])
    expect(useWorkspace.getState().selectedTodoProjectId).toBe(first.id)
  })

  it('preserves selections while switching workspace views', () => {
    useWorkspace.setState({
      todoProjects: [{
        id: 'todo-1',
        name: 'Release plan',
        shorthand: 'REL',
        nextTaskNumber: 1,
        columns: [
          { id: 'todo', name: 'To Do' },
          { id: 'in-progress', name: 'In Progress' },
          { id: 'done', name: 'Done' }
        ],
        createdAt: '2026-01-01T00:00:00.000Z'
      }],
      selectedTodoProjectId: 'todo-1',
      activeWorkspaceView: 'inbox'
    })

    useWorkspace.getState().setWorkspaceView('todo')
    expect(useWorkspace.getState()).toMatchObject({
      selectedTodoProjectId: 'todo-1',
      activeWorkspaceView: 'todo'
    })
  })

  it('creates, updates, moves, and removes To Do tasks', async () => {
    const task = {
      id: 'task-1',
      todoProjectId: 'todo-1',
      columnId: 'todo',
      number: 1,
      title: 'Ship board',
      description: 'Implement cards',
      createdAt: '2026-01-03T00:00:00.000Z',
      updatedAt: '2026-01-03T00:00:00.000Z'
    }
    api.todoTasks.create.mockResolvedValue(task)

    await useWorkspace.getState().addTodoTask({
      todoProjectId: task.todoProjectId,
      columnId: task.columnId,
      title: task.title,
      description: task.description
    })
    expect(useWorkspace.getState().todoTasks).toEqual([task])

    const updated = { ...task, title: 'Ship Kanban' }
    api.todoTasks.update.mockResolvedValue(updated)
    await useWorkspace.getState().updateTodoTask(task.id, { title: updated.title })
    expect(useWorkspace.getState().todoTasks).toEqual([updated])

    const moved = [{ ...updated, columnId: 'done' }]
    api.todoTasks.move.mockResolvedValue(moved)
    expect(await useWorkspace.getState().moveTodoTask(task.id, 'done', null)).toBe(true)
    expect(useWorkspace.getState().todoTasks).toEqual(moved)

    api.todoTasks.remove.mockResolvedValue(undefined)
    await useWorkspace.getState().removeTodoTask(task.id)
    expect(useWorkspace.getState().todoTasks).toEqual([])
  })

  it('registers process-lifetime push listeners only once', async () => {
    api.pty.directories.mockResolvedValueOnce({
      'session-1:snapshot': '/home/me/snapshot'
    })
    await Promise.all([useWorkspace.getState().init(), useWorkspace.getState().init()])

    expect(api.pty.onExit).toHaveBeenCalledTimes(1)
    expect(api.pty.onDirectory).toHaveBeenCalledTimes(1)
    expect(api.inbox.onChanged).toHaveBeenCalledTimes(1)
    expect(useWorkspace.getState().terminalDirectories).toEqual({
      'session-1:snapshot': '/home/me/snapshot'
    })

    directoryListeners[0]?.({ terminalId: 'session-1:split:1', directory: '/home/me/app' })
    expect(useWorkspace.getState().terminalDirectories).toEqual({
      'session-1:snapshot': '/home/me/snapshot',
      'session-1:split:1': '/home/me/app'
    })
    directoryListeners[0]?.({ terminalId: 'session-1:split:1', directory: null })
    expect(useWorkspace.getState().terminalDirectories).toEqual({
      'session-1:snapshot': '/home/me/snapshot'
    })
  })

  const inboxThread = (overrides: Partial<InboxThread> = {}): InboxThread => ({
    id: 'ses_one',
    title: 'Fix login',
    directory: '/home/me/app',
    target: { kind: 'wsl', distro: 'Ubuntu' },
    branch: 'main',
    status: 'completed',
    createdAt: 100,
    lastActivityAt: 200,
    readAt: 0,
    archived: false,
    folderId: 'fld_app',
    ...overrides
  })

  describe('remembered navigation', () => {
    it.each(['todo', 'inbox'] as const)('restores the %s tab after startup', async (view) => {
      navigationStorage.set(WORKSPACE_NAVIGATION_STORAGE_KEY, JSON.stringify({ view, selectedInboxThreadId: null }))
      await useWorkspace.getState().init()
      expect(useWorkspace.getState().activeWorkspaceView).toBe(view)
      expect(useWorkspace.getState().selectedInboxThreadId).toBeNull()
    })

    it('remembers the selected thread across tab changes and a restart', async () => {
      api.inbox.list.mockResolvedValueOnce([inboxThread()])
      await useWorkspace.getState().init()
      useWorkspace.getState().selectInboxThread('ses_one')
      expect(getWorkspaceNavigation()).toEqual({ view: 'inbox', selectedInboxThreadId: 'ses_one' })
      useWorkspace.getState().setWorkspaceView('todo')
      expect(getWorkspaceNavigation()).toEqual({ view: 'todo', selectedInboxThreadId: 'ses_one' })
      useWorkspace.getState().setWorkspaceView('inbox')
      useWorkspace.setState({ ready: false, activeWorkspaceView: 'todo', selectedInboxThreadId: null, inboxThreads: [] })
      api.inbox.list.mockResolvedValueOnce([inboxThread()])
      await useWorkspace.getState().init()
      expect(useWorkspace.getState()).toMatchObject({ activeWorkspaceView: 'inbox', selectedInboxThreadId: 'ses_one' })
    })

    it('keeps the Inbox tab with no selection when the saved thread no longer exists', async () => {
      navigationStorage.set(WORKSPACE_NAVIGATION_STORAGE_KEY, JSON.stringify({ view: 'inbox', selectedInboxThreadId: 'ses_deleted' }))
      api.inbox.list.mockResolvedValueOnce([inboxThread()])
      await useWorkspace.getState().init()
      expect(useWorkspace.getState()).toMatchObject({ activeWorkspaceView: 'inbox', selectedInboxThreadId: null })
      expect(getWorkspaceNavigation()).toEqual({ view: 'inbox', selectedInboxThreadId: null })
    })

    it('can restore a thread that arrived as a push while startup was loading', async () => {
      navigationStorage.set(WORKSPACE_NAVIGATION_STORAGE_KEY, JSON.stringify({ view: 'inbox', selectedInboxThreadId: 'ses_pushed' }))
      useWorkspace.getState().upsertInboxThread(inboxThread({ id: 'ses_pushed' }))
      await useWorkspace.getState().init()
      expect(useWorkspace.getState().selectedInboxThreadId).toBe('ses_pushed')
    })

    it('remembers opening the new-thread page and deleting the selected thread', async () => {
      api.inbox.list.mockResolvedValueOnce([inboxThread()])
      await useWorkspace.getState().init()
      useWorkspace.getState().selectInboxThread('ses_one')
      useWorkspace.getState().selectInboxThread(null)
      expect(getWorkspaceNavigation()).toEqual({ view: 'inbox', selectedInboxThreadId: null })
      useWorkspace.getState().selectInboxThread('ses_one')
      await useWorkspace.getState().removeInboxThread('ses_one')
      expect(getWorkspaceNavigation()).toEqual({ view: 'inbox', selectedInboxThreadId: null })
    })

  })

  it('loads the inbox at startup, keeping pushes that arrived first', async () => {
    api.inbox.list.mockResolvedValueOnce([
      inboxThread({ id: 'ses_old', lastActivityAt: 100 }),
      inboxThread({ id: 'ses_new', lastActivityAt: 300 })
    ])
    useWorkspace.setState({ inboxThreads: [inboxThread({ id: 'ses_old', title: 'Renamed', lastActivityAt: 400 })] })
    await useWorkspace.getState().init()
    const state = useWorkspace.getState()
    expect(state.inboxThreads.map((thread) => [thread.id, thread.title])).toEqual([
      ['ses_old', 'Renamed'],
      ['ses_new', 'Fix login']
    ])
  })

  it('keeps pushed threads newest first and marks the open thread read on selection', async () => {
    useWorkspace.getState().upsertInboxThread(inboxThread({ id: 'ses_a', lastActivityAt: 100 }))
    useWorkspace.getState().upsertInboxThread(inboxThread({ id: 'ses_b', lastActivityAt: 200 }))
    expect(useWorkspace.getState().inboxThreads.map((thread) => thread.id)).toEqual(['ses_b', 'ses_a'])
    useWorkspace.getState().upsertInboxThread(inboxThread({ id: 'ses_a', lastActivityAt: 300 }))
    expect(useWorkspace.getState().inboxThreads.map((thread) => thread.id)).toEqual(['ses_a', 'ses_b'])

    useWorkspace.getState().selectInboxThread('ses_b')
    expect(useWorkspace.getState().activeWorkspaceView).toBe('inbox')
    expect(api.inbox.setRead).toHaveBeenCalledWith({ id: 'ses_b', read: true })
    await vi.waitFor(() => expect(
      useWorkspace.getState().inboxThreads.find((thread) => thread.id === 'ses_b')?.readAt
    ).toBe(200))
  })

  describe('the thread being read', () => {
    const open = (): void => {
      useWorkspace.setState({
        activeWorkspaceView: 'inbox',
        selectedInboxThreadId: 'ses_one',
        inboxThreads: [inboxThread({ lastActivityAt: 200, readAt: 200 })],
        inboxCues: {}
      })
    }
    const thread = (): InboxThread => useWorkspace.getState().inboxThreads.find((item) => item.id === 'ses_one')!
    const focused = (value: boolean): void => {
      vi.stubGlobal('document', { hasFocus: () => value })
    }
    const readCalls = (read: boolean): number =>
      api.inbox.setRead.mock.calls.filter(([request]) => request.read === read).length

    beforeEach(() => {
      focused(true)
      open()
    })
    afterEach(() => {
      vi.unstubAllGlobals()
      vi.stubGlobal('window', { api })
    })

    it('leaves new activity unread and cues it, until the person acts in the thread', async () => {
      useWorkspace.getState().upsertInboxThread(inboxThread({ lastActivityAt: 300, readAt: 200, status: 'completed' }))
      await new Promise((resolve) => setTimeout(resolve, 5))
      expect(readCalls(true)).toBe(0)
      expect(thread().readAt).toBe(200)
      expect(Date.now() - useWorkspace.getState().inboxCues.ses_one!).toBeLessThan(5_000)

      useWorkspace.getState().markOpenInboxThreadSeen()
      await vi.waitFor(() => expect(thread().readAt).toBe(300))
      expect(readCalls(true)).toBe(1)
      // Acting again on a read thread asks for nothing.
      useWorkspace.getState().markOpenInboxThreadSeen()
      expect(readCalls(true)).toBe(1)
    })

    it('does not cue activity that happens while the window is in the background', async () => {
      focused(false)
      useWorkspace.getState().upsertInboxThread(inboxThread({ lastActivityAt: 300, readAt: 200 }))
      await new Promise((resolve) => setTimeout(resolve, 5))
      expect(readCalls(true)).toBe(0)
      expect(useWorkspace.getState().inboxCues).toEqual({})
    })

    it('keeps a thread marked unread by hand unread, until it is opened again or acted in', async () => {
      await useWorkspace.getState().setInboxThreadRead('ses_one', false)
      expect(thread().readAt).toBe(0)
      useWorkspace.getState().upsertInboxThread(inboxThread({ lastActivityAt: 400, readAt: 0, status: 'error' }))
      await new Promise((resolve) => setTimeout(resolve, 5))
      expect(thread().readAt).toBe(0)
      expect(readCalls(true)).toBe(0)

      useWorkspace.getState().selectInboxThread('ses_one')
      await vi.waitFor(() => expect(thread().readAt).toBe(400))

      await useWorkspace.getState().setInboxThreadRead('ses_one', false)
      useWorkspace.getState().markOpenInboxThreadSeen()
      await vi.waitFor(() => expect(thread().readAt).toBe(400))
    })

    it('only counts the open thread, and only in the Inbox', async () => {
      useWorkspace.setState({ activeWorkspaceView: 'todo' })
      useWorkspace.getState().upsertInboxThread(inboxThread({ lastActivityAt: 300, readAt: 200 }))
      useWorkspace.getState().markOpenInboxThreadSeen()
      await new Promise((resolve) => setTimeout(resolve, 5))
      expect(readCalls(true)).toBe(0)

      useWorkspace.setState({ activeWorkspaceView: 'inbox', selectedInboxThreadId: null })
      useWorkspace.getState().upsertInboxThread(inboxThread({ lastActivityAt: 400, readAt: 200 }))
      useWorkspace.getState().markOpenInboxThreadSeen()
      await new Promise((resolve) => setTimeout(resolve, 5))
      expect(readCalls(true)).toBe(0)
    })

    it('forgets a deleted thread\'s cue', async () => {
      useWorkspace.setState({ inboxCues: { ses_one: Date.now() } })
      await useWorkspace.getState().removeInboxThread('ses_one')
      expect(useWorkspace.getState().inboxCues).toEqual({})
    })
  })

  it('archives and deletes threads, clearing a deleted selection', async () => {
    useWorkspace.setState({ inboxThreads: [inboxThread()], selectedInboxThreadId: 'ses_one' })
    await useWorkspace.getState().setInboxThreadArchived('ses_one', true)
    expect(useWorkspace.getState().inboxThreads[0]?.archived).toBe(true)
    await useWorkspace.getState().removeInboxThread('ses_one')
    expect(api.inbox.remove).toHaveBeenCalledWith({ id: 'ses_one' })
    expect(useWorkspace.getState().inboxThreads).toEqual([])
    expect(useWorkspace.getState().selectedInboxThreadId).toBeNull()
  })

  it('opens the shared settings dialog at a requested section', () => {
    useWorkspace.getState().openSettings('opencode')
    expect(useWorkspace.getState().settingsDialog).toEqual({ open: true, section: 'opencode' })
    useWorkspace.getState().closeSettings()
    expect(useWorkspace.getState().settingsDialog).toEqual({ open: false, section: 'opencode' })
    useWorkspace.getState().openSettings()
    expect(useWorkspace.getState().settingsDialog.section).toBe('appearance')
  })

  it('opens and closes the OpenCode configuration editor on its own, apart from Settings', () => {
    useWorkspace.getState().openOpenCodeConfig()
    expect(useWorkspace.getState().opencodeConfigDialog).toEqual({ open: true })
    expect(useWorkspace.getState().settingsDialog.open).toBe(false)
    useWorkspace.getState().closeOpenCodeConfig()
    expect(useWorkspace.getState().opencodeConfigDialog).toEqual({ open: false })
  })
})
