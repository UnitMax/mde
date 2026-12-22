// @vitest-environment happy-dom
import { act, createElement, Fragment } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const terminal = vi.hoisted(() => ({ mounted: vi.fn(), focusWhenShown: vi.fn() }))
vi.mock('../src/renderer/components/inbox/InboxTerminal', () => ({
  // The real one draws xterm.js, which needs a real browser; its own tests use a stand-in for the terminal view.
  InboxTerminal: (props: { focusOnMount?: boolean }) => {
    terminal.mounted(props)
    return createElement('button', { 'data-testid': 'inbox-terminal-stub' }, 'shell')
  },
  focusInboxTerminalWhenShown: terminal.focusWhenShown,
}))

import { BottomTerminal } from '../src/renderer/components/inbox/BottomTerminal'
import { TerminalOverlay } from '../src/renderer/components/inbox/TerminalOverlay'
import { TerminalHeader } from '../src/renderer/components/inbox/TerminalHeader'
import {
  INBOX_BOTTOM_TERMINAL_DEFAULT_HEIGHT,
  INBOX_BOTTOM_TERMINAL_MIN_HEIGHT,
  INBOX_CONVERSATION_MIN_HEIGHT,
  INBOX_TERMINAL_PLACE_STORAGE_KEY,
} from '../src/renderer/lib/inbox-settings'
import { useInboxChanges } from '../src/renderer/store/inbox-changes'
import { useTerminalPlace } from '../src/renderer/store/terminal-place'
import { useInboxTerminal } from '../src/renderer/store/inbox-terminal'
import { BareActivityBar } from '../src/renderer/components/inbox/ActivityBarFrame'
import { useWorkspace } from '../src/renderer/store/workspace'

// The column the panel sits in, under the conversation.
const COLUMN = { width: 1000, height: 700 }
const ROOM = COLUMN.height - INBOX_CONVERSATION_MIN_HEIGHT
let root: Root
let container: HTMLDivElement
let toggleListener: (() => void) | null
const api = () => (window as unknown as { api: { terminalKey: { setActive: ReturnType<typeof vi.fn> } } }).api.terminalKey
const query = <T extends HTMLElement = HTMLElement>(testId: string): T | null => container.querySelector<T>(`[data-testid="${testId}"]`)
/** A button of the terminal header in one place: the sidebar's, the bottom panel's or the drop-down's. */
const press = (place: 'sidebar-header' | 'bottom-terminal' | 'terminal-overlay', testId: string): Promise<void> =>
  act(async () => query(place)!.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!.click())
const stored = () => JSON.parse(localStorage.getItem(INBOX_TERMINAL_PLACE_STORAGE_KEY) ?? 'null')
const panelHeight = (): number => parseInt(query('bottom-terminal')!.style.height)
const pointer = (type: string, y: number): Promise<void> =>
  act(async () => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 10, clientY: y, button: 0 })
    Object.assign(event, { pointerId: 1 })
    query('bottom-terminal-resize')!.dispatchEvent(event)
  })
const key = (name: string): Promise<void> =>
  act(async () => { query('bottom-terminal-resize')!.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })) })

