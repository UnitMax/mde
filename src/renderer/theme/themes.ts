import type { ITheme } from '@xterm/xterm'
import type { TerminalPalette } from '@shared/ipc'
import {
  CATPPUCCIN_MOCHA,
  DRACULA,
  EMBER,
  FROST,
  GRUVBOX_DARK,
  HIGH_CONTRAST,
  NEUTRAL_DARK,
  NORD,
  ONE_DARK,
  SLATE,
  TOKYO_NIGHT
} from './palettes-dark'
import {
  CATPPUCCIN_LATTE,
  GITHUB_LIGHT,
  GRUVBOX_LIGHT,
  HIGH_CONTRAST_LIGHT,
  NEUTRAL_LIGHT,
  ONE_LIGHT,
  SOLARIZED_LIGHT,
  VITESSE_LIGHT,
  VSCODE_LIGHT
} from './palettes-light'
import { contrastRatio, mixStrengthForContrast } from './color'
import type {
  ApplicationPalette,
  ApplicationThemeId,
  ApplicationThemeOption,
  SyntaxPalette,
  TerminalTheme,
  ThemeMode
} from './types'

export type {
  ApplicationPalette,
  ApplicationThemeId,
  ApplicationThemeOption,
  SyntaxPalette,
  ThemeMode,
  ThemeSourceKey
} from './types'

/** The dark themes in the order the settings list them. */
export const DARK_THEMES: readonly ApplicationThemeOption[] = [
  SLATE,
  EMBER,
  FROST,
  HIGH_CONTRAST,
  NEUTRAL_DARK,
  CATPPUCCIN_MOCHA,
  TOKYO_NIGHT,
  DRACULA,
  NORD,
  ONE_DARK,
  GRUVBOX_DARK
]

/** The light themes in the order the settings list them. */
export const LIGHT_THEMES: readonly ApplicationThemeOption[] = [
  NEUTRAL_LIGHT,
  VSCODE_LIGHT,
  ONE_LIGHT,
  VITESSE_LIGHT,
  GITHUB_LIGHT,
  SOLARIZED_LIGHT,
  CATPPUCCIN_LATTE,
  GRUVBOX_LIGHT,
  HIGH_CONTRAST_LIGHT
]

export const APPLICATION_THEMES: readonly ApplicationThemeOption[] = [...DARK_THEMES, ...LIGHT_THEMES]

const APPLICATION_PALETTE_VARIABLES: Record<keyof ApplicationPalette, `--color-${string}`> = {
  bg: '--color-bg',
  panel: '--color-panel',
  elevated: '--color-elevated',
  hover: '--color-hover',
  active: '--color-active',
  line: '--color-line',
  lineStrong: '--color-line-strong',
  fg: '--color-fg',
  fgMuted: '--color-fg-muted',
  fgSubtle: '--color-fg-subtle',
  accent: '--color-accent',
  accentHover: '--color-accent-hover',
  accentFg: '--color-accent-fg',
  ok: '--color-ok',
  warn: '--color-warn',
  danger: '--color-danger',
  scrollbarHover: '--color-scrollbar-hover',
  shade: '--color-shade'
}

const SYNTAX_COLOR_VARIABLES: Record<keyof SyntaxPalette, `--color-syntax-${string}`> = {
  keyword: '--color-syntax-keyword',
  string: '--color-syntax-string',
  number: '--color-syntax-number',
  function: '--color-syntax-function',
  type: '--color-syntax-type',
  property: '--color-syntax-property'
}

type AnsiColor = Extract<keyof ITheme, 'magenta' | 'green' | 'yellow' | 'blue' | 'cyan' | `bright${string}`>

interface ThemeRoot {
  dataset: DOMStringMap
  style: Pick<CSSStyleDeclaration, 'setProperty'>
}

export function isApplicationThemeId(value: unknown): value is ApplicationThemeId {
  return APPLICATION_THEMES.some((option) => option.id === value)
}

export function getApplicationTheme(themeId: ApplicationThemeId): ApplicationThemeOption {
  return APPLICATION_THEMES.find((option) => option.id === themeId) ?? SLATE
}

export function getThemeMode(themeId: ApplicationThemeId): ThemeMode {
  return getApplicationTheme(themeId).mode
}

export function getTerminalTheme(themeId: ApplicationThemeId): TerminalTheme {
  return getApplicationTheme(themeId).terminal
}

export function getTerminalPalette(themeId: ApplicationThemeId): TerminalPalette {
  const { foreground, background } = getTerminalTheme(themeId)
  return { foreground, background }
}

