import { describe, expect, it } from 'vitest'
import { isDarkColor } from '../src/main/window-chrome'
import {
  APPLICATION_THEMES,
  DARK_THEMES,
  LIGHT_THEMES,
  CHAT_TEXT_CONTRAST,
  applyApplicationTheme,
  getApplicationTheme,
  getChatTextMix,
  getRestingTitleMix,
  getSyntaxPalette,
  getTerminalMinimumContrastRatio,
  getTerminalPalette,
  getThemeMode,
  isApplicationThemeId,
  type ApplicationPalette,
  type ApplicationThemeOption
} from '../src/renderer/theme/themes'
import { contrastRatio, mixOklab, toOklab } from '../src/renderer/theme/color'

const HEX = /^#[0-9a-f]{6}$/

function channel(value: number): number {
  const scaled = value / 255
  return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((index) => channel(parseInt(hex.slice(index, index + 2), 16)))
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}

/** WCAG contrast ratio of two #rrggbb colors. */
function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (light! + 0.05) / (dark! + 0.05)
}

/**
 * Perceived contrast (Lc, 0 to about 108) of text on a ground, by the APCA formula. WCAG's ratio rates light text on a
 * dark ground better than it reads: 5:1 is comfortable on white and faint on black.
 */
function perceived(text: string, ground: string): number {
  const luma = (hex: string): number => {
    const [r, g, b] = [1, 3, 5].map((index) => (parseInt(hex.slice(index, index + 2), 16) / 255) ** 2.4)
    const y = 0.2126729 * r! + 0.7151522 * g! + 0.072175 * b!
    return y > 0.022 ? y : y + (0.022 - y) ** 1.414
  }
  const [t, g] = [luma(text), luma(ground)]
  const lc = g > t ? g ** 0.56 - t ** 0.57 : t ** 0.62 - g ** 0.65
  return Math.max(0, lc * 114 - 2.7)
}

/** How far apart two colors look: their distance in Oklab, times 100. */
function difference(a: string, b: string): number {
  const [x, y] = [toOklab(a), toOklab(b)]
  return 100 * Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2])
}

const SURFACES = ['bg', 'panel', 'elevated'] as const
const PAIRS = ['hover', 'active'] as const
const CHROMATIC = ['red', 'green', 'yellow', 'blue', 'magenta', 'cyan'] as const

function ansi(theme: ApplicationThemeOption, key: string): string {
  return (theme.terminal as unknown as Record<string, string>)[key]!
}

function worst(color: string, grounds: readonly string[]): number {
  return Math.min(...grounds.map((ground) => contrast(color, ground)))
}