beforeEach(async () => {
  localStorage.clear()
  terminal.mounted.mockClear()
  terminal.focusWhenShown.mockClear()
  toggleListener = null
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe(): void {} disconnect(): void {} unobserve(): void {} })
  vi.stubGlobal('api', {
    terminalKey: {
      setActive: vi.fn(async () => undefined),
      onToggle: vi.fn((listener: () => void) => {
        toggleListener = listener
        return () => { toggleListener = null }
      }),
    },
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ ...COLUMN, x: 0, y: 0, top: 0, left: 0, right: COLUMN.width, bottom: COLUMN.height, toJSON: () => ({}) })
  useTerminalPlace.setState({ placement: 'sidebar', bottomHidden: false, dropped: false, full: false, bottomHeight: INBOX_BOTTOM_TERMINAL_DEFAULT_HEIGHT })
  useInboxChanges.setState({ tab: 'terminal' })
  useWorkspace.setState({ fileTreeCollapsed: false, platform: { platform: 'darwin', isWindows: false }, todoPlace: 'hidden' })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root.render(createElement(Fragment, null,
    createElement('div', null, createElement(BottomTerminal)),
    createElement(TerminalOverlay),
    // The header the sidebar's Terminal view has.
    createElement('div', { 'data-testid': 'sidebar-header' }, createElement(TerminalHeader)))))
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('the terminal at the bottom', () => {
  it('draws nothing while the terminal is in the sidebar', () => {
    expect(query('bottom-terminal')).toBeNull()
  })

  it('moves below the conversation from the sidebar header\'s switch, takes the keyboard and keeps the place', async () => {
    await press('sidebar-header', 'terminal-place-bottom')
    expect(query('bottom-terminal')!.querySelector('[data-testid="inbox-terminal-stub"]')).not.toBeNull()
    expect(panelHeight()).toBe(INBOX_BOTTOM_TERMINAL_DEFAULT_HEIGHT)
    expect(useTerminalPlace.getState()).toMatchObject({ placement: 'bottom', bottomHidden: false })
    expect(stored().placement).toBe('bottom')
    expect(terminal.focusWhenShown).toHaveBeenCalledTimes(1)
    // The sidebar offers its files, and is not covered.
    expect(useInboxChanges.getState().tab).toBe('files')
    expect(query('terminal-overlay')).toBeNull()
    // The switch says where the terminal is, in every header.
    expect(query('bottom-terminal')!.querySelector('[data-testid="terminal-place-bottom"]')!.getAttribute('aria-checked')).toBe('true')
  })

  it('is shown when the Inbox opens, without taking the keyboard, unlike the drop-down', async () => {
    localStorage.setItem(INBOX_TERMINAL_PLACE_STORAGE_KEY, JSON.stringify({ placement: 'bottom', bottomHeight: 260 }))
    vi.resetModules()
    const { useTerminalPlace: fresh } = await import('../src/renderer/store/terminal-place')
    expect(fresh.getState()).toMatchObject({ placement: 'bottom', bottomHidden: false, bottomHeight: 260 })
    // The Inbox opening with the terminal already at the bottom.
    await act(async () => root.unmount())
    useTerminalPlace.setState({ placement: 'bottom', bottomHidden: false })
    root = createRoot(container)
    await act(async () => root.render(createElement('div', null, createElement(BottomTerminal))))
    expect(query('bottom-terminal')).not.toBeNull()
    expect(terminal.mounted).toHaveBeenLastCalledWith({ focusOnMount: false })
  })

  it('hides and shows with F11, taking the keyboard when it comes back', async () => {
    await press('sidebar-header', 'terminal-place-bottom')
    expect(api().setActive).toHaveBeenLastCalledWith(true)
    await act(async () => toggleListener!())
    expect(query('bottom-terminal')).toBeNull()
    await act(async () => toggleListener!())
    expect(query('bottom-terminal')).not.toBeNull()
    expect(terminal.mounted).toHaveBeenLastCalledWith({ focusOnMount: true })
    await press('bottom-terminal', 'terminal-hide')
    expect(query('bottom-terminal')).toBeNull()
    expect(useTerminalPlace.getState().placement).toBe('bottom')
  })

  it('starts hidden when it was hidden when MDE was closed, and shown again once shown', async () => {
    await press('sidebar-header', 'terminal-place-bottom')
    await press('bottom-terminal', 'terminal-hide')
    expect(stored()).toMatchObject({ placement: 'bottom', bottomHidden: true })
    vi.resetModules()
    let fresh = (await import('../src/renderer/store/terminal-place')).useTerminalPlace
    expect(fresh.getState()).toMatchObject({ placement: 'bottom', bottomHidden: true })
    // F11 brings it back, and that is kept too.
    await act(async () => toggleListener!())
    expect(stored()).toMatchObject({ placement: 'bottom', bottomHidden: false })
    vi.resetModules()
    fresh = (await import('../src/renderer/store/terminal-place')).useTerminalPlace
    expect(fresh.getState()).toMatchObject({ placement: 'bottom', bottomHidden: false })
  })

  it('goes back to the sidebar, or drops down, from its own header', async () => {
    await press('sidebar-header', 'terminal-place-bottom')
    await press('bottom-terminal', 'terminal-place-drop-down')
    expect(query('bottom-terminal')).toBeNull()
    expect(query('terminal-overlay')).not.toBeNull()
    await press('terminal-overlay', 'terminal-place-bottom')
    expect(query('terminal-overlay')).toBeNull()
    expect(query('bottom-terminal')).not.toBeNull()
    await press('bottom-terminal', 'terminal-place-sidebar')
    expect(query('bottom-terminal')).toBeNull()
    expect(useTerminalPlace.getState()).toMatchObject({ placement: 'sidebar', dropped: false })
    expect(useInboxChanges.getState().tab).toBe('terminal')
    // F11 stays the terminal's in the Inbox, wherever it is.
    expect(api().setActive).not.toHaveBeenCalledWith(false)
  })

  it('fills the window from the bottom, and goes back there when restored', async () => {
    await press('sidebar-header', 'terminal-place-bottom')
    await press('bottom-terminal', 'terminal-fill')
    expect(query('bottom-terminal')).toBeNull()
    expect(query('terminal-overlay')!.dataset.full).toBe('true')
    // The switch still says where it belongs, and the next run finds it there.
    expect(query('terminal-overlay')!.querySelector('[data-testid="terminal-place-bottom"]')!.getAttribute('aria-checked')).toBe('true')
    expect(stored()).toMatchObject({ placement: 'bottom', bottomHidden: false })
    await press('terminal-overlay', 'terminal-fill')
    expect(query('terminal-overlay')).toBeNull()
    expect(query('bottom-terminal')).not.toBeNull()
    expect(useTerminalPlace.getState()).toMatchObject({ placement: 'bottom', full: false })
  })

  it('fills the window from the sidebar, and a place chosen meanwhile ends the fill', async () => {
    await press('sidebar-header', 'terminal-fill')
    expect(query('terminal-overlay')!.dataset.full).toBe('true')
    await press('terminal-overlay', 'terminal-place-bottom')
    expect(useTerminalPlace.getState()).toMatchObject({ placement: 'bottom', full: false })
  })

  it('shows and hides the sidebar on its Terminal view with F11 while the terminal is there', async () => {
    useWorkspace.setState({ fileTreeCollapsed: true })
    useInboxChanges.setState({ tab: 'files' })
    await act(async () => toggleListener!())
    expect(useWorkspace.getState().fileTreeCollapsed).toBe(false)
    expect(useInboxChanges.getState().tab).toBe('terminal')
    expect(terminal.focusWhenShown).toHaveBeenCalled()
    await act(async () => toggleListener!())
    expect(useWorkspace.getState().fileTreeCollapsed).toBe(true)
    // Hide in the sidebar's header hides the sidebar too.
    await act(async () => toggleListener!())
    await press('sidebar-header', 'terminal-hide')
    expect(useWorkspace.getState().fileTreeCollapsed).toBe(true)
  })
})

