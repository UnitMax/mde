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

import { FloatingTerminal } from '../src/renderer/components/inbox/FloatingTerminal'
import { TerminalHeader } from '../src/renderer/components/inbox/TerminalHeader'
import { INBOX_BOTTOM_TERMINAL_DEFAULT_HEIGHT, INBOX_FLOATING_TERMINAL_STORAGE_KEY } from '../src/renderer/lib/inbox-settings'
import { useInboxChanges } from '../src/renderer/store/inbox-changes'
import { useInboxFloatingTerminal } from '../src/renderer/store/inbox-floating-terminal'
import { useWorkspace } from '../src/renderer/store/workspace'

const VIEW = { width: 1000, height: 700 }
let root: Root
let container: HTMLDivElement
let toggleListener: (() => void) | null
const api = () => (window as unknown as { api: { floatingTerminal: { setActive: ReturnType<typeof vi.fn>; onToggle: ReturnType<typeof vi.fn> } } }).api.floatingTerminal
const query = <T extends HTMLElement = HTMLElement>(testId: string): T | null => container.querySelector<T>(`[data-testid="${testId}"]`)
/** A button of the floating window's header, or of the sidebar's (the same header). */
const inWindow = (testId: string): HTMLElement | null => query('floating-terminal')?.querySelector<HTMLElement>(`[data-testid="${testId}"]`) ?? null
const press = (place: 'sidebar-header' | 'floating-terminal', testId: string): Promise<void> =>
  act(async () => query(place)!.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!.click())
const stored = () => JSON.parse(localStorage.getItem(INBOX_FLOATING_TERMINAL_STORAGE_KEY) ?? 'null')
const pointer = (testId: string, type: string, x: number, y: number): Promise<void> =>
  act(async () => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })
    Object.assign(event, { pointerId: 1 })
    query(testId)!.dispatchEvent(event)
  })
const drag = async (testId: string, from: [number, number], to: [number, number]): Promise<void> => {
  await pointer(testId, 'pointerdown', ...from)
  await pointer(testId, 'pointermove', ...to)
  await pointer(testId, 'pointerup', ...to)
}
const windowBox = () => {
  const style = query('floating-terminal')!.style
  return { x: parseInt(style.left), y: parseInt(style.top), width: parseInt(style.width), height: parseInt(style.height) }
}

beforeEach(async () => {
  localStorage.clear()
  terminal.mounted.mockClear()
  terminal.focusWhenShown.mockClear()
  toggleListener = null
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe(): void {} disconnect(): void {} unobserve(): void {} })
  vi.stubGlobal('api', {
    floatingTerminal: {
      setActive: vi.fn(async () => undefined),
      onToggle: vi.fn((listener: () => void) => {
        toggleListener = listener
        return () => { toggleListener = null }
      }),
    },
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ ...VIEW, x: 0, y: 0, top: 0, left: 0, right: VIEW.width, bottom: VIEW.height, toJSON: () => ({}) })
  useInboxFloatingTerminal.setState({ placement: 'sidebar', floating: false, visible: false, rect: null, maximized: false })
  useInboxChanges.setState({ tab: 'files' })
  useWorkspace.setState({ fileTreeCollapsed: false })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root.render(createElement(Fragment, null, createElement(FloatingTerminal), createElement('div', { 'data-testid': 'sidebar-header' }, createElement(TerminalHeader)))))
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('breaking the terminal out', () => {
  it('draws nothing while the terminal is in the sidebar', () => {
    expect(query('floating-terminal')).toBeNull()
  })

  it('floats the terminal over the conversation from the sidebar header\'s switch, and keeps that', async () => {
    await press('sidebar-header', 'terminal-place-floating')
    expect(query('floating-terminal')).not.toBeNull()
    expect(query('floating-terminal')!.getAttribute('aria-label')).toBe('Floating terminal')
    expect(query('floating-terminal')!.querySelector('[data-testid="inbox-terminal-stub"]')).not.toBeNull()
    expect(stored()).toEqual({ placement: 'floating', rect: null, maximized: false, bottomHeight: INBOX_BOTTOM_TERMINAL_DEFAULT_HEIGHT, bottomHidden: false })
  })

  it('opens at the default place and takes the keyboard', async () => {
    await press('sidebar-header', 'terminal-place-floating')
    expect(windowBox()).toEqual({ x: 384, y: 334, width: 600, height: 350 })
    expect(terminal.mounted).toHaveBeenCalledWith({ focusOnMount: true })
  })

  it('offers the files again when the sidebar was showing the terminal', async () => {
    useInboxChanges.setState({ tab: 'terminal' })
    await press('sidebar-header', 'terminal-place-floating')
    expect(useInboxChanges.getState().tab).toBe('files')
    // Another tab is left as it is.
    useInboxChanges.setState({ tab: 'changes' })
    await act(async () => useInboxFloatingTerminal.getState().breakOut())
    expect(useInboxChanges.getState().tab).toBe('changes')
  })
})

