import type { HostPlatform } from './types'

/**
 * Every keyboard shortcut of MDE. The window, the main process and the Settings page all read this list, and the keys
 * a person sets are kept as differences from it, so a shortcut is described, matched and shown from one place.
 *
 * A chord is written `Ctrl+Shift+F`: modifiers in the order of MODIFIERS, then one key. `Cmd` is the Mac's Command.
 */

/** Where a command answers its keys. Two commands may share a chord when they have no place in common. */
export type ShortcutPlace = 'inbox' | 'message' | 'file' | 'terminal' | 'browser' | 'todo'

export type ShortcutGroupId = 'everywhere' | 'inbox' | 'message' | 'terminal' | 'browser' | 'files'

export type ShortcutId =
  | 'view-todo' | 'switcher' | 'find' | 'rename' | 'zoom-in' | 'zoom-out' | 'zoom-reset'
  | 'new-thread' | 'go-to-file' | 'focus-message' | 'toggle-sidebar' | 'toggle-terminal' | 'git-graph'
  | 'live-view' | 'back' | 'forward' | 'quote' | 'ask-side'
  | 'newline' | 'send-background' | 'save-draft' | 'next-agent' | 'dictate' | 'quote-up' | 'quote-down'
  | 'terminal-fullscreen' | 'terminal-newline'
  | 'browser-reload' | 'browser-back' | 'browser-forward' | 'browser-devtools'
  | 'close-file' | 'new-task' | 'save-task'

export interface ShortcutCommand {
  id: ShortcutId
  group: ShortcutGroupId
  title: string
  /** One short line, only when the title does not say enough. */
  detail?: string
  /** Other words someone might search it by. */
  keywords?: string
  places: readonly ShortcutPlace[]
  /** The keys it comes with, on Windows and Linux, and on a Mac. */
  keys: readonly string[]
  macKeys: readonly string[]
  /** Works with a letter alone: it is only listened for where nothing is typed. */
  letter?: true
  /** Works with Shift and Enter or Tab: it is only listened for in a text field. */
  shift?: true
  /** Caught by the main process, before the page and the window menu see the key. */
  main?: true
}

export type ShortcutKeys = Record<ShortcutId, readonly string[]>
/** The commands whose keys differ from the ones they come with. An empty list is a command without a key. */
export type ShortcutOverrides = Partial<Record<ShortcutId, readonly string[]>>

const EVERY_PLACE: readonly ShortcutPlace[] = ['inbox', 'message', 'file', 'terminal', 'browser', 'todo']
const IN_INBOX: readonly ShortcutPlace[] = ['inbox', 'message', 'file']
const INBOX_AND_TERMINAL: readonly ShortcutPlace[] = [...IN_INBOX, 'terminal']
const WHOLE_INBOX: readonly ShortcutPlace[] = [...INBOX_AND_TERMINAL, 'browser']

/** How many keys one command can have. */
export const MAX_SHORTCUT_KEYS = 3

export const SHORTCUT_GROUPS: ReadonlyArray<{ id: ShortcutGroupId; label: string; where: string }> = [
  { id: 'everywhere', label: 'Everywhere', where: 'In the Inbox, a terminal and To Do' },
  { id: 'inbox', label: 'Inbox', where: 'With the keyboard anywhere in the Inbox' },
  { id: 'message', label: 'Message box', where: 'While you write a message' },
  { id: 'terminal', label: 'Terminal', where: 'While a terminal has the keyboard' },
  { id: 'browser', label: 'Browser', where: 'While a page has the keyboard' },
  { id: 'files', label: 'Files and To Do', where: 'In the file viewer and To Do' },
]

/** `Mod` is the platform's main modifier: Ctrl, or Command on a Mac. */
function command(id: ShortcutId, group: ShortcutGroupId, title: string, places: readonly ShortcutPlace[], keys: readonly string[],
  more: Partial<Pick<ShortcutCommand, 'detail' | 'keywords' | 'macKeys' | 'letter' | 'shift' | 'main'>> = {}): ShortcutCommand {
  return {
    id, group, title, places, ...more,
    keys: keys.map((key) => key.replace('Mod', 'Ctrl')),
    macKeys: more.macKeys ?? keys.map((key) => key.replace('Mod', 'Cmd')),
  }
}

