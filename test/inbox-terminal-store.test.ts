// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getInboxTerminalDistro, INBOX_TERMINAL_DISTRO_STORAGE_KEY, INBOX_TERMINAL_LAYOUT_STORAGE_KEY, saveInboxTerminalDistro } from '../src/renderer/lib/inbox-settings'
import type { PtyExitInfo } from '../src/shared/types'

const dispose = vi.fn((_terminalId: string) => {})
const focus = vi.fn((_terminalId: string) => () => {})
const disposeScreen = vi.fn()
vi.mock('../src/renderer/terminal/dispose', () => ({ disposeRuntimeTerminal: (id: string) => dispose(id) }))
vi.mock('../src/renderer/terminal/focus', () => ({ focusTerminalWhenReady: (id: string) => focus(id) }))
const screens = new Map<string, { term: { buffer: { active: { length: number; getLine: (index: number) => { isWrapped: boolean; translateToString: () => string } | undefined } } } }>()
vi.mock('../src/renderer/terminal/sessions', () => ({ disposeSession: (id: string) => disposeScreen(id), getSession: (id: string) => screens.get(id) }))

// New panes get the next number, never one a closed pane had, as the store's random keys never repeat either.
let lastPane = 0
vi.mock('../src/renderer/terminal/tabs', async (original) => ({
  ...await original<typeof import('../src/renderer/terminal/tabs')>(),
  randomPaneId: () => `pane-${++lastPane}`,
}))

const ID = (pane: number): string => `inbox-terminal:tab:inbox-terminal:tab:default:pane:pane-${pane}`
const stored = (): unknown => JSON.parse(localStorage.getItem(INBOX_TERMINAL_LAYOUT_STORAGE_KEY) ?? 'null')
/** What is saved for one tab with this arrangement. */
const saved = (tree: unknown): object => ({ tabs: [{ id: 'inbox-terminal:tab:default', tree }], activeTabId: 'inbox-terminal:tab:default' })
const exit = (terminalId: string, sessionId = 'inbox-terminal'): PtyExitInfo => ({ terminalId, sessionId, exitCode: 0 }) as PtyExitInfo

const forget = vi.fn(async (_req: { terminalIds: string[] }) => {})
/** Main's API as a test gives it, with the calls that keep terminal refs to their panes. */
function stubApi(api: Record<string, Record<string, unknown>>): void {
  vi.stubGlobal('api', { ...api, terminalReferences: { forget, ...api.terminalReferences } })
}

async function load() {
  lastPane = 0
  vi.resetModules()
  const { useInboxTerminal } = await import('../src/renderer/store/inbox-terminal')
  return useInboxTerminal
}

