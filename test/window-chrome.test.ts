import { describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_TITLE_BAR_COLORS,
  isDarkColor,
  WINDOW_BUTTONS_HEIGHT,
  TitleBarController,
  windowChromeOptions,
  type TitleBarTarget
} from '../src/main/window-chrome'

const colors = { color: '#211614', symbolColor: '#bca58f' }
/** The buttons have no ground of their own, so what is beneath them shows through. */
const overlay = { color: '#00000000', symbolColor: colors.symbolColor, height: 44 }

function fakeWindow(destroyed = false) {
  const state = { destroyed }
  const target = {
    isDestroyed: () => state.destroyed,
    setTitleBarOverlay: vi.fn()
  } satisfies TitleBarTarget
  return { state, target }
}

function controllerFor(platform: string, window: TitleBarTarget | null) {
  const setThemeSource = vi.fn()
  const controller = new TitleBarController({ platform, getWindow: () => window, setThemeSource })
  return Object.assign(controller, { setThemeSource })
}

describe('windowChromeOptions', () => {
  it.each(['win32', 'linux'])('hides the title bar and themes the native buttons on %s', (platform) => {
    expect(windowChromeOptions(platform, colors)).toEqual({
      titleBarStyle: 'hidden',
      titleBarOverlay: overlay
    })
  })

  it('keeps the traffic lights on macOS, level with the row at the top', () => {
    const options = windowChromeOptions('darwin', colors)
    expect(options.titleBarStyle).toBe('hidden')
    expect(options.titleBarOverlay).toBeUndefined()
    expect(options.trafficLightPosition).toEqual({ x: 12, y: 16 })
  })

  it('leaves unknown platforms with the normal frame', () => {
    expect(windowChromeOptions('freebsd', colors)).toEqual({})
  })

  it('defaults to the Slate palette', () => {
    expect(windowChromeOptions('win32').titleBarOverlay?.symbolColor).toBe(DEFAULT_TITLE_BAR_COLORS.symbolColor)
  })
})

describe('TitleBarController', () => {
  it('re-themes the native buttons, always sending every field', () => {
    const fake = fakeWindow()
    controllerFor('win32', fake.target).setColors(colors)

    expect(fake.target.setTitleBarOverlay).toHaveBeenCalledOnce()
    expect(fake.target.setTitleBarOverlay).toHaveBeenCalledWith(overlay)
  })

  it('keeps the buttons a constant height; the page reads the room they take from the OS at any zoom', () => {
    const fake = fakeWindow()
    const controller = controllerFor('linux', fake.target)

    controller.setColors(colors)
    controller.setColors({ color: '#131f2b', symbolColor: '#93a8bc' })

    for (const call of fake.target.setTitleBarOverlay.mock.calls) {
      expect(call[0].height).toBe(WINDOW_BUTTONS_HEIGHT)
    }
    expect(controller.windowOptions().titleBarOverlay?.height).toBe(WINDOW_BUTTONS_HEIGHT)
  })

  it('keeps the latest colors for windows created later', () => {
    const controller = controllerFor('win32', null)

    controller.setColors(colors)

    expect(controller.windowOptions().titleBarOverlay).toEqual(overlay)
  })

  it('copies the colors it is given', () => {
    const fake = fakeWindow()
    const controller = controllerFor('win32', fake.target)
    const mutable = { ...colors }

    controller.setColors(mutable)
    mutable.color = '#000000'
    controller.setColors(colors)

    expect(fake.target.setTitleBarOverlay).toHaveBeenLastCalledWith(overlay)
    expect(controller.setThemeSource).toHaveBeenCalledTimes(1)
  })

  it('does nothing on macOS, where there is no overlay', () => {
    const fake = fakeWindow()
    const controller = controllerFor('darwin', fake.target)

    controller.setColors(colors)

    expect(fake.target.setTitleBarOverlay).not.toHaveBeenCalled()
  })

  it('does nothing without a live window', () => {
    const missing = controllerFor('win32', null)
    expect(() => missing.setColors(colors)).not.toThrow()

    const fake = fakeWindow(true)
    controllerFor('win32', fake.target).setColors(colors)
    expect(fake.target.setTitleBarOverlay).not.toHaveBeenCalled()
  })
})

describe('isDarkColor', () => {
  it.each(['#000', '#000000', '#10141b', '#211614', '#131f2b', '#080808', '#333333'])(
    'treats %s as dark',
    (color) => expect(isDarkColor(color)).toBe(true)
  )

  it.each(['#fff', '#ffffff', '#f5f5f5', '#d8dee9', '#ffcc00'])('treats %s as light', (color) => {
    expect(isDarkColor(color)).toBe(false)
  })

  it('reads the three-digit form the way CSS does', () => {
    expect(isDarkColor('#abc')).toBe(isDarkColor('#aabbcc'))
  })
})

describe('TitleBarController theme source', () => {
  it('starts dark, so the first window already gets a light hover wash', () => {
    const controller = controllerFor('win32', null)

    expect(controller.setThemeSource).toHaveBeenCalledOnce()
    expect(controller.setThemeSource).toHaveBeenCalledWith('dark')
  })

  it('follows the bar color rather than the OS setting', () => {
    const controller = controllerFor('win32', null)

    controller.setColors({ color: '#ffffff', symbolColor: '#000000' })
    expect(controller.setThemeSource).toHaveBeenLastCalledWith('light')

    controller.setColors(colors)
    expect(controller.setThemeSource).toHaveBeenLastCalledWith('dark')
  })

  it('only touches the native theme when the brightness changes', () => {
    const controller = controllerFor('win32', null)

    controller.setColors(colors)
    controller.setColors(DEFAULT_TITLE_BAR_COLORS)

    expect(controller.setThemeSource).toHaveBeenCalledOnce()
  })
})
