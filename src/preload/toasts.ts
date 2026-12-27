import { contextBridge, ipcRenderer } from 'electron'
import { TOAST_SETTINGS_LOAD, ToastWindowChannels, ToastWindowEvents, type DesktopToastsState, type ToastWindowApi } from '@shared/desktop-toasts'

// The desktop toasts' window gets only this: the theme, what to draw, and the three things a person can do with a toast.
const api: ToastWindowApi = {
  onState: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, state: DesktopToastsState): void => listener(state)
    ipcRenderer.on(ToastWindowEvents.state, wrapped)
    return () => ipcRenderer.off(ToastWindowEvents.state, wrapped)
  },
  settings: ipcRenderer.sendSync(TOAST_SETTINGS_LOAD) as string | null,
  onSettings: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, settings: string | null): void => listener(settings)
    ipcRenderer.on(ToastWindowEvents.settings, wrapped)
    return () => ipcRenderer.off(ToastWindowEvents.settings, wrapped)
  },
  open: (id) => ipcRenderer.invoke(ToastWindowChannels.open, { id }),
  dismiss: (id) => ipcRenderer.invoke(ToastWindowChannels.dismiss, { id }),
  pointer: (over) => ipcRenderer.invoke(ToastWindowChannels.pointer, { over }),
}

contextBridge.exposeInMainWorld('toastWindow', api)
