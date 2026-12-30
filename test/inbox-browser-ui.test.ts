// @vitest-environment happy-dom
import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('../src/renderer/components/inbox/InboxTerminal', () => ({
  InboxTerminal: () => createElement('div'),
  focusInboxTerminalWhenShown: vi.fn(),
}))
import { InboxSidebar } from '../src/renderer/components/inbox/InboxChanges'
import { BrowserSettings } from '../src/renderer/components/BrowserSettings'
import { FilePreviewMenu } from '../src/renderer/components/FilePreviewMenu'
import { openWebLink } from '../src/renderer/lib/web-links'
import { useInboxBrowser } from '../src/renderer/store/inbox-browser'
import { useInboxChanges } from '../src/renderer/store/inbox-changes'
import { useInboxChat } from '../src/renderer/store/inbox-chat'
import { useInboxView } from '../src/renderer/store/inbox-view'
import { useWorkspace } from '../src/renderer/store/workspace'
import { getTerminalSettings, saveTerminalSettings } from '../src/renderer/terminal/terminal-settings'
import type { BrowserHistoryEntry, BrowserState, BrowserTab } from '../src/shared/browser'
import type { DirectoryContext } from '../src/shared/types'

const TAB_ID = 'brt_123e4567-e89b-12d3-a456-426614174000'

function tab(overrides: Partial<BrowserTab> = {}): BrowserTab {
  return { id: TAB_ID, url: 'http://localhost:3000/', title: 'App', loading: false, canGoBack: false, canGoForward: false, blocked: null, blockedHosts: [], error: null, ...overrides }
}

const state = (tabs: BrowserTab[], allowedHosts: string[] = []): BrowserState => ({ enabled: true, webrtc: false, webrtcUnsaved: false, tabs, activeId: tabs[0]?.id ?? null, allowedHosts, unsavedRemovals: [] })

let api: {
  setEnabled: ReturnType<typeof vi.fn>
  setWebRTC: ReturnType<typeof vi.fn>
  state: ReturnType<typeof vi.fn>
  open: ReturnType<typeof vi.fn>
  newTab: ReturnType<typeof vi.fn>
  navigate: ReturnType<typeof vi.fn>
  act: ReturnType<typeof vi.fn>
  select: ReturnType<typeof vi.fn>
  close: ReturnType<typeof vi.fn>
  setBounds: ReturnType<typeof vi.fn>
  allowHost: ReturnType<typeof vi.fn>
  removeHost: ReturnType<typeof vi.fn>
  clearData: ReturnType<typeof vi.fn>
  history: ReturnType<typeof vi.fn>
  onChanged: ReturnType<typeof vi.fn>
}
const windowOpen = vi.fn()
const pages: BrowserHistoryEntry[] = [
  { url: 'http://localhost:5173/login', title: 'Sign in', visitedAt: 3 },
  { url: 'http://localhost:3000/', title: 'Dashboard', visitedAt: 2 },
  { url: 'http://localhost:3000/settings', title: '', visitedAt: 1 },
]

