import type { ApplicationThemeOption } from './types'

/*
 * Light themes keep the same layers as the dark ones, in the same order of depth: `elevated` is the brightest
 * surface (cards, menus and the composer, which cast a shadow), `bg` is the working area and the wells inside
 * cards, `panel` is the chrome around them, and `hover` and `active` are darker still.
 *
 * High contrast light, Meadow and Blossom are MDE's own. The others adapt the projects named in `source`; see the
 * "Color themes" section of THIRD_PARTY_NOTICES.md. Adapted means the hues are theirs and the surfaces are fitted
 * to MDE's layers, with a few grays moved to keep text readable. A color that missed one of the contrast floors in
 * test/themes.test.ts is darkened by the smallest step that clears it, keeping its hue.
 */

/** Light terminals draw the faint grays programs pick for a dark ground, so xterm lifts them to this ratio. */
const LIGHT_MINIMUM_CONTRAST = 4.5

export const HIGH_CONTRAST_LIGHT: ApplicationThemeOption = {
  id: 'high-contrast-light',
  label: 'High contrast light',
  mode: 'light',
  minimumContrastRatio: 7,
  application: {
    bg: '#ffffff',
    panel: '#f2f2f2',
    elevated: '#ffffff',
    hover: '#e0e0e0',
    active: '#cccccc',
    line: '#767676',
    lineStrong: '#404040',
    fg: '#000000',
    fgMuted: '#262626',
    fgSubtle: '#454545',
    accent: '#0033aa',
    accentHover: '#001f7a',
    accentFg: '#ffffff',
    ok: '#005c19',
    warn: '#6b4600',
    danger: '#a80000',
    scrollbarHover: '#595959',
    shade: '#000000'
  },
  terminal: {
    background: '#ffffff',
    foreground: '#000000',
    cursor: '#000000',
    cursorAccent: '#ffffff',
    selectionBackground: '#a8c8ff',
    black: '#000000',
    red: '#a80000',
    green: '#005c19',
    yellow: '#6b4600',
    blue: '#0033aa',
    magenta: '#7a007a',
    cyan: '#005f66',
    white: '#4a4a4a',
    brightBlack: '#3d3d3d',
    brightRed: '#8f0000',
    brightGreen: '#004d14',
    brightYellow: '#573700',
    brightBlue: '#002288',
    brightMagenta: '#5f005f',
    brightCyan: '#004a50',
    brightWhite: '#262626'
  }
}

export const GITHUB_LIGHT: ApplicationThemeOption = {
  id: 'github-light',
  label: 'Cloud Light',
  mode: 'light',
  source: 'github',
  minimumContrastRatio: LIGHT_MINIMUM_CONTRAST,
  application: {
    bg: '#eff4fa',
    panel: '#dfe7f1',
    elevated: '#ffffff',
    hover: '#d3dde9',
    active: '#c3cfde',
    line: '#c9d4e2',
    lineStrong: '#a3b1c3',
    fg: '#1f2328',
    fgMuted: '#4f5964',
    fgSubtle: '#5e6771',
    accent: '#0162d0',
    accentHover: '#0550ae',
    accentFg: '#ffffff',
    ok: '#08762e',
    warn: '#8b5c00',
    danger: '#c91829',
    scrollbarHover: '#a3b1c3',
    shade: '#24292f'
  },
  terminal: {
    background: '#eff4fa',
    foreground: '#1f2328',
    cursor: '#0969da',
    cursorAccent: '#eff4fa',
    selectionBackground: '#b6d4f5',
    black: '#24292f',
    red: '#cf222e',
    green: '#116329',
    yellow: '#4d2d00',
    blue: '#0969da',
    magenta: '#814fde',
    cyan: '#167980',
    white: '#6e7781',
    brightBlack: '#57606a',
    brightRed: '#a40e26',
    brightGreen: '#197e36',
    brightYellow: '#633c01',
    brightBlue: '#116dcd',
    brightMagenta: '#7f59c2',
    brightCyan: '#23778b',
    brightWhite: '#8c959f'
  },
  syntax: {
    keyword: '#cf222e',
    string: '#0a3069',
    number: '#0550ae',
    function: '#814fde',
    type: '#953800',
    property: '#0550ae'
  }
}

