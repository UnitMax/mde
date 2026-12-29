// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SettingsDialog } from '../src/renderer/components/SettingsDialog'
import { settingEntries } from '../src/renderer/lib/settings-index'
import { useWorkspace } from '../src/renderer/store/workspace'

vi.mock('../src/renderer/terminal/sessions', () => ({ applyTerminalSettings: vi.fn(), fitSession: () => null, getSession: () => undefined }))

let root: Root

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe(): void {} disconnect(): void {} unobserve(): void {} })
  // The pages read their data and get none; what they draw without it is what is compared.
  vi.stubGlobal('api', new Proxy({}, {
    get: () => new Proxy({}, { get: (_api, name: string) => (name.startsWith('on') ? () => () => undefined : () => new Promise(() => undefined)) }),
  }))
  Element.prototype.scrollIntoView = vi.fn()
  root = createRoot(document.body.appendChild(document.createElement('div')))
})

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const show = async (platform: string, section: string, setting?: string): Promise<void> => {
  useWorkspace.setState({
    platform: { platform, isWindows: platform === 'win32' } as never,
    distros: [{ name: 'One', isDefault: true }, { name: 'Two', isDefault: false }] as never,
  })
  await act(async () => {
    useWorkspace.getState().openSettings(section as never, setting)
    root.render(createElement(SettingsDialog))
  })
}
const rows = (): string[] => Array.from(document.querySelectorAll<HTMLElement>('#terminal-settings-panel [data-setting]')).map((row) => row.dataset.setting!)

describe('the index of Settings that Go anywhere searches', () => {
  it.each(['win32', 'darwin', 'linux'])('has every page and every setting of the dialog on %s, and nothing else', async (platform) => {
    const entries = settingEntries(platform)
    await show(platform, 'appearance')
    const tabs = Array.from(document.querySelectorAll('[role="tab"][id^="terminal-settings-tab-"]')).map((tab) => tab.textContent)
    expect(entries.filter((entry) => entry.setting === undefined).map((entry) => entry.title).sort()).toEqual(tabs.sort())
    for (const page of entries.filter((entry) => entry.setting === undefined)) {
      // Its groups are drawn once its data is read, and the About page is one piece.
      if (page.section === 'sandboxes' || page.section === 'about') continue
      await show(platform, page.section)
      const indexed = entries.filter((entry) => entry.section === page.section && entry.setting !== undefined).map((entry) => entry.setting)
      expect(indexed, page.title).toEqual(expect.arrayContaining(rows()))
      // Shown only after something is read from OpenCode.
      const late = ['Conversations']
      expect(rows(), page.title).toEqual(expect.arrayContaining(indexed.filter((title) => !late.includes(title!))))
    }
  })

  it('opens Settings at the setting and marks it for a moment', async () => {
    vi.useFakeTimers()
    await show('win32', 'inbox', 'Step transition')
    const row = document.querySelector<HTMLElement>('[data-setting="Step transition"]')!
    expect(row.scrollIntoView).toHaveBeenCalled()
    expect(row.hasAttribute('data-setting-asked')).toBe(true)
    expect(document.querySelectorAll('[data-setting-asked]')).toHaveLength(1)
    await act(async () => { vi.advanceTimersByTime(2000) })
    expect(row.hasAttribute('data-setting-asked')).toBe(false)
  })
})
