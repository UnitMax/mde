import { describe, expect, it, vi } from 'vitest'
import {
  CONTINUOUS_FLASH_MS,
  indicatorDescription,
  REAPPLY_TIMES,
  TaskbarAttention,
  type AttentionWindow
} from '../src/main/taskbar-attention'
import { BADGE_SIZE, badgeBitmap } from '../src/main/taskbar-badge'

function setup(platform = 'win32') {
  const window = {
    destroyed: false,
    focused: false,
    isDestroyed() { return this.destroyed },
    isFocused() { return this.focused },
    flashFrame: vi.fn(),
    setProgressBar: vi.fn(),
    setOverlayIcon: vi.fn()
  }
  const setDockBadge = vi.fn()
  const timers = new Map<number, () => void>()
  let next = 1
  const clearInterval = vi.fn((timer: unknown) => { timers.delete(timer as number) })
  const controller = new TaskbarAttention({
    platform,
    getWindow: () => window as AttentionWindow,
    badge: (tone, count) => `${tone}:${count}`,
    setInterval: (callback) => { timers.set(next, callback); return next++ },
    clearInterval,
    setDockBadge
  })
  const tick = (): void => timers.forEach((callback) => callback())
  return { window, controller, timers, tick, clearInterval, setDockBadge }
}

describe('TaskbarAttention flashing', () => {
  it('flashes once for a brief flash and starts no timer', () => {
    const { window, controller, timers } = setup()
    controller.update({ indicator: null, flash: 'brief' })
    expect(window.flashFrame).toHaveBeenCalledExactlyOnceWith(true)
    expect(timers.size).toBe(0)
  })

  it('does not flash the window in use', () => {
    const { window, controller } = setup()
    window.focused = true
    controller.update({ indicator: null, flash: 'brief' })
    controller.update({ indicator: null, flash: 'continuous' })
    expect(window.flashFrame).not.toHaveBeenCalled()
  })

  it('starts the flash again on a timer for a continuous flash, until the window is focused', () => {
    const { window, controller, timers, tick } = setup()
    controller.update({ indicator: null, flash: 'continuous' })
    expect(window.flashFrame).toHaveBeenCalledTimes(1)
    expect(timers.size).toBe(1)
    expect(CONTINUOUS_FLASH_MS).toBeGreaterThan(2000)
    tick()
    tick()
    expect(window.flashFrame).toHaveBeenCalledTimes(3)
    window.focused = true
    tick()
    expect(window.flashFrame).toHaveBeenCalledTimes(3)
    expect(timers.size).toBe(0)
  })

  it('never has two timers: a new flash replaces the running one', () => {
    const { controller, timers } = setup()
    controller.update({ indicator: null, flash: 'continuous' })
    controller.update({ indicator: null, flash: 'continuous' })
    expect(timers.size).toBe(1)
    controller.update({ indicator: null, flash: 'brief' })
    expect(timers.size).toBe(0)
  })

  it('stops flashing when asked and when the window is used', () => {
    const { window, controller, timers } = setup()
    controller.update({ indicator: null, flash: 'continuous' })
    controller.update({ indicator: null, flash: 'none' })
    expect(window.flashFrame).toHaveBeenLastCalledWith(false)
    expect(timers.size).toBe(0)
    controller.update({ indicator: null, flash: 'continuous' })
    controller.windowFocused()
    expect(window.flashFrame).toHaveBeenLastCalledWith(false)
    expect(timers.size).toBe(0)
  })

  it('leaves a running flash alone when a request names none', () => {
    const { window, controller, timers } = setup()
    controller.update({ indicator: null, flash: 'continuous' })
    controller.update({ indicator: { tone: 'done', count: 1 } })
    expect(timers.size).toBe(1)
    expect(window.flashFrame).toHaveBeenCalledTimes(1)
  })

  it('does nothing without a window, and clears its timer on dispose', () => {
    const { window, controller, timers } = setup()
    controller.update({ indicator: null, flash: 'continuous' })
    controller.dispose()
    expect(timers.size).toBe(0)
    window.destroyed = true
    expect(() => controller.update({ indicator: { tone: 'failed', count: 1 }, flash: 'brief' })).not.toThrow()
    expect(() => controller.windowFocused()).not.toThrow()
    expect(window.setProgressBar).not.toHaveBeenCalled()
  })
})