beforeEach(() => {
  localStorage.clear()
  dispose.mockClear()
  focus.mockClear()
  disposeScreen.mockClear()
  forget.mockClear()
  stubApi({})
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('the Inbox terminal store', () => {
  it('remembers the WSL preference and clears it when the default is chosen', async () => {
    saveInboxTerminalDistro('Debian')
    expect(getInboxTerminalDistro()).toBe('Debian')
    const store = await load()
    expect(store.getState().distro).toBe('Debian')
    saveInboxTerminalDistro(null)
    expect(getInboxTerminalDistro()).toBeNull()
    expect(localStorage.getItem(INBOX_TERMINAL_DISTRO_STORAGE_KEY)).toBeNull()
  })

  it('switches distro after main-process validation, preserving splits and clearing old screens and exits', async () => {
    const configureInbox = vi.fn(async () => ({ session: { id: 'inbox-terminal', name: 'Terminal', kind: 'wsl', distro: 'Debian', createdAt: '' }, changed: true }))
    stubApi({ pty: { configureInbox } })
    const store = await load()
    store.getState().splitPane(ID(1), 'right')
    store.setState({ session: { id: 'inbox-terminal', name: 'Terminal', kind: 'wsl', distro: 'Ubuntu', createdAt: '' } })
    const tree = store.getState().layout.tree
    expect(await store.getState().configureDistro('Debian')).toBe(true)
    expect(configureInbox).toHaveBeenCalledWith({ distro: 'Debian' })
    expect(store.getState().session).toMatchObject({ distro: 'Debian' })
    expect(store.getState().layout.tree).toEqual(tree)
    expect(disposeScreen.mock.calls.map(([id]) => id)).toEqual([ID(1), ID(2)])
    expect(dispose).not.toHaveBeenCalled()
    expect(localStorage.getItem(INBOX_TERMINAL_DISTRO_STORAGE_KEY)).toBe('Debian')
  })

  it('keeps the previous preference and screens when validation fails', async () => {
    stubApi({ pty: { configureInbox: vi.fn(async () => { throw new Error('Missing distro') }) } })
    const store = await load()
    expect(await store.getState().configureDistro('Missing')).toBe(false)
    expect(store.getState()).toMatchObject({ distro: null, error: 'Missing distro', configuring: false })
    expect(disposeScreen).not.toHaveBeenCalled()
    expect(localStorage.getItem(INBOX_TERMINAL_DISTRO_STORAGE_KEY)).toBeNull()
  })

  it('reattaches without clearing screens when the main process keeps the same distro', async () => {
    const session = { id: 'inbox-terminal', name: 'Terminal', kind: 'wsl' as const, distro: 'Debian', createdAt: '' }
    stubApi({ pty: { configureInbox: vi.fn(async () => ({ session, changed: false })) } })
    const store = await load()
    expect(await store.getState().configureDistro('Debian')).toBe(true)
    expect(disposeScreen).not.toHaveBeenCalled()
    expect(store.getState().session).toEqual(session)
  })

  it('starts as one terminal whose ID belongs to the Inbox terminal session', async () => {
    const store = await load()
    expect(store.getState().layout.tree).toEqual({ type: 'pane', paneId: 'pane-1' })
    expect(store.getState().layout.panes).toEqual([{ terminalId: ID(1), paneId: 'pane-1' }])
  })

  it('saves a new pane\'s key at once, so the pane has the same ID at the next start', async () => {
    const first = await load()
    const terminalId = first.getState().layout.panes[0]!.terminalId
    expect(stored()).toEqual(saved(first.getState().layout.tree))
    // A key made at the next start would be another one.
    lastPane = 41
    vi.resetModules()
    const { useInboxTerminal: restarted } = await import('../src/renderer/store/inbox-terminal')
    expect(restarted.getState().layout.panes.map((pane) => pane.terminalId)).toEqual([terminalId])
  })

  it('splits on a chosen side, focuses the new pane and stores only the arrangement', async () => {
    const store = await load()
    store.getState().titlePane(ID(1), 'private title')
    store.getState().splitPane(ID(1), 'top')
    expect(store.getState().layout.panes.map((pane) => pane.terminalId)).toEqual([ID(2), ID(1)])
    expect(focus).toHaveBeenCalledWith(ID(2))
    expect(stored()).toEqual(saved(store.getState().layout.tree))
    expect(JSON.stringify(stored())).not.toContain('private title')
    expect(JSON.stringify(stored())).not.toContain(ID(1))
  })

  it('saves a divider after it settles, not at every step of a drag', async () => {
    const store = await load()
    store.getState().splitPane(ID(1), 'right')
    const tree = store.getState().layout.tree
    if (tree.type !== 'split') throw new Error('Expected split')
    store.getState().resize(tree.id, 0.3)
    store.getState().resize(tree.id, 0.35)
    expect(store.getState().layout.tree).toMatchObject({ ratio: 0.35 })
    expect(stored()).toMatchObject(saved({ ratio: 0.5 }))
    await vi.advanceTimersByTimeAsync(200)
    expect(stored()).toMatchObject(saved({ ratio: 0.35 }))
  })

  it('restores the saved arrangement with fresh shells and stable pane IDs', async () => {
    const tree = { type: 'split', id: 'split', axis: 'row', ratio: 0.3, first: { type: 'pane', paneId: 'pane-2' }, second: { type: 'pane', paneId: 'pane-1' } }
    localStorage.setItem(INBOX_TERMINAL_LAYOUT_STORAGE_KEY, JSON.stringify(saved(tree)))
    const store = await load()
    expect(store.getState().layout.tree).toEqual(tree)
    expect(store.getState().layout.panes.map((pane) => pane.terminalId)).toEqual([ID(2), ID(1)])
    expect(store.getState().layout.panes.every((pane) => !pane.exited)).toBe(true)
  })

  it.each(['{', 'null', JSON.stringify({ layout: 'columns', sizes: {} }), JSON.stringify({ tree: { type: 'pane', paneId: 'old' } })])('starts with one terminal for an invalid or old layout: %s', async (raw) => {
    localStorage.setItem(INBOX_TERMINAL_LAYOUT_STORAGE_KEY, raw)
    const store = await load()
    expect(store.getState().layout.tree).toEqual({ type: 'pane', paneId: 'pane-1' })
  })

  it('closes a pane, expands its sibling and keeps the last pane available', async () => {
    const store = await load()
    store.getState().splitPane(ID(1), 'right')
    store.getState().paneFocused(ID(1))
    store.getState().closePane(ID(1))
    expect(dispose).toHaveBeenCalledWith(ID(1))
    expect(focus).toHaveBeenLastCalledWith(ID(2))
    expect(store.getState().layout.tree).toEqual({ type: 'pane', paneId: 'pane-2' })
    store.getState().closePane(ID(2))
    expect(store.getState().layout.panes).toHaveLength(1)
  })

  it('never gives a new pane the ID of a closed one, and has main forget the refs of a closed pane', async () => {
    const store = await load()
    store.getState().splitPane(ID(1), 'right')
    store.getState().splitPane(ID(2), 'right')
    store.getState().closePane(ID(2))
    expect(forget).toHaveBeenCalledWith({ terminalIds: [ID(2)] })
    store.getState().splitPane(ID(1), 'right')
    expect(store.getState().layout.panes.map((pane) => pane.terminalId)).toEqual([ID(1), ID(4), ID(3)])
  })

  it('keeps the title of a pane, reorders panes, and ignores an order that is not one', async () => {
    const store = await load()
    store.getState().splitPane(ID(1), 'right')
    store.getState().titlePane(ID(2), 'server')
    expect(store.getState().layout.panes[1]!.title).toBe('server')
    store.getState().reorder([ID(2), ID(1)])
    expect(store.getState().layout.panes.map((pane) => pane.terminalId)).toEqual([ID(2), ID(1)])
    store.getState().reorder([ID(2)])
    expect(store.getState().layout.panes.map((pane) => pane.terminalId)).toEqual([ID(2), ID(1)])
  })

  describe('when a shell ends', () => {
    it('ignores terminals of other sessions', async () => {
      const store = await load()
      store.getState().paneExited(exit(ID(1), 'ses-1'))
      expect(store.getState().layout.panes[0]!.exited).toBeUndefined()
    })

    it('keeps the last terminal, marked as ended so it can be restarted', async () => {
      const store = await load()
      store.getState().paneExited(exit(ID(1)))
      expect(store.getState().layout.panes).toEqual([{ terminalId: ID(1), paneId: 'pane-1', exited: true }])
      expect(dispose).not.toHaveBeenCalled()
    })

    it('removes an ended pane and expands its sibling', async () => {
      const store = await load()
      store.getState().splitPane(ID(1), 'right')
      store.getState().paneFocused(ID(2))
      store.getState().paneExited(exit(ID(2)))
      expect(dispose).toHaveBeenCalledWith(ID(2))
      expect(forget).toHaveBeenCalledWith({ terminalIds: [ID(2)] })
      expect(store.getState().layout.panes.map((pane) => pane.terminalId)).toEqual([ID(1)])
      expect(focus).toHaveBeenCalledWith(ID(1))
    })

    it('hears about ends once the store is started, and stops when told to', async () => {
      const store = await load()
      const stop = vi.fn()
      const onExit = vi.fn((_listener: (info: PtyExitInfo) => void) => stop)
      const stopAgents = vi.fn()
      const stopReads = vi.fn()
      stubApi({ pty: { onExit }, agentTerminals: { onOpen: vi.fn(() => stopAgents) }, terminalReferences: { onRead: vi.fn(() => stopReads) } })
      store.getState().splitPane(ID(1), 'right')
      const unsubscribe = store.getState().init()
      onExit.mock.calls[0]![0](exit(ID(2)))
      expect(store.getState().layout.panes).toHaveLength(1)
      unsubscribe()
      expect(stop).toHaveBeenCalled()
      expect(stopAgents).toHaveBeenCalled()
      expect(stopReads).toHaveBeenCalled()
    })
  })

  describe('reading a pane for an agent', () => {
    const screen = (lines: string[]) => ({
      term: { buffer: { active: { length: lines.length, getLine: (index: number) => ({ isWrapped: false, translateToString: () => lines[index]! }) } } },
    })

    afterEach(() => screens.clear())

    it('answers with the pane\'s last lines, its title and directory', async () => {
      const answer = vi.fn(async () => {})
      stubApi({ terminalReferences: { answer } })
      const store = await load()
      store.getState().titlePane(ID(1), 'Dev server')
      const { useWorkspace } = await import('../src/renderer/store/workspace')
      useWorkspace.setState({ terminalDirectories: { [ID(1)]: '/home/me/app' } })
      screens.set(ID(1), screen(['one', 'two', 'three', '', '']))
      store.getState().answerRead({ requestId: 'r1', terminalId: ID(1), lines: 2 })
      expect(answer).toHaveBeenCalledWith({
        requestId: 'r1',
        reading: { title: 'Dev server', directory: '/home/me/app', running: true, totalLines: 3, text: 'two\nthree' },
      })
    })

    it('says when the pane was closed or has not been opened since MDE started', async () => {
      const answer = vi.fn(async () => {})
      stubApi({ terminalReferences: { answer } })
      const store = await load()
      store.getState().answerRead({ requestId: 'r1', terminalId: ID(7), lines: 2 })
      store.getState().answerRead({ requestId: 'r2', terminalId: ID(1), lines: 2 })
      expect(answer).toHaveBeenNthCalledWith(1, { requestId: 'r1', error: expect.stringMatching(/closed/) })
      expect(answer).toHaveBeenNthCalledWith(2, { requestId: 'r2', error: expect.stringMatching(/not been opened/) })
    })
  })

  it('opens a pane in a sandbox below the one last used, saved with the sandbox in its key, and shows the terminal', async () => {
    const store = await load()
    const { useInboxChanges } = await import('../src/renderer/store/inbox-changes')
    const { useWorkspace } = await import('../src/renderer/store/workspace')
    useWorkspace.setState({ platform: { platform: 'darwin', isWindows: false }, activeWorkspaceView: 'inbox' })
    store.getState().openSandbox('sbx0123456789ab')
    const panes = store.getState().layout.panes
    expect(panes).toHaveLength(2)
    expect(panes[1]!.paneId).toMatch(/^sandbox-sbx0123456789ab-[0-9a-f]{12}$/)
    expect(store.getState().layout.tree).toMatchObject({ type: 'split', axis: 'row' })
    expect(JSON.stringify(stored())).toContain(panes[1]!.paneId!)
    expect(useInboxChanges.getState().tab).toBe('terminal')
    expect(focus).toHaveBeenLastCalledWith(panes[1]!.terminalId)
    // Each opening is a new pane with a key of its own.
    store.getState().openSandbox('sbx0123456789ab')
    expect(new Set(store.getState().layout.panes.map((pane) => pane.paneId)).size).toBe(3)
  })

  describe('opening a Files tree folder', () => {
    const wsl = (distro: string) => ({ id: 'inbox-terminal', name: 'Terminal', kind: 'wsl' as const, distro, createdAt: '' })
    const folder = { sessionId: 'ses_thread', path: 'src' }

    async function loadOnWindows() {
      const store = await load()
      const { useWorkspace } = await import('../src/renderer/store/workspace')
      useWorkspace.setState({ platform: { platform: 'win32', isWindows: true } })
      return store
    }

    it('adds a pane below the one last used, after main has set its folder', async () => {
      const startInFolder = vi.fn(async () => {})
      stubApi({ pty: { startInFolder } })
      const store = await loadOnWindows()
      store.setState({ session: wsl('Ubuntu') })

      await store.getState().openInFolder(folder, { kind: 'wsl', distro: 'Ubuntu' }, 'bottom')

      expect(startInFolder).toHaveBeenCalledWith({ terminalId: ID(2), sessionId: 'inbox-terminal', folder })
      expect(store.getState().layout.panes.map((pane) => pane.terminalId)).toEqual([ID(1), ID(2)])
      expect(store.getState().layout.tree).toMatchObject({ type: 'split', axis: 'row' })
      expect(focus).toHaveBeenLastCalledWith(ID(2))
    })

    it('sets up the terminal first when it has not been opened yet', async () => {
      const configureInbox = vi.fn(async () => ({ session: wsl('Ubuntu'), changed: false }))
      const startInFolder = vi.fn(async () => {})
      stubApi({ pty: { configureInbox, startInFolder } })
      const store = await loadOnWindows()

      await store.getState().openInFolder(folder, { kind: 'wsl', distro: 'Ubuntu' }, 'right')

      expect(configureInbox).toHaveBeenCalled()
      expect(startInFolder).toHaveBeenCalledTimes(1)
    })

    it('refuses a folder in another environment and adds no pane', async () => {
      const startInFolder = vi.fn(async () => {})
      stubApi({ pty: { startInFolder } })
      const store = await loadOnWindows()
      store.setState({ session: wsl('Ubuntu') })

      await expect(store.getState().openInFolder(folder, { kind: 'native', distro: undefined }, 'right'))
        .rejects.toThrow('This folder is on Windows, but the Inbox terminal runs in WSL (Ubuntu).')
      await expect(store.getState().openInFolder(folder, { kind: 'wsl', distro: 'Debian' }, 'right'))
        .rejects.toThrow('in WSL (Debian)')
      expect(startInFolder).not.toHaveBeenCalled()
      expect(store.getState().layout.panes).toHaveLength(1)
    })

    it('adds no pane when main refuses the folder', async () => {
      stubApi({ pty: { startInFolder: vi.fn(async () => { throw new Error('Folder not found.') }) } })
      const store = await loadOnWindows()
      store.setState({ session: wsl('Ubuntu') })

      await expect(store.getState().openInFolder(folder, { kind: 'wsl', distro: 'Ubuntu' }, 'right')).rejects.toThrow('Folder not found.')
      expect(store.getState().layout.panes).toHaveLength(1)
    })
  })

  describe('panes agents open through the MDE MCP', () => {
    const request = { requestId: 'req-1', title: 'Dev server', command: 'npm run dev', approval: true, from: 'Fix login' }
    const native = () => ({ id: 'inbox-terminal', name: 'Terminal', kind: 'native' as const, createdAt: '' })

    async function loadNative() {
      const store = await load()
      const { useWorkspace } = await import('../src/renderer/store/workspace')
      useWorkspace.setState({ platform: { platform: 'darwin', isWindows: false } })
      store.setState({ session: native() })
      return store
    }

    it('adds a titled pane after main started its shell, without taking the keyboard, and keeps the command for approval', async () => {
      const claim = vi.fn(async () => {})
      const refuse = vi.fn(async () => {})
      const decide = vi.fn(async () => {})
      stubApi({ agentTerminals: { claim, refuse, decide } })
      const store = await loadNative()
      focus.mockClear()

      await store.getState().openForAgent(request)

      expect(claim).toHaveBeenCalledWith({ requestId: 'req-1', terminalId: ID(2), palette: expect.objectContaining({ foreground: expect.any(String) }) })
      expect(store.getState().layout.panes.map((pane) => [pane.terminalId, pane.title])).toEqual([[ID(1), undefined], [ID(2), 'Dev server']])
      expect(focus).not.toHaveBeenCalled()
      expect(store.getState().agentArrivals).toBe(1)
      expect(store.getState().agentCommands).toEqual({ [ID(2)]: { command: 'npm run dev', from: 'Fix login' } })
      expect(refuse).not.toHaveBeenCalled()

      store.getState().decideAgentCommand(ID(2), 'run-for-hour')
      expect(decide).toHaveBeenCalledWith({ terminalId: ID(2), decision: 'run-for-hour' })
      expect(store.getState().agentCommands).toEqual({})
      store.getState().decideAgentCommand(ID(2), 'run')
      expect(decide).toHaveBeenCalledTimes(1)
    })

    it('keeps nothing to approve when the command runs at once', async () => {
      stubApi({ agentTerminals: { claim: vi.fn(async () => {}), refuse: vi.fn(async () => {}) } })
      const store = await loadNative()
      await store.getState().openForAgent({ ...request, approval: false })
      expect(store.getState().agentCommands).toEqual({})
      expect(store.getState().agentArrivals).toBe(1)
    })

    it('shows a toast for each pane, saying when its command waits, and a click on it brings the pane into view', async () => {
      stubApi({ agentTerminals: { claim: vi.fn(async () => {}), refuse: vi.fn(async () => {}) } })
      const store = await loadNative()
      const { useToasts } = await import('../src/renderer/store/toasts')
      const { useWorkspace } = await import('../src/renderer/store/workspace')
      const { useInboxChanges } = await import('../src/renderer/store/inbox-changes')
      useWorkspace.setState({ activeWorkspaceView: 'inbox', fileTreeCollapsed: true })

      await store.getState().openForAgent(request)
      await store.getState().openForAgent({ ...request, requestId: 'req-2', title: 'Watcher', command: null, approval: false, from: null })

      const [waiting, opened] = useToasts.getState().toasts
      expect(waiting).toMatchObject({ icon: 'approval', label: 'Command waits for approval', title: 'npm run dev', detail: 'Dev server · From Fix login' })
      expect(opened).toMatchObject({ icon: 'agent-terminal', label: 'Agent opened a terminal', title: 'Watcher' })
      expect(opened!.detail).toBeUndefined()

      focus.mockClear()
      waiting!.onOpen!()
      expect(useWorkspace.getState()).toMatchObject({ activeWorkspaceView: 'inbox', fileTreeCollapsed: false })
      expect(useInboxChanges.getState().tab).toBe('terminal')
      expect(focus).toHaveBeenCalledWith(ID(2))

      // From To Do, the terminal drops down there instead of leaving it.
      const { useTerminalPlace } = await import('../src/renderer/store/terminal-place')
      useWorkspace.setState({ activeWorkspaceView: 'todo' })
      waiting!.onOpen!()
      expect(useWorkspace.getState().activeWorkspaceView).toBe('todo')
      expect(useTerminalPlace.getState().dropped).toBe(true)
    })

    it('shows no toast when they are turned off', async () => {
      stubApi({ agentTerminals: { claim: vi.fn(async () => {}), refuse: vi.fn(async () => {}) } })
      const store = await loadNative()
      const { saveAlertSettings, getAlertSettings } = await import('../src/renderer/lib/alert-settings')
      const { useToasts } = await import('../src/renderer/store/toasts')
      saveAlertSettings({ ...getAlertSettings(), toasts: false })
      await store.getState().openForAgent(request)
      expect(useToasts.getState().toasts).toEqual([])
      expect(store.getState().agentArrivals).toBe(1)
    })

    it('tells main when the terminal already has as many panes as agents may open into, and adds nothing', async () => {
      const claim = vi.fn(async () => {})
      const refuse = vi.fn(async () => {})
      stubApi({ agentTerminals: { claim, refuse } })
      const store = await loadNative()
      for (let index = 0; index < 8; index += 1) store.getState().splitPane(store.getState().layout.panes.at(-1)!.terminalId, 'right')
      const panes = store.getState().layout.panes.length
      await store.getState().openForAgent(request)
      expect(claim).not.toHaveBeenCalled()
      expect(refuse).toHaveBeenCalledWith({ requestId: 'req-1', reason: expect.stringContaining('already has 9 panes') })
      expect(store.getState().layout.panes).toHaveLength(panes)
      expect(store.getState().agentArrivals).toBe(0)
    })

    it('counts panes still being opened for other agents, so requests at once cannot pass the limit', async () => {
      const releases: Array<() => void> = []
      const claim = vi.fn(() => new Promise<void>((resolve) => { releases.push(resolve) }))
      const refuse = vi.fn(async () => {})
      stubApi({ agentTerminals: { claim, refuse } })
      const store = await loadNative()
      for (let index = 0; index < 7; index += 1) store.getState().splitPane(store.getState().layout.panes.at(-1)!.terminalId, 'right')
      const first = store.getState().openForAgent(request)
      await vi.waitFor(() => expect(claim).toHaveBeenCalledTimes(1))
      await store.getState().openForAgent({ ...request, requestId: 'req-2' })
      expect(claim).toHaveBeenCalledTimes(1)
      expect(refuse).toHaveBeenCalledWith({ requestId: 'req-2', reason: expect.stringContaining('already has 9 panes') })
      releases[0]!()
      await first
      expect(store.getState().layout.panes).toHaveLength(9)
      expect(store.getState().agentArrivals).toBe(1)
    })

    it('adds nothing when main refuses the claim, and does not answer twice', async () => {
      const refuse = vi.fn(async () => {})
      stubApi({ agentTerminals: { claim: vi.fn(async () => { throw new Error('The directory is in WSL') }), refuse } })
      const store = await loadNative()
      await store.getState().openForAgent(request)
      expect(store.getState().layout.panes).toHaveLength(1)
      // The claim was refused before it was made, from main's side; the window says so once.
      expect(refuse).toHaveBeenCalledTimes(1)
    })

    it('keeps the pane main started when the person split another meanwhile', async () => {
      let release: () => void = () => {}
      const claim = vi.fn(() => new Promise<void>((resolve) => { release = resolve }))
      stubApi({ agentTerminals: { claim, refuse: vi.fn(async () => {}) } })
      const store = await loadNative()
      const opening = store.getState().openForAgent(request)
      await vi.waitFor(() => expect(claim).toHaveBeenCalled())
      store.getState().splitPane(ID(1), 'right')
      release()
      await opening
      expect(dispose).not.toHaveBeenCalled()
      expect(store.getState().layout.panes.map((pane) => pane.terminalId).sort()).toEqual([ID(1), ID(2), ID(3)])
      expect(store.getState().agentArrivals).toBe(1)
    })

    it('ends the shell instead of showing it elsewhere when the pane it was to go beside closed meanwhile', async () => {
      let release: () => void = () => {}
      const claim = vi.fn(() => new Promise<void>((resolve) => { release = resolve }))
      stubApi({ agentTerminals: { claim, refuse: vi.fn(async () => {}) } })
      const store = await loadNative()
      store.getState().splitPane(ID(1), 'right')
      const opening = store.getState().openForAgent(request)
      await vi.waitFor(() => expect(claim).toHaveBeenCalled())
      store.getState().closePane(ID(2))
      release()
      await opening
      expect(dispose).toHaveBeenCalledWith(ID(3))
      expect(store.getState().agentArrivals).toBe(0)
    })

    it('drops a waiting command when its pane closes or its shell ends', async () => {
      const decide = vi.fn(async () => {})
      stubApi({ agentTerminals: { claim: vi.fn(async () => {}), refuse: vi.fn(async () => {}), decide } })
      const store = await loadNative()
      await store.getState().openForAgent(request)
      await store.getState().openForAgent({ ...request, requestId: 'req-2' })
      expect(Object.keys(store.getState().agentCommands)).toEqual([ID(2), ID(3)])
      store.getState().closePane(ID(2))
      store.getState().paneExited(exit(ID(3)))
      expect(store.getState().agentCommands).toEqual({})
      expect(decide).toHaveBeenCalledWith({ terminalId: ID(3), decision: 'cancel' })
    })
  })
})

describe('the tabs of the Inbox terminal', () => {
  const panesOf = (store: Awaited<ReturnType<typeof load>>) => store.getState().tabs.map((tab) => tab.layout.panes.map((pane) => pane.paneId))
  const mac = async () => {
    const store = await load()
    const { useWorkspace } = await import('../src/renderer/store/workspace')
    useWorkspace.setState({ platform: { platform: 'darwin', isWindows: false }, terminalDirectories: {} })
    return store
  }

  it('opens a tab with a shell of its own at home, shows it, and keeps both at the next start', async () => {
    const store = await mac()
    await store.getState().newTab()
    const { tabs, activeTabId, layout } = store.getState()
    expect(panesOf(store)).toEqual([['pane-1'], ['pane-2']])
    expect(activeTabId).toBe(tabs[1]!.id)
    expect(layout).toBe(tabs[1]!.layout)
    expect(layout.panes[0]!.terminalId).toBe(`inbox-terminal:tab:${activeTabId}:pane:pane-2`)
    expect(focus).toHaveBeenLastCalledWith(layout.panes[0]!.terminalId)
    store.getState().renameTab(activeTabId, '  Server ')

    vi.resetModules()
    const { useInboxTerminal: restarted } = await import('../src/renderer/store/inbox-terminal')
    expect(restarted.getState().tabs.map(({ id, name }) => ({ id, name }))).toEqual([{ id: tabs[0]!.id, name: undefined }, { id: activeTabId, name: 'Server' }])
    expect(restarted.getState().layout.panes).toEqual([{ terminalId: layout.panes[0]!.terminalId, paneId: 'pane-2' }])
  })

  it('starts a tab in the open thread\'s folder, and opens none when main refuses it', async () => {
    const startInFolder = vi.fn(async (_req: { terminalId: string }) => {})
    stubApi({ pty: { startInFolder } })
    const store = await mac()
    const folder = { root: { sessionId: 'ses_1', path: '' }, where: { kind: 'native' as const, distro: undefined } }
    await store.getState().newTab(folder)
    expect(startInFolder).toHaveBeenCalledWith({ terminalId: store.getState().layout.panes[0]!.terminalId, sessionId: 'inbox-terminal', folder: folder.root })
    startInFolder.mockRejectedValueOnce(new Error('Folder not found.'))
    await expect(store.getState().newTab(folder)).rejects.toThrow('Folder not found.')
    await expect(store.getState().newTab({ ...folder, where: { kind: 'wsl', distro: 'Debian' } })).rejects.toThrow('in WSL (Debian)')
    expect(store.getState().tabs).toHaveLength(2)
  })

  it('splits only the open tab, and gives a tab opened again its last used pane', async () => {
    const store = await mac()
    store.getState().splitPane(ID(1), 'right')
    store.getState().paneFocused(ID(2))
    const first = store.getState().activeTabId
    await store.getState().newTab()
    store.getState().splitPane(store.getState().layout.panes[0]!.terminalId, 'right')
    expect(panesOf(store)).toEqual([['pane-1', 'pane-2'], ['pane-3', 'pane-4']])
    store.getState().selectTab(first)
    expect(focus).toHaveBeenLastCalledWith(ID(2))
    expect(store.getState().layout.panes.map((pane) => pane.paneId)).toEqual(['pane-1', 'pane-2'])
  })

  it('ends every shell of a closed tab and opens its neighbour, but keeps the last tab', async () => {
    const store = await mac()
    await store.getState().newTab()
    const second = store.getState().activeTabId
    store.getState().splitPane(store.getState().layout.panes[0]!.terminalId, 'right')
    const ids = store.getState().layout.panes.map((pane) => pane.terminalId)
    store.getState().closeTab(second)
    expect(dispose.mock.calls.map(([id]) => id)).toEqual(ids)
    expect(forget.mock.calls.map(([req]) => req.terminalIds[0])).toEqual(ids)
    expect(panesOf(store)).toEqual([['pane-1']])
    expect(focus).toHaveBeenLastCalledWith(ID(1))
    store.getState().closeTab(store.getState().activeTabId)
    expect(store.getState().tabs).toHaveLength(1)
  })

  it('closes a tab with its last shell, without leaving the open one', async () => {
    const store = await mac()
    await store.getState().newTab()
    const open = store.getState().activeTabId
    focus.mockClear()
    store.getState().paneExited(exit(ID(1)))
    expect(store.getState()).toMatchObject({ activeTabId: open })
    expect(panesOf(store)).toEqual([['pane-2']])
    expect(focus).not.toHaveBeenCalled()
  })

  it('names a tab after its folder or its only pane until it is given a name', async () => {
    const store = await mac()
    const { inboxTerminalTabName } = await import('../src/renderer/store/inbox-terminal')
    const name = (directories = {}) => inboxTerminalTabName(store.getState().tabs[0]!, directories)
    expect(name()).toBe('Terminal')
    expect(name({ [ID(1)]: '/home/me/app' })).toBe('app')
    store.getState().titlePane(ID(1), 'dev server')
    expect(name({ [ID(1)]: '/home/me/app' })).toBe('dev server')
    store.getState().splitPane(ID(1), 'right')
    expect(name({ [ID(1)]: '/home/me/app' })).toBe('app')
    store.getState().renameTab(store.getState().activeTabId, 'Work')
    expect(name({ [ID(1)]: '/home/me/app' })).toBe('Work')
    store.getState().renameTab(store.getState().activeTabId, '')
    expect(name({ [ID(1)]: '/home/me/app' })).toBe('app')
  })

  it('stops at twenty tabs', async () => {
    const store = await mac()
    for (let index = 1; index < 20; index += 1) await store.getState().newTab()
    await expect(store.getState().newTab()).rejects.toThrow('Close one first')
    expect(store.getState().tabs).toHaveLength(20)
  })

  it('puts an agent\'s pane in the tab it was asked for, even if another was opened meanwhile, and reveals it there', async () => {
    let release: () => void = () => {}
    stubApi({ agentTerminals: { claim: vi.fn(() => new Promise<void>((resolve) => { release = resolve })), refuse: vi.fn(async () => {}) } })
    const store = await mac()
    const first = store.getState().activeTabId
    const opening = store.getState().openForAgent({ requestId: 'req', title: 'Dev', command: 'npm run dev', approval: true, from: null })
    await vi.advanceTimersByTimeAsync(0)
    await store.getState().newTab()
    release()
    await opening
    expect(panesOf(store)).toEqual([['pane-1', 'pane-2'], ['pane-3']])
    expect(store.getState().activeTabId).not.toBe(first)
    store.getState().reveal(ID(2))
    expect(store.getState().activeTabId).toBe(first)
  })
})

describe('giving the keyboard to the terminal on screen (F9 from the message box)', () => {
  /** A pane's screen: on the page and drawn, on the page but hidden (another sidebar tab), or not mounted. */
  function screen(id: string, state: 'shown' | 'hidden' | 'detached') {
    const container = document.createElement('div')
    if (state !== 'detached') document.body.append(container)
    vi.spyOn(container, 'getClientRects').mockReturnValue((state === 'shown' ? [{}] : []) as unknown as DOMRectList)
    const term = { focus: vi.fn(), buffer: { active: { length: 0, getLine: () => undefined } } }
    screens.set(id, { container, term } as never)
    return term
  }
  afterEach(() => { screens.clear(); document.body.innerHTML = '' })

  it('does nothing while no pane can be seen', async () => {
    const store = await load()
    expect(store.getState().focusShown()).toBe(false)
    const hidden = screen(ID(1), 'hidden')
    expect(store.getState().focusShown()).toBe(false)
    screen(ID(1), 'detached')
    expect(store.getState().focusShown()).toBe(false)
    expect(hidden.focus).not.toHaveBeenCalled()
  })

  it('goes to the pane last used, or else the first one shown', async () => {
    const store = await load()
    store.getState().splitPane(ID(1), 'right')
    const first = screen(ID(1), 'shown')
    const second = screen(ID(2), 'shown')
    store.getState().paneFocused(ID(2))
    expect(store.getState().focusShown()).toBe(true)
    expect(second.focus).toHaveBeenCalledTimes(1)
    expect(first.focus).not.toHaveBeenCalled()
    screen(ID(2), 'detached')
    expect(store.getState().focusShown()).toBe(true)
    expect(first.focus).toHaveBeenCalledTimes(1)
  })
})
