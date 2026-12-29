import { isApplicationThemeId, type ApplicationThemeId } from '@/theme/themes'
import { isOsc52Policy, type Osc52Policy } from './osc52'
import { isBrowserLinkClick, type BrowserLinkClick } from '@shared/browser'
import { windowSettings } from '@/lib/window-settings'

export interface TerminalSettings {
  family: string
  /** Font family of the file viewer's source code preview; chosen from the same list as `family`. */
  codeFamily: string
  size: number
  /** xterm line-height multiplier relative to the selected font size. */
  lineHeight: number
  theme: ApplicationThemeId
  /** Whether Escape exits the temporary fullscreen terminal view. */
  escapeExitsFullscreen: boolean
  /**
   * Whether terminal panes are drawn as separate rounded cards with space between them and a
   * highlighted active one, instead of tiling edge to edge. Applies to every terminal layout.
   */
  terminalCards: boolean
  /** Whether a row under the thread list shows WSL's CPU and memory. Only offered on Windows. */
  wslResourceMeter: boolean
  /**
   * How much confirmation a program needs before OSC 52 may set the host
   * clipboard. Hidden, unfocused and idle panes are refused under every value.
   */
  osc52Policy: Osc52Policy
  /** The command that starts OpenCode's background service for the Inbox. */
  openCodeExecutable: string
  /**
   * Where a left click on a web link in MDE opens it: the system browser, or the MDE browser for the addresses it
   * may open (local ones and the allowed hosts; others still go to the system browser).
   */
  linkClick: BrowserLinkClick
  /** Whether the thread list's search finds parked threads too, by title and by what is in them. */
  searchParkedThreads: boolean
}

export interface TerminalFontOption {
  family: string
  label: string
}

export const TERMINAL_FONT_SIZES = [11, 12, 13, 14, 16, 18] as const
export const TERMINAL_LINE_HEIGHTS = [1, 1.1, 1.2, 1.3, 1.4, 1.5] as const
export const TERMINAL_SETTINGS_STORAGE_KEY = 'mde.terminal-settings'
export const TERMINAL_SETTINGS_CHANGE_EVENT = 'mde:terminal-settings-changed'

const CURATED_FONT_OPTIONS: readonly TerminalFontOption[] = [
  { family: 'Cascadia Mono', label: 'Cascadia Mono' },
  { family: 'JetBrains Mono', label: 'JetBrains Mono' },
  { family: 'Iosevka Term', label: 'Iosevka Term' },
  { family: 'Fira Code', label: 'Fira Code' },
  { family: 'DejaVu Sans Mono', label: 'DejaVu Sans Mono' },
  { family: 'Menlo', label: 'Menlo' },
  { family: 'Consolas', label: 'Consolas' },
  { family: 'monospace', label: 'System monospace' }
]

const DEFAULT_OPENCODE_EXECUTABLE = 'opencode'

export function listTerminalFonts(
  isInstalled: (family: string) => boolean = isSystemFontInstalled
): TerminalFontOption[] {
  const installed = CURATED_FONT_OPTIONS.filter(
    (option) => option.family === 'monospace' || isInstalled(option.family)
  )
  return installed.length > 0 ? installed : [CURATED_FONT_OPTIONS[CURATED_FONT_OPTIONS.length - 1]!]
}

function isSystemFontInstalled(family: string): boolean {
  if (typeof document === 'undefined' || !document.fonts?.check) return false
  return document.fonts.check(`13px "${family}"`)
}

export function defaultTerminalSettings(
  availableFonts: readonly TerminalFontOption[]
): TerminalSettings {
  return {
    family: availableFonts[0]?.family ?? 'monospace',
    codeFamily: availableFonts[0]?.family ?? 'monospace',
    size: 13,
    lineHeight: 1,
    theme: 'slate',
    escapeExitsFullscreen: false,
    terminalCards: false,
    wslResourceMeter: false,
    osc52Policy: 'notify',
    openCodeExecutable: DEFAULT_OPENCODE_EXECUTABLE,
    linkClick: 'system',
    searchParkedThreads: false
  }
}

