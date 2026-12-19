import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DesktopToasts,
  TOAST_IDLE_CHECK_MS,
  TOAST_WINDOW_HIDE_DELAY_MS,
  TOAST_WINDOW_SIZE,
  toastWindowBounds,
  type DesktopToastsDependencies,
  type Rect,
  type ToastOwnerWindow,
  type ToastWindowTarget,
} from '../src/main/desktop-toasts'
import type { DesktopToast, DesktopToastsState } from '../src/shared/desktop-toasts'

afterEach(() => vi.useRealTimers())

const workArea: Rect = { x: 0, y: 0, width: 1920, height: 1040 }

function toast(id: string, overrides: Partial<DesktopToast> = {}): DesktopToast {
  return { id, tone: 'ok', icon: 'done', label: 'Done', title: 'Fix login', duration: 6000, openable: true, ...overrides }
}

class FakeToastWindow implements ToastWindowTarget {
  destroyed = false
  visible = false
  bounds: Rect | null = null
  clickThrough: boolean[] = []
  raised = 0
  sent: DesktopToastsState[] = []
  loaded: (() => void) | null = null
  gone: (() => void) | null = null
  isDestroyed = (): boolean => this.destroyed
  isVisible = (): boolean => this.visible
  setBounds = (bounds: Rect): void => { this.bounds = bounds }
  showInactive = (): void => { this.visible = true }
  hide = (): void => { this.visible = false }
  destroy = (): void => { this.destroyed = true }
  setClickThrough = (through: boolean): void => { this.clickThrough.push(through) }
  raise = (): void => { this.raised += 1 }
  send = (state: DesktopToastsState): void => { this.sent.push(state) }
  onLoaded = (listener: () => void): void => { this.loaded = listener }
  onGone = (listener: () => void): void => { this.gone = listener }
}

function owner(overrides: Partial<ToastOwnerWindow> = {}): ToastOwnerWindow & { calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    isDestroyed: () => false,
    isMinimized: () => false,
    restore: () => calls.push('restore'),
    isVisible: () => true,
    show: () => calls.push('show'),
    focus: () => calls.push('focus'),
    ...overrides,
  }
}

function setup(overrides: Partial<DesktopToastsDependencies> = {}) {
  vi.useFakeTimers()
  const windows: FakeToastWindow[] = []
  const events: string[] = []
  let away = false
  const main = owner()
  const deps: DesktopToastsDependencies = {
    createWindow: () => {
      const window = new FakeToastWindow()
      windows.push(window)
      return window
    },
    workArea: () => workArea,
    owner: () => main,
    opened: (id) => events.push(`opened:${id}`),
    dismissed: (id) => events.push(`dismissed:${id}`),
    away: () => away,
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
    setInterval: (callback, ms) => setInterval(callback, ms),
    clearInterval: (handle) => clearInterval(handle as NodeJS.Timeout),
    ...overrides,
  }
  const toasts = new DesktopToasts(deps)
  const loaded = (): FakeToastWindow => {
    const window = windows.at(-1)!
    window.loaded?.()
    return window
  }
  return { toasts, windows, events, main, loaded, setAway: (value: boolean) => { away = value } }
}

describe('where the desktop toasts go', () => {
  it('sits in the bottom-right corner of the work area, above the taskbar', () => {
    expect(toastWindowBounds({ x: 0, y: 0, width: 1920, height: 1040 })).toEqual({
      x: 1920 - TOAST_WINDOW_SIZE.width,
      y: 1040 - TOAST_WINDOW_SIZE.height,
      ...TOAST_WINDOW_SIZE,
    })
    // A display to the left of the primary one, and a taskbar at the top.
    expect(toastWindowBounds({ x: -1280, y: 40, width: 1280, height: 984 })).toMatchObject({ x: -TOAST_WINDOW_SIZE.width, y: 40 + 984 - TOAST_WINDOW_SIZE.height })
  })

  it('never grows past a small screen', () => {
    expect(toastWindowBounds({ x: 0, y: 0, width: 320, height: 300 })).toEqual({ x: 0, y: 0, width: 320, height: 300 })
  })
})