export const SHORTCUT_COMMANDS: readonly ShortcutCommand[] = [
  command('view-todo', 'everywhere', 'Go to To Do', EVERY_PLACE, ['F7'], { main: true, detail: 'In the sidebar; press it again there to hide it', keywords: 'open view show hide tasks todo list' }),
  command('toggle-terminal', 'everywhere', 'Show or hide the terminal', EVERY_PLACE, ['F11'], { main: true, detail: 'In the sidebar, the bottom panel or dropped down', keywords: 'drop-down shell' }),

  command('find', 'everywhere', 'Find', [...IN_INBOX, 'todo'], ['Mod+F'], { detail: 'In the open thread, file, Git graph or To Do; in the thread list and with no thread open, all threads', keywords: 'search all threads conversations' }),
  command('rename', 'everywhere', 'Rename', INBOX_AND_TERMINAL, ['F2'], { detail: 'The selected thread or terminal tab' }),
  command('zoom-in', 'everywhere', 'Zoom in', EVERY_PLACE.filter((place) => place !== 'browser'), ['Mod+Plus'], { main: true, keywords: 'bigger larger' }),
  command('zoom-out', 'everywhere', 'Zoom out', EVERY_PLACE.filter((place) => place !== 'browser'), ['Mod+Minus'], { main: true, keywords: 'smaller' }),
  command('zoom-reset', 'everywhere', 'Reset zoom', EVERY_PLACE.filter((place) => place !== 'browser'), ['Mod+0'], { main: true }),

  command('switcher', 'inbox', 'Go anywhere', INBOX_AND_TERMINAL, ['Mod+O'], {
    detail: 'To a thread, a file or a setting, or do something; Enter at once goes to the thread opened before', keywords: 'switch thread switcher command palette search actions',
  }),
  command('new-thread', 'inbox', 'New thread', INBOX_AND_TERMINAL, ['Ctrl+N'], { macKeys: ['Ctrl+N'], keywords: 'start chat' }),
  command('go-to-file', 'inbox', 'Go to file', IN_INBOX, ['Mod+P'], { keywords: 'open picker' }),
  command('focus-message', 'inbox', 'Focus the message box', WHOLE_INBOX, ['F9'], { main: true, detail: 'Press it again to go to the terminal', keywords: 'keyboard composer' }),
  command('toggle-sidebar', 'inbox', 'Show or hide the sidebar', WHOLE_INBOX, ['F10'], { main: true, detail: 'With files, terminal and browser', keywords: 'right' }),
  command('git-graph', 'inbox', 'Show or hide the Git graph', IN_INBOX, ['Mod+Shift+G'], { keywords: 'commits history' }),
  command('live-view', 'inbox', 'Show or hide the live view', IN_INBOX, ['F8'], { detail: 'The agents at work, drawn as a scene', keywords: 'storm lightning night city agents working scene' }),
  command('back', 'inbox', 'Back', IN_INBOX, ['Alt+Left'], { macKeys: ['Cmd+['], detail: 'To the thread opened before', keywords: 'history previous' }),
  command('forward', 'inbox', 'Forward', IN_INBOX, ['Alt+Right'], { macKeys: ['Cmd+]'], keywords: 'history next' }),
  command('quote', 'inbox', 'Quote the selected text', ['inbox'], ['Q'], { letter: true, keywords: 'reply answer' }),
  command('ask-side', 'inbox', 'Ask on the side about the selected text', ['inbox'], ['S'], { letter: true, keywords: 'btw side chat question' }),

  command('newline', 'message', 'New line', ['message'], ['Shift+Enter', 'Ctrl+J'], { macKeys: ['Shift+Enter', 'Ctrl+J'], shift: true, keywords: 'break' }),
  command('send-background', 'message', 'Send in the background', IN_INBOX, ['Ctrl+Enter'], {
    macKeys: ['Cmd+Enter', 'Ctrl+Enter'], shift: true, detail: 'In a question card, goes on to the next question', keywords: 'start thread submit answers',
  }),
  command('save-draft', 'message', 'Save as draft', ['message'], ['Mod+S'], { detail: 'On the new-thread page' }),
  command('next-agent', 'message', 'Next agent', ['message'], ['Shift+Tab'], { shift: true, keywords: 'switch cycle plan build' }),
  command('dictate', 'message', 'Dictate', ['message'], ['Ctrl+Shift+M'], { macKeys: ['Ctrl+Shift+M'], detail: 'When voice dictation is on', keywords: 'dictation voice microphone speech' }),
  command('quote-up', 'message', 'Move quote up', ['message'], ['Alt+Up'], { detail: 'In the answer to a quote', keywords: 'reorder' }),
  command('quote-down', 'message', 'Move quote down', ['message'], ['Alt+Down'], { detail: 'In the answer to a quote', keywords: 'reorder' }),

  command('terminal-fullscreen', 'terminal', 'Fullscreen', ['terminal'], ['Ctrl+Shift+Enter'], { macKeys: ['Ctrl+Shift+Enter'], keywords: 'maximize full screen' }),
  command('terminal-newline', 'terminal', 'Send a new line', ['terminal'], ['Ctrl+Enter'], { macKeys: ['Ctrl+Enter'], detail: 'In a full-screen program', keywords: 'newline' }),

  command('browser-reload', 'browser', 'Reload the page', ['browser'], ['F5', 'Mod+R'], { main: true, keywords: 'refresh' }),
  command('browser-back', 'browser', 'Back', ['browser'], ['Alt+Left'], { main: true, keywords: 'history previous page' }),
  command('browser-forward', 'browser', 'Forward', ['browser'], ['Alt+Right'], { main: true, keywords: 'history next page' }),
  command('browser-devtools', 'browser', 'Developer tools', ['browser'], ['Mod+Shift+I'], { main: true, keywords: 'inspect' }),

  command('close-file', 'files', 'Close file', INBOX_AND_TERMINAL, ['Mod+W'], { main: true, detail: 'With no file open, the key closes the window', keywords: 'tab viewer' }),
  command('new-task', 'files', 'New to-do', ['todo'], ['Mod+N'], { detail: 'While the keyboard is in To Do', keywords: 'add task' }),
  command('save-task', 'files', 'Close the open to-do', ['todo'], ['Mod+Enter'], { macKeys: ['Cmd+Enter', 'Ctrl+Enter'], shift: true, detail: 'From its description; what was typed is kept', keywords: 'save task' }),
]

