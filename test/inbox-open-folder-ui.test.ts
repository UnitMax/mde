// @vitest-environment happy-dom
import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('../src/renderer/components/inbox/InboxTerminal', () => ({
  // The real one draws xterm.js, which needs a real browser.
  InboxTerminal: () => createElement('div'),
  focusInboxTerminalWhenShown: vi.fn(),
}))
import { InboxThreadView } from '../src/renderer/components/InboxThreadView'
import { InboxSidebar } from '../src/renderer/components/inbox/InboxChanges'
import { useInboxChanges } from '../src/renderer/store/inbox-changes'
import { useInboxChat } from '../src/renderer/store/inbox-chat'
import { useWorkspace } from '../src/renderer/store/workspace'
import type { DirectoryContext, InboxThread } from '../src/shared/types'

const FOLDER = 'Open folder in File Explorer'
const VS_CODE = 'Open folder in VS Code'

const revealInbox = vi.fn(async () => undefined)
const openInboxInVsCode = vi.fn(async () => undefined)
const revealTerminal = vi.fn(async () => undefined)
const openTerminalInVsCode = vi.fn(async () => undefined)

function thread(overrides: Partial<InboxThread> = {}): InboxThread {
  return {
    id: 'ses_one',
    title: 'Fix login',
    directory: '/home/me/app',
    target: { kind: 'wsl', distro: 'Ubuntu' },
    branch: null,
    status: 'completed',
    createdAt: 1,
    lastActivityAt: Date.now() - 5 * 60_000,
    readAt: 0,
    archived: false,
    folderId: 'fld_app',
    ...overrides,
  }
}

const sessionFor = (id: string, overrides: Partial<DirectoryContext> = {}): DirectoryContext =>
  ({ id, name: 'app', path: '/home/me/app', kind: 'wsl', distro: 'Ubuntu', createdAt: '', ...overrides })

let root: Root
let container: HTMLDivElement
const render = (element: ReactElement): Promise<void> => act(async () => root.render(element))
const button = (label: string, within: ParentNode = container): HTMLButtonElement | null =>
  within.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)
const click = (element: HTMLElement | null): Promise<void> => act(async () => element!.click())
const openMenu = (trigger: HTMLElement): Promise<void> =>
  act(async () => void trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
const menuItem = (label: string): HTMLElement =>
  Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((item) => item.textContent === label)!
const onWindows = (wslAvailable = true): void =>
  useWorkspace.setState({ platform: { platform: 'win32', isWindows: true }, wslAvailable })
const onMac = (): void => useWorkspace.setState({ platform: { platform: 'darwin', isWindows: false }, wslAvailable: false })

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('IntersectionObserver', undefined)
  vi.stubGlobal('api', {
    paths: { revealInbox, openInboxInVsCode, revealTerminal, openTerminalInVsCode },
    inbox: {
      changes: vi.fn(async () => ({ available: false })),
      folders: vi.fn(async () => ({ folders: [], composer: {} })),
      setRead: vi.fn(async () => null),
    },
    files: { list: vi.fn(async ({ path }: { path: string }) => ({ path, truncated: false, entries: [{ name: 'README.md', kind: 'file' }] })) },
    chat: {
      draft: vi.fn(async () => ({ text: '', revision: 0, attachments: [] })),
      subscribe: vi.fn(async () => undefined),
      unsubscribe: vi.fn(async () => undefined),
      messages: vi.fn(async () => ({ messages: [], older: null, running: false })),
      requests: vi.fn(async () => ({ permissions: [], forms: [] })),
      options: vi.fn(() => new Promise(() => {})),
    },
  })
  for (const mock of [revealInbox, openInboxInVsCode, revealTerminal, openTerminalInVsCode]) mock.mockClear()
  useInboxChat.setState({ threads: {}, recent: [], draftReloads: {} })
  useInboxChanges.setState({ entries: {}, selectedPath: null, tab: 'files' })
  useWorkspace.setState({
    inboxThreads: [thread()],
    selectedInboxThreadId: 'ses_one',
    inboxCues: {},
    fileTreeCollapsed: false,
    openFiles: {},
    settingsDialog: { open: false, section: 'appearance' },
  })
  onWindows()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

describe('Inbox Files sidebar', () => {
  const sidebar = (session: DirectoryContext, threadId?: string): Promise<void> =>
    render(createElement(InboxSidebar, { session, threadId }))

  it('offers no folder buttons, and keeps the Files tools in one row under the name, with no footer', async () => {
    for (const id of ['ses_one', 'fld_app']) {
      await sidebar(sessionFor(id), id === 'ses_one' ? id : undefined)
      const panel = container.querySelector<HTMLElement>('[data-testid="file-tree-panel"]')!
      const header = panel.firstElementChild as HTMLElement

      // Opening the folder belongs to the thread header's Open and the tree's right-click menu.
      expect(button(FOLDER)).toBeNull()
      expect(button(VS_CODE)).toBeNull()
      expect(header.textContent).toBe('Files')
      expect(header.querySelector('button')).toBeNull()
      const tools = panel.querySelector('[data-sidebar-tools]')!
      expect(Array.from(tools.querySelectorAll('button')).map((item) => item.getAttribute('aria-label'))).toEqual(['Filter files', 'Collapse all folders', 'More file actions'])
      expect(panel.querySelector('[data-testid="sidebar-footer"]')).toBeNull()
      // The activity bar owns the toggle, outside the Files panel.
      expect(panel.querySelector('[data-testid="inbox-sidebar-toggle"]')).toBeNull()
    }
  })
})

describe('Inbox thread header', () => {
  const header = (): HTMLElement => container.querySelector<HTMLElement>('[data-testid="inbox-thread-view"]')!

  it('opens the thread folder in File Explorer first, and in VS Code from its menu', async () => {
    await render(createElement(InboxThreadView))

    await click(button(FOLDER, header()))
    expect(revealInbox).toHaveBeenCalledExactlyOnceWith('ses_one')

    await openMenu(button('More ways to open the folder', header())!)
    await click(menuItem(VS_CODE))
    expect(openInboxInVsCode).toHaveBeenCalledExactlyOnceWith('ses_one')
  })

  it('follows the selected thread', async () => {
    useWorkspace.setState({ inboxThreads: [thread(), thread({ id: 'ses_two', title: 'Other' })] })
    await render(createElement(InboxThreadView))
    await act(async () => useWorkspace.setState({ selectedInboxThreadId: 'ses_two' }))

    await click(button(FOLDER, header()))

    expect(revealInbox).toHaveBeenCalledExactlyOnceWith('ses_two')
  })

  it('offers VS Code only where main can open it, and always offers the file manager', async () => {
    useWorkspace.setState({ inboxThreads: [thread({ target: { kind: 'native' } })] })
    onMac()
    await render(createElement(InboxThreadView))

    expect(button('More ways to open the folder', header())).toBeNull()
    expect(button(FOLDER, header())).not.toBeNull()
  })

  it('shows no folder buttons on the new-thread page', async () => {
    useWorkspace.setState({ selectedInboxThreadId: null })
    await render(createElement(InboxThreadView))

    expect(container.querySelector('[data-testid="inbox-thread-view"]')).toBeNull()
    expect(button(FOLDER)).toBeNull()
  })
})
