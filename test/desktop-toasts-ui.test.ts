// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DesktopToaster } from '../src/renderer/components/DesktopToaster'
import { Toaster } from '../src/renderer/components/Toaster'
import { getAlertSettings, resetAlertSettingsCache, saveAlertSettings } from '../src/renderer/lib/alert-settings'
import { desktopToastViews, startDesktopToasts } from '../src/renderer/lib/desktop-toasts'
import { notify } from '../src/renderer/lib/toasts'
import { TOAST_LEAVE_MS, useToasts, type ToastInput } from '../src/renderer/store/toasts'
import type { DesktopToastsState, ToastWindowApi } from '../src/shared/desktop-toasts'
import type { DesktopToastsAvailability } from '../src/shared/ipc'

const news = (overrides: Partial<ToastInput> = {}): ToastInput => ({ tone: 'ok', icon: 'done', label: 'Done', title: 'Fix login', ...overrides })

/** The main window's side of the desktop toasts, as the preload gives it. */
function mainApi(state: DesktopToastsAvailability) {
  const listeners = {
    focus: [] as ((focused: boolean) => void)[],
    opened: [] as ((req: { id: string }) => void)[],
    dismissed: [] as ((req: { id: string }) => void)[],
  }
  const api = {
    state: vi.fn(async () => state),
    update: vi.fn(async (_req: { toasts: unknown[] }) => {}),
    onWindowFocus: (listener: (focused: boolean) => void) => { listeners.focus.push(listener); return () => {} },
    onOpened: (listener: (req: { id: string }) => void) => { listeners.opened.push(listener); return () => {} },
    onDismissed: (listener: (req: { id: string }) => void) => { listeners.dismissed.push(listener); return () => {} },
  }
  return {
    api,
    focus: (focused: boolean) => listeners.focus.forEach((listener) => listener(focused)),
    opened: (id: string) => listeners.opened.forEach((listener) => listener({ id })),
    dismissed: (id: string) => listeners.dismissed.forEach((listener) => listener({ id })),
    lastSent: () => api.update.mock.calls.at(-1)?.[0].toasts as { id: string; title: string; leaving?: boolean }[] | undefined,
  }
}

let stop: (() => void) | null = null

async function start(state: DesktopToastsAvailability) {
  const main = mainApi(state)
  vi.stubGlobal('api', { desktopToasts: main.api })
  stop = startDesktopToasts()
  // The state arrives asynchronously.
  await act(async () => {})
  return main
}

