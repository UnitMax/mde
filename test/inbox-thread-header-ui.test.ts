// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('../src/renderer/components/inbox/InboxTerminal', () => ({
  InboxTerminal: () => createElement('div'),
  focusInboxTerminalWhenShown: vi.fn(),
}))
import { InboxThreadView } from '../src/renderer/components/InboxThreadView'
import { useInboxChanges } from '../src/renderer/store/inbox-changes'
import { useInboxChat } from '../src/renderer/store/inbox-chat'
import { useInboxFind } from '../src/renderer/store/inbox-find'
import { useInboxHistory } from '../src/renderer/store/inbox-history'
import { useInboxView } from '../src/renderer/store/inbox-view'
import { useToasts } from '../src/renderer/store/toasts'
import { useWorkspace } from '../src/renderer/store/workspace'
import type { InboxChangesResponse, InboxThread } from '../src/shared/types'

function thread(overrides: Partial<InboxThread> = {}): InboxThread {
  return {
    id: 'ses_one',
    title: 'Fix login',
    directory: '/home/me/app',
    target: { kind: 'native' },
    branch: 'feature/login',
    status: 'completed',
    createdAt: 1,
    lastActivityAt: Date.now() - 38 * 60_000,
    readAt: 0,
    archived: false,
    folderId: 'fld_app',
    ...overrides,
  }
}

const fork = vi.fn()
const setCustomTitle = vi.fn()
const writeText = vi.fn(async () => undefined)

let root: Root
let container: HTMLDivElement
const header = (): HTMLElement => container.querySelector<HTMLElement>('[data-testid="inbox-thread-view"]')!
const byLabel = (label: string): HTMLButtonElement | null => header().querySelector(`[aria-label="${label}"]`)
const render = (): Promise<void> => act(async () => root.render(createElement(InboxThreadView)))
const capsule = (): HTMLButtonElement => header().querySelector<HTMLButtonElement>('[data-testid="inbox-thread-capsule"]')!
const inspector = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-testid="inbox-thread-inspector"]')
const inInspector = (testId: string): HTMLElement | null => inspector()?.querySelector<HTMLElement>(`[data-testid="${testId}"]`) ?? null
const openInspector = async (): Promise<HTMLElement> => {
  if (!inspector()) await act(async () => capsule().click())
  return inspector()!
}
const menuItem = (label: string): HTMLElement | undefined =>
  Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((item) => item.textContent === label)
const nameInput = (): HTMLInputElement | null => document.body.querySelector<HTMLInputElement>('input[id="inbox-thread-name-ses_one"]')
const typeInto = (input: HTMLInputElement, value: string): Promise<void> => act(async () => {
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
})

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('IntersectionObserver', undefined)
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  fork.mockReset()
  setCustomTitle.mockReset()
  useToasts.setState({ toasts: [] })
  writeText.mockClear()
  vi.stubGlobal('api', {
    paths: { revealInbox: vi.fn(), openInboxInVsCode: vi.fn() },
    inbox: {
      changes: vi.fn(async () => ({ available: false })),
      folders: vi.fn(async () => ({ folders: [], composer: {} })),
      setRead: vi.fn(async () => null),
      setCustomTitle,
      setPinned: vi.fn(async ({ pinned }: { pinned: boolean }) => ({ ...thread(), pinned })),
      setArchived: vi.fn(async ({ archived }: { archived: boolean }) => ({ ...thread(), archived })),
      setSnoozed: vi.fn(async ({ until }: { until: number | null }) => ({ ...thread(), ...(until === null ? {} : { snoozedUntil: until }) })),
    },
    files: { list: vi.fn(async () => ({ path: '/', truncated: false, entries: [] })) },
    chat: {
      fork,
      draft: vi.fn(async () => ({ text: '', revision: 0, attachments: [] })),
      subscribe: vi.fn(async () => undefined),
      unsubscribe: vi.fn(async () => undefined),
      messages: vi.fn(async () => ({ messages: [], older: null, running: false })),
      requests: vi.fn(async () => ({ permissions: [], forms: [] })),
      options: vi.fn(() => new Promise(() => {})),
    },
  })
  useInboxChat.setState({ threads: {}, recent: [], draftReloads: {}, titleRegenerations: {} })
  useInboxChanges.setState({ entries: {}, selectedPath: null, tab: 'files' })
  useWorkspace.setState({
    platform: { platform: 'darwin', isWindows: false },
    inboxThreads: [thread()],
    selectedInboxThreadId: 'ses_one',
    inboxCues: {},
    activeWorkspaceView: 'inbox',
    fileTreeCollapsed: false,
  })
  useInboxHistory.setState({ back: [], forward: [] })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
  container.remove()
  vi.unstubAllGlobals()
})