describe('the drop-down terminal', () => {
  const f11 = (): Promise<void> => act(async () => toggleListener!())

  it('drops down over the window with the key, takes the keyboard, and goes with the key, its button or a click beside it', async () => {
    await press('sidebar-header', 'terminal-place-drop-down')
    expect(query('terminal-overlay')!.querySelector('[data-testid="inbox-terminal-stub"]')).not.toBeNull()
    expect(terminal.mounted).toHaveBeenLastCalledWith({ focusOnMount: true })
    expect(stored().placement).toBe('drop-down')
    await f11()
    expect(query('terminal-overlay')).toBeNull()
    await f11()
    await press('terminal-overlay', 'terminal-hide')
    expect(query('terminal-overlay')).toBeNull()
    await f11()
    await act(async () => { query('terminal-backdrop')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true })) })
    expect(query('terminal-overlay')).toBeNull()
    expect(useTerminalPlace.getState().placement).toBe('drop-down')
  })

  it('starts put away at the next run, so it never covers the conversation by itself', async () => {
    await press('sidebar-header', 'terminal-place-drop-down')
    vi.resetModules()
    const { useTerminalPlace: fresh } = await import('../src/renderer/store/terminal-place')
    expect(fresh.getState()).toMatchObject({ placement: 'drop-down', dropped: false, full: false })
  })

  it('drops down wherever it was put when the Inbox cannot be used, and leaves that place alone', async () => {
    await act(async () => useWorkspace.setState({ platform: { platform: 'linux', isWindows: false }, fileTreeCollapsed: false }))
    await f11()
    expect(query('terminal-overlay')).not.toBeNull()
    // There is nowhere else to put it there.
    expect(query('terminal-overlay')!.querySelector('[role="radiogroup"]')).toBeNull()
    await f11()
    expect(query('terminal-overlay')).toBeNull()
    expect(useWorkspace.getState().fileTreeCollapsed).toBe(false)
    expect(useTerminalPlace.getState().placement).toBe('sidebar')
  })

  it('fills the window and comes back to its size, keeping the same terminal', async () => {
    await press('sidebar-header', 'terminal-place-drop-down')
    const shell = query('terminal-overlay')!.querySelector('[data-testid="inbox-terminal-stub"]')
    await press('terminal-overlay', 'terminal-fill')
    expect(query('terminal-overlay')!.dataset.full).toBe('true')
    expect(query('terminal-backdrop')).toBeNull()
    await press('terminal-overlay', 'terminal-fill')
    expect(query('terminal-overlay')!.dataset.full).toBeUndefined()
    expect(query('terminal-overlay')!.querySelector('[data-testid="inbox-terminal-stub"]')).toBe(shell)
  })

  it('gives way to To Do, and To Do to it', async () => {
    await press('sidebar-header', 'terminal-place-drop-down')
    await act(async () => useWorkspace.getState().setTodoPlace('drop-down'))
    expect(query('terminal-overlay')).toBeNull()
    await f11()
    expect(query('terminal-overlay')).not.toBeNull()
    expect(useWorkspace.getState().todoPlace).toBe('hidden')
  })

  it('comes into view from under To Do instead of being hidden with the key', async () => {
    await press('sidebar-header', 'terminal-place-bottom')
    await act(async () => useWorkspace.getState().setTodoPlace('full'))
    await f11()
    expect(useWorkspace.getState().todoPlace).toBe('hidden')
    expect(query('bottom-terminal')).not.toBeNull()
    await f11()
    expect(query('bottom-terminal')).toBeNull()
  })

  it('leaves the key alone while a dialog is open', async () => {
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    document.body.append(dialog)
    await press('sidebar-header', 'terminal-place-drop-down')
    await f11()
    expect(query('terminal-overlay')).not.toBeNull()
    dialog.remove()
  })
})