describe('F11', () => {
  it('claims the key from the main process wherever the terminal is, and gives it back when the Inbox goes', async () => {
    expect(api().setActive).toHaveBeenLastCalledWith(true)
    await press('sidebar-header', 'terminal-place-floating')
    await press('floating-terminal', 'terminal-place-sidebar')
    expect(api().setActive).not.toHaveBeenCalledWith(false)
    await act(async () => root.unmount())
    expect(api().setActive).toHaveBeenLastCalledWith(false)
    expect(toggleListener).toBeNull()
    root = createRoot(container)
  })

  it('shows and hides the window, keeping the terminal and its place', async () => {
    await press('sidebar-header', 'terminal-place-floating')
    await act(async () => toggleListener!())
    expect(query('floating-terminal')).toBeNull()
    expect(useInboxFloatingTerminal.getState().floating).toBe(true)
    await act(async () => toggleListener!())
    expect(query('floating-terminal')).not.toBeNull()
  })

  it('opens and hides the sidebar on Terminal while the terminal is there, and draws no window', async () => {
    useWorkspace.setState({ fileTreeCollapsed: true })
    await act(async () => toggleListener!())
    expect(useWorkspace.getState().fileTreeCollapsed).toBe(false)
    expect(useInboxChanges.getState().tab).toBe('terminal')
    expect(useInboxFloatingTerminal.getState().visible).toBe(false)
    expect(query('floating-terminal')).toBeNull()
    await act(async () => toggleListener!())
    expect(useWorkspace.getState().fileTreeCollapsed).toBe(true)
  })

  it('starts hidden after a restart even when the terminal was floating, so it does not cover the conversation', async () => {
    localStorage.setItem(INBOX_FLOATING_TERMINAL_STORAGE_KEY, JSON.stringify({ floating: true, rect: null, maximized: false }))
    vi.resetModules()
    const { useInboxFloatingTerminal: fresh } = await import('../src/renderer/store/inbox-floating-terminal')
    expect(fresh.getState()).toMatchObject({ floating: true, visible: false })
  })

  it('hides from the window\'s own button', async () => {
    await press('sidebar-header', 'terminal-place-floating')
    await press('floating-terminal', 'terminal-hide')
    expect(query('floating-terminal')).toBeNull()
    expect(useInboxFloatingTerminal.getState().floating).toBe(true)
  })
})

describe('moving and resizing', () => {
  beforeEach(async () => { await press('sidebar-header', 'terminal-place-floating') })

  it('moves by dragging the title bar, stops at the edges of the view, and keeps the place', async () => {
    await drag('floating-terminal-titlebar', [500, 20], [400, -80])
    expect(windowBox()).toEqual({ x: 284, y: 234, width: 600, height: 350 })
    expect(stored().rect).toEqual(windowBox())
    await drag('floating-terminal-titlebar', [400, 20], [-9000, -9000])
    expect(windowBox()).toMatchObject({ x: 0, y: 0 })
  })

  it('does not start a move from a button in the title bar', async () => {
    const before = windowBox()
    await act(async () => {
      const event = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 5, clientY: 5, button: 0 })
      Object.assign(event, { pointerId: 1 })
      inWindow('terminal-hide')!.dispatchEvent(event)
    })
    await pointer('floating-terminal-titlebar', 'pointermove', 100, 100)
    expect(windowBox()).toEqual(before)
  })

  it('grows to the left and to the right, from the edges', async () => {
    await drag('floating-terminal-resize-w', [390, 400], [290, 400])
    expect(windowBox()).toEqual({ x: 284, y: 334, width: 700, height: 350 })
    await drag('floating-terminal-resize-e', [984, 400], [900, 400])
    expect(windowBox()).toEqual({ x: 284, y: 334, width: 616, height: 350 })
  })

  it('resizes from a corner and keeps the window above its minimum size', async () => {
    await drag('floating-terminal-resize-nw', [390, 340], [-9000, -9000])
    expect(windowBox()).toEqual({ x: 0, y: 0, width: 984, height: 684 })
    await drag('floating-terminal-resize-se', [984, 684], [0, 0])
    expect(windowBox()).toEqual({ x: 0, y: 0, width: 320, height: 180 })
  })

  it('has a handle on each edge and corner', () => {
    for (const edge of ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']) expect(query(`floating-terminal-resize-${edge}`)).not.toBeNull()
  })

  it('comes back where it was left, and inside a window that has become smaller', async () => {
    useInboxFloatingTerminal.setState({ rect: { x: 800, y: 600, width: 600, height: 350 } })
    await act(async () => {})
    expect(windowBox()).toEqual({ x: 400, y: 350, width: 600, height: 350 })
  })
})