const COMMANDS = new Map(SHORTCUT_COMMANDS.map((item) => [item.id, item]))

export function shortcutCommand(id: ShortcutId): ShortcutCommand {
  return COMMANDS.get(id)!
}

/** Keys that belong to how a list, a terminal or a picker works. They are listed, but cannot be changed or taken. */
export interface FixedShortcut {
  title: string
  keys: readonly string[]
  keywords?: string
  /** The places where `taken` (or `keys`) cannot be given to a command. */
  places: readonly ShortcutPlace[]
  /** The chords it stands for, when `keys` only sums them up. */
  taken?: readonly string[]
}

const digits = (modifiers: string): string[] => Array.from({ length: 9 }, (_, index) => `${modifiers}+${index + 1}`)

export function fixedShortcuts(platform: HostPlatform): FixedShortcut[] {
  const mac = platform === 'darwin'
  const mod = mac ? 'Cmd' : 'Ctrl'
  return [
    { title: 'Move, choose and close in lists, menus and dialogs', keys: ['Up', 'Down', 'Enter', 'Esc'], places: [] },
    { title: 'Step to the previous match of a search', keys: ['Shift+Enter'], places: [] },
    { title: 'Send the message', keys: ['Enter'], places: [] },
    { title: 'Bring back earlier messages in an empty message box', keys: ['Up'], places: [], keywords: 'history recall' },
    { title: 'Clear the message box, with nothing selected', keys: ['Ctrl+C'], places: ['message'] },
    { title: 'Take the suggested message, or go to the next answer', keys: ['Tab'], places: [] },
    { title: 'Pick a skill, a command or a file', keys: ['$', '/', '@'], places: [] },
    { title: 'Pick an answer in a question card', keys: [`${mod}+1–9`], taken: digits(mod), places: IN_INBOX },
    { title: 'Go up from a subagent’s conversation', keys: ['Esc'], places: [] },
    { title: 'Select several threads', keys: mac ? ['Cmd+Click', 'Ctrl+Click'] : ['Ctrl+Click'], places: [] },
    { title: 'Open and go back in the Git graph', keys: ['Right', 'Left'], places: [] },
    { title: 'Previous and next file of a diff', keys: [`${mod}+Up`, `${mod}+Down`], places: ['inbox', 'file'] },
    { title: 'Focus a terminal by its number', keys: ['Ctrl+Shift+1–9'], taken: digits('Ctrl+Shift'), places: ['terminal'], keywords: 'pane switch' },
    { title: 'Split a terminal', keys: ['Hold Ctrl'], places: [], keywords: 'pane' },
    { title: 'Move a terminal, or put it in a message', keys: ['Ctrl+Shift+Drag'], places: [], keywords: 'pane swap reference' },
    {
      title: 'Copy and paste in a terminal', keys: [`${mod}+C`, `${mod}+V`], places: ['terminal'],
      taken: ['Ctrl+C', 'Ctrl+V', 'Ctrl+Shift+C', 'Ctrl+Shift+V', 'Cmd+C', 'Cmd+V', 'Ctrl+Insert', 'Shift+Insert'],
    },
    { title: 'First and last entry of the file tree', keys: ['Home', 'End'], places: [] },
    { title: 'View a picture full screen', keys: ['Space'], places: [], keywords: 'image' },
    { title: 'Fit a picture, or show it at its own size', keys: ['0', '1'], places: [], keywords: 'image zoom' },
  ]
}