let root: Root
let container: HTMLDivElement
const render = (element: ReactElement): Promise<void> => act(async () => root.render(element))
const click = (element: Element | null): Promise<void> => act(async () => (element as HTMLElement).click())
const openMenu = (trigger: Element | null): Promise<void> =>
  act(async () => void trigger!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
const byTestId = (id: string): HTMLElement | null => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const session: DirectoryContext = { id: 'fld_app', name: 'app', path: '/home/me/app', kind: 'wsl', distro: 'Ubuntu', createdAt: '' }
const linkClick = (value: 'system' | 'mde'): void => saveTerminalSettings({ ...getTerminalSettings(), linkClick: value })

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('IntersectionObserver', undefined)
  const current = state([])
  api = {
    setEnabled: vi.fn(async (enabled: boolean) => ({ ...current, enabled })),
    setWebRTC: vi.fn(async (webrtc: boolean) => ({ ...current, webrtc })),
    state: vi.fn(async () => useInboxBrowser.getState().state),
    open: vi.fn(async (url: string) => state([tab({ url })], useInboxBrowser.getState().state.allowedHosts)),
    newTab: vi.fn(async () => state([tab({ url: '', title: 'New tab' })])),
    navigate: vi.fn(async () => current),
    act: vi.fn(async () => undefined),
    select: vi.fn(async () => current),
    close: vi.fn(async () => state([])),
    setBounds: vi.fn(async () => undefined),
    allowHost: vi.fn(async (host: string) => state([tab()], [host])),
    removeHost: vi.fn(async () => current),
    clearData: vi.fn(async () => undefined),
    history: vi.fn(async () => pages),
    onChanged: vi.fn(() => () => undefined),
  }
  vi.stubGlobal('api', {
    browser: api,
    inbox: { changes: vi.fn(async () => ({ available: false })) },
    files: { list: vi.fn(async ({ path }: { path: string }) => ({ path, truncated: false, entries: [] })) },
  })
  vi.spyOn(window, 'open').mockImplementation(windowOpen as never)
  windowOpen.mockClear()
  localStorage.clear()
  useInboxBrowser.setState({ state: state([]), loaded: true, error: null, history: [] })
  useInboxChat.setState({ threads: {}, recent: [], draftReloads: {} })
  useInboxChanges.setState({ entries: {}, selectedPath: null, tab: 'files' })
  useInboxView.setState({ pinned: [], peek: null })
  useWorkspace.setState({
    inboxThreads: [],
    selectedInboxThreadId: null,
    fileTreeCollapsed: true,
    platform: { platform: 'win32', isWindows: true },
    wslAvailable: true,
    settingsDialog: { open: false, section: 'appearance' },
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Where a clicked web link opens', () => {
  it('opens in the system browser by default, even for a local address', () => {
    openWebLink('http://localhost:3000/')
    expect(windowOpen).toHaveBeenCalledWith('http://localhost:3000/', '_blank', 'noopener,noreferrer')
    expect(api.open).not.toHaveBeenCalled()
  })

  it('with the MDE browser chosen, opens local and allowed hosts there and shows its tab', async () => {
    linkClick('mde')
    useInboxBrowser.setState({ state: state([], ['staging.test']) })
    await act(async () => openWebLink('http://localhost:3000/'))
    expect(api.open).toHaveBeenCalledWith('http://localhost:3000/')
    expect(windowOpen).not.toHaveBeenCalled()
    expect(useWorkspace.getState().fileTreeCollapsed).toBe(false)
    expect(useInboxChanges.getState().tab).toBe('browser')
    await act(async () => openWebLink('https://staging.test/x'))
    expect(api.open).toHaveBeenLastCalledWith('https://staging.test/x')
  })

  it('with the MDE browser chosen, still sends every other host to the system browser, so a click never asks', () => {
    linkClick('mde')
    openWebLink('https://github.com/org/repo')
    expect(windowOpen).toHaveBeenCalledWith('https://github.com/org/repo', '_blank', 'noopener,noreferrer')
    expect(api.open).not.toHaveBeenCalled()
  })

  it('uses the system browser where the Inbox, and with it the MDE browser, is not available', () => {
    linkClick('mde')
    useWorkspace.setState({ platform: { platform: 'linux', isWindows: false }, wslAvailable: false })
    openWebLink('http://localhost:3000/')
    expect(windowOpen).toHaveBeenCalled()
    expect(api.open).not.toHaveBeenCalled()
  })

  it('ignores links that are not web addresses', () => {
    openWebLink('javascript:alert(1)')
    openWebLink('file:///etc/passwd')
    expect(windowOpen).not.toHaveBeenCalled()
  })

  it('offers both browsers when a link is right-clicked', async () => {
    await render(createElement(FilePreviewMenu, {
      getSelectedText: () => '',
      onSelectAll: () => undefined,
      empty: false,
      children: createElement('div', null, createElement('a', { href: 'http://localhost:5173/docs', 'data-testid': 'link' }, 'docs')),
    }))
    await act(async () => {
      byTestId('link')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10, button: 2 }))
    })
    expect(byTestId('file-preview-menu-open-system')).not.toBeNull()
    await click(byTestId('file-preview-menu-open-mde'))
    expect(api.open).toHaveBeenCalledWith('http://localhost:5173/docs')
    expect(useInboxChanges.getState().tab).toBe('browser')
  })
})