describe('maximizing', () => {
  beforeEach(async () => { await press('sidebar-header', 'terminal-place-floating') })

  it('fills the conversation area, drops the resize handles, and restores the old size', async () => {
    await drag('floating-terminal-titlebar', [500, 20], [450, 20])
    const before = windowBox()
    await press('floating-terminal', 'terminal-fill')
    expect(windowBox()).toEqual({ x: 0, y: 0, ...VIEW })
    expect(query('floating-terminal')!.getAttribute('data-maximized')).toBe('true')
    expect(query('floating-terminal-resize-e')).toBeNull()
    expect(inWindow('terminal-fill')!.getAttribute('aria-label')).toBe('Restore terminal size')
    expect(stored().maximized).toBe(true)
    await press('floating-terminal', 'terminal-fill')
    expect(windowBox()).toEqual(before)
    expect(stored().maximized).toBe(false)
  })

  it('maximizes and restores with a double-click on the title bar, but not on a button', async () => {
    await act(async () => query('floating-terminal-titlebar')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
    expect(windowBox()).toEqual({ x: 0, y: 0, ...VIEW })
    await act(async () => inWindow('terminal-fill')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
    expect(windowBox()).toEqual({ x: 0, y: 0, ...VIEW })
    await act(async () => query('floating-terminal-titlebar')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
    expect(windowBox().width).toBe(600)
  })

  it('cannot be dragged while maximized', async () => {
    await press('floating-terminal', 'terminal-fill')
    await drag('floating-terminal-titlebar', [500, 20], [100, 100])
    expect(windowBox()).toEqual({ x: 0, y: 0, ...VIEW })
  })
})

describe('docking back', () => {
  it('puts the terminal back in the sidebar, opens its tab, and gives it the keyboard', async () => {
    useWorkspace.setState({ fileTreeCollapsed: true })
    await press('sidebar-header', 'terminal-place-floating')
    terminal.focusWhenShown.mockClear()
    await press('floating-terminal', 'terminal-place-sidebar')
    expect(query('floating-terminal')).toBeNull()
    expect(useInboxFloatingTerminal.getState()).toMatchObject({ floating: false, visible: false })
    expect(useInboxChanges.getState().tab).toBe('terminal')
    expect(useWorkspace.getState().fileTreeCollapsed).toBe(false)
    expect(terminal.focusWhenShown).toHaveBeenCalledTimes(1)
    expect(stored().placement).toBe('sidebar')
  })
})

describe('while the window is being dragged', () => {
  beforeEach(async () => { await press('sidebar-header', 'terminal-place-floating') })
  const body = () => query('floating-terminal-body')!

  it('slides after the pointer with a transform and the terminal showing, and keeps the place only on release', async () => {
    await pointer('floating-terminal-titlebar', 'pointerdown', 500, 20)
    await pointer('floating-terminal-titlebar', 'pointermove', 400.4, -80.6)
    // left/top stay where the move started, so nothing is laid out again while the window is carried.
    expect(windowBox()).toEqual({ x: 384, y: 334, width: 600, height: 350 })
    expect(query('floating-terminal')!.style.transform).toBe('translate3d(-100px, -101px, 0)')
    expect(query('floating-terminal')!.getAttribute('data-drag-mode')).toBe('move')
    expect(body().className).not.toContain('invisible')
    expect(body().querySelector('[data-testid="inbox-terminal-stub"]')).not.toBeNull()
    expect(stored().rect).toBeNull()
    await pointer('floating-terminal-titlebar', 'pointerup', 400, -80)
    expect(query('floating-terminal')!.style.transform).toBe('')
    expect(query('floating-terminal')!.getAttribute('data-drag-mode')).toBeNull()
    expect(windowBox()).toEqual({ x: 284, y: 234, width: 600, height: 350 })
    expect(stored().rect).toEqual({ x: 284, y: 234, width: 600, height: 350 })
  })

  it('draws an outline for a resize and leaves the terminal at its size until release', async () => {
    await pointer('floating-terminal-resize-e', 'pointerdown', 984, 400)
    await pointer('floating-terminal-resize-e', 'pointermove', 900, 400)
    expect(windowBox()).toEqual({ x: 384, y: 334, width: 600, height: 350 })
    const outline = query('floating-terminal-outline')!
    expect(outline.style.width).toBe('516px')
    expect(body().className).not.toContain('invisible')
    expect(stored().rect).toBeNull()
    await pointer('floating-terminal-resize-e', 'pointerup', 900, 400)
    expect(query('floating-terminal-outline')).toBeNull()
    expect(windowBox()).toEqual({ x: 384, y: 334, width: 516, height: 350 })
  })

  it('ends the drag when the pointer is cancelled', async () => {
    await pointer('floating-terminal-titlebar', 'pointerdown', 500, 20)
    await pointer('floating-terminal-titlebar', 'pointercancel', 450, 20)
    expect(query('floating-terminal')!.style.transform).toBe('')
    expect(windowBox().x).toBe(334)
  })
})