beforeEach(() => {
  localStorage.clear()
  resetAlertSettingsCache()
  useToasts.setState({ toasts: [] })
})
afterEach(() => {
  stop?.()
  stop = null
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('toasts while MDE is in the background', () => {
  it('go to the desktop while the window is not in use, without what a click does', async () => {
    const main = await start({ available: true, focused: false })
    notify(news({ detail: 'app', onOpen: () => {} }))
    expect(useToasts.getState().toasts[0]?.surface).toBe('desktop')
    expect(main.lastSent()).toEqual([{ id: useToasts.getState().toasts[0]!.id, tone: 'ok', icon: 'done', label: 'Done', title: 'Fix login', detail: 'app', duration: 6000, openable: true }])
  })

  it('stay in the window while it is in use', async () => {
    const main = await start({ available: true, focused: true })
    notify(news())
    expect(useToasts.getState().toasts[0]?.surface).toBe('app')
    expect(main.api.update).not.toHaveBeenCalled()
  })

  it('stay in the window where the desktop has none (anywhere but Windows)', async () => {
    const main = await start({ available: false, focused: false })
    notify(news())
    expect(useToasts.getState().toasts[0]?.surface).toBe('app')
    expect(main.api.update).not.toHaveBeenCalled()
  })

  it('stay in the window when toasts outside MDE are turned off, and come back in when they are turned off', async () => {
    await start({ available: true, focused: false })
    notify(news({ title: 'A' }))
    saveAlertSettings({ ...getAlertSettings(), desktopToasts: false })
    notify(news({ title: 'B' }))
    expect(useToasts.getState().toasts.map((toast) => toast.surface)).toEqual(['app', 'app'])
  })

  it('come into the window when it is in use again, all but the one already going', async () => {
    vi.useFakeTimers()
    const main = await start({ available: true, focused: false })
    notify(news({ key: 'a', title: 'A' }))
    notify(news({ key: 'b', title: 'B' }))
    const [first] = useToasts.getState().toasts
    useToasts.getState().dismiss(first!.id)
    main.focus(true)
    expect(useToasts.getState().toasts.map((toast) => [toast.title, toast.surface])).toEqual([['A', 'desktop'], ['B', 'app']])
    vi.advanceTimersByTime(TOAST_LEAVE_MS)
    expect(main.lastSent()).toEqual([])
    // And new ones stay in it.
    notify(news({ title: 'C' }))
    expect(useToasts.getState().toasts.at(-1)?.surface).toBe('app')
  })

  it('runs the toast\'s action when it is clicked on the desktop, and lets it go', async () => {
    const main = await start({ available: true, focused: false })
    const onOpen = vi.fn()
    notify(news({ onOpen }))
    const id = useToasts.getState().toasts[0]!.id
    main.opened(id)
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(useToasts.getState().toasts[0]?.leaving).toBe(true)
    expect(main.lastSent()?.[0]?.leaving).toBe(true)
    main.dismissed('toast-unknown')
    expect(onOpen).toHaveBeenCalledTimes(1)
  })

  it('lets one go when it is dismissed on the desktop', async () => {
    const main = await start({ available: true, focused: false })
    notify(news())
    main.dismissed(useToasts.getState().toasts[0]!.id)
    expect(useToasts.getState().toasts[0]?.leaving).toBe(true)
  })

  it('tell the desktop only of the ones on it', () => {
    notify(news({ title: 'In the window' }))
    expect(desktopToastViews(useToasts.getState().toasts)).toEqual([])
  })
})

describe('the toasts drawn', () => {
  let root: Root
  let container: HTMLDivElement
  const q = (testId: string): HTMLElement[] => Array.from(container.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`))

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it('in the window leave out the ones on the desktop', async () => {
    await start({ available: true, focused: false })
    await act(async () => root.render(createElement(Toaster)))
    await act(async () => { notify(news()) })
    expect(q('toaster')).toHaveLength(0)
  })

  it('on the desktop say they are from MDE, and pass clicks, dismissals and the pointer on', async () => {
    let push: ((state: DesktopToastsState) => void) | null = null
    const api: ToastWindowApi & { [key: string]: unknown } = {
      settings: null,
      onSettings: () => () => {},
      onState: (listener) => { push = listener; return () => {} },
      open: vi.fn(async () => {}),
      dismiss: vi.fn(async () => {}),
      pointer: vi.fn(async () => {}),
    }
    await act(async () => root.render(createElement(DesktopToaster, { api })))
    expect(q('desktop-toaster')).toHaveLength(0)
    await act(async () => push!({
      toasts: [
        { id: 'toast-1', tone: 'accent', icon: 'input', label: 'Needs input', title: 'Fix login', detail: 'app', duration: 10_000, openable: true },
        { id: 'toast-2', tone: 'ok', icon: 'done', label: 'Done', title: 'Deploy', duration: 6000, openable: false },
      ],
      paused: false,
    }))
    expect(q('toast-source').map((source) => source.textContent)).toEqual(['MDE', 'MDE'])
    expect(q('toast-title').map((title) => title.textContent)).toEqual(['Fix login', 'Deploy'])
    expect(q('toast-open')[1]!.hasAttribute('disabled')).toBe(true)
    expect(q('toast-countdown')[0]!.style.animationDuration).toBe('10000ms')

    await act(async () => q('toast-open')[0]!.click())
    await act(async () => q('toast-dismiss')[1]!.click())
    await act(async () => { q('toast-countdown')[0]!.dispatchEvent(new Event('animationend', { bubbles: true })) })
    expect(api.open).toHaveBeenCalledWith('toast-1')
    expect(api.dismiss).toHaveBeenCalledWith('toast-2')
    expect(api.dismiss).toHaveBeenCalledWith('toast-1')

    await act(async () => { q('toast-title')[0]!.dispatchEvent(new MouseEvent('mousemove', { bubbles: true })) })
    await act(async () => { container.dispatchEvent(new MouseEvent('mousemove', { bubbles: true })) })
    expect(vi.mocked(api.pointer).mock.calls).toEqual([[true], [false]])

    await act(async () => push!({ toasts: [{ id: 'toast-1', tone: 'ok', icon: 'done', label: 'Done', title: 'Fix login', duration: 6000, openable: true }], paused: true }))
    expect(q('desktop-toaster')[0]!.hasAttribute('data-paused')).toBe(true)
  })
})