describe('TaskbarAttention indicator', () => {
  it.each([
    ['failed', 'error'],
    ['input', 'paused'],
    ['done', 'normal']
  ] as const)('shows %s as a full %s progress bar with a badge', (tone, mode) => {
    const { window, controller } = setup()
    controller.windowShown()
    controller.update({ indicator: { tone, count: 3 } })
    expect(window.setProgressBar).toHaveBeenCalledExactlyOnceWith(1, { mode })
    expect(window.setOverlayIcon).toHaveBeenCalledExactlyOnceWith(`${tone}:3`, indicatorDescription({ tone, count: 3 }))
  })

  it('only applies a change, and clears both when there is no indicator', () => {
    const { window, controller } = setup()
    controller.windowShown()
    controller.update({ indicator: { tone: 'failed', count: 1 } })
    controller.update({ indicator: { tone: 'failed', count: 1 } })
    expect(window.setProgressBar).toHaveBeenCalledTimes(1)
    controller.update({ indicator: { tone: 'failed', count: 2 } })
    expect(window.setProgressBar).toHaveBeenCalledTimes(2)
    controller.update({ indicator: null })
    expect(window.setProgressBar).toHaveBeenLastCalledWith(-1)
    expect(window.setOverlayIcon).toHaveBeenLastCalledWith(null, '')
    controller.update({ indicator: null })
    expect(window.setProgressBar).toHaveBeenCalledTimes(3)
  })

  it('keeps an indicator that comes before the window is shown, and sets it once there is a button', () => {
    const { window, controller } = setup()
    controller.update({ indicator: { tone: 'done', count: 6 } })
    controller.windowFocused()
    expect(window.setOverlayIcon).not.toHaveBeenCalled()
    expect(window.setProgressBar).not.toHaveBeenCalled()
    controller.windowShown()
    expect(window.setOverlayIcon).toHaveBeenCalledExactlyOnceWith('done:6', '6 threads done')
    expect(window.setProgressBar).toHaveBeenCalledExactlyOnceWith(1, { mode: 'normal' })
  })

  it('sets the latest indicator again for a while after the window is shown, then stops', () => {
    const { window, controller, timers, tick } = setup()
    controller.update({ indicator: { tone: 'done', count: 6 } })
    controller.windowShown()
    tick()
    expect(window.setOverlayIcon).toHaveBeenCalledTimes(2)
    controller.update({ indicator: { tone: 'done', count: 5 } })
    tick()
    expect(window.setOverlayIcon).toHaveBeenLastCalledWith('done:5', '5 threads done')
    controller.update({ indicator: null })
    window.setOverlayIcon.mockClear()
    for (let index = 2; index < REAPPLY_TIMES; index += 1) tick()
    expect(window.setOverlayIcon).not.toHaveBeenCalled()
    expect(timers.size).toBe(0)
  })

  it('sets the indicator again when the window is focused, for a button made anew', () => {
    const { window, controller } = setup()
    controller.windowShown()
    controller.update({ indicator: { tone: 'input', count: 1 } })
    controller.windowFocused()
    expect(window.setOverlayIcon).toHaveBeenCalledTimes(2)
    controller.update({ indicator: null })
    controller.windowFocused()
    expect(window.setOverlayIcon).toHaveBeenCalledTimes(3)
  })

  it('stops setting it again when the window goes away', () => {
    const { controller, timers } = setup()
    controller.windowShown()
    controller.dispose()
    expect(timers.size).toBe(0)
  })

  it('shows the count as the Dock badge on macOS, without the Windows colour and overlay', () => {
    const { window, controller, setDockBadge } = setup('darwin')
    controller.update({ indicator: { tone: 'input', count: 2 } })
    controller.update({ indicator: { tone: 'input', count: 2 } })
    expect(setDockBadge).toHaveBeenCalledExactlyOnceWith('2')
    controller.update({ indicator: null })
    expect(setDockBadge).toHaveBeenLastCalledWith('')
    expect(window.setProgressBar).not.toHaveBeenCalled()
    expect(window.setOverlayIcon).not.toHaveBeenCalled()
  })

  it('shows no colour or badge on Linux, which has neither', () => {
    const { window, controller, setDockBadge } = setup('linux')
    controller.update({ indicator: { tone: 'input', count: 1 }, flash: 'brief' })
    expect(window.setProgressBar).not.toHaveBeenCalled()
    expect(window.setOverlayIcon).not.toHaveBeenCalled()
    expect(setDockBadge).not.toHaveBeenCalled()
    expect(window.flashFrame).toHaveBeenCalledWith(true)
  })

  it('describes the badge for screen readers', () => {
    expect(indicatorDescription({ tone: 'failed', count: 1 })).toBe('1 thread failed')
    expect(indicatorDescription({ tone: 'input', count: 2 })).toBe('2 threads waiting for you')
    expect(indicatorDescription({ tone: 'done', count: 12 })).toBe('12 threads done')
  })
})

