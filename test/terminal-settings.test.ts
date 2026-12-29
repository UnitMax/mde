import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  defaultTerminalSettings,
  getTerminalSettings,
  listTerminalFonts,
  resolveTerminalSettings,
  saveTerminalSettings,
  subscribeTerminalSettings,
  TERMINAL_FONT_SIZES,
  TERMINAL_SETTINGS_STORAGE_KEY,
  TERMINAL_LINE_HEIGHTS,
  codeViewerFontFamily,
  xtermFontFamily
} from '../src/renderer/terminal/terminal-settings'
import {
  APPLICATION_THEMES,
  applyApplicationTheme
} from '../src/renderer/theme/themes'

function createStorage(initial: Record<string, string> = {}): Storage {
  const values = new Map(Object.entries(initial))
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
    clear: () => values.clear(),
    key: (index) => [...values.keys()][index] ?? null,
    get length() {
      return values.size
    }
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('terminal settings', () => {
  const available = listTerminalFonts((family) => family === 'JetBrains Mono')

  it('falls back to Slate for a theme id it no longer knows, and keeps every other setting', () => {
    const fonts = [{ label: 'System monospace', family: 'monospace' }]
    const saved = { ...defaultTerminalSettings(fonts), size: 16, terminalCards: true, linkClick: 'mde', searchParkedThreads: true }
    expect(resolveTerminalSettings({ ...saved, theme: 'no-longer-known' }, fonts)).toEqual({ ...saved, theme: 'slate' })
  })

  it('keeps the curated list limited to installed fonts and includes the system fallback', () => {
    expect(available.map((option) => option.family)).toEqual(['JetBrains Mono', 'monospace'])
  })

  it('uses the first available font, current size, and current line height as defaults', () => {
    expect(defaultTerminalSettings(available)).toEqual({
      family: 'JetBrains Mono',
      codeFamily: 'JetBrains Mono',
      size: 13,
      lineHeight: 1,
      theme: 'slate',
      escapeExitsFullscreen: false,
      terminalCards: false,
      wslResourceMeter: false,
      osc52Policy: 'notify',
      openCodeExecutable: 'opencode',
      linkClick: 'system' as const,
      searchParkedThreads: false
    })
  })

  it.each(APPLICATION_THEMES.map((theme) => theme.id))('keeps the saved theme %s', (id) => {
    expect(resolveTerminalSettings({ theme: id }, available).theme).toBe(id)
  })

  it('rejects unavailable families, unsupported sizes, and unsupported line heights', () => {
    expect(
      resolveTerminalSettings({ family: 'Missing Font', size: 99, lineHeight: 2, theme: 'missing' }, available)
    ).toEqual({
      family: 'JetBrains Mono',
      codeFamily: 'JetBrains Mono',
      size: 13,
      lineHeight: 1,
      theme: 'slate',
      escapeExitsFullscreen: false,
      terminalCards: false,
      wslResourceMeter: false,
      osc52Policy: 'notify',
      openCodeExecutable: 'opencode',
      linkClick: 'system' as const,
      searchParkedThreads: false
    })
    expect(
      resolveTerminalSettings(
        {
          family: 'monospace',
          size: TERMINAL_FONT_SIZES[3],
          lineHeight: TERMINAL_LINE_HEIGHTS[4],
          theme: 'frost',
          escapeExitsFullscreen: false
        },
        available
      )
    ).toEqual({
      family: 'monospace',
      codeFamily: 'JetBrains Mono',
      size: 14,
      lineHeight: 1.4,
      theme: 'frost',
      escapeExitsFullscreen: false,
      terminalCards: false,
      wslResourceMeter: false,
      osc52Policy: 'notify',
      openCodeExecutable: 'opencode',
      linkClick: 'system' as const,
      searchParkedThreads: false
    })
    expect(
      resolveTerminalSettings(
        { escapeExitsFullscreen: 'yes', showOpenCodeInstances: true },
        available
      )
    ).toMatchObject({
      escapeExitsFullscreen: false,
      terminalCards: false,
      wslResourceMeter: false,
      osc52Policy: 'notify',
      openCodeExecutable: 'opencode',
      linkClick: 'system' as const,
      searchParkedThreads: false
    })
  })

  it('keeps a custom OpenCode executable and ignores the removed agent launcher commands', () => {
    expect(resolveTerminalSettings({ openCodeExecutable: '/opt/opencode/bin/opencode' }, available).openCodeExecutable)
      .toBe('/opt/opencode/bin/opencode')
    expect(resolveTerminalSettings({ openCodeExecutable: 7 }, available).openCodeExecutable).toBe('opencode')
    const stored = resolveTerminalSettings(
      { agents: { opencode: { executable: 'old-opencode', args: '--x' }, codex: { executable: 'codex', args: '' } } },
      available
    )
    expect(stored).not.toHaveProperty('agents')
    expect(stored.openCodeExecutable).toBe('opencode')
  })

  it('keeps the card terminals preference only when it is a boolean, and defaults it off', () => {
    expect(defaultTerminalSettings(available).terminalCards).toBe(false)
    expect(resolveTerminalSettings({ terminalCards: true }, available).terminalCards).toBe(true)
    expect(resolveTerminalSettings({ terminalCards: false }, available).terminalCards).toBe(false)
    expect(resolveTerminalSettings({ terminalCards: 'yes' }, available).terminalCards).toBe(false)
    expect(resolveTerminalSettings({}, available).terminalCards).toBe(false)
  })

  it('ignores the removed per-session OpenCode instance setting', () => {
    const resolved = resolveTerminalSettings({ showOpenCodeInstances: false }, available)

    expect(resolved).not.toHaveProperty('showOpenCodeInstances')
  })

  it('ignores the removed terminal instances preference', () => {
    expect(resolveTerminalSettings({ showTerminalInstances: true }, available)).not.toHaveProperty('showTerminalInstances')
  })

  it('reads what an earlier version saved and supplies the line-height default', () => {
    vi.stubGlobal(
      'localStorage',
      createStorage({
        [TERMINAL_SETTINGS_STORAGE_KEY]: JSON.stringify({ family: 'monospace', size: 14 })
      })
    )

    expect(getTerminalSettings()).toEqual({
      family: 'monospace',
      codeFamily: 'monospace',
      size: 14,
      lineHeight: 1,
      theme: 'slate',
      escapeExitsFullscreen: false,
      terminalCards: false,
      wslResourceMeter: false,
      osc52Policy: 'notify',
      openCodeExecutable: 'opencode',
      linkClick: 'system' as const,
      searchParkedThreads: false
    })
  })

  it('saves complete settings under the new storage key', () => {
    const storage = createStorage()
    vi.stubGlobal('localStorage', storage)
    const settings = {
      family: 'monospace',
      codeFamily: 'monospace',
      size: 14,
      lineHeight: 1.4,
      theme: 'ember' as const,
      escapeExitsFullscreen: false,
      terminalCards: true,
      wslResourceMeter: false,
      osc52Policy: 'ask' as const,
      openCodeExecutable: 'opencode',
      linkClick: 'system' as const,
      searchParkedThreads: false
    }

    saveTerminalSettings(settings)

    expect(storage.getItem(TERMINAL_SETTINGS_STORAGE_KEY)).toBe(JSON.stringify(settings))
  })

  it('notifies subscribers when settings are saved', () => {
    const listeners = new Set<EventListenerOrEventListenerObject>()
    const fakeWindow = {
      addEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => listeners.add(listener),
      removeEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => listeners.delete(listener),
      dispatchEvent: (event: Event) => {
        listeners.forEach((listener) => {
          if (typeof listener === 'function') listener(event)
          else listener.handleEvent(event)
        })
        return true
      }
    }
    vi.stubGlobal('window', fakeWindow)
    vi.stubGlobal('localStorage', createStorage())
    const listener = vi.fn()
    const unsubscribe = subscribeTerminalSettings(listener)

    saveTerminalSettings(defaultTerminalSettings(available))

    expect(listener).toHaveBeenCalledTimes(1)
    unsubscribe()
  })

  it('defines complete xterm palettes for every built-in theme', () => {
    for (const option of APPLICATION_THEMES) {
      expect(option.terminal).toMatchObject({
        background: expect.stringMatching(/^#[0-9a-f]{6}$/),
        foreground: expect.stringMatching(/^#[0-9a-f]{6}$/),
        cursor: expect.stringMatching(/^#[0-9a-f]{6}$/),
        selectionBackground: expect.stringMatching(/^#[0-9a-f]{6}$/),
        black: expect.stringMatching(/^#[0-9a-f]{6}$/),
        red: expect.stringMatching(/^#[0-9a-f]{6}$/),
        green: expect.stringMatching(/^#[0-9a-f]{6}$/),
        yellow: expect.stringMatching(/^#[0-9a-f]{6}$/),
        blue: expect.stringMatching(/^#[0-9a-f]{6}$/),
        magenta: expect.stringMatching(/^#[0-9a-f]{6}$/),
        cyan: expect.stringMatching(/^#[0-9a-f]{6}$/),
        white: expect.stringMatching(/^#[0-9a-f]{6}$/),
        brightBlack: expect.stringMatching(/^#[0-9a-f]{6}$/),
        brightRed: expect.stringMatching(/^#[0-9a-f]{6}$/),
        brightGreen: expect.stringMatching(/^#[0-9a-f]{6}$/),
        brightYellow: expect.stringMatching(/^#[0-9a-f]{6}$/),
        brightBlue: expect.stringMatching(/^#[0-9a-f]{6}$/),
        brightMagenta: expect.stringMatching(/^#[0-9a-f]{6}$/),
        brightCyan: expect.stringMatching(/^#[0-9a-f]{6}$/),
        brightWhite: expect.stringMatching(/^#[0-9a-f]{6}$/)
      })
    }
  })

  it('defines complete application palettes for every built-in theme', () => {
    const expectedKeys = [
      'accent',
      'accentFg',
      'accentHover',
      'active',
      'bg',
      'danger',
      'elevated',
      'fg',
      'fgMuted',
      'fgSubtle',
      'hover',
      'line',
      'lineStrong',
      'ok',
      'panel',
      'scrollbarHover',
      'shade',
      'warn'
    ]

    for (const option of APPLICATION_THEMES) {
      expect(Object.keys(option.application).sort()).toEqual(expectedKeys)
      expect(Object.values(option.application)).toEqual(
        expect.arrayContaining([expect.stringMatching(/^#[0-9a-f]{6}$/)])
      )
      expect(Object.values(option.application).every((color) => /^#[0-9a-f]{6}$/.test(color))).toBe(true)
    }
  })

  it('applies and replaces the complete application theme on a root element', () => {
    const values = new Map<string, string>()
    const root = {
      dataset: {} as DOMStringMap,
      style: { setProperty: (key: string, value: string) => values.set(key, value) }
    }

    applyApplicationTheme('ember', root)
    expect(root.dataset.theme).toBe('ember')
    expect(values.get('--color-bg')).toBe('#1a1110')
    expect(values.get('--color-accent')).toBe('#ff9f43')
    expect(values.get('--color-syntax-keyword')).toBe('#e29bf2')
    expect(values.get('--color-syntax-string')).toBe('#b5e890')
    expect(values.get('--color-shade')).toBe('#000000')
    expect(values.get('color-scheme')).toBe('dark')
    expect(root.dataset.mode).toBe('dark')
    // 18 palette colors, 6 syntax colors, the color scheme and 4 chat text shares.
    expect(values.size).toBe(30)

    applyApplicationTheme('frost', root)
    expect(root.dataset.theme).toBe('frost')
    expect(values.get('--color-bg')).toBe('#101923')
    expect(values.get('--color-accent')).toBe('#67d5ff')
    expect(values.get('--color-syntax-keyword')).toBe('#dfc8ff')
    expect(values.size).toBe(30)

    applyApplicationTheme('github-light', root)
    expect(root.dataset.theme).toBe('github-light')
    expect(root.dataset.mode).toBe('light')
    expect(values.get('color-scheme')).toBe('light')
    expect(values.get('--color-bg')).toBe('#f6f8fa')
    expect(values.size).toBe(30)
  })

  it('builds an xterm family with a monospace fallback', () => {
    expect(xtermFontFamily('JetBrains Mono')).toBe('"JetBrains Mono", monospace')
    expect(xtermFontFamily('monospace')).toBe('monospace')
  })

  it('builds a code viewer family with a monospace fallback', () => {
    expect(codeViewerFontFamily('JetBrains Mono')).toBe('"JetBrains Mono", monospace')
    expect(codeViewerFontFamily('monospace')).toBe('monospace')
  })

  it('keeps the code preview font independent of the terminal font', () => {
    const fonts = listTerminalFonts((family) => family === 'JetBrains Mono' || family === 'Fira Code')

    expect(
      resolveTerminalSettings({ family: 'Fira Code', codeFamily: 'monospace' }, fonts)
    ).toMatchObject({ family: 'Fira Code', codeFamily: 'monospace' })
    expect(resolveTerminalSettings({ family: 'Fira Code' }, fonts)).toMatchObject({
      family: 'Fira Code',
      codeFamily: 'JetBrains Mono'
    })
    expect(resolveTerminalSettings({ codeFamily: 'Missing Font' }, fonts).codeFamily).toBe('JetBrains Mono')
    expect(resolveTerminalSettings({ codeFamily: 42 }, fonts).codeFamily).toBe('JetBrains Mono')
  })
})