describe('Settings → Browser', () => {
  it('enables the browser explicitly and routes links to the system browser while off', async () => {
    useInboxBrowser.setState({ state: { ...state([]), enabled: false } })
    linkClick('mde')
    openWebLink('http://localhost:3000/')
    expect(windowOpen).toHaveBeenCalled()
    expect(api.open).not.toHaveBeenCalled()
    await render(createElement(BrowserSettings))
    const toggle = byTestId('browser-enabled')!
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    await click(toggle)
    expect(api.setEnabled).toHaveBeenCalledWith(true)
    expect(useInboxBrowser.getState().state.enabled).toBe(true)
    expect(byTestId('browser-enabled')!.getAttribute('aria-checked')).toBe('true')
    expect(byTestId('browser-enabled')!.hasAttribute('disabled')).toBe(false)
  })

  it('keeps WebRTC off unless turned on, and warns about it while on', async () => {
    await render(createElement(BrowserSettings))
    const toggle = byTestId('browser-webrtc')!
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(byTestId('browser-webrtc-warning')).toBeNull()
    await click(toggle)
    expect(api.setWebRTC).toHaveBeenCalledWith(true)
    expect(byTestId('browser-webrtc')!.getAttribute('aria-checked')).toBe('true')
    expect(byTestId('browser-webrtc-warning')!.textContent).toMatch(/don't go through the host list/)
  })

  it('cannot allow WebRTC while the browser is off, and shows why turning it off failed beside it', async () => {
    useInboxBrowser.setState({ state: { ...state([]), enabled: false } })
    await render(createElement(BrowserSettings))
    expect(byTestId('browser-webrtc')!.hasAttribute('disabled')).toBe(true)
    await act(async () => useInboxBrowser.setState({ state: { ...state([]), webrtc: true } }))
    api.setWebRTC.mockRejectedValueOnce(new Error('WebRTC is off, but the service workers of earlier pages could not be removed.'))
    await click(byTestId('browser-webrtc'))
    const alerts = Array.from(document.querySelectorAll('[role="alert"]'))
    expect(alerts.map((alert) => alert.textContent)).toEqual(['WebRTC is off, but the service workers of earlier pages could not be removed.'])
  })

  it('warns when turning WebRTC off could not be saved, and saves it again on request', async () => {
    useInboxBrowser.setState({ state: { ...state([]), webrtcUnsaved: true } })
    api.setWebRTC.mockImplementationOnce(async () => ({ ...state([]), webrtcUnsaved: false }))
    await render(createElement(BrowserSettings))
    expect(byTestId('browser-webrtc')!.getAttribute('aria-checked')).toBe('false')
    expect(byTestId('browser-webrtc-unsaved')!.textContent).toMatch(/start with it on next time/)
    await click(byTestId('browser-webrtc-save-again'))
    expect(api.setWebRTC).toHaveBeenCalledWith(false)
    expect(byTestId('browser-webrtc-unsaved')).toBeNull()
  })

  it('lists a host whose removal could not be saved, and saves it again on request', async () => {
    useInboxBrowser.setState({ state: { ...state([]), unsavedRemovals: ['staging.test'] }, error: 'staging.test is refused now, but this could not be saved, so MDE will allow it again next time. Choose Save again to retry.' })
    api.removeHost.mockImplementationOnce(async () => state([]))
    await render(createElement(BrowserSettings))
    expect(byTestId('browser-host-unsaved')!.textContent).toMatch(/staging\.test is refused now/)
    // Said once, beside the host, not again as an alert.
    expect(document.querySelector('[role="alert"]')).toBeNull()
    await click(byTestId('browser-host-save-again'))
    expect(api.removeHost).toHaveBeenCalledWith('staging.test')
    expect(byTestId('browser-host-unsaved')).toBeNull()
  })

  it('says the browsing data was cleared only when it was', async () => {
    api.clearData.mockRejectedValueOnce(new Error('Some of the MDE browser\'s data could not be cleared. Try again.'))
    await render(createElement(BrowserSettings))
    await click(byTestId('browser-clear-data'))
    expect(byTestId('browser-clear-data')!.textContent).toBe('Clear browsing data')
    expect(document.querySelector('[role="alert"]')!.textContent).toContain('could not be cleared')
    await click(byTestId('browser-clear-data'))
    expect(byTestId('browser-clear-data')!.textContent).toBe('Cleared')
    expect(document.querySelector('[role="alert"]')).toBeNull()
  })
})

describe('Inbox Browser tab', () => {
  const sidebar = async (): Promise<void> => {
    useWorkspace.setState({ fileTreeCollapsed: false })
    await render(createElement(InboxSidebar, { session }))
  }

  it('is a sidebar tab next to Terminal, also on the new-thread page', async () => {
    await sidebar()
    await click(byTestId('inbox-sidebar-tab-browser'))
    expect(useInboxChanges.getState().tab).toBe('browser')
    expect(byTestId('inbox-browser-panel')).not.toBeNull()
    expect(byTestId('inbox-browser-start')).not.toBeNull()
    const field = byTestId('inbox-browser-start-address') as HTMLInputElement
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(field, 'localhost:5173')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click(byTestId('inbox-browser-start-open'))
    expect(api.open).toHaveBeenCalledWith('localhost:5173')
    await openMenu(byTestId('inbox-browser-tabs'))
    await click(document.querySelector('[data-testid="inbox-browser-new-tab"]'))
    expect(api.newTab).toHaveBeenCalled()
  })

  it('keeps its tabs behind their number, to switch to, close and add', async () => {
    useInboxChanges.setState({ tab: 'browser' })
    useInboxBrowser.setState({ state: state([tab(), tab({ id: 'tab-2', title: 'Docs' })]) })
    await sidebar()
    const button = byTestId('inbox-browser-tabs')!
    expect(button.getAttribute('aria-label')).toBe('2 tabs')
    expect(button.textContent).toBe('2')
    const rows = (): HTMLElement[] => Array.from(document.querySelectorAll<HTMLElement>('[data-testid="inbox-browser-tab"]'))
    await openMenu(button)
    expect(rows().map((row) => [row.textContent, row.getAttribute('aria-current')])).toEqual([['App', 'true'], ['Docs', null]])
    // Closing one with its cross does not switch to it.
    await click(rows()[1]!.querySelector('[data-testid="inbox-browser-tab-close"]'))
    expect(api.close).toHaveBeenCalledWith('tab-2')
    expect(api.select).not.toHaveBeenCalled()
  })

  it('shows a local address without its scheme, and the whole one while it is edited', async () => {
    useInboxChanges.setState({ tab: 'browser' })
    useInboxBrowser.setState({ state: state([tab()]) })
    await sidebar()
    const field = byTestId('inbox-browser-address') as HTMLInputElement
    expect(field.value).toBe('localhost:3000')
    await act(async () => field.focus())
    expect(field.value).toBe('http://localhost:3000/')
    expect(field.selectionEnd! - field.selectionStart!).toBe(field.value.length)
    await act(async () => field.blur())
    expect(field.value).toBe('localhost:3000')
    await act(async () => useInboxBrowser.setState({ state: state([tab({ url: 'http://localhost:3000/a?b=1' })]) }))
    expect(field.value).toBe('localhost:3000/a?b=1')
    // What is not this computer, or is encrypted, says so.
    for (const url of ['https://localhost:3000/', 'http://staging.test/']) {
      await act(async () => useInboxBrowser.setState({ state: state([tab({ url })]) }))
      expect(field.value).toBe(url)
    }
  })

  it('asks before opening a host that is not allowed, and allows it on request', async () => {
    useInboxChanges.setState({ tab: 'browser' })
    useInboxBrowser.setState({ state: state([tab({ url: 'https://staging.test/app', blocked: { url: 'https://staging.test/app', host: 'staging.test' } })]) })
    await sidebar()
    expect(byTestId('inbox-browser-blocked')!.textContent).toContain('staging.test')
    expect(byTestId('inbox-browser-viewport')).toBeNull()
    // Going back is the main button, so leaving is as easy as allowing.
    expect(byTestId('inbox-browser-blocked')!.querySelector('button')).toBe(byTestId('inbox-browser-go-back'))
    await click(byTestId('inbox-browser-go-back'))
    expect(api.act).toHaveBeenCalledWith(TAB_ID, 'back')
    await click(byTestId('inbox-browser-allow'))
    expect(api.allowHost).toHaveBeenCalledWith('staging.test')
  })

  it('names the hosts a page was refused', async () => {
    useInboxChanges.setState({ tab: 'browser' })
    useInboxBrowser.setState({ state: state([tab({ blockedHosts: ['cdn.example.com', 'fonts.example.com'] })]) })
    await sidebar()
    expect(byTestId('inbox-browser-refused')!.textContent).toContain('Refused 2 hosts: cdn.example.com, fonts.example.com')
  })

  it('offers no Allow for a local host a page from another host was refused', async () => {
    useInboxChanges.setState({ tab: 'browser' })
    useInboxBrowser.setState({ state: state([tab({ blockedHosts: ['cdn.example.com', 'localhost'] })]) })
    await sidebar()
    await act(async () => void byTestId('inbox-browser-refused')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    const allow = document.querySelectorAll('[data-testid="inbox-browser-refused-allow"]')
    expect(Array.from(allow, (item) => item.textContent)).toEqual(['cdn.example.comAllow'])
    const local = document.querySelector<HTMLElement>('[data-testid="inbox-browser-refused-local"]')!
    expect(local.textContent).toBe('localhostLocal pages only')
    expect(local.getAttribute('aria-disabled')).toBe('true')
    await act(async () => void local.click())
    expect(api.allowHost).not.toHaveBeenCalled()
  })

  it('lays the page over the panel, and takes it off, with no picture in its place, while something covers the panel', async () => {
    const rect = { x: 900, y: 80, left: 900, top: 80, right: 1260, bottom: 680, width: 360, height: 600, toJSON: () => ({}) }
    const original = HTMLElement.prototype.getBoundingClientRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.dataset.testid === 'inbox-browser-viewport' || this.dataset.testid === 'cover') return rect as DOMRect
      return original.call(this)
    })
    let viewport: HTMLElement | null = null
    vi.spyOn(document, 'elementFromPoint').mockImplementation(() => viewport)
    useInboxChanges.setState({ tab: 'browser' })
    useInboxBrowser.setState({ state: state([tab()]) })
    await sidebar()
    viewport = byTestId('inbox-browser-viewport')
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)))
    expect(api.setBounds).toHaveBeenLastCalledWith({ x: 900, y: 80, width: 360, height: 600 })

    // A menu portalled into <body> over the panel.
    const cover = document.createElement('div')
    cover.dataset.testid = 'cover'
    await act(async () => {
      document.body.append(cover)
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(api.setBounds).toHaveBeenLastCalledWith(null)
    expect(byTestId('inbox-browser-viewport')!.querySelector('img')).toBeNull()
    // A menu goes by itself, so the panel says nothing about it.

    await act(async () => {
      cover.remove()
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
    expect(api.setBounds).toHaveBeenLastCalledWith({ x: 900, y: 80, width: 360, height: 600 })

    // Leaving the tab takes the page off the window.
    await click(byTestId('inbox-sidebar-tab-files'))
    expect(api.setBounds).toHaveBeenLastCalledWith(null)
  })

  it('keeps the page on screen while a menu elsewhere has its clear shield over the whole window', async () => {
    const rect = { x: 900, y: 80, left: 900, top: 80, right: 1260, bottom: 680, width: 360, height: 600, toJSON: () => ({}) }
    const away = { x: 100, y: 500, left: 100, top: 500, right: 400, bottom: 700, width: 300, height: 200, toJSON: () => ({}) }
    const original = HTMLElement.prototype.getBoundingClientRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.dataset.testid === 'inbox-browser-viewport' || this.dataset.menuShield === '') return rect as DOMRect
      if (this.dataset.testid === 'menu') return away as DOMRect
      return original.call(this)
    })
    let viewport: HTMLElement | null = null
    // The shield lies over everything, so the hit test finds it instead of the panel.
    const shield = document.createElement('div')
    shield.dataset.menuShield = ''
    vi.spyOn(document, 'elementFromPoint').mockImplementation(() => (shield.isConnected ? shield : viewport))
    useInboxChanges.setState({ tab: 'browser' })
    useInboxBrowser.setState({ state: state([tab()]) })
    await sidebar()
    viewport = byTestId('inbox-browser-viewport')
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)))
    expect(api.setBounds).toHaveBeenLastCalledWith({ x: 900, y: 80, width: 360, height: 600 })
    const menu = document.createElement('div')
    menu.dataset.testid = 'menu'
    await act(async () => {
      document.body.append(shield, menu)
      await new Promise((resolve) => setTimeout(resolve, 450))
    })
    expect(api.setBounds).toHaveBeenLastCalledWith({ x: 900, y: 80, width: 360, height: 600 })
    expect(api.setBounds).not.toHaveBeenCalledWith(null)
    menu.remove()
    shield.remove()
  })

  it('hides the page while the drop-down terminal covers it, and shows it again after', async () => {
    const rect = { x: 900, y: 80, left: 900, top: 80, right: 1260, bottom: 680, width: 360, height: 600, toJSON: () => ({}) }
    const original = HTMLElement.prototype.getBoundingClientRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.dataset.testid === 'inbox-browser-viewport' || this.dataset.testid === 'terminal-overlay') return rect as DOMRect
      return original.call(this)
    })
    let viewport: HTMLElement | null = null
    vi.spyOn(document, 'elementFromPoint').mockImplementation(() => viewport)
    // The terminal is already over the panel when the page opens, so there is no picture of the page yet.
    const terminal = document.createElement('div')
    terminal.dataset.testid = 'terminal-overlay'
    document.body.append(terminal)
    useInboxChanges.setState({ tab: 'browser' })
    useInboxBrowser.setState({ state: state([tab()]) })
    await sidebar()
    viewport = byTestId('inbox-browser-viewport')
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)))
    expect(api.setBounds).not.toHaveBeenCalledWith(expect.objectContaining({ width: 360 }))

    // Moved away, the page shows; moved back, it is hidden again.
    await act(async () => {
      terminal.remove()
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
    expect(api.setBounds).toHaveBeenLastCalledWith({ x: 900, y: 80, width: 360, height: 600 })
    await act(async () => {
      document.body.append(terminal)
      await new Promise((resolve) => setTimeout(resolve, 400))
    })
    expect(api.setBounds).toHaveBeenLastCalledWith(null)
    expect(byTestId('inbox-browser-viewport')!.querySelector('img')).toBeNull()
    terminal.remove()
  })

  describe('history in the address field', () => {
    const key = (field: HTMLElement, name: string): Promise<void> =>
      act(async () => { field.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })) })
    const type = (field: HTMLInputElement, text: string): Promise<void> => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, text)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const shown = (): string[] =>
      Array.from(document.querySelectorAll('[data-testid="inbox-browser-history-entry"]')).map((entry) => entry.getAttribute('title')!)

    it('shows the history on a click, and opens the page picked with the arrow keys and Enter', async () => {
      useInboxChanges.setState({ tab: 'browser' })
      useInboxBrowser.setState({ state: state([tab()]) })
      await sidebar()
      const field = byTestId('inbox-browser-address') as HTMLInputElement
      expect(byTestId('inbox-browser-history')).toBeNull()
      await act(async () => { field.focus(); field.click() })
      expect(api.history).toHaveBeenCalled()
      expect(shown()).toEqual(pages.map((page) => page.url))
      expect(byTestId('inbox-browser-history')!.textContent).toContain('Dashboard')
      // The page steps aside while the list is over it, like for a menu.
      expect(document.querySelector('[data-browser-history]')).not.toBeNull()
      await key(field, 'ArrowDown')
      await key(field, 'ArrowDown')
      await key(field, 'ArrowDown')
      await key(field, 'ArrowUp')
      expect(field.getAttribute('aria-activedescendant')).toBe(document.querySelectorAll('[role="option"]')[1]!.id)
      expect(document.querySelectorAll('[role="option"][aria-selected="true"]')).toHaveLength(1)
      await key(field, 'Enter')
      expect(api.navigate).toHaveBeenCalledWith(TAB_ID, 'http://localhost:3000/')
      expect(byTestId('inbox-browser-history')).toBeNull()
    })

    it('opens with Arrow Down, narrows to what is typed, and Escape closes it before it resets the address', async () => {
      useInboxChanges.setState({ tab: 'browser' })
      useInboxBrowser.setState({ state: state([tab()]) })
      await sidebar()
      const field = byTestId('inbox-browser-address') as HTMLInputElement
      await act(async () => field.focus())
      await key(field, 'ArrowDown')
      expect(shown()).toHaveLength(3)
      // Arrow Down that opened the list already picked its first page.
      expect(document.querySelector('[role="option"][aria-selected="true"]')!.getAttribute('title')).toBe(pages[0]!.url)
      await type(field, '3000 sett')
      expect(shown()).toEqual(['http://localhost:3000/settings'])
      // An address never opened matches nothing, so no list stands in the way.
      await type(field, 'localhost:4000')
      expect(shown()).toEqual([])
      await type(field, 'local')
      await key(field, 'Escape')
      expect(byTestId('inbox-browser-history')).toBeNull()
      expect(field.value).toBe('local')
      await key(field, 'Escape')
      expect(field.value).toBe('localhost:3000')
    })

    it('opens a page clicked in the list, also from the start page field', async () => {
      useInboxChanges.setState({ tab: 'browser' })
      await sidebar()
      const field = byTestId('inbox-browser-start-address') as HTMLInputElement
      await act(async () => { field.focus(); field.click() })
      const entry = document.querySelectorAll<HTMLElement>('[data-testid="inbox-browser-history-entry"]')[2]!
      const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
      entry.dispatchEvent(down)
      // The field keeps the keyboard, so the list is not closed before the click lands.
      expect(down.defaultPrevented).toBe(true)
      await click(entry)
      expect(api.open).toHaveBeenCalledWith('http://localhost:3000/settings')
    })

    it('forgets the history when the browsing data is cleared', async () => {
      useInboxBrowser.setState({ history: pages })
      await render(createElement(BrowserSettings))
      await click(byTestId('browser-clear-data'))
      expect(api.clearData).toHaveBeenCalled()
      expect(useInboxBrowser.getState().history).toEqual([])
    })
  })
})