describe('Inbox thread header', () => {
  it('floats a capsule with the title over the conversation, and keeps the facts for the inspector', async () => {
    useWorkspace.setState({ inboxThreads: [thread({ model: { providerId: 'p', id: 'glm-5.3-flash-free' } })] })
    await render()
    expect(header().className).toContain('absolute')
    expect(capsule().querySelector('h2')?.textContent).toBe('Fix login')
    expect(header().textContent).not.toContain('feature/login')
    expect(header().textContent).not.toContain('/home/me/app')
    expect(inspector()).toBeNull()
    await openInspector()
    expect(inInspector('inbox-thread-folder')?.textContent).toBe('app')
    expect(inInspector('inbox-thread-branch')?.textContent).toBe('feature/login')
    expect(inspector()!.textContent).toContain('/home/me/app')
    expect(inspector()!.textContent).toContain('This computer')
    // The model by its provider and its name; the IDs, with nothing listed yet.
    expect(inInspector('inbox-thread-model')?.textContent).toBe('p / glm-5.3-flash-free')
  })

  it('names the model as the thread\'s OpenCode lists it', async () => {
    useWorkspace.setState({ inboxThreads: [thread({ model: { providerId: 'opencode', id: 'beam-free', variant: 'medium' } })] })
    useInboxChat.setState({
      options: {
        'thread:ses_one': {
          status: 'ready',
          value: { agents: [], skills: [], defaultModel: null, defaultAgent: null, models: [{ id: 'beam-free', providerId: 'opencode', providerName: 'OpenCode', name: 'Beam Free' }] },
        },
      },
    })
    await render()
    await openInspector()
    expect(inInspector('inbox-thread-model')?.textContent).toBe('OpenCode / Beam Free · medium')
  })

  it('makes each fact with something to do one button across its row', async () => {
    await render()
    await openInspector()
    const row = inInspector('inbox-inspector-graph')!
    expect(row.tagName).toBe('BUTTON')
    expect(row.textContent).toBe('Branchfeature/loginGraph')
    await act(async () => row.click())
    expect(useInboxChanges.getState().graphThreadId).toBe('ses_one')
    expect(inspector()).toBeNull()
  })

  it('names the thread whose agent started this one, and opens it', async () => {
    useWorkspace.setState({
      inboxThreads: [thread({ spawnedBy: { threadId: 'ses_parent' } }), thread({ id: 'ses_parent', title: 'Plan the release' })],
    })
    await render()
    expect(header().querySelector('[data-testid="inbox-thread-origin-badge"]')?.getAttribute('title')).toBe('Started by an agent')
    await openInspector()
    const fact = inInspector('inbox-spawned-by')!
    expect(fact.textContent).toBe('Started byPlan the release')
    await act(async () => fact.querySelector('button')!.click())
    expect(useWorkspace.getState().selectedInboxThreadId).toBe('ses_parent')
    expect(inspector()).toBeNull()
  })

  it('says only that an agent started it when the parent is unknown or gone', async () => {
    useWorkspace.setState({ inboxThreads: [thread({ spawnedBy: {} })] })
    await render()
    await openInspector()
    expect(inInspector('inbox-spawned-by')?.textContent).toBe('Started byan agent')
    await act(async () => useWorkspace.setState({ inboxThreads: [thread({ spawnedBy: { threadId: 'ses_gone' } })] }))
    expect(inInspector('inbox-spawned-by')?.textContent).toBe('Started bya thread that is no longer in the Inbox')
  })

  it('keeps the full path and the last activity in tooltips', async () => {
    await render()
    expect(capsule().getAttribute('title')).toContain('Last activity 38m ago')
    await openInspector()
    expect(inInspector('inbox-thread-folder')?.getAttribute('title')).toBe('/home/me/app')
  })

  it('names the distro of a WSL thread', async () => {
    useWorkspace.setState({ inboxThreads: [thread({ target: { kind: 'wsl', distro: 'Ubuntu-24.04' } })] })
    await render()
    await openInspector()
    expect(inInspector('inbox-thread-folder')?.getAttribute('title')).toBe('/home/me/app (Ubuntu-24.04)')
    expect(inspector()!.textContent).toContain('WSL · Ubuntu-24.04')
  })

  it('says a thread with no branch is not on one', async () => {
    useWorkspace.setState({ inboxThreads: [thread({ branch: null })] })
    await render()
    await openInspector()
    expect(inInspector('inbox-thread-branch')).toBeNull()
    expect(inspector()!.textContent).toContain('Not on a branch')
  })

  it.each([
    { name: 'native', overrides: {} },
    { name: 'WSL', overrides: { target: { kind: 'wsl', distro: 'Ubuntu-24.04' } } },
  ] satisfies { name: string; overrides: Partial<InboxThread> }[])(
    'shows the $name branch from the same Git refresh as the sidebars',
    async ({ overrides }) => {
      const item = thread(overrides)
      useWorkspace.setState({ inboxThreads: [item] })
      const branchFact = (): Element | null => inInspector('inbox-thread-branch')
      const refresh = async (branch: string | null, available = true): Promise<void> => {
        const value: InboxChangesResponse = { available, branch, worktree: item.directory, additions: 0, deletions: 0, fileCount: 0 }
        vi.mocked(window.api.inbox.changes).mockResolvedValue(value)
        await act(async () => useInboxChanges.getState().load(item.id, false, true))
      }
      await render()
      await openInspector()
      expect(branchFact()?.textContent).toBe('feature/login')
      await refresh('feature/current')
      expect(branchFact()?.textContent).toBe('feature/current')
      // A detached HEAD is a successful read with no branch; do not revive the saved name.
      await refresh(null)
      expect(branchFact()).toBeNull()
      // If Git is unavailable, the thread's recorded branch still serves as a fallback.
      await refresh(null, false)
      expect(branchFact()?.textContent).toBe('feature/login')
    },
  )

  it('names a worktree thread by its branch, and leads to the worktree manager', async () => {
    useWorkspace.setState({
      inboxThreads: [thread({
        directory: '/home/me/worktrees/app',
        worktree: { repository: '/home/me/app', root: '/home/me/worktrees/app', branch: 'feature/login', base: 'main' },
      })],
    })
    await render()
    await openInspector()
    expect(inInspector('inbox-thread-worktree')?.textContent).toBe('feature/login')
    expect(inInspector('inbox-thread-worktree')?.getAttribute('title')).toContain('started from main')
    expect(inInspector('thread-manage-worktree')).not.toBeNull()
  })

  it('names the state beside the title only while something is going on, and rings the icon', async () => {
    await render()
    const ring = (): string | null => header().querySelector('[data-testid="inbox-thread-ring"]')!.getAttribute('data-ring')
    expect(header().querySelector('[data-testid="inbox-status-chip"]')).toBeNull()
    expect(ring()).toBeNull()
    await act(async () => useWorkspace.setState({ inboxThreads: [thread({ status: 'working', workingSince: Date.now() - 90_000 })] }))
    // The conversation counts the time; the header only names the state.
    expect(header().querySelector('[data-testid="inbox-status-chip"]')?.textContent).toBe('Working')
    expect(ring()).toBe('working')
    await act(async () => useWorkspace.setState({ inboxThreads: [thread({ status: 'attention', attentionReason: 'permission' })] }))
    expect(header().querySelector('[data-testid="inbox-status-chip"]')?.textContent).toBe('Needs permission')
    expect(ring()).toBe('attention')
    expect(capsule().dataset.status).toBe('attention')
    await act(async () => useWorkspace.setState({ inboxThreads: [thread({ status: 'error' })] }))
    expect(header().querySelector('[data-testid="inbox-status-chip"]')?.textContent).toBe('Failed')
    expect(ring()).toBe('error')
  })

  it('has one cluster of tools: find, the layout and open, and the sidebar button beside it', async () => {
    await render()
    const tools = header().querySelector('[data-testid="inbox-thread-tools"]')!
    expect(tools.querySelector('[aria-label="Find in the thread"]')).not.toBeNull()
    expect(tools.querySelector('[aria-label="Layout: Every step"]')).not.toBeNull()
    expect(tools.querySelector('[aria-label="Open folder in File Explorer"]')).not.toBeNull()
    expect(byLabel('Hide the sidebar')).not.toBeNull()
    expect(byLabel('Thread actions')).toBeNull()
  })

  it('counts the tool calls, and opens them in the sidebar', async () => {
    useInboxView.setState({ sidebarFloating: false })
    useWorkspace.setState({ fileTreeCollapsed: true })
    const tool = (id: string, status: 'completed' | 'error') => ({ kind: 'tool' as const, id, name: 'bash', status, input: '{}', output: '' })
    vi.mocked(window.api.chat.messages).mockResolvedValue({
      messages: [{ kind: 'assistant', id: 'm1', time: 1, agent: 'build', completed: true, parts: [tool('a', 'completed'), tool('b', 'error')] }],
      older: null,
      running: false,
    } as never)
    await render()
    await vi.waitFor(() => expect(header().querySelector('[data-testid="inbox-thread-tools-count"]')).not.toBeNull())
    const tools = header().querySelector<HTMLButtonElement>('[data-testid="inbox-thread-tools-count"]')!
    expect(tools.textContent).toBe('2')
    expect(tools.getAttribute('aria-label')).toContain('1 failed')
    await act(async () => tools.click())
    expect(useWorkspace.getState().fileTreeCollapsed).toBe(false)
    expect(useInboxChanges.getState().tab).toBe('tools')
    expect(tools.getAttribute('aria-pressed')).toBe('true')
  })

  it('opens the search bar from the Find button', async () => {
    const ask = vi.fn()
    useInboxFind.setState({ ask })
    await render()
    await act(async () => byLabel('Find in the thread')!.click())
    expect(ask).toHaveBeenCalledExactlyOnceWith({ threadId: 'ses_one', query: '' })
  })

  it('shows the changes once there are some, and opens them in the sidebar', async () => {
    useInboxView.setState({ sidebarFloating: false })
    useWorkspace.setState({ fileTreeCollapsed: true })
    await render()
    expect(header().querySelector('[data-testid="inbox-thread-changes"]')).toBeNull()
    const value: InboxChangesResponse = { available: true, branch: 'feature/login', worktree: null, additions: 26026, deletions: 3, fileCount: 14 }
    vi.mocked(window.api.inbox.changes).mockResolvedValue(value)
    await act(async () => useInboxChanges.getState().load('ses_one', false, true))
    const changes = header().querySelector<HTMLButtonElement>('[data-testid="inbox-thread-changes"]')!
    expect(changes.textContent).toBe('+26,026−3')
    expect(changes.getAttribute('aria-pressed')).toBe('false')
    await act(async () => changes.click())
    expect(useWorkspace.getState().fileTreeCollapsed).toBe(false)
    expect(useInboxChanges.getState().tab).toBe('changes')
    expect(changes.getAttribute('aria-pressed')).toBe('true')
    await act(async () => changes.click())
    expect(useWorkspace.getState().fileTreeCollapsed).toBe(true)
  })

  it('shows and hides the right-hand sidebar', async () => {
    await render()
    await act(async () => byLabel('Hide the sidebar')!.click())
    expect(useWorkspace.getState().fileTreeCollapsed).toBe(true)
    await act(async () => byLabel('Show the sidebar')!.click())
    expect(useWorkspace.getState().fileTreeCollapsed).toBe(false)
  })

  it('renames in the inspector, and starts there with the name chosen on a double-click', async () => {
    setCustomTitle.mockImplementation(async ({ customTitle }: { customTitle: string | null }) => ({ ...thread(), customTitle }))
    await render()
    await openInspector()
    const input = nameInput()!
    expect(input.value).toBe('Fix login')
    await typeInto(input, 'My task')
    await act(async () => input.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    expect(setCustomTitle).toHaveBeenLastCalledWith({ id: 'ses_one', customTitle: 'My task' })
    await vi.waitFor(() => expect(capsule().querySelector('h2')?.textContent).toBe('My task'))

    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(inspector()).toBeNull()
    await act(async () => capsule().dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
    expect(nameInput()?.value).toBe('My task')
    await vi.waitFor(() => expect(document.activeElement).toBe(nameInput()))
  })

  it('gives the title back to OpenCode when the name is emptied', async () => {
    useWorkspace.setState({ inboxThreads: [thread({ customTitle: 'Mine' })] })
    setCustomTitle.mockImplementation(async ({ customTitle }: { customTitle: string | null }) => ({ ...thread(), ...(customTitle ? { customTitle } : {}) }))
    await render()
    await openInspector()
    await typeInto(nameInput()!, '  ')
    await act(async () => nameInput()!.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    expect(setCustomTitle).toHaveBeenLastCalledWith({ id: 'ses_one', customTitle: null })
  })

  it('offers Regenerate title and Rename thread when the title is right-clicked', async () => {
    const regenerateTitle = vi.fn(async () => undefined)
    useInboxChat.setState({ regenerateTitle })
    const rightClickTitle = (): Promise<void> => act(async () => void capsule().dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20, button: 2 })
    ))
    await render()
    await rightClickTitle()
    const items = Array.from(document.querySelectorAll('[role="menuitem"]')).map((item) => item.textContent)
    expect(items).toEqual(['Regenerate title', 'Rename thread'])
    await act(async () => menuItem('Regenerate title')!.click())
    expect(regenerateTitle).toHaveBeenCalledExactlyOnceWith('ses_one')

    await rightClickTitle()
    await act(async () => menuItem('Rename thread')!.click())
    expect(nameInput()?.value).toBe('Fix login')
  })

  it('forks from the inspector, and says why when that fails', async () => {
    fork.mockRejectedValueOnce(new Error("Error invoking remote method 'chat:fork': Error: This OpenCode service does not support forking."))
    await render()
    await openInspector()
    await act(async () => inInspector('inbox-inspector-fork')!.click())
    expect(fork).toHaveBeenCalledWith({ threadId: 'ses_one' })
    await vi.waitFor(() => expect(useToasts.getState().toasts).toMatchObject([
      { tone: 'danger', label: 'Not forked', detail: 'This OpenCode service does not support forking.' },
    ]))
  })

  it('pins and parks the thread', async () => {
    await render()
    await openInspector()
    await act(async () => inInspector('inbox-inspector-pin')!.click())
    expect(window.api.inbox.setPinned).toHaveBeenCalledWith({ id: 'ses_one', pinned: true })
    await act(async () => inInspector('inbox-inspector-park')!.click())
    expect(window.api.inbox.setArchived).toHaveBeenCalledWith({ id: 'ses_one', archived: true })
  })

  it('copies the folder path', async () => {
    await render()
    await openInspector()
    const row = inInspector('inbox-inspector-copy-path')!
    expect(row.textContent).toContain('Copy')
    await act(async () => row.click())
    expect(writeText).toHaveBeenCalledExactlyOnceWith('/home/me/app')
    expect(row.textContent).toContain('Copied')
  })
})