export const SOLARIZED_LIGHT: ApplicationThemeOption = {
  id: 'solarized-light',
  label: 'Solarized Light',
  mode: 'light',
  source: 'solarized',
  minimumContrastRatio: LIGHT_MINIMUM_CONTRAST,
  application: {
    bg: '#fdf6e3',
    panel: '#eee8d5',
    elevated: '#fffcf2',
    hover: '#e4ddc7',
    active: '#d8d1b8',
    line: '#e0d9c1',
    lineStrong: '#c4bda4',
    fg: '#073642',
    fgMuted: '#485d63',
    fgSubtle: '#566a71',
    accent: '#126ba8',
    accentHover: '#17608f',
    accentFg: '#fdf6e3',
    ok: '#5f6e00',
    warn: '#826201',
    danger: '#c82021',
    scrollbarHover: '#b5ae95',
    shade: '#073642'
  },
  terminal: {
    background: '#fdf6e3',
    foreground: '#073642',
    cursor: '#073642',
    cursorAccent: '#fdf6e3',
    selectionBackground: '#d8d1b8',
    black: '#073642',
    red: '#d12c29',
    green: '#677701',
    yellow: '#8c6a00',
    blue: '#1d72af',
    magenta: '#c9307b',
    cyan: '#167d76',
    white: '#657b83',
    brightBlack: '#546a70',
    brightRed: '#c5450c',
    brightGreen: '#586e75',
    brightYellow: '#7a5c00',
    brightBlue: '#17608f',
    brightMagenta: '#6468b7',
    brightCyan: '#157068',
    brightWhite: '#546a70'
  },
  syntax: {
    keyword: '#677701',
    string: '#167d76',
    number: '#c9307b',
    function: '#1d72af',
    type: '#8c6a00',
    property: '#6468ba'
  }
}

export const CATPPUCCIN_LATTE: ApplicationThemeOption = {
  id: 'catppuccin-latte',
  label: 'Catppuccin Latte',
  mode: 'light',
  source: 'catppuccin',
  minimumContrastRatio: LIGHT_MINIMUM_CONTRAST,
  application: {
    bg: '#eff1f5',
    panel: '#e6e9ef',
    elevated: '#fafbfd',
    hover: '#dce0e8',
    active: '#ccd0da',
    line: '#ccd0da',
    lineStrong: '#acb0be',
    fg: '#2f324a',
    fgMuted: '#53566e',
    fgSubtle: '#636679',
    accent: '#8636ec',
    accentHover: '#7527d9',
    accentFg: '#ffffff',
    ok: '#257714',
    warn: '#965903',
    danger: '#cf0737',
    scrollbarHover: '#acb0be',
    shade: '#4c4f69'
  },
  terminal: {
    background: '#eff1f5',
    foreground: '#2f324a',
    cursor: '#dc8a78',
    cursorAccent: '#eff1f5',
    selectionBackground: '#ccd0da',
    black: '#5c5f77',
    red: '#d20f39',
    green: '#297b19',
    yellow: '#995c0a',
    blue: '#1961f0',
    magenta: '#b33f91',
    cyan: '#0b787e',
    white: '#6c6f85',
    brightBlack: '#686b80',
    brightRed: '#b50c30',
    brightGreen: '#257016',
    brightYellow: '#8c5409',
    brightBlue: '#1550c4',
    brightMagenta: '#a8337f',
    brightCyan: '#0e6267',
    brightWhite: '#7c7f93'
  },
  syntax: {
    keyword: '#8839ef',
    string: '#297b19',
    number: '#b94801',
    function: '#1961f0',
    type: '#995c0a',
    property: '#0b787e'
  }
}