describe('badgeBitmap', () => {
  const pixel = (bitmap: Buffer, x: number, y: number): [number, number, number, number] => {
    const offset = (y * BADGE_SIZE + x) * 4
    // Stored blue, green, red, alpha.
    return [bitmap[offset + 2]!, bitmap[offset + 1]!, bitmap[offset]!, bitmap[offset + 3]!]
  }

  it('is a 16 x 16 BGRA image with transparent corners and an opaque disc', () => {
    const bitmap = badgeBitmap('failed', 1)
    expect(bitmap.length).toBe(16 * 16 * 4)
    expect(pixel(bitmap, 0, 0)[3]).toBe(0)
    expect(pixel(bitmap, 15, 15)[3]).toBe(0)
    expect(pixel(bitmap, 2, 8)).toEqual([209, 36, 47, 255])
  })

  it('uses a colour for each tone', () => {
    expect(pixel(badgeBitmap('input', 1), 2, 8).slice(0, 3)).toEqual([255, 193, 20])
    expect(pixel(badgeBitmap('done', 1), 2, 8).slice(0, 3)).toEqual([15, 132, 62])
  })

  /** How much of the badge is number, from the red of the green badge: 0 for the bare disc, 1 a whole white pixel. */
  const ink = (bitmap: Buffer, x: number, y: number): number => {
    const [red, , , alpha] = pixel(bitmap, x, y)
    return alpha < 255 ? 0 : (red - 15) / (255 - 15)
  }
  const cells = Array.from({ length: BADGE_SIZE * BADGE_SIZE }, (_, index) => [index % BADGE_SIZE, Math.floor(index / BADGE_SIZE)] as const)

  it('fills the whole 16 pixels with the disc', () => {
    const bitmap = badgeBitmap('done', 1)
    for (const [x, y] of [[8, 0], [0, 8], [15, 8], [8, 15]] as const) expect(pixel(bitmap, x, y)[3]).toBeGreaterThan(200)
  })

  it('draws every number differently, with smooth edges', () => {
    const drawn = new Set(Array.from({ length: 99 }, (_, index) => badgeBitmap('failed', index + 1).toString('hex')))
    expect(drawn.size).toBe(99)
    const six = badgeBitmap('done', 6)
    const amounts = cells.map(([x, y]) => ink(six, x, y))
    expect(amounts.some((amount) => amount === 1)).toBe(true)
    expect(amounts.some((amount) => amount > 0.2 && amount < 0.8)).toBe(true)
  })

  it('keeps the holes of a digit open', () => {
    expect(ink(badgeBitmap('done', 8), 8, 10)).toBeLessThan(0.5)
    expect(ink(badgeBitmap('done', 6), 8, 9)).toBeLessThan(0.5)
  })

  it('never draws a colour brighter than its alpha allows', () => {
    const bitmap = badgeBitmap('input', 88)
    for (const [x, y] of cells) {
      const [red, green, blue, alpha] = pixel(bitmap, x, y)
      expect(Math.max(red, green, blue)).toBeLessThanOrEqual(alpha)
    }
  })

  it('keeps a two-digit number inside the disc, and caps the number at 99', () => {
    for (const count of [10, 44, 88, 99]) {
      const bitmap = badgeBitmap('done', count)
      for (const [x, y] of cells) {
        if (ink(bitmap, x, y) > 0.05) expect(Math.hypot(x + 0.5 - 8, y + 0.5 - 8)).toBeLessThan(7.5)
      }
    }
    expect(badgeBitmap('done', 250).equals(badgeBitmap('done', 99))).toBe(true)
  })
})