describe('the activity bar without a sidebar', () => {
  it('shows and hides the terminal and says what happened in it while it was hidden', async () => {
    const button = (): HTMLElement => query('activity-terminal')!
    useInboxTerminal.setState({ agentCommands: {} })
    useWorkspace.setState({ fileTreeCollapsed: true })
    await act(async () => root.render(createElement(Fragment, null, createElement(BareActivityBar), createElement(TerminalOverlay))))
    expect(button().getAttribute('aria-pressed')).toBe('false')
    await act(async () => useInboxTerminal.setState({ agentArrivals: useInboxTerminal.getState().agentArrivals + 1 }))
    expect(button().title).toContain('an agent opened a terminal')
    await act(async () => useInboxTerminal.setState({ agentCommands: { p1: { command: 'make', from: null } } }))
    expect(button().getAttribute('aria-label')).toBe('Terminal, a command waits for approval')
    await act(async () => button().click())
    expect(button().getAttribute('aria-pressed')).toBe('true')
    expect(useInboxChanges.getState().tab).toBe('terminal')
    expect(query('inbox-sidebar-terminal-news')).toBeNull()
    await act(async () => button().click())
    expect(useWorkspace.getState().fileTreeCollapsed).toBe(true)
  })

  it('shows and hides To Do', async () => {
    await act(async () => root.render(createElement(BareActivityBar)))
    const todo = query('activity-todo')!
    expect(todo.getAttribute('aria-keyshortcuts')).toBe('F7')
    await act(async () => todo.click())
    expect(useWorkspace.getState().todoPlace).toBe('drop-down')
    expect(todo.getAttribute('aria-pressed')).toBe('true')
    await act(async () => todo.click())
    expect(useWorkspace.getState().todoPlace).toBe('hidden')
  })
})

describe('resizing the bottom panel', () => {
  beforeEach(async () => { await press('sidebar-header', 'terminal-place-bottom') })

  it('grows when its top edge is dragged up, but leaves the conversation its minimum, and keeps the height on release', async () => {
    await pointer('pointerdown', 400)
    await pointer('pointermove', 300)
    expect(panelHeight()).toBe(INBOX_BOTTOM_TERMINAL_DEFAULT_HEIGHT + 100)
    expect(stored().bottomHeight).toBe(INBOX_BOTTOM_TERMINAL_DEFAULT_HEIGHT)
    await pointer('pointermove', -5000)
    await pointer('pointerup', -5000)
    expect(panelHeight()).toBe(ROOM)
    expect(stored().bottomHeight).toBe(ROOM)
  })

  it('never gets shorter than the minimum, and the keys move it too', async () => {
    await pointer('pointerdown', 400)
    await pointer('pointermove', 5000)
    await pointer('pointerup', 5000)
    expect(panelHeight()).toBe(INBOX_BOTTOM_TERMINAL_MIN_HEIGHT)
    await key('ArrowUp')
    expect(panelHeight()).toBe(INBOX_BOTTOM_TERMINAL_MIN_HEIGHT + 16)
    await key('End')
    expect(panelHeight()).toBe(ROOM)
    await key('Home')
    expect(panelHeight()).toBe(INBOX_BOTTOM_TERMINAL_MIN_HEIGHT)
  })

  it('shows a height set in a taller window only as tall as this one allows, and keeps it', async () => {
    await act(async () => useTerminalPlace.getState().setBottomHeight(2000))
    expect(panelHeight()).toBe(ROOM)
    expect(useTerminalPlace.getState().bottomHeight).toBe(2000)
  })
})