export const GRUVBOX_LIGHT: ApplicationThemeOption = {
  id: 'gruvbox-light',
  label: 'Gruvbox Light',
  mode: 'light',
  source: 'gruvbox',
  minimumContrastRatio: LIGHT_MINIMUM_CONTRAST,
  application: {
    bg: '#fbf1c7',
    panel: '#ebdbb2',
    elevated: '#fef9dc',
    hover: '#e1d1a9',
    active: '#d5c4a1',
    line: '#d5c4a1',
    lineStrong: '#bdae93',
    fg: '#34302e',
    fgMuted: '#504945',
    fgSubtle: '#695d52',
    accent: '#076678',
    accentHover: '#054e5c',
    accentFg: '#fbf1c7',
    ok: '#676200',
    warn: '#8a5300',
    danger: '#9d0006',
    scrollbarHover: '#bdae93',
    shade: '#3c3836'
  },
  terminal: {
    background: '#fbf1c7',
    foreground: '#34302e',
    cursor: '#3c3836',
    cursorAccent: '#fbf1c7',
    selectionBackground: '#d5c4a1',
    black: '#3c3836',
    red: '#9d0006',
    green: '#746f02',
    yellow: '#9a5f0c',
    blue: '#076678',
    magenta: '#8f3f71',
    cyan: '#3e7755',
    white: '#7c6f64',
    brightBlack: '#665c54',
    brightRed: '#cc241d',
    brightGreen: '#706f0d',
    brightYellow: '#966009',
    brightBlue: '#3b7577',
    brightMagenta: '#9c5576',
    brightCyan: '#4d764f',
    brightWhite: '#504945'
  },
  syntax: {
    keyword: '#9d0006',
    string: '#746f02',
    number: '#8f3f71',
    function: '#076678',
    type: '#9a5f0c',
    property: '#3e7755'
  }
}

/*
 * Neutral Light and its sibling Neutral Dark share one idea: the conversation is a lit sheet and the panels around it
 * step back, in a soft gray. The hues are the same in both, and the colors of code are equally light, so
 * none stands out by accident.
 */
export const NEUTRAL_LIGHT: ApplicationThemeOption = {
  id: 'neutral-light',
  label: 'Neutral Light',
  mode: 'light',
  source: 't3-code',
  minimumContrastRatio: LIGHT_MINIMUM_CONTRAST,
  application: {
    bg: '#fcfcfd',
    panel: '#f5f6f7',
    elevated: '#ffffff',
    hover: '#ebeced',
    active: '#e0e1e1',
    line: '#e2e3e4',
    lineStrong: '#cdcecf',
    fg: '#1b1c1d',
    fgMuted: '#5e6061',
    fgSubtle: '#6f7172',
    accent: '#026a8b',
    accentHover: '#025873',
    accentFg: '#ffffff',
    ok: '#187c49',
    warn: '#a95e02',
    danger: '#c2272d',
    scrollbarHover: '#9d9ea0',
    shade: '#1b1c1d'
  },
  terminal: {
    background: '#fcfcfd',
    foreground: '#1b1c1d',
    cursor: '#026a8b',
    cursorAccent: '#fcfcfd',
    selectionBackground: '#c4e4f3',
    black: '#1b1c1d',
    red: '#ab413e',
    green: '#027e47',
    yellow: '#8d5e05',
    blue: '#2769b7',
    magenta: '#814ea4',
    cyan: '#047781',
    white: '#545557',
    brightBlack: '#707273',
    brightRed: '#932b2a',
    brightGreen: '#036639',
    brightYellow: '#734c02',
    brightBlue: '#0c54a0',
    brightMagenta: '#6d398e',
    brightCyan: '#036169',
    brightWhite: '#3c3d3f'
  },
  syntax: {
    keyword: '#774897',
    string: '#037441',
    number: '#8a5100',
    function: '#2460a8',
    type: '#076d76',
    property: '#384352'
  }
}

export const VSCODE_LIGHT: ApplicationThemeOption = {
  id: 'vscode-light',
  label: 'Classic Light',
  mode: 'light',
  source: 'vscode',
  minimumContrastRatio: LIGHT_MINIMUM_CONTRAST,
  application: {
    bg: '#ffffff',
    panel: '#f8f8f8',
    elevated: '#ffffff',
    hover: '#f2f2f2',
    active: '#e8e8e8',
    line: '#e5e5e5',
    lineStrong: '#cecece',
    fg: '#3b3b3b',
    fgMuted: '#5f5f5f',
    fgSubtle: '#707070',
    accent: '#005fb8',
    accentHover: '#0258a8',
    accentFg: '#ffffff',
    ok: '#107c10',
    warn: '#727500',
    danger: '#cd3131',
    scrollbarHover: '#a5a5a5',
    shade: '#3b3b3b'
  },
  terminal: {
    background: '#ffffff',
    foreground: '#3b3b3b',
    cursor: '#005fb8',
    cursorAccent: '#ffffff',
    selectionBackground: '#add6ff',
    black: '#000000',
    red: '#cd3131',
    green: '#107c10',
    yellow: '#767904',
    blue: '#0451a5',
    magenta: '#bc05bc',
    cyan: '#027f9d',
    white: '#555555',
    brightBlack: '#666666',
    brightRed: '#d24040',
    brightGreen: '#058807',
    brightYellow: '#767a04',
    brightBlue: '#2f76c5',
    brightMagenta: '#a856a8',
    brightCyan: '#187f98',
    brightWhite: '#a5a5a5'
  },
  syntax: {
    keyword: '#0000ff',
    string: '#a31515',
    number: '#098658',
    function: '#795e26',
    type: '#257e98',
    property: '#001080'
  }
}