const MODIFIERS = ['Cmd', 'Ctrl', 'Alt', 'Shift'] as const
const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'NumLock', 'ScrollLock', 'Fn', 'FnLock', 'OS'])

/** A key press, as the page's KeyboardEvent (see `pressOf`) and Electron's Input both describe it. */
export interface KeyPress {
  key: string
  code?: string
  control: boolean
  meta: boolean
  alt: boolean
  shift: boolean
}

const NAMED_KEYS: Record<string, string> = {
  ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down', Escape: 'Esc', ' ': 'Space', Spacebar: 'Space',
  '+': 'Plus', '=': 'Plus', '-': 'Minus', '_': 'Minus', Return: 'Enter',
}
const CODE_KEYS: Record<string, string> = {
  Equal: 'Plus', Minus: 'Minus', NumpadAdd: 'Plus', NumpadSubtract: 'Minus', NumpadEnter: 'Enter', BracketLeft: '[', BracketRight: ']',
  Backslash: '\\', Semicolon: ';', Quote: '\'', Comma: ',', Period: '.', Slash: '/', Backquote: '`',
}

/**
 * The key of a press, without its modifiers: the letter the layout gives it, or, where that is no Latin letter, the
 * one its place has on a US keyboard (so Ctrl+F works on a Russian layout too). Null for a modifier or a key with no name.
 */
function keyName({ key, code = '', alt }: KeyPress): string | null {
  if (MODIFIER_KEYS.has(key)) return null
  if (/^F\d{1,2}$/.test(key)) return key
  const digit = /^Digit(\d)$/.exec(code)?.[1]
  if (digit) return digit
  if (NAMED_KEYS[key]) return NAMED_KEYS[key]
  if (/^[a-z]$/i.test(key)) return key.toUpperCase()
  const letter = /^Key([A-Z])$/.exec(code)?.[1]
  if (letter) return letter
  const unnamed = !key || key === 'Unidentified' || key === 'Dead' || key === 'Process'
  // Option on a Mac turns [ into a quotation mark; the key is still [.
  if (unnamed || (alt && key.length === 1)) {
    if (/^F\d{1,2}$/.test(code)) return code
    const numpad = /^Numpad(\d)$/.exec(code)?.[1]
    if (numpad) return numpad
    return CODE_KEYS[code] ?? (unnamed ? null : key.toUpperCase())
  }
  return key.length === 1 ? key.toUpperCase() : key
}

/** The modifiers held in a press, in the order they are written. */
export function heldModifiers(press: KeyPress): string[] {
  const held = { Cmd: press.meta, Ctrl: press.control, Alt: press.alt, Shift: press.shift }
  return MODIFIERS.filter((name) => held[name])
}