describe('theme registry', () => {
  it('lists every theme once, dark ones and light ones apart', () => {
    const ids = APPLICATION_THEMES.map((theme) => theme.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toHaveLength(21)
    expect(DARK_THEMES.every((theme) => theme.mode === 'dark')).toBe(true)
    expect(LIGHT_THEMES.every((theme) => theme.mode === 'light')).toBe(true)
    expect(DARK_THEMES.length + LIGHT_THEMES.length).toBe(APPLICATION_THEMES.length)
    expect(LIGHT_THEMES.map((theme) => theme.id)).toEqual([
      'neutral-light',
      'vscode-light',
      'github-light',
      'meadow',
      'blossom',
      'solarized-light',
      'catppuccin-latte',
      'gruvbox-light',
      'high-contrast-light'
    ])
  })

  it('knows its ids and falls back to Slate for anything else', () => {
    for (const theme of APPLICATION_THEMES) expect(isApplicationThemeId(theme.id)).toBe(true)
    expect(isApplicationThemeId('solarized')).toBe(false)
    expect(isApplicationThemeId(undefined)).toBe(false)
    expect(getApplicationTheme('nope' as never).id).toBe('slate')
  })

  it('names the project every adapted palette comes from', () => {
    const adapted = Object.fromEntries(APPLICATION_THEMES.map((theme) => [theme.id, theme.source ?? null]))
    expect(adapted).toMatchObject({
      slate: null,
      'high-contrast': null,
      'high-contrast-light': null,
      'catppuccin-mocha': 'catppuccin',
      'catppuccin-latte': 'catppuccin',
      'tokyo-night': 'tokyo-night',
      dracula: 'dracula',
      nord: 'nord',
      'one-dark': 'one-dark',
      'gruvbox-dark': 'gruvbox',
      'gruvbox-light': 'gruvbox',
      'github-light': 'github',
      'solarized-light': 'solarized',
      'neutral-light': 't3-code',
      'neutral-dark': 't3-code',
      'vscode-light': 'vscode',
      moss: null,
      meadow: null,
      blossom: null
    })
  })

  it('names no theme after a trademark of another product', () => {
    for (const theme of APPLICATION_THEMES) expect(theme.label).not.toMatch(/github|vs ?code|visual studio|dracula|t3/i)
  })

  it('has no two themes that look alike', () => {
    const LAYERS = ['bg', 'panel', 'elevated', 'hover'] as const
    for (const themes of [DARK_THEMES, LIGHT_THEMES]) {
      themes.forEach((a, index) => themes.slice(index + 1).forEach((b) => {
        const surfaces = LAYERS.reduce((sum, key) => sum + difference(a.application[key], b.application[key]), 0) / LAYERS.length
        const accent = difference(a.application.accent, b.application.accent)
        expect(surfaces >= 3 || accent >= 8, `${a.id} and ${b.id}: surfaces ${surfaces.toFixed(1)}, accent ${accent.toFixed(1)}`).toBe(true)
      }))
    }
  })
})

describe.each(APPLICATION_THEMES.map((theme) => [theme.id, theme] as const))('%s', (_id, theme) => {
  it('is made of #rrggbb colors', () => {
    const colors = [
      ...Object.values(theme.application),
      ...Object.values(theme.terminal).filter((value): value is string => typeof value === 'string'),
      ...Object.values(getSyntaxPalette(theme))
    ]
    expect(colors.length).toBeGreaterThan(40)
    for (const color of colors) expect(color).toMatch(HEX)
  })

  it('has all sixteen terminal colors', () => {
    for (const name of ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white']) {
      expect(ansi(theme, name)).toMatch(HEX)
      expect(ansi(theme, `bright${name[0]!.toUpperCase()}${name.slice(1)}`)).toMatch(HEX)
    }
  })

  it('declares the mode its ground has, and its terminal sits on the same ground', () => {
    expect(isDarkColor(theme.application.bg)).toBe(theme.mode === 'dark')
    expect(isDarkColor(theme.application.fg)).toBe(theme.mode === 'light')
    expect(theme.terminal.background).toBe(theme.application.bg)
    expect(getThemeMode(theme.id)).toBe(theme.mode)
    expect(getTerminalPalette(theme.id)).toEqual({ foreground: theme.terminal.foreground, background: theme.terminal.background })
  })

  it('stacks its surfaces from the brightest raised one to the darker wells and chrome on a light theme', () => {
    const { bg, panel, elevated, hover, active } = theme.application
    const [l_bg, l_panel, l_elevated, l_hover, l_active] = [bg, panel, elevated, hover, active].map(luminance)
    if (theme.mode === 'light') {
      expect(l_elevated!).toBeGreaterThanOrEqual(l_bg!)
      expect(l_bg!).toBeGreaterThan(l_panel!)
      expect(l_panel!).toBeGreaterThan(l_hover!)
      expect(l_hover!).toBeGreaterThan(l_active!)
    } else {
      expect(l_elevated!).toBeGreaterThan(l_panel!)
      expect(l_hover!).toBeGreaterThan(l_elevated!)
      expect(l_active!).toBeGreaterThan(l_hover!)
    }
  })

  it('applies itself to the page, with its mode and color scheme', () => {
    const properties = new Map<string, string>()
    const root = { dataset: {} as DOMStringMap, style: { setProperty: (name: string, value: string) => void properties.set(name, value) } }
    applyApplicationTheme(theme.id, root)
    expect(root.dataset.theme).toBe(theme.id)
    expect(root.dataset.mode).toBe(theme.mode)
    expect(properties.get('color-scheme')).toBe(theme.mode)
    expect(properties.get('--color-bg')).toBe(theme.application.bg)
    expect(properties.get('--color-shade')).toBe(theme.application.shade)
    expect(properties.get('--color-syntax-keyword')).toBe(getSyntaxPalette(theme).keyword)
    expect(properties.get('--color-syntax-property')).toBe(getSyntaxPalette(theme).property)
  })
})

describe('legibility', () => {
  describe.each(APPLICATION_THEMES.map((theme) => [theme.id, theme] as const))('%s', (_id, theme) => {
    const palette: ApplicationPalette = theme.application
    const surfaces = SURFACES.map((key) => palette[key])
    const highContrast = theme.id.startsWith('high-contrast')

    it('reads its text on every surface', () => {
      expect(worst(palette.fg, surfaces)).toBeGreaterThanOrEqual(highContrast ? 12 : 9.5)
      expect(perceived(palette.fg, palette.bg)).toBeGreaterThanOrEqual(89.5)
      expect(worst(palette.fg, [palette.hover, palette.active])).toBeGreaterThanOrEqual(highContrast ? 7 : 4.5)
      expect(worst(palette.fgMuted, surfaces)).toBeGreaterThanOrEqual(highContrast ? 7 : 5.5)
      expect(perceived(palette.fgMuted, palette.bg)).toBeGreaterThanOrEqual(59.5)
      expect(worst(palette.fgSubtle, surfaces)).toBeGreaterThanOrEqual(4.5)
      expect(perceived(palette.fgSubtle, palette.bg)).toBeGreaterThanOrEqual(42.5)
    })

    it('reads its muted text on a hovered row', () => {
      for (const key of PAIRS) expect(contrast(palette.fgMuted, palette[key])).toBeGreaterThanOrEqual(4.5)
    })

    it('reads its accent on every surface, and the text on the accent', () => {
      expect(worst(palette.accent, surfaces)).toBeGreaterThanOrEqual(highContrast ? 7 : 4.5)
      expect(contrast(palette.accentFg, palette.accent)).toBeGreaterThanOrEqual(highContrast ? 7 : 4.5)
      expect(contrast(palette.accentFg, palette.accentHover)).toBeGreaterThanOrEqual(highContrast ? 7 : 4.5)
    })

    it('reads its status colors', () => {
      for (const key of ['ok', 'warn', 'danger'] as const) {
        expect(worst(palette[key], surfaces), key).toBeGreaterThanOrEqual(highContrast ? 7 : 4.5)
      }
    })

    it('draws a visible border', () => {
      expect(contrast(palette.lineStrong, palette.elevated)).toBeGreaterThan(1.3)
      expect(contrast(palette.line, palette.bg)).toBeGreaterThan(1.1)
      expect(contrast(palette.lineStrong, palette.line) + contrast(palette.lineStrong, palette.bg)).toBeGreaterThan(2.3)
    })

    it('reads the code in the viewer', () => {
      const ground = [palette.bg, palette.elevated]
      for (const [name, color] of Object.entries(getSyntaxPalette(theme))) {
        expect(worst(color, ground), name).toBeGreaterThanOrEqual(highContrast ? 7 : theme.mode === 'dark' ? 5.4 : 4.5)
      }
    })

    it('reads the terminal colors', () => {
      const ground = [theme.terminal.background as string]
      expect(contrast(theme.terminal.foreground as string, ground[0]!)).toBeGreaterThanOrEqual(9.5)
      const floor = highContrast ? 6 : 4.5
      for (const name of CHROMATIC) {
        const bright = `bright${name[0]!.toUpperCase()}${name.slice(1)}`
        expect(worst(ansi(theme, name), ground), name).toBeGreaterThanOrEqual(floor)
        expect(worst(ansi(theme, bright), ground), bright).toBeGreaterThanOrEqual(floor)
      }
      // On a light ground the black is the ink, so it has to read.
      if (theme.mode === 'light') expect(contrast(ansi(theme, 'black'), ground[0]!)).toBeGreaterThanOrEqual(5.5)
      // The dim gray programs use for secondary output.
      expect(contrast(ansi(theme, 'brightBlack'), ground[0]!)).toBeGreaterThanOrEqual(4.5)
    })

    it('has a shade that darkens what is behind it', () => {
      expect(isDarkColor(palette.shade)).toBe(true)
    })
  })
})

describe('the Neutral pair', () => {
  const pair = [getApplicationTheme('neutral-light'), getApplicationTheme('neutral-dark')]

  it('lights the conversation more than the panels around it', () => {
    for (const { application } of pair) {
      expect(luminance(application.bg)).toBeGreaterThan(luminance(application.panel))
      expect(contrast(application.bg, application.panel)).toBeGreaterThan(1.04)
    }
  })

  it('keeps the code colors about equally strong against the ground', () => {
    for (const theme of pair) {
      const { property: _quiet, ...colors } = getSyntaxPalette(theme)
      const ratios = Object.values(colors).map((color) => contrast(color, theme.application.bg))
      expect(Math.max(...ratios) / Math.min(...ratios)).toBeLessThan(1.25)
    }
  })

  it('reads its links as text', () => {
    for (const { application } of pair) expect(contrast(application.accent, application.bg)).toBeGreaterThanOrEqual(4.5)
  })
})

describe('light themes in the terminal', () => {
  it('lift faint text, in dark ones as in light ones', () => {
    for (const theme of LIGHT_THEMES) expect(getTerminalMinimumContrastRatio(theme.id)).toBeGreaterThanOrEqual(4.5)
    expect(getTerminalMinimumContrastRatio('high-contrast-light')).toBe(7)
    for (const theme of DARK_THEMES) expect(getTerminalMinimumContrastRatio(theme.id)).toBe(4.5)
  })

  it('takes syntax colors from the normal ANSI colors on a light ground, the bright ones on a dark ground', () => {
    const dark = { ...getApplicationTheme('slate') }
    const light = { ...getApplicationTheme('slate'), mode: 'light' as const }
    expect(getSyntaxPalette(dark).keyword).toBe(dark.terminal.brightMagenta)
    expect(getSyntaxPalette(light).keyword).toBe(light.terminal.magenta)
    expect(getSyntaxPalette(light).function).toBe(light.terminal.blue)
  })
})

describe('chat text', () => {
  const NORMAL = APPLICATION_THEMES.filter((theme) => !theme.id.startsWith('high-contrast'))

  it.each(NORMAL.map((theme) => [theme.id, theme] as const))('%s: keeps every level of a reply above its floor', (_id, theme) => {
    const { fg, fgMuted, fgSubtle, bg } = theme.application
    const mix = getChatTextMix(theme)
    const drawn = (color: string, percent: number): number => contrastRatio(mixOklab(color, percent, bg), bg)
    // The words reach 10:1, or are the theme's own text color where that is softer.
    expect(drawn(fg, mix.text)).toBeGreaterThanOrEqual(Math.min(CHAT_TEXT_CONTRAST.text, contrastRatio(fg, bg)) - 0.01)
    expect(drawn(fg, mix.step)).toBeGreaterThanOrEqual(CHAT_TEXT_CONTRAST.step)
    expect(drawn(fgMuted, mix.aside)).toBeGreaterThanOrEqual(CHAT_TEXT_CONTRAST.aside)
    expect(drawn(fgSubtle, mix.asideFaint)).toBeGreaterThanOrEqual(CHAT_TEXT_CONTRAST.asideFaint)
  })

  it('dims a bright theme a little and a soft one less', () => {
    const soft = { ...getApplicationTheme('one-dark') }
    soft.application = { ...soft.application, fg: '#b4bac6' }
    expect(getChatTextMix(getApplicationTheme('ember')).text).toBe(95)
    expect(getChatTextMix(soft).text).toBe(100)
    expect(getChatTextMix(getApplicationTheme('neutral-light')).text).toBe(95)
  })

  it.each(APPLICATION_THEMES.map((theme) => [theme.id, theme] as const))('%s: keeps a resting thread title readable and over the project name', (_id, theme) => {
    const { fg, fgMuted, panel } = theme.application
    const title = contrastRatio(mixOklab(fg, getRestingTitleMix(theme), panel), panel)
    expect(title).toBeGreaterThanOrEqual(5.5 - 0.01)
    expect(title).toBeGreaterThan(contrastRatio(fgMuted, panel))
  })

  it('hands the shares to the page', () => {
    const properties = new Map<string, string>()
    applyApplicationTheme('one-dark', { dataset: {}, style: { setProperty: (name: string, value: string) => void properties.set(name, value) } })
    expect(properties.get('--chat-text-mix')).toBe('95%')
    expect(properties.get('--chat-aside-faint-mix')).toMatch(/^\d+%$/)
    expect(properties.get('--title-rest-mix')).toMatch(/^\d+%$/)
  })
})
