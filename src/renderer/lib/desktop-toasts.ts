import type { DesktopToast } from '@shared/desktop-toasts'
import { setToastSurface, useToasts, type Toast } from '@/store/toasts'
import { answerToast } from './toast-details'
import { ALERT_SETTINGS_CHANGE_EVENT, getAlertSettings } from './alert-settings'

/** What the desktop window is given of a toast: everything but what a click or a button does, which stays here. */
export function desktopToastView(toast: Toast): DesktopToast {
  return {
    id: toast.id,
    tone: toast.tone,
    icon: toast.icon,
    label: toast.label,
    title: toast.title,
    ...(toast.detail ? { detail: toast.detail } : {}),
    duration: toast.duration,
    ...(toast.leaving ? { leaving: true } : {}),
    openable: Boolean(toast.onOpen),
    ...(toast.details ? { details: toast.details } : {}),
  }
}

export function desktopToastViews(toasts: readonly Toast[]): DesktopToast[] {
  return toasts.filter((toast) => toast.surface === 'desktop' && !toast.waiting).map(desktopToastView)
}

/**
 * On Windows and macOS, sends the toasts that come while MDE is not the window in use to the desktop, where a window of their
 * own shows them above every other window. When MDE is the window in use again, the ones still up come back into it.
 * The toasts stay in the one store either way; a click on the desktop runs the toast's action here. Returns what stops it.
 */
export function startDesktopToasts(): () => void {
  const api = window.api?.desktopToasts
  if (!api) return () => {}
  let available = false
  // Until the main process says otherwise, the window counts as in use: toasts stay where they always were.
  let focused = true
  let stopped = false
  let sent = '[]'

  const restoreSurface = setToastSurface(() =>
    available && !focused && getAlertSettings().toasts && getAlertSettings().desktopToasts ? 'desktop' : 'app'
  )

  const sync = (toasts: readonly Toast[]): void => {
    if (!available) return
    const views = desktopToastViews(toasts)
    const next = JSON.stringify(views)
    if (next === sent) return
    sent = next
    void api.update({ toasts: views }).catch(() => {
      // The main process refused or is gone; the next change tries again.
      sent = ''
    })
  }

  const setFocused = (value: boolean): void => {
    focused = value
    if (value) useToasts.getState().bringIntoApp()
  }

  void api.state().then((state) => {
    if (stopped) return
    available = state.available
    setFocused(state.focused)
  }).catch(() => {})

  const stopFocus = api.onWindowFocus(setFocused)
  const stopOpened = api.onOpened(({ id }) => {
    const toast = useToasts.getState().toasts.find((item) => item.id === id)
    if (!toast) return
    toast.onOpen?.()
    useToasts.getState().dismiss(id)
  })
  const stopDismissed = api.onDismissed(({ id }) => useToasts.getState().dismiss(id))
  const stopAnswered = api.onAnswered(({ id, action }) => void answerToast(id, action))
  const unsubscribe = useToasts.subscribe((state, previous) => {
    if (state.toasts !== previous.toasts) sync(state.toasts)
  })
  const settingsChanged = (): void => {
    const settings = getAlertSettings()
    if (!settings.desktopToasts) useToasts.getState().bringIntoApp()
  }
  window.addEventListener(ALERT_SETTINGS_CHANGE_EVENT, settingsChanged)

  return () => {
    stopped = true
    restoreSurface()
    stopFocus()
    stopOpened()
    stopDismissed()
    stopAnswered()
    unsubscribe()
    window.removeEventListener(ALERT_SETTINGS_CHANGE_EVENT, settingsChanged)
    if (available) void api.update({ toasts: [] }).catch(() => {})
  }
}