describe('the desktop toasts window', () => {
  it('is made for the first toast, and shows it once its page has loaded, without taking the focus', () => {
    const { toasts, windows, loaded } = setup()
    expect(windows).toHaveLength(0)
    toasts.update([toast('toast-1')])
    expect(windows).toHaveLength(1)
    // Nothing is drawn or shown before the page can draw it.
    expect(windows[0]!.sent).toEqual([])
    expect(windows[0]!.visible).toBe(false)
    const window = loaded()
    expect(window.sent.at(-1)).toEqual({ toasts: [toast('toast-1')], paused: false })
    expect(window.visible).toBe(true)
    expect(window.bounds).toEqual(toastWindowBounds(workArea))
    // It lets clicks through until the pointer is on a card.
    expect(window.clickThrough.at(-1)).toBe(true)
    expect(window.raised).toBe(1)
  })

  it('keeps the one window for later toasts, and hides it a moment after the last one goes', () => {
    const { toasts, windows, loaded } = setup()
    toasts.update([toast('toast-1')])
    const window = loaded()
    toasts.update([toast('toast-1'), toast('toast-2')])
    expect(windows).toHaveLength(1)
    expect(window.sent.at(-1)?.toasts.map((item) => item.id)).toEqual(['toast-1', 'toast-2'])
    toasts.update([])
    expect(window.sent.at(-1)?.toasts).toEqual([])
    // Still up while the last card plays its way out.
    expect(window.visible).toBe(true)
    vi.advanceTimersByTime(TOAST_WINDOW_HIDE_DELAY_MS)
    expect(window.visible).toBe(false)
    expect(window.destroyed).toBe(false)
    // A new toast in that moment keeps it up; a later one shows it again in the same place.
    toasts.update([toast('toast-3')])
    expect(windows).toHaveLength(1)
    expect(window.visible).toBe(true)
  })

  it('does not hide when a toast comes while the last one is going', () => {
    const { toasts, loaded } = setup()
    toasts.update([toast('toast-1')])
    const window = loaded()
    toasts.update([])
    vi.advanceTimersByTime(TOAST_WINDOW_HIDE_DELAY_MS / 2)
    toasts.update([toast('toast-2')])
    vi.advanceTimersByTime(TOAST_WINDOW_HIDE_DELAY_MS)
    expect(window.visible).toBe(true)
  })

  it('takes clicks only while the pointer is on a card', () => {
    const { toasts, loaded } = setup()
    toasts.update([toast('toast-1')])
    const window = loaded()
    toasts.pointer(true)
    toasts.pointer(false)
    expect(window.clickThrough.slice(-2)).toEqual([false, true])
  })

  it('makes a new window after the old one or its page is gone', () => {
    const { toasts, windows, loaded } = setup()
    toasts.update([toast('toast-1')])
    const first = loaded()
    first.destroyed = true
    first.gone?.()
    toasts.update([toast('toast-2')])
    expect(windows).toHaveLength(2)
    expect(loaded().sent.at(-1)?.toasts.map((item) => item.id)).toEqual(['toast-2'])
  })

  it('is destroyed with the main window, and shows nothing after', () => {
    const { toasts, windows, loaded } = setup()
    toasts.update([toast('toast-1')])
    const window = loaded()
    toasts.dispose()
    expect(window.destroyed).toBe(true)
    toasts.update([toast('toast-2')])
    expect(windows).toHaveLength(1)
  })
})

describe('what a person does with a desktop toast', () => {
  it('tells the page a toast was clicked before it brings MDE forward', () => {
    const main = owner({ isMinimized: () => true })
    const order: string[] = []
    const { toasts, loaded } = setup({
      owner: () => ({ ...main, restore: () => order.push('restore'), focus: () => order.push('focus') }),
      opened: (id) => order.push(`opened:${id}`),
    })
    toasts.update([toast('toast-1')])
    loaded()
    toasts.open('toast-1')
    expect(order).toEqual(['opened:toast-1', 'restore', 'focus'])
  })

  it('shows a hidden MDE window before focusing it', () => {
    const main = owner({ isVisible: () => false })
    const { toasts, loaded } = setup({ owner: () => main })
    toasts.update([toast('toast-1')])
    loaded()
    toasts.open('toast-1')
    expect(main.calls).toEqual(['show', 'focus'])
  })

  it('passes a dismissal on, and ignores ids it does not show', () => {
    const { toasts, events, main, loaded } = setup()
    toasts.update([toast('toast-1')])
    loaded()
    toasts.dismiss('toast-1')
    toasts.dismiss('toast-9')
    toasts.open('toast-9')
    expect(events).toEqual(['dismissed:toast-1'])
    expect(main.calls).toEqual([])
  })
})

describe('a person away from the computer', () => {
  it('holds the toasts while they are away, and lets them run again when they are back', () => {
    const { toasts, loaded, setAway } = setup()
    toasts.update([toast('toast-1')])
    const window = loaded()
    expect(window.sent.at(-1)?.paused).toBe(false)
    setAway(true)
    vi.advanceTimersByTime(TOAST_IDLE_CHECK_MS)
    expect(window.sent.at(-1)).toEqual({ toasts: [toast('toast-1')], paused: true })
    setAway(false)
    vi.advanceTimersByTime(TOAST_IDLE_CHECK_MS)
    expect(window.sent.at(-1)?.paused).toBe(false)
  })

  it('checks only while toasts are up', () => {
    const away = vi.fn(() => false)
    const { toasts, loaded } = setup({ away })
    toasts.update([toast('toast-1')])
    loaded()
    toasts.update([])
    away.mockClear()
    vi.advanceTimersByTime(TOAST_IDLE_CHECK_MS * 5)
    expect(away).not.toHaveBeenCalled()
  })
})
