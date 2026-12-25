/**
 * Toasts drawn outside the MDE window: a small always-on-top window of their own in the corner of the screen, shown
 * while MDE is not the window in use. The main window's renderer decides what is on it; this is what crosses over.
 */

/** The colour a toast takes, the same tones as the Inbox status chips. */
export const TOAST_TONES = ['ok', 'accent', 'danger', 'muted'] as const
export type ToastTone = (typeof TOAST_TONES)[number]

/** The picture at a toast's side; the card maps each to an icon. */
export const TOAST_ICONS = [
  'done',
  'input',
  'permission',
  'failed',
  'woke',
  'background',
  'agent-thread',
  'automation',
  'agent-terminal',
  'approval',
  'error',
] as const
export type ToastIcon = (typeof TOAST_ICONS)[number]

/** A toast as the desktop window draws it: everything but what a click does, which stays with the main window. */
export interface DesktopToast {
  id: string
  tone: ToastTone
  icon: ToastIcon
  label: string
  title: string
  detail?: string
  /** Milliseconds on screen while the pointer is not over the toasts. */
  duration: number
  /** Set while it plays its way out. */
  leaving?: boolean
  /** Whether a click on it goes somewhere. */
  openable: boolean
}

/** What the desktop window draws. */
export interface DesktopToastsState {
  toasts: DesktopToast[]
  /** The person is away from the computer (idle or locked): the toasts wait for them. */
  paused: boolean
}

/** More than the store ever holds (4 staying plus the ones on their way out), so a burst is never refused. */
export const DESKTOP_TOAST_LIST_LIMIT = 16
export const DESKTOP_TOAST_TEXT_LIMIT = 1024
/** Longer than any toast stays; a larger number is not one MDE sends. */
export const DESKTOP_TOAST_DURATION_LIMIT = 10 * 60 * 1000

/** The desktop window's own channels; nothing else may use them, and the window may use nothing else. */
export const ToastWindowChannels = {
  /** The person clicked a toast: bring MDE forward and go where it leads. */
  open: 'toast-window:open',
  /** The person dismissed a toast, or its time ran out. */
  dismiss: 'toast-window:dismiss',
  /** The pointer is over a toast (or no longer is), so the window takes clicks there and lets them through elsewhere. */
  pointer: 'toast-window:pointer',
} as const

/**
 * Asked by the desktop window's preload, synchronously, before its page runs: the setting the theme is in. It is here and
 * not beside the main window's, since a sandboxed preload cannot load a file that both preloads share.
 */
export const TOAST_SETTINGS_LOAD = 'toast-window:settings-load'

export const ToastWindowEvents = {
  /** What to draw now. */
  state: 'toast-window:state',
  /** The theme's setting was changed. */
  settings: 'toast-window:settings',
} as const

/** What the desktop window's preload gives its page. */
export interface ToastWindowApi {
  onState(listener: (state: DesktopToastsState) => void): () => void
  /** The setting the theme is in, as the main window saved it; null when it never did. */
  settings: string | null
  onSettings(listener: (settings: string | null) => void): () => void
  open(id: string): Promise<void>
  dismiss(id: string): Promise<void>
  pointer(over: boolean): Promise<void>
}
