import { create } from 'zustand'
import type { ToastDetails, ToastIcon, ToastTone } from '@shared/desktop-toasts'

export type { ToastIcon, ToastTone }

/**
 * Where a toast is drawn: in the corner of the MDE window, or (on Windows, while MDE is not the window in use) in the
 * corner of the screen, above every other window.
 */
export type ToastSurface = 'app' | 'desktop'

export interface ToastInput {
  /** A toast with the same key takes the place of the one already shown, so one thread never stacks up. */
  key?: string
  tone: ToastTone
  icon: ToastIcon
  /** The kind of news, small and coloured: "Done", "Needs input". */
  label: string
  /** What it is about, such as the thread's title. */
  title: string
  /** A quieter second line, such as the project. */
  detail?: string
  /** What a click on the toast does; the toast goes away after it. */
  onOpen?: () => void
  /** What it shows below the title; usually read a moment after the toast is up (see `lib/toast-details.ts`). */
  details?: ToastDetails
  /** Sends the answer one of the details' buttons stands for, and says what was answered. */
  onAnswer?: (action: string) => Promise<string>
  /** Milliseconds on screen while the window is in use and the pointer is not over the toasts. */
  duration?: number
}

export interface Toast extends ToastInput {
  id: string
  duration: number
  surface: ToastSurface
  /** Set while it plays its way out. */
  leaving?: boolean
}

/** Toasts on screen at once; an older one goes when a new one comes. */
export const TOAST_LIMIT = 4
export const TOAST_DURATION_MS = 6000
/** How long a toast takes to play its way out. */
export const TOAST_LEAVE_MS = 180

interface Store {
  toasts: Toast[]
  show: (toast: ToastInput) => string
  /** Lets a toast play its way out, then removes it. */
  dismiss: (id: string) => void
  /** Lets the toast with this key play its way out, if one is shown. */
  dismissKey: (key: string) => void
  /** Changes the title of the toast with this key, if one is shown, without restarting its time. */
  retitle: (key: string, title: string) => void
  /** Puts details on a toast still shown, or takes them off, without restarting its time. */
  setDetails: (id: string, details: ToastDetails | undefined, onAnswer?: ToastInput['onAnswer']) => void
  /** Brings the toasts on the desktop into the window, where they start their time again; ones going stay. */
  bringIntoApp: () => void
  clear: () => void
}

let counter = 0
let surfaceForNew: () => ToastSurface = () => 'app'

/** Decides where new toasts go; the desktop toasts set it while they run. Returns what puts it back. */
export function setToastSurface(choose: () => ToastSurface): () => void {
  surfaceForNew = choose
  return () => {
    if (surfaceForNew === choose) surfaceForNew = () => 'app'
  }
}

/** The toasts on screen. There is no history: a toast that goes is gone. */
export const useToasts = create<Store>((set, get) => ({
  toasts: [],

  show: (input) => {
    counter += 1
    const toast: Toast = { ...input, id: `toast-${counter}`, duration: input.duration ?? TOAST_DURATION_MS, surface: surfaceForNew() }
    set((state) => {
      const others = state.toasts.filter((item) => !(input.key && item.key === input.key))
      // Ones already on their way out do not count against the limit; they are about to go.
      const staying = others.filter((item) => !item.leaving)
      const drop = new Set(staying.slice(0, Math.max(0, staying.length - (TOAST_LIMIT - 1))).map((item) => item.id))
      return { toasts: [...others.filter((item) => !drop.has(item.id)), toast] }
    })
    return toast.id
  },

  dismiss: (id) => {
    const toast = get().toasts.find((item) => item.id === id)
    if (!toast || toast.leaving) return
    set((state) => ({ toasts: state.toasts.map((item) => (item.id === id ? { ...item, leaving: true } : item)) }))
    window.setTimeout(() => set((state) => ({ toasts: state.toasts.filter((item) => item.id !== id) })), TOAST_LEAVE_MS)
  },

  dismissKey: (key) => {
    const toast = get().toasts.find((item) => item.key === key && !item.leaving)
    if (toast) get().dismiss(toast.id)
  },

  retitle: (key, title) => {
    const toast = get().toasts.find((item) => item.key === key && !item.leaving)
    if (!toast || toast.title === title) return
    set((state) => ({ toasts: state.toasts.map((item) => (item.id === toast.id ? { ...item, title } : item)) }))
  },

  setDetails: (id, details, onAnswer) => set((state) => ({
    toasts: state.toasts.map((item) => {
      if (item.id !== id || item.leaving) return item
      const { details: _details, onAnswer: _onAnswer, ...rest } = item
      return { ...rest, ...(details ? { details } : {}), ...(onAnswer ? { onAnswer } : {}) }
    }),
  })),

  bringIntoApp: () => {
    // One already on its way out finishes going where it is.
    const moves = (item: Toast): boolean => item.surface === 'desktop' && !item.leaving
    if (!get().toasts.some(moves)) return
    set((state) => ({ toasts: state.toasts.map((item) => (moves(item) ? { ...item, surface: 'app' } : item)) }))
  },

  clear: () => set({ toasts: [] }),
}))
