import type { DesktopToast, DesktopToastsState, ToastRegion } from '@shared/desktop-toasts'

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/**
 * The window's fixed size: room for the most cards the store shows at once, with their details, plus one on its way
 * out; a smaller screen gets less, and the oldest card then goes past the top. Round the cards are 16px, which their
 * shadow must stay within (`.mde-toast-slot` in index.css), since the window cuts it there. A fixed size lets cards slide in and out without the window resizing under them; the empty part lets
 * the pointer through to whatever is below.
 */
export const TOAST_WINDOW_SIZE = { width: 372, height: 960 } as const
/** How long after the last toast went the window hides: the card's leaving animation (180 ms) and a frame to spare. */
export const TOAST_WINDOW_HIDE_DELAY_MS = 260
/** How often, while toasts are up, MDE checks whether the person is still at the computer. */
export const TOAST_IDLE_CHECK_MS = 2000
/** How often, while toasts are up, MDE looks whether the pointer is on them: sooner than a person can point and press. */
export const TOAST_POINTER_CHECK_MS = 40

/** The slice of the toast BrowserWindow the controller needs, so it can be tested without Electron. */
export interface ToastWindowTarget {
  isDestroyed(): boolean
  isVisible(): boolean
  setBounds(bounds: Rect): void
  getBounds(): Rect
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
  setAlwaysOnTop(onTop: boolean): void
}

export interface DesktopToastsDependencies {
  createWindow(): ToastWindowTarget
  /** The part of the screen windows go on: the primary display's, the one with the taskbar or menu bar. */
  workArea(): Rect
  owner(): ToastOwnerWindow | null
  /** macOS only: makes MDE the active app, which focusing its window alone does not do from the background. */
  activate?(): void
  /** macOS only, before the window is shown: showing one brings back every window of an app hidden with Cmd+H. */
  keepHidden?(): void
  /** Where the pointer is on the screen, in the same units as the window's bounds. */
  cursor(): { x: number; y: number }
  /** Tells the main window's page that a toast was clicked or dismissed on the desktop. */
  opened(id: string): void
  dismissed(id: string): void
  /** Tells it that one of a toast's buttons was pressed. */
  answered(id: string, action: string): void
  /** True while the person is away: no input for a while, or the screen is locked. */
  away(): boolean
  setTimeout(callback: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
  setInterval(callback: () => void, ms: number): unknown
  clearInterval(handle: unknown): void
}

/** Where the window goes: the bottom-right corner of the work area, above the taskbar or beside the Dock. */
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
  private away = false
  private region: ToastRegion | null = null
  /** The pointer is on the toasts, and the window takes the clicks. */
  private over = false
  private pointerTimer: unknown = null
  private hideTimer: unknown = null
  private idleTimer: unknown = null
  /** Where the window was put, as JSON. */
  private placed: string | null = null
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
    if (this.deps.activate) {
      this.deps.activate()
      owner.focus()
      return
    }
    // Windows can refuse a background app the focus, and then only flashes its taskbar button. It does not refuse to
    // raise a window: made topmost and ordinary again, it stays in front of the others, focused or not.
    owner.setAlwaysOnTop(true)
    try {
      owner.focus()
    } finally {
      owner.setAlwaysOnTop(false)
    }
  }

  dismiss(id: string): void {
    if (this.toasts.some((toast) => toast.id === id)) this.deps.dismissed(id)
  }

  /** One of a toast's buttons was pressed. MDE stays where it is: answering from here is the point. */
  answer(id: string, action: string): void {
    const details = this.toasts.find((toast) => toast.id === id)?.details
    if (details?.state === undefined && details?.actions?.some((item) => item.id === action)) this.deps.answered(id, action)
  }

  /** Where the page drew the toasts. */
  setRegion(region: ToastRegion): void {
    this.region = region
    if (this.pointerTimer !== null) this.checkPointer()
  }

  /**
   * Over the toasts the window takes the click; anywhere else it lets it through. Where the pointer is comes from the
   * system and not from the page's mouse events: when a window that lets clicks through starts to take them, Windows
   * tells it that the mouse has left, so a page that believed it would let clicks through again under the pointer.
   */
  private checkPointer(): void {
    const window = this.liveWindow()
    if (!window) return
    const { region } = this
    let over = false
    if (region && region.width > 0 && region.height > 0 && window.isVisible()) {
      const cursor = this.deps.cursor()
      const bounds = window.getBounds()
      const x = cursor.x - bounds.x - region.x
      const y = cursor.y - bounds.y - region.y
      over = x >= 0 && x < region.width && y >= 0 && y < region.height
    }
    if (over === this.over) return
    this.over = over
    window.setClickThrough(!over)
    this.send()
  }

  private startPointerCheck(): void {
    if (this.pointerTimer !== null) return
    this.pointerTimer = this.deps.setInterval(() => this.checkPointer(), TOAST_POINTER_CHECK_MS)
  }

  private stopPointerCheck(): void {
    if (this.pointerTimer !== null) this.deps.clearInterval(this.pointerTimer)
    this.pointerTimer = null
    if (this.over) this.liveWindow()?.setClickThrough(true)
    this.over = false
  }

  dispose(): void {
    this.disposed = true
    this.cancelHide()
    this.stopIdleCheck()
    this.stopPointerCheck()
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
      this.region = null
      this.stopIdleCheck()
      this.stopPointerCheck()
    })
    return window
  }

  private present(window: ToastWindowTarget): void {
    if (!window.isVisible()) {
      this.placed = null
      this.place()
      this.deps.keepHidden?.()
      window.showInactive()
    }
    window.raise()
    this.startIdleCheck()
    this.startPointerCheck()
  }

  /** Puts the window in its corner; again when the screen changed while toasts that wait for an answer stay up. */
  private place(): void {
    const bounds = toastWindowBounds(this.deps.workArea())
    const placed = JSON.stringify(bounds)
    if (placed === this.placed) return
    this.placed = placed
    this.liveWindow()?.setBounds(bounds)
  }

  private send(): void {
    const window = this.liveWindow()
    if (!window || !this.loaded) return
    window.send({ toasts: this.toasts, paused: this.away || this.over })
  }

  private scheduleHide(): void {
    this.cancelHide()
    this.stopIdleCheck()
    this.hideTimer = this.deps.setTimeout(() => {
      this.hideTimer = null
      if (this.toasts.length > 0) return
      this.stopPointerCheck()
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
    this.idleTimer = this.deps.setInterval(() => {
      this.checkAway()
      this.place()
    }, TOAST_IDLE_CHECK_MS)
  }

  private stopIdleCheck(): void {
    if (this.idleTimer !== null) this.deps.clearInterval(this.idleTimer)
    this.idleTimer = null
    this.away = false
  }

  private checkAway(): void {
    const away = this.deps.away()
    if (away === this.away) return
    this.away = away
    this.send()
  }

  private liveWindow(): ToastWindowTarget | null {
    const window = this.window
    return window && !window.isDestroyed() ? window : null
  }
}
