import { expect, it, vi } from 'vitest'

const made = vi.hoisted(() => [] as { webPreferences: Record<string, unknown>; focusable: boolean; type?: string; acceptFirstMouse?: boolean }[])
const workspaces = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
  BrowserWindow: class {
    webContents = { setWindowOpenHandler: vi.fn(), on: vi.fn(), setVisualZoomLevelLimits: vi.fn(async () => {}) }
    setAlwaysOnTop = vi.fn()
    setVisibleOnAllWorkspaces = workspaces
    on = vi.fn()
    loadURL = vi.fn(async () => {})
    constructor(options: (typeof made)[number]) { made.push(options) }
  },
}))

it('makes a window that never takes the focus and still gets clicks after it was hidden and shown again', async () => {
  const { toastWindowFactory } = await import('../src/main/toast-window')
  toastWindowFactory('app://mde/toasts.html', '/preload.js', 'win32').create()
  expect(made[0]!.focusable).toBe(false)
  // On Windows, Electron does not give a window with throttling turned off its clicks back once it was hidden.
  expect(made[0]!.webPreferences.backgroundThrottling).not.toBe(false)
  expect(made[0]!.type).toBeUndefined()
  expect(workspaces).not.toHaveBeenCalled()
})

it('on macOS makes a panel on every Space, without taking the Dock icon away', async () => {
  const { toastWindowFactory } = await import('../src/main/toast-window')
  toastWindowFactory('app://mde/toasts.html', '/preload.js', 'darwin').create()
  expect(made.at(-1)).toMatchObject({ type: 'panel', acceptFirstMouse: true, focusable: false })
  expect(workspaces).toHaveBeenCalledWith(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
})
