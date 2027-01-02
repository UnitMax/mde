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

/** Whether a toast asks for an answer that an agent waits for. Such a one stays until it is answered or dismissed. */
export function toastAsks(toast: { icon: ToastIcon }): boolean {
  return toast.icon === 'permission' || toast.icon === 'input' || toast.icon === 'approval'
}

/** A button on a toast that answers what a thread asks. What it does stays with the main window; this names it. */
export interface ToastAction {
  id: string
  label: string
  /** The one that stands out. */
  primary?: boolean
}

/** What a toast shows below its title, with "Details in toasts" on. Plain text, kept in memory only. */
export interface ToastDetails {
  /** What is asked: a question, or the kind of thing an agent wants to do. */
  ask?: string
  /** The start of a reply, an error, or why permission is asked. */
  text?: string
  /** What permission is asked for, such as a command, one entry each. */
  code?: string[]
  /** What the turn did to the files. */
  changes?: { files: number; additions: number; deletions: number }
  /** How long the turn took, in words. */
  duration?: string
  actions?: ToastAction[]
  /** A button that goes to the thread, where the buttons here are not all there is to answer. */
  openThread?: boolean
  /** An answer is on its way, or has arrived (`said` then says which). */
  state?: 'sending' | 'answered'
  said?: string
  /** Why the answer could not be sent. */
  problem?: string
}

/** A toast as the desktop window draws it: everything but what a click does, which stays with the main window. */
export interface DesktopToast {
  id: string
  tone: ToastTone
  icon: ToastIcon
  label: string
  title: string
  detail?: string
  /** Milliseconds on screen while the pointer is not over the toasts; not for one that asks (`toastAsks`). */
  duration: number
  /** Set while it plays its way out. */
  leaving?: boolean
  /** Whether a click on it goes somewhere. */
  openable: boolean
  details?: ToastDetails
}

/** What the desktop window draws. */
export interface DesktopToastsState {
  toasts: DesktopToast[]
  /** The pointer is on the toasts, or the person is away from the computer (idle or locked): their time stands still. */
  paused: boolean
}

/** The part of the desktop window that the toasts take up, in its own coordinates; nothing with a size of 0. */
export interface ToastRegion {
  x: number
  y: number
  width: number
  height: number
}

/** More than the store ever holds (4 staying plus the ones on their way out), so a burst is never refused. */
export const DESKTOP_TOAST_LIST_LIMIT = 16
export const DESKTOP_TOAST_TEXT_LIMIT = 1024
/** More buttons, or things permission is asked for, than a toast ever shows. */
export const DESKTOP_TOAST_ACTION_LIMIT = 6
export const DESKTOP_TOAST_CODE_LIMIT = 6
/** Longer than any toast stays; a larger number is not one MDE sends. */
export const DESKTOP_TOAST_DURATION_LIMIT = 10 * 60 * 1000

/** The desktop window's own channels; nothing else may use them, and the window may use nothing else. */
export const ToastWindowChannels = {
  /** The person clicked a toast: bring MDE forward and go where it leads. */
  open: 'toast-window:open',
  /** The person dismissed a toast, or its time ran out. */
  dismiss: 'toast-window:dismiss',
  /** The person pressed one of a toast's buttons. Carries the toast's id and the button's, never what it does. */
  answer: 'toast-window:answer',
  /** Where the toasts are in the window, which takes clicks there and lets them through elsewhere. */
  region: 'toast-window:region',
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
  answer(id: string, action: string): Promise<void>
  region(region: ToastRegion): Promise<void>
}