describe('Inbox thread history', () => {
  beforeEach(() => {
    useWorkspace.setState({
      inboxThreads: [thread(), thread({ id: 'ses_two', title: 'Two' }), thread({ id: 'ses_three', title: 'Three' })],
    })
  })

  it('goes back and forward through the threads opened, like a browser', async () => {
    await render()
    await act(async () => useWorkspace.getState().selectInboxThread('ses_two'))
    await act(async () => useWorkspace.getState().selectInboxThread('ses_three'))
    expect(byLabel('Forward')?.disabled).toBe(true)
    await act(async () => byLabel('Back')!.click())
    expect(useWorkspace.getState().selectedInboxThreadId).toBe('ses_two')
    await act(async () => byLabel('Back')!.click())
    expect(useWorkspace.getState().selectedInboxThreadId).toBe('ses_one')
    expect(byLabel('Back')?.disabled).toBe(true)
    await act(async () => byLabel('Forward')!.click())
    expect(useWorkspace.getState().selectedInboxThreadId).toBe('ses_two')
    // Opening another thread forgets what was ahead.
    await act(async () => useWorkspace.getState().selectInboxThread('ses_one'))
    expect(byLabel('Forward')?.disabled).toBe(true)
  })

  it('answers Alt+Left and Alt+Right, but not in a terminal', async () => {
    useWorkspace.setState({ platform: { platform: 'linux', isWindows: false }, windowMode: 'normal' })
    await render()
    await act(async () => useWorkspace.getState().selectInboxThread('ses_two'))
    const terminal = document.createElement('div')
    terminal.className = 'xterm'
    document.body.append(terminal)
    await act(async () => terminal.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true, bubbles: true })))
    expect(useWorkspace.getState().selectedInboxThreadId).toBe('ses_two')
    await act(async () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true, bubbles: true })))
    expect(useWorkspace.getState().selectedInboxThreadId).toBe('ses_one')
    await act(async () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true })))
    expect(useWorkspace.getState().selectedInboxThreadId).toBe('ses_two')
  })

  it('skips a thread removed from the Inbox since', async () => {
    await render()
    await act(async () => useWorkspace.getState().selectInboxThread('ses_two'))
    await act(async () => useWorkspace.getState().selectInboxThread('ses_three'))
    await act(async () => useWorkspace.setState({ inboxThreads: [thread(), thread({ id: 'ses_three', title: 'Three' })] }))
    await act(async () => byLabel('Back')!.click())
    expect(useWorkspace.getState().selectedInboxThreadId).toBe('ses_one')
  })
})
