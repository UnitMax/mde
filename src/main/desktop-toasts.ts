import type { DesktopToast, DesktopToastsState } from '@shared/desktop-toasts'

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/**
 * The window's fixed size: room for the most cards the store shows at once plus one on its way out, with space for
 * their shadow. A fixed size lets cards slide in and out without the window resizing under them; the empty part lets
 * the pointer through to whatever is below.
 */
export const TOAST_WINDOW_SIZE = { width: 372, height: 480 } as const
/** How long after the last toast went the window hides: the card's leaving animation (180 ms) and a frame to spare. */
export const TOAST_WINDOW_HIDE_DELAY_MS = 260
/** How often, while toasts are up, MDE checks whether the person is still at the computer. */
export const TOAST_IDLE_CHECK_MS = 2000

/** The slice of the toast BrowserWindow the controller needs, so it can be tested without Electron. */
export interface ToastWindowTarget {
  isDestroyed(): boolean
  isVisible(): boolean
  setBounds(bounds: Rect): void
  showInactive(): void
  hide(): void
  destroy(): void
  /** Lets clicks through to the windows below (true) or takes them (false). */
  setClickThrough(through: boolean): void
  /** Keeps it above other windows; Windows can drop a topmost window behind another one that asked later. */
  raise(): void
  send(state: DesktopToastsState): void
  /** Calls back once the page has loaded and can draw. */
  onLoaded(listener: () => void): void
  /** Calls back when the window or its page is gone, so the next toast makes a new one. */
  onGone(listener: () => void): void
}

/** The main window, which a click on a toast brings forward. */
export interface ToastOwnerWindow {
  isDestroyed(): boolean
  isMinimized(): boolean
  restore(): void
  isVisible(): boolean
  show(): void
  focus(): void
}

export interface DesktopToastsDependencies {
  createWindow(): ToastWindowTarget
  /** The part of the screen windows go on: the primary display's, where Windows puts its own notifications. */
  workArea(): Rect
  owner(): ToastOwnerWindow | null
  /** Tells the main window's page that a toast was clicked or dismissed on the desktop. */
  opened(id: string): void
  dismissed(id: string): void
  /** True while the person is away: no input for a while, or the screen is locked. */
  away(): boolean
  setTimeout(callback: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
  setInterval(callback: () => void, ms: number): unknown
  clearInterval(handle: unknown): void
}

/** Where the window goes: the bottom-right corner of the work area, above the taskbar. */
export function toastWindowBounds(workArea: Rect): Rect {
  const width = Math.min(TOAST_WINDOW_SIZE.width, workArea.width)
  const height = Math.min(TOAST_WINDOW_SIZE.height, workArea.height)
  return {
    x: workArea.x + workArea.width - width,
    y: workArea.y + workArea.height - height,
    width,
    height,
  }
}

/**
 * Shows the toasts the main window hands over in a window of their own, above every other window, while MDE is in the
 * background. The window is made when the first toast needs it and kept, hidden, for the next ones; it never takes the
 * keyboard. A click on a toast brings MDE forward.
 */
export class DesktopToasts {
  private window: ToastWindowTarget | null = null
  private loaded = false
  private toasts: DesktopToast[] = []
  private paused = false
  private hideTimer: unknown = null
  private idleTimer: unknown = null
  private disposed = false

  constructor(private readonly deps: DesktopToastsDependencies) {}

  /** The toasts to show on the desktop now, all of them; an empty list takes the window away. */
  update(toasts: DesktopToast[]): void {
    if (this.disposed) return
    this.toasts = toasts
    if (toasts.length === 0) {
      this.send()
      this.scheduleHide()
      return
    }
    this.cancelHide()
    const window = this.ensureWindow()
    if (!this.loaded) return
    this.send()
    this.present(window)
  }

  /** A toast was clicked: the main window's page goes where it leads, then MDE comes forward. */
  open(id: string): void {
    if (!this.toasts.some((toast) => toast.id === id)) return
    // First, so the page has run the toast's action by the time the window's focus moves the rest back into it.
    this.deps.opened(id)
    const owner = this.deps.owner()
    if (!owner || owner.isDestroyed()) return
    if (owner.isMinimized()) owner.restore()
    if (!owner.isVisible()) owner.show()
    owner.focus()
  }

  dismiss(id: string): void {
    if (this.toasts.some((toast) => toast.id === id)) this.deps.dismissed(id)
  }

  /** Over a card the window takes the click; anywhere else it lets it through. */
  pointer(over: boolean): void {
    const window = this.liveWindow()
    window?.setClickThrough(!over)
  }

  dispose(): void {
    this.disposed = true
    this.cancelHide()
    this.stopIdleCheck()
    const window = this.window
    this.window = null
    this.loaded = false
    if (window && !window.isDestroyed()) window.destroy()
  }

  private ensureWindow(): ToastWindowTarget {
    const current = this.liveWindow()
    if (current) return current
    const window = this.deps.createWindow()
    this.window = window
    this.loaded = false
    window.setClickThrough(true)
    window.onLoaded(() => {
      if (this.window !== window) return
      this.loaded = true
      this.send()
      if (this.toasts.length > 0) this.present(window)
    })
    window.onGone(() => {
      if (this.window !== window) return
      this.window = null
      this.loaded = false
      this.stopIdleCheck()
    })
    return window
  }

  private present(window: ToastWindowTarget): void {
    if (!window.isVisible()) {
      window.setBounds(toastWindowBounds(this.deps.workArea()))
      window.setClickThrough(true)
      window.showInactive()
    }
    window.raise()
    this.startIdleCheck()
  }

  private send(): void {
    const window = this.liveWindow()
    if (!window || !this.loaded) return
    window.send({ toasts: this.toasts, paused: this.paused })
  }

  private scheduleHide(): void {
    this.cancelHide()
    this.stopIdleCheck()
    this.hideTimer = this.deps.setTimeout(() => {
      this.hideTimer = null
      if (this.toasts.length > 0) return
      const window = this.liveWindow()
      if (window?.isVisible()) window.hide()
    }, TOAST_WINDOW_HIDE_DELAY_MS)
  }

  private cancelHide(): void {
    if (this.hideTimer === null) return
    this.deps.clearTimeout(this.hideTimer)
    this.hideTimer = null
  }

  /** Toasts wait while nobody is at the computer, as the in-app ones wait while MDE is in the background. */
  private startIdleCheck(): void {
    this.checkAway()
    if (this.idleTimer !== null) return
    this.idleTimer = this.deps.setInterval(() => this.checkAway(), TOAST_IDLE_CHECK_MS)
  }

  private stopIdleCheck(): void {
    if (this.idleTimer !== null) this.deps.clearInterval(this.idleTimer)
    this.idleTimer = null
    this.paused = false
  }

  private checkAway(): void {
    const away = this.deps.away()
    if (away === this.paused) return
    this.paused = away
    this.send()
  }

  private liveWindow(): ToastWindowTarget | null {
    const window = this.window
    return window && !window.isDestroyed() ? window : null
  }
}