/* The light sibling of Moss. */
export const MEADOW: ApplicationThemeOption = {
  id: 'meadow',
  label: 'Meadow',
  mode: 'light',
  minimumContrastRatio: LIGHT_MINIMUM_CONTRAST,
  application: {
    bg: '#f2fcf2',
    panel: '#e8f2e8',
    elevated: '#ffffff',
    hover: '#e0e9df',
    active: '#d1e0d1',
    line: '#d6e4d6',
    lineStrong: '#b4c2b4',
    fg: '#1d241d',
    fgMuted: '#535f53',
    fgSubtle: '#626e62',
    accent: '#1d6839',
    accentHover: '#005729',
    accentFg: '#ffffff',
    ok: '#047554',
    warn: '#915b00',
    danger: '#b92323',
    scrollbarHover: '#95a395',
    shade: '#1d241d'
  },
  terminal: {
    background: '#f2fcf2',
    foreground: '#1d241d',
    cursor: '#1d6839',
    cursorAccent: '#f2fcf2',
    selectionBackground: '#c0e2c8',
    black: '#1d241d',
    red: '#9c433f',
    green: '#277539',
    yellow: '#825b00',
    blue: '#2266a4',
    magenta: '#884783',
    cyan: '#057176',
    white: '#535f53',
    brightBlack: '#687468',
    brightRed: '#89312f',
    brightGreen: '#0f6428',
    brightYellow: '#6c4c02',
    brightBlue: '#085491',
    brightMagenta: '#763671',
    brightCyan: '#035e63',
    brightWhite: '#1d241d'
  },
  syntax: {
    keyword: '#7e4079',
    string: '#216c33',
    number: '#775301',
    function: '#1c5d98',
    type: '#04686c',
    property: '#3e4c3e'
  }
}

/* MDE's own: a hint of rose in the ground, and a raspberry accent well away from the red of an error. */
export const BLOSSOM: ApplicationThemeOption = {
  id: 'blossom',
  label: 'Blossom',
  mode: 'light',
  minimumContrastRatio: LIGHT_MINIMUM_CONTRAST,
  application: {
    bg: '#fff7f8',
    panel: '#f9ebee',
    elevated: '#ffffff',
    hover: '#f1e3e6',
    active: '#e9d6d9',
    line: '#efdbde',
    lineStrong: '#cfbbbf',
    fg: '#291f21',
    fgMuted: '#675559',
    fgSubtle: '#796669',
    accent: '#a92172',
    accentHover: '#940160',
    accentFg: '#ffffff',
    ok: '#0b7643',
    warn: '#955e00',
    danger: '#c52012',
    scrollbarHover: '#af9c9f',
    shade: '#291f21'
  },
  terminal: {
    background: '#fff7f8',
    foreground: '#291f21',
    cursor: '#a92172',
    cursorAccent: '#fff7f8',
    selectionBackground: '#f2cbdc',
    black: '#291f21',
    red: '#9c443c',
    green: '#21763c',
    yellow: '#865900',
    blue: '#3463a6',
    magenta: '#904476',
    cyan: '#06717a',
    white: '#675559',
    brightBlack: '#7f6c6f',
    brightRed: '#89322c',
    brightGreen: '#03642b',
    brightYellow: '#704a02',
    brightBlue: '#235193',
    brightMagenta: '#7d3365',
    brightCyan: '#045e66',
    brightWhite: '#291f21'
  },
  syntax: {
    keyword: '#863b6d',
    string: '#146d34',
    number: '#7a5103',
    function: '#2c5a9d',
    type: '#016770',
    property: '#564145'
  }
}
