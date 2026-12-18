// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SettingsDialog } from '../src/renderer/components/SettingsDialog'
import { useWorkspace } from '../src/renderer/store/workspace'
import { getTerminalSettings, saveTerminalSettings } from '../src/renderer/terminal/terminal-settings'
import { APPLICATION_THEMES, DARK_THEMES, LIGHT_THEMES } from '../src/renderer/theme/themes'

// xterm.js needs a real browser, and the dialog only asks the sessions to restyle themselves.
vi.mock('../src/renderer/terminal/sessions', () => ({
  applyTerminalSettings: vi.fn(),
  fitSession: () => ({ cols: 80, rows: 24 }),
  getSession: () => undefined,
}))

let root: Root
let container: HTMLDivElement
const windowChromeSet = vi.fn(async () => undefined)

const tile = (id: string): HTMLElement | null => document.body.querySelector<HTMLElement>(`[data-testid="theme-option-${id}"]`)
const tiles = (): HTMLElement[] => Array.from(document.body.querySelectorAll<HTMLElement>('[data-testid^="theme-option-"]'))
const click = (element: HTMLElement): Promise<void> => act(async () => element.click())

async function show(): Promise<void> {
  useWorkspace.setState({ settingsDialog: { open: true, section: 'appearance' } })
  await act(async () => root.render(createElement(SettingsDialog, { terminalIds: [] })))
}

beforeEach(() => {
  localStorage.clear()
  document.documentElement.removeAttribute('data-theme')
  document.documentElement.removeAttribute('data-mode')
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe(): void {} disconnect(): void {} unobserve(): void {} })
  vi.stubGlobal('api', { windowChrome: { set: windowChromeSet } })
  windowChromeSet.mockClear()
  // Radix scrolls the highlighted option into view, which happy-dom has no layout for.
  Element.prototype.scrollIntoView = vi.fn()
  useWorkspace.setState({
    platform: { platform: 'linux', isWindows: false }, wslAvailable: false, distros: [],
    settingsDialog: { open: false, section: 'appearance' },
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
  localStorage.clear()
  vi.unstubAllGlobals()
})

describe('Settings → Appearance → Application theme', () => {
  it('opens on the tab of the saved theme, with that tile chosen', async () => {
    saveTerminalSettings({ ...getTerminalSettings(), theme: 'catppuccin-latte' })
    await show()
    expect(document.body.querySelector('[data-testid="theme-mode-light"]')?.getAttribute('aria-selected')).toBe('true')
    expect(tile('catppuccin-latte')?.getAttribute('aria-checked')).toBe('true')
    expect(tiles().filter((item) => item.getAttribute('aria-checked') === 'true')).toHaveLength(1)
  })

  it('shows the light and the dark themes on two tabs, as preview tiles named after them', async () => {
    saveTerminalSettings({ ...getTerminalSettings(), theme: 'slate' })
    await show()
    expect(tiles().map((item) => item.textContent)).toEqual(DARK_THEMES.map((theme) => theme.label))
    await click(document.body.querySelector<HTMLElement>('[data-testid="theme-mode-light"]')!)
    expect(tiles().map((item) => item.textContent)).toEqual(LIGHT_THEMES.map((theme) => theme.label))
    expect(DARK_THEMES.length + LIGHT_THEMES.length).toBe(APPLICATION_THEMES.length)
  })

  it('applies a light theme at once, saves it, and tells the window', async () => {
    await show()
    await click(document.body.querySelector<HTMLElement>('[data-testid="theme-mode-light"]')!)
    await click(tile('solarized-light')!)

    expect(tile('solarized-light')?.getAttribute('aria-checked')).toBe('true')
    expect(document.documentElement.dataset.theme).toBe('solarized-light')
    expect(document.documentElement.dataset.mode).toBe('light')
    expect(document.documentElement.style.getPropertyValue('--color-bg')).toBe('#fdf6e3')
    expect(document.documentElement.style.getPropertyValue('color-scheme')).toBe('light')
    expect(getTerminalSettings().theme).toBe('solarized-light')
    expect(windowChromeSet).toHaveBeenCalledWith({ color: '#eee8d5', symbolColor: '#546a70' })
  })
})
