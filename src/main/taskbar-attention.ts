import type { AlertKind, TaskbarAttentionRequest, TaskbarFlash, TaskbarIndicator } from '@shared/taskbar-attention'

/** The parts of a `BrowserWindow` this uses, so that tests can stand in for it. */
export interface AttentionWindow {
  isDestroyed(): boolean
  isFocused(): boolean
  flashFrame(flag: boolean): void
  setProgressBar(progress: number, options?: { mode: 'none' | 'normal' | 'indeterminate' | 'error' | 'paused' }): void
  setOverlayIcon(overlay: unknown, description: string): void
}

export interface TaskbarAttentionDependencies {
  platform: string
  getWindow(): AttentionWindow | null
  /** The badge image for a tone and count. Only asked for on Windows, where the taskbar has overlay icons. */
  badge(tone: AlertKind, count: number): unknown
  /** Sets the text of the Dock icon's badge, '' for none. Only asked for on macOS. */
  setDockBadge?(text: string): void
  setInterval(callback: () => void, ms: number): unknown
  clearInterval(timer: unknown): void
}

/** `flashFrame(true)` makes Windows flash the button a few times; this is how often a continuous flash starts it again. */
export const CONTINUOUS_FLASH_MS = 4000

/**
 * Windows makes the taskbar button some time after the window is shown, and drops a colour or badge set before that.
 * Electron neither reports that moment nor the loss, so the indicator is set again this often, this many times.
 */
export const REAPPLY_MS = 1000
export const REAPPLY_TIMES = 5

/** The colour Windows gives the button's progress bar, which is shown full: red, yellow or green. */
const PROGRESS_MODES: Record<AlertKind, 'error' | 'paused' | 'normal'> = {
  failed: 'error',
  input: 'paused',
  done: 'normal'
}

const TONE_LABELS: Record<AlertKind, string> = {
  failed: 'failed',
  input: 'waiting for you',
  done: 'done'
}

export function indicatorDescription(indicator: TaskbarIndicator): string {
  return `${indicator.count} ${indicator.count === 1 ? 'thread' : 'threads'} ${TONE_LABELS[indicator.tone]}`
}

/**
 * The window's button in the taskbar (or dock): flashing it, colouring it and putting a badge on it. All of it
 * is plain Win32/Electron window state, so nothing has to be installed. Windows is the only platform with a
 * coloured progress bar and an overlay icon; macOS shows the count as the Dock icon's badge, which the system
 * always draws red. The flash is also an urgency hint on Linux and a Dock bounce on macOS.
 */
export class TaskbarAttention {
  private timer: unknown = null
  private indicator: TaskbarIndicator | null = null
  private indicatorKey = ''
  private shown = false
  private reapplyTimer: unknown = null

  constructor(private readonly dependencies: TaskbarAttentionDependencies) {}

  update(request: TaskbarAttentionRequest): void {
    const window = this.window()
    if (!window) return
    if (request.flash) this.flash(window, request.flash)
    this.showIndicator(window, request.indicator)
  }

  /** The window is on screen, so it has a taskbar button, or gets one in a moment. */
  windowShown(): void {
    if (this.dependencies.platform !== 'win32') return
    this.shown = true
    this.reapply()
    this.stopReapplying()
    let left = REAPPLY_TIMES
    this.reapplyTimer = this.dependencies.setInterval(() => {
      this.reapply()
      left -= 1
      if (left === 0) this.stopReapplying()
    }, REAPPLY_MS)
  }

  /**
   * The window was used: Windows stops the flash itself, but a continuous one has a timer to stop as well. The
   * indicator is set again, because a restart of Windows Explorer makes a new button without it.
   */
  windowFocused(): void {
    this.stopTimer()
    const window = this.window()
    if (window) window.flashFrame(false)
    this.reapply()
  }

  /** The window is going away. */
  dispose(): void {
    this.stopTimer()
    this.stopReapplying()
    this.shown = false
  }

  private window(): AttentionWindow | null {
    const window = this.dependencies.getWindow()
    return window && !window.isDestroyed() ? window : null
  }

  private flash(window: AttentionWindow, mode: TaskbarFlash): void {
    this.stopTimer()
    if (mode === 'none') {
      window.flashFrame(false)
      return
    }
    // Windows does not flash the window in use, and there is nothing to ask for when it is.
    if (window.isFocused()) return
    window.flashFrame(true)
    if (mode !== 'continuous') return
    this.timer = this.dependencies.setInterval(() => {
      const current = this.window()
      if (!current || current.isFocused()) this.stopTimer()
      else current.flashFrame(true)
    }, CONTINUOUS_FLASH_MS)
  }

  private showIndicator(window: AttentionWindow, indicator: TaskbarIndicator | null): void {
    const { platform } = this.dependencies
    if (platform !== 'win32' && platform !== 'darwin') return
    const key = indicator ? `${indicator.tone}:${indicator.count}` : ''
    if (key === this.indicatorKey) return
    this.indicatorKey = key
    this.indicator = indicator
    if (platform === 'darwin') {
      this.dependencies.setDockBadge?.(indicator ? String(indicator.count) : '')
      return
    }
    // Without a button there is nothing to put it on; `windowShown` does.
    if (this.shown) this.apply(window, indicator)
  }

  /** Sets the indicator again, for a button that may have come without it. No indicator needs no repeating. */
  private reapply(): void {
    const window = this.window()
    if (window && this.shown && this.indicator) this.apply(window, this.indicator)
  }

  private apply(window: AttentionWindow, indicator: TaskbarIndicator | null): void {
    if (!indicator) {
      window.setProgressBar(-1)
      window.setOverlayIcon(null, '')
      return
    }
    window.setProgressBar(1, { mode: PROGRESS_MODES[indicator.tone] })
    window.setOverlayIcon(this.dependencies.badge(indicator.tone, indicator.count), indicatorDescription(indicator))
  }

  private stopReapplying(): void {
    if (this.reapplyTimer === null) return
    this.dependencies.clearInterval(this.reapplyTimer)
    this.reapplyTimer = null
  }

  private stopTimer(): void {
    if (this.timer === null) return
    this.dependencies.clearInterval(this.timer)
    this.timer = null
  }
}
