import { expect, it, vi } from 'vitest'

const made = vi.hoisted(() => [] as { webPreferences: Record<string, unknown>; focusable: boolean }[])
vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
  BrowserWindow: class {
    webContents = { setWindowOpenHandler: vi.fn(), on: vi.fn(), setVisualZoomLevelLimits: vi.fn(async () => {}) }
    setAlwaysOnTop = vi.fn()
    on = vi.fn()
    loadURL = vi.fn(async () => {})
    constructor(options: (typeof made)[number]) { made.push(options) }
  },
}))

it('makes a window that never takes the focus and still gets clicks after it was hidden and shown again', async () => {
  const { toastWindowFactory } = await import('../src/main/toast-window')
  toastWindowFactory('app://mde/toasts.html', '/preload.js').create()
  expect(made[0]!.focusable).toBe(false)
  // On Windows, Electron does not give a window with throttling turned off its clicks back once it was hidden.
  expect(made[0]!.webPreferences.backgroundThrottling).not.toBe(false)
})
