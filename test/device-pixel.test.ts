// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { trackDevicePixel } from '../src/renderer/lib/device-pixel'

const value = (): number => parseFloat(document.documentElement.style.getPropertyValue('--device-pixel'))

describe('trackDevicePixel', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('gives one screen pixel as a length, and follows the display scale until stopped', () => {
    const listeners = new Set<() => void>()
    const change = (scale: number): void => {
      vi.stubGlobal('devicePixelRatio', scale)
      for (const listener of [...listeners]) listener()
    }
    vi.stubGlobal('matchMedia', vi.fn(() => ({
      addEventListener: (_: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
    })))
    vi.stubGlobal('devicePixelRatio', 1.75)
    const stop = trackDevicePixel()
    expect(value()).toBeCloseTo(1 / 1.75)
    expect(window.matchMedia).toHaveBeenLastCalledWith('(resolution: 1.75dppx)')
    change(2)
    expect(value()).toBe(0.5)
    expect(listeners.size).toBe(1)
    change(1)
    expect(value()).toBe(1)
    stop()
    expect(listeners.size).toBe(0)
  })
})