/** The chord a press makes, or null while only modifiers are down. */
export function chordOf(press: KeyPress): string | null {
  const key = keyName(press)
  if (key === null) return null
  // Plus needs Shift on many keyboards, and Minus and _ are one key: there, Shift is part of the key.
  const modifiers = heldModifiers(key === 'Plus' || key === 'Minus' ? { ...press, shift: false } : press)
  return [...modifiers, key].join('+')
}

function splitChord(chord: string): { modifiers: string[]; key: string } {
  const parts = chord.split('+')
  return { modifiers: parts.slice(0, -1), key: parts[parts.length - 1]! }
}

/** Whether a stored text is a chord as `chordOf` writes them. */
export function isChord(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 40) return false
  const { modifiers, key } = splitChord(value)
  return key !== '' && !/[\s\u0000-\u001f\u007f]/.test(key) &&
    modifiers.join('+') === MODIFIERS.filter((name) => modifiers.includes(name)).join('+')
}

export function defaultKeys(id: ShortcutId, platform: HostPlatform): readonly string[] {
  const item = shortcutCommand(id)
  return platform === 'darwin' ? item.macKeys : item.keys
}

export function shortcutsOverlap(left: ShortcutId, right: ShortcutId): boolean {
  const places = shortcutCommand(right).places
  return shortcutCommand(left).places.some((place) => places.includes(place))
}

/** The other command that already answers the chord somewhere this one would. */
export function shortcutOwner(id: ShortcutId, chord: string, keys: ShortcutKeys): ShortcutId | null {
  return SHORTCUT_COMMANDS.find((other) => other.id !== id && keys[other.id].includes(chord) && shortcutsOverlap(id, other.id))?.id ?? null
}

/** What is left of stored or received changes once everything that is no command or no chord is dropped. */
export function parseShortcutOverrides(value: unknown): ShortcutOverrides {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const overrides: ShortcutOverrides = {}
  for (const { id } of SHORTCUT_COMMANDS) {
    const keys: unknown = Object.hasOwn(value, id) ? (value as Record<string, unknown>)[id] : undefined
    if (Array.isArray(keys)) overrides[id] = [...new Set(keys.filter(isChord))].slice(0, MAX_SHORTCUT_KEYS)
  }
  return overrides
}

/**
 * The keys in force. A key someone chose wins over one another command comes with, so a new default in a later
 * version never takes a key away.
 */
export function resolveShortcuts(platform: HostPlatform, overrides: ShortcutOverrides): ShortcutKeys {
  const chosen = SHORTCUT_COMMANDS.filter(({ id }) => overrides[id])
  return Object.fromEntries(SHORTCUT_COMMANDS.map(({ id }) => [
    id,
    overrides[id] ?? defaultKeys(id, platform).filter((chord) =>
      !chosen.some((other) => overrides[other.id]!.includes(chord) && shortcutsOverlap(id, other.id))),
  ])) as unknown as ShortcutKeys
}

export function sameKeys(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((chord, index) => chord === right[index])
}

/** The changes to store for these keys: the commands that differ from what they come with. */
export function shortcutOverrides(platform: HostPlatform, keys: ShortcutKeys): ShortcutOverrides {
  return Object.fromEntries(SHORTCUT_COMMANDS.flatMap(({ id }) =>
    sameKeys(keys[id], defaultKeys(id, platform)) ? [] : [[id, keys[id]]]))
}

const EDITING_KEYS = ['Left', 'Right', 'Home', 'End', 'Backspace', 'Delete']

