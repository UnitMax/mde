/**
 * Height of the native window buttons, in device-independent pixels. There is no title bar: they lie over the row at the
 * top of each column (the sidebar's title, the thread's header), and this is that row's height at 100%. It stays
 * constant at every page zoom; the renderer reads the room they take back from `env(titlebar-area-*)`, which is in CSS
 * pixels at the current zoom, so a row is never lower than the buttons and never runs beneath them. Scaling it by zoom
 * here instead would break whenever main's idea of the zoom differs from the page's, for instance when Chromium
 * restores a saved zoom at startup.
 */
export const WINDOW_BUTTONS_HEIGHT = 44
/** What is beneath the buttons shows through: a sidebar's title row, the conversation, or the veil of a dialog. */
const SEE_THROUGH = '#00000000'

export interface TitleBarColors {
  /** The panel color; only its brightness matters, as the buttons have no ground of their own. */
  color: string
  symbolColor: string
}

/** The Slate theme's panel and muted text. The renderer sends the saved theme's colors once it loads. */
export const DEFAULT_TITLE_BAR_COLORS: TitleBarColors = {
  color: '#10141b',
  symbolColor: '#7b8698'
}

export interface WindowChromeOptions {
  titleBarStyle?: 'hidden'
  titleBarOverlay?: TitleBarColors & { height: number }
  trafficLightPosition?: { x: number; y: number }
}

export type ThemeSource = 'dark' | 'light'

/** Whether a `#rgb` or `#rrggbb` color is closer to black than to white. */
export function isDarkColor(hex: string): boolean {
  const digits = hex.slice(1)
  const full = digits.length === 3 ? [...digits].map((digit) => digit + digit).join('') : digits
  const [red = 0, green = 0, blue = 0] = [0, 2, 4].map((index) => parseInt(full.slice(index, index + 2), 16))
  return (0.2126 * red + 0.7152 * green + 0.0722 * blue) / 255 < 0.5
}

const overlay = (colors: TitleBarColors): TitleBarColors & { height: number } =>
  ({ color: SEE_THROUGH, symbolColor: colors.symbolColor, height: WINDOW_BUTTONS_HEIGHT })

/**
 * Hides the OS title bar but keeps its window buttons, drawn see-through over the page. Windows and Linux overlay them; macOS keeps its traffic lights.
 */
export function windowChromeOptions(
  platform: string,
  colors: TitleBarColors = DEFAULT_TITLE_BAR_COLORS
): WindowChromeOptions {
  if (platform === 'win32' || platform === 'linux') {
    return {
      titleBarStyle: 'hidden',
      titleBarOverlay: overlay(colors)
    }
  }
  if (platform === 'darwin') {
    return { titleBarStyle: 'hidden', trafficLightPosition: { x: 12, y: 16 } }
  }
  return {}
}

function themeSourceFor(colors: TitleBarColors): ThemeSource {
  return isDarkColor(colors.color) ? 'dark' : 'light'
}

/** The slice of BrowserWindow the controller needs, so it can be tested without Electron. */
export interface TitleBarTarget {
  isDestroyed(): boolean
  setTitleBarOverlay(options: TitleBarColors & { height: number }): void
}

export interface TitleBarDependencies {
  platform: string
  getWindow(): TitleBarTarget | null
  /**
   * Chooses the brightness the OS draws its own parts of the window in. The window buttons'
   * hover wash is light on a dark theme and dark on a light one, so left on the OS setting
   * it can darken an already dark ground and be invisible.
   */
  setThemeSource(source: ThemeSource): void
}

/** Keeps the native window buttons matching the theme. */
export class TitleBarController {
  private colors: TitleBarColors = DEFAULT_TITLE_BAR_COLORS
  private themeSource: ThemeSource

  constructor(private readonly deps: TitleBarDependencies) {
    this.themeSource = themeSourceFor(this.colors)
    deps.setThemeSource(this.themeSource)
  }

  /** Constructor options for a new window, using the colors last chosen by the renderer. */
  windowOptions(): WindowChromeOptions {
    return windowChromeOptions(this.deps.platform, this.colors)
  }

  setColors(colors: TitleBarColors): void {
    this.colors = { color: colors.color, symbolColor: colors.symbolColor }
    const themeSource = themeSourceFor(this.colors)
    if (themeSource !== this.themeSource) {
      this.themeSource = themeSource
      this.deps.setThemeSource(themeSource)
    }
    this.apply()
  }

  private apply(): void {
    if (this.deps.platform !== 'win32' && this.deps.platform !== 'linux') return
    const window = this.deps.getWindow()
    if (!window || window.isDestroyed()) return
    // Every field is sent each time: a partial update is not guaranteed to keep the rest.
    window.setTitleBarOverlay(overlay(this.colors))
  }
}