/**
 * A dark terminal still lifts the few ANSI colors a palette leaves too dark to read on its ground (a deep red or
 * blue), but only to a floor this low, so a program's chosen colors otherwise come through as asked.
 */
const DARK_MINIMUM_CONTRAST = 3

/** The ratio xterm keeps between text and background for this theme. */
export function getTerminalMinimumContrastRatio(themeId: ApplicationThemeId): number {
  const theme = getApplicationTheme(themeId)
  return theme.minimumContrastRatio ?? (theme.mode === 'dark' ? DARK_MINIMUM_CONTRAST : 1)
}

/**
 * How strongly each text level of a chat reply mixes its color into the ground (percent, for the `--chat-*-mix`
 * variables in index.css). Each level starts from a fixed share and takes more where that would fall below its
 * floor, so a theme whose text is already soft (One Dark) is not dimmed into the ground while a bright one keeps
 * its calmer words. The words aim for 9:1, or their own full color where the theme's text is softer than that.
 */
export interface ChatTextMix {
  text: number
  step: number
  aside: number
  asideFaint: number
}

export const CHAT_TEXT_CONTRAST = { text: 9, step: 3, aside: 3.5, asideFaint: 3 } as const

export function getChatTextMix(theme: ApplicationThemeOption): ChatTextMix {
  const { fg, fgMuted, fgSubtle, bg } = theme.application
  const dark = theme.mode === 'dark'
  return {
    text: mixStrengthForContrast(fg, bg, dark ? 82 : 90, CHAT_TEXT_CONTRAST.text),
    step: mixStrengthForContrast(fg, bg, dark ? 52 : 58, CHAT_TEXT_CONTRAST.step),
    aside: mixStrengthForContrast(fgMuted, bg, 74, CHAT_TEXT_CONTRAST.aside),
    asideFaint: mixStrengthForContrast(fgSubtle, bg, 78, CHAT_TEXT_CONTRAST.asideFaint)
  }
}

/**
 * How strongly the title of a thread at rest (read, with nothing going on) mixes the text color into the panel, in
 * percent. It steps back from the titles with news, but stays readable and never fainter than the project's name over it.
 */
export function getRestingTitleMix(theme: ApplicationThemeOption): number {
  const { fg, fgMuted, panel } = theme.application
  return mixStrengthForContrast(fg, panel, 75, Math.max(5.5, contrastRatio(fgMuted, panel) * 1.1))
}

/**
 * Code viewer syntax colors. A theme without its own come from its ANSI colors, so the viewer matches the
 * terminals without a second palette: the bright ones on a dark ground, where they stand out, and the normal ones
 * on a light ground, where the bright ones fade.
 */
export function getSyntaxPalette(theme: ApplicationThemeOption): SyntaxPalette {
  if (theme.syntax) return theme.syntax
  const ansi = theme.terminal
  const dark = theme.mode === 'dark'
  const pick = (bright: AnsiColor, normal: AnsiColor): string => ansi[dark ? bright : normal] ?? theme.application.fg
  return {
    keyword: pick('brightMagenta', 'magenta'),
    string: pick('brightGreen', 'green'),
    number: pick('brightYellow', 'yellow'),
    function: pick('brightBlue', 'blue'),
    type: pick('brightCyan', 'cyan'),
    property: ansi.cyan ?? theme.application.fg
  }
}

export function applyApplicationTheme(
  themeId: ApplicationThemeId,
  root: ThemeRoot = document.documentElement
): void {
  const theme = getApplicationTheme(themeId)
  root.dataset.theme = theme.id
  root.dataset.mode = theme.mode
  // Tells the browser which native parts (form controls, the default canvas) to draw light or dark.
  root.style.setProperty('color-scheme', theme.mode)
  for (const [key, variable] of Object.entries(APPLICATION_PALETTE_VARIABLES)) {
    root.style.setProperty(variable, theme.application[key as keyof ApplicationPalette])
  }
  const syntax = getSyntaxPalette(theme)
  for (const [key, variable] of Object.entries(SYNTAX_COLOR_VARIABLES)) {
    root.style.setProperty(variable, syntax[key as keyof SyntaxPalette])
  }
  const mix = getChatTextMix(theme)
  root.style.setProperty('--chat-text-mix', `${mix.text}%`)
  root.style.setProperty('--chat-step-mix', `${mix.step}%`)
  root.style.setProperty('--chat-aside-mix', `${mix.aside}%`)
  root.style.setProperty('--chat-aside-faint-mix', `${mix.asideFaint}%`)
  root.style.setProperty('--title-rest-mix', `${getRestingTitleMix(theme)}%`)
}
