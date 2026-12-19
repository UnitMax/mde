import type { RendererApi } from '@shared/ipc'
import type { ToastWindowApi } from '@shared/desktop-toasts'

declare global {
  interface Window {
    api: RendererApi
    /** Only in the desktop toasts' window, which has no `api`. */
    toastWindow?: ToastWindowApi
  }
}

export {}