/** Why a chord cannot be given to a command, in a short sentence, or null when it can. */
export function refuseChord(id: ShortcutId, chord: string, platform: HostPlatform): string | null {
  const item = shortcutCommand(id)
  const mac = platform === 'darwin'
  const { modifiers, key } = splitChord(chord)
  const only = modifiers.length === 1 ? modifiers[0] : null
  const shown = formatChord(chord, platform)
  if (key === 'Esc') return 'Esc always closes or cancels.'
  if (!mac && modifiers.includes('Cmd')) return 'The system keeps the Windows key for itself.'
  if (mac ? modifiers.includes('Cmd') && ['Q', 'H', 'M', 'Tab', 'Space'].includes(key) : only === 'Alt' && ['F4', 'Tab', 'Space'].includes(key)) {
    return `The system keeps ${shown} for itself.`
  }
  if (!mac && modifiers.includes('Ctrl') && modifiers.includes('Alt')) return 'Ctrl+Alt types characters on many keyboards.'
  const main = mac ? 'Cmd' : 'Ctrl'
  if (only === main && ['C', 'V', 'X', 'A', 'Z', ...(mac ? [] : ['Y']), ...EDITING_KEYS].includes(key)) return `${shown} is needed for editing text.`
  if (mac && only === 'Alt' && EDITING_KEYS.includes(key) && item.places.some((place) => place !== 'browser')) return `${shown} is needed for editing text.`
  if (!modifiers.some((name) => name !== 'Shift') && !/^F\d+$/.test(key)) {
    const letter = item.letter && modifiers.length === 0 && /^[^\d]$/.test(key)
    const shift = item.shift && only === 'Shift' && (key === 'Enter' || key === 'Tab')
    if (!letter && !shift) return mac ? 'Add ⌘, ⌃ or ⌥, or use an F-key.' : 'Add Ctrl or Alt, or use an F-key.'
  }
  const fixed = fixedShortcuts(platform).find((entry) =>
    (entry.taken ?? entry.keys).includes(chord) && entry.places.some((place) => item.places.includes(place)))
  return fixed ? `${shown} is fixed: ${fixed.title.charAt(0).toLowerCase()}${fixed.title.slice(1)}.` : null
}

const SHELL_KEYS: Record<string, string> = {
  B: 'moves back a letter', D: 'ends the shell', E: 'goes to the end of the line', G: 'cancels a search', K: 'deletes to the end of the line',
  L: 'clears the screen', N: 'brings back the next command', P: 'brings back the previous command', Q: 'resumes the output',
  R: 'searches earlier commands', S: 'pauses the output', T: 'swaps two letters', U: 'deletes the line', W: 'deletes a word',
}

/** What a terminal loses while a command has this chord, or null when it loses nothing a shell is known to use. */
export function terminalLoss(id: ShortcutId, chord: string, platform: HostPlatform): string | null {
  if (!shortcutCommand(id).places.includes('terminal') || defaultKeys(id, platform).includes(chord)) return null
  // The terminal's own commands are pressed there on purpose; only what a program would have done is worth a word.
  const { modifiers, key } = splitChord(chord)
  if (modifiers.length !== 1 || key.length !== 1) return null
  const shown = formatChord(chord, platform)
  if (modifiers[0] === 'Ctrl' && SHELL_KEYS[key]) return `In a terminal, ${shown} no longer ${SHELL_KEYS[key]}.`
  if (modifiers[0] === 'Ctrl' || (modifiers[0] === 'Alt' && platform !== 'darwin')) return `Programs in a terminal no longer get ${shown}.`
  return null
}

const MAC_SYMBOLS: Record<string, string> = { Cmd: '⌘', Ctrl: '⌃', Alt: '⌥', Shift: '⇧' }
const KEY_SYMBOLS: Record<string, string> = { Left: '←', Right: '→', Up: '↑', Down: '↓', Plus: '+', Minus: '−' }

/** A chord as the caps to draw, one text each. */
export function chordCaps(chord: string, platform: HostPlatform): string[] {
  if (chord.startsWith('Hold ')) return ['Hold', ...chordCaps(chord.slice(5), platform)]
  return chord.split('+').map((part) => (platform === 'darwin' ? MAC_SYMBOLS[part] : undefined) ?? KEY_SYMBOLS[part] ?? part)
}

/** A chord as text, for a tooltip: Ctrl+Shift+F, or ⌘⇧F on a Mac. */
export function formatChord(chord: string, platform: HostPlatform): string {
  if (platform !== 'darwin') return chord
  const caps = chordCaps(chord, platform)
  const key = caps[caps.length - 1]!
  // A named key stands apart from the symbols; a single character runs on.
  return caps.slice(0, -1).join('') + (caps.length > 1 && key.length > 1 ? ' ' : '') + key
}

/** A chord as the `aria-keyshortcuts` attribute writes it. */
export function ariaChord(chord: string): string {
  const names: Record<string, string> = { Cmd: 'Meta', Ctrl: 'Control', Left: 'ArrowLeft', Right: 'ArrowRight', Up: 'ArrowUp', Down: 'ArrowDown', Esc: 'Escape', Minus: '-' }
  return chord.split('+').map((part) => names[part] ?? part).join('+')
}