function isTerminalFontSize(value: unknown): value is (typeof TERMINAL_FONT_SIZES)[number] {
  return typeof value === 'number' && TERMINAL_FONT_SIZES.includes(value as (typeof TERMINAL_FONT_SIZES)[number])
}

function isTerminalLineHeight(value: unknown): value is (typeof TERMINAL_LINE_HEIGHTS)[number] {
  return (
    typeof value === 'number' &&
    TERMINAL_LINE_HEIGHTS.includes(value as (typeof TERMINAL_LINE_HEIGHTS)[number])
  )
}

export function resolveTerminalSettings(
  value: unknown,
  availableFonts: readonly TerminalFontOption[]
): TerminalSettings {
  const fallback = defaultTerminalSettings(availableFonts)
  if (typeof value !== 'object' || value === null) return fallback

  const record = value as Record<string, unknown>
  const family = typeof record.family === 'string' ? record.family : fallback.family
  const codeFamily = typeof record.codeFamily === 'string' ? record.codeFamily : fallback.codeFamily
  const size = isTerminalFontSize(record.size) ? record.size : fallback.size
  const lineHeight = isTerminalLineHeight(record.lineHeight) ? record.lineHeight : fallback.lineHeight
  const theme = isApplicationThemeId(record.theme) ? record.theme : fallback.theme
  return {
    family: availableFonts.some((option) => option.family === family) ? family : fallback.family,
    codeFamily: availableFonts.some((option) => option.family === codeFamily)
      ? codeFamily
      : fallback.codeFamily,
    size,
    lineHeight,
    theme,
    escapeExitsFullscreen:
      typeof record.escapeExitsFullscreen === 'boolean'
        ? record.escapeExitsFullscreen
        : fallback.escapeExitsFullscreen,
    terminalCards:
      typeof record.terminalCards === 'boolean' ? record.terminalCards : fallback.terminalCards,
    wslResourceMeter:
      typeof record.wslResourceMeter === 'boolean' ? record.wslResourceMeter : fallback.wslResourceMeter,
    osc52Policy: isOsc52Policy(record.osc52Policy) ? record.osc52Policy : fallback.osc52Policy,
    openCodeExecutable:
      typeof record.openCodeExecutable === 'string' ? record.openCodeExecutable : fallback.openCodeExecutable,
    linkClick: isBrowserLinkClick(record.linkClick) ? record.linkClick : fallback.linkClick,
    searchParkedThreads:
      typeof record.searchParkedThreads === 'boolean' ? record.searchParkedThreads : fallback.searchParkedThreads
  }
}

/** The settings from what was stored for them; the defaults for none and for a text that is not theirs. */
export function parseTerminalSettings(stored: string | null): TerminalSettings {
  const availableFonts = listTerminalFonts()
  try {
    return resolveTerminalSettings(stored ? JSON.parse(stored) : null, availableFonts)
  } catch {
    return defaultTerminalSettings(availableFonts)
  }
}

export function getTerminalSettings(): TerminalSettings {
  try {
    return parseTerminalSettings(windowSettings.getItem(TERMINAL_SETTINGS_STORAGE_KEY))
  } catch {
    return parseTerminalSettings(null)
  }
}

export function saveTerminalSettings(settings: TerminalSettings): void {
  try {
    windowSettings.setItem(TERMINAL_SETTINGS_STORAGE_KEY, JSON.stringify(settings))
  } catch {
    // A restricted storage environment should not prevent terminal use.
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(TERMINAL_SETTINGS_CHANGE_EVENT))
}

export function subscribeTerminalSettings(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined
  window.addEventListener(TERMINAL_SETTINGS_CHANGE_EVENT, listener)
  return () => window.removeEventListener(TERMINAL_SETTINGS_CHANGE_EVENT, listener)
}

export function xtermFontFamily(family: string): string {
  return family === 'monospace' ? family : `"${family}", monospace`
}

export function codeViewerFontFamily(family: string): string {
  return xtermFontFamily(family)
}
