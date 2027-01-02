import { BrowserWindow, ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron'
import { ToastWindowChannels, ToastWindowEvents, type DesktopToastsState, type ToastRegion } from '@shared/desktop-toasts'
import { assertIpcSender } from './ipc-security'
import { TOAST_WINDOW_SIZE, type DesktopToasts, type ToastWindowTarget } from './desktop-toasts'

/** The desktop toasts' page, next to the main window's: `app://mde/toasts.html`, or the dev server's. */
export function toastPageUrl(rendererUrl: string): string {
  return new URL('toasts.html', rendererUrl).toString()
}

/**
 * Makes the desktop toasts' window: no frame, see-through, above every other window, never in the taskbar, and never
 * focused, so a toast cannot take the keyboard from what the person is typing in. It has its own small preload and
 * page; nothing of the main window's API is reachable from it.
 */
export function toastWindowFactory(pageUrl: string, preload: string, platform: NodeJS.Platform = process.platform): {
  create(): ToastWindowTarget
  webContents(): WebContents | null
} {
  let current: BrowserWindow | null = null

  const create = (): ToastWindowTarget => {
    const window = new BrowserWindow({
      ...TOAST_WINDOW_SIZE,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      // On Windows this is WS_EX_NOACTIVATE: clicks arrive, but the window never becomes the active one.
      focusable: false,
      alwaysOnTop: true,
      // On macOS a panel may lie over another app's full screen. The first click counts, since the window is never the
      // active one. It should not make MDE the active app either, but can: see "Toasts outside MDE" in
      // docs/architecture.md.
      ...(platform === 'darwin' ? { type: 'panel', acceptFirstMouse: true, hiddenInMissionControl: true } : {}),
      title: 'MDE notifications',
      webPreferences: {
        preload,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
        // Never `backgroundThrottling: false`: once such a window was hidden and shown again, Windows swallows every
        // click on it, though the pointer still hovers (Electron 45; see "Toasts outside MDE" in docs/architecture.md).
      },
    })
    current = window
    window.setAlwaysOnTop(true, 'screen-saver')
    // On every Space, also one that an app fills. Without `skipTransformProcessType`, Electron turns MDE into an app
    // without a Dock icon for it; a panel does not need that.
    if (platform === 'darwin') window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.webContents.on('will-navigate', (event) => event.preventDefault())
    void window.webContents.setVisualZoomLevelLimits(1, 1)
    window.on('closed', () => {
      if (current === window) current = null
    })
    void window.loadURL(pageUrl)

    return {
      isDestroyed: () => window.isDestroyed(),
      isVisible: () => window.isVisible(),
      setBounds: (bounds) => window.setBounds(bounds),
      showInactive: () => window.showInactive(),
      hide: () => window.hide(),
      destroy: () => window.destroy(),
      getBounds: () => window.getBounds(),
      // Without `forward`: where the pointer is, main asks the system (see `DesktopToasts`).
      setClickThrough: (through) => window.setIgnoreMouseEvents(through),
      raise: () => window.setAlwaysOnTop(true, 'screen-saver'),
      send: (state: DesktopToastsState) => {
        if (!window.isDestroyed()) window.webContents.send(ToastWindowEvents.state, state)
      },
      onLoaded: (listener) => window.webContents.on('did-finish-load', listener),
      onGone: (listener) => {
        window.on('closed', listener)
        window.webContents.on('render-process-gone', () => {
          listener()
          if (!window.isDestroyed()) window.destroy()
        })
      },
    }
  }

  return {
    create,
    webContents: () => (current && !current.isDestroyed() ? current.webContents : null),
  }
}

function idPayload(value: unknown): value is { id: string } {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return false
  const keys = Object.keys(value)
  const id = (value as { id?: unknown }).id
  return keys.length === 1 && keys[0] === 'id' && typeof id === 'string' && id.length > 0 && id.length <= 512
}

function answerPayload(value: unknown): value is { id: string; action: string } {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return false
  if (Object.keys(value).sort().join() !== 'action,id') return false
  return Object.values(value).every((text) => typeof text === 'string' && text.length > 0 && text.length <= 512)
}

function regionPayload(value: unknown): value is ToastRegion {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return false
  if (Object.keys(value).sort().join() !== 'height,width,x,y') return false
  return Object.values(value).every((length) => typeof length === 'number' && Number.isFinite(length) && Math.abs(length) <= 100_000)
}

/** The desktop window's four channels, answered only for that window's own page. */
export function registerToastWindowIpc(
  webContents: () => WebContents | null,
  pageUrl: string,
  toasts: DesktopToasts,
): void {
  const security = { getWebContents: webContents, rendererUrl: pageUrl }
  const handle = (channel: string, check: (value: unknown) => boolean, handler: (req: never) => void): void => {
    ipcMain.handle(channel, (event: IpcMainInvokeEvent, req: unknown, ...extra: unknown[]) => {
      assertIpcSender(event, security)
      if (extra.length > 0 || !check(req)) throw new Error(`Invalid IPC payload for ${channel}.`)
      handler(req as never)
    })
  }
  handle(ToastWindowChannels.open, idPayload, (req: { id: string }) => toasts.open(req.id))
  handle(ToastWindowChannels.dismiss, idPayload, (req: { id: string }) => toasts.dismiss(req.id))
  handle(ToastWindowChannels.answer, answerPayload, (req: { id: string; action: string }) => toasts.answer(req.id, req.action))
  handle(ToastWindowChannels.region, regionPayload, (req: ToastRegion) => toasts.setRegion(req))
}
