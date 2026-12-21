import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ShortcutKeys } from '../src/main/shortcut-keys'
import {
  ariaChord, chordCaps, chordOf, defaultKeys, fixedShortcuts, formatChord, isChord, parseShortcutOverrides, refuseChord, resolveShortcuts,
  SHORTCUT_COMMANDS, SHORTCUT_GROUPS, shortcutOverrides, shortcutOwner, terminalLoss, type KeyPress,
} from '../src/shared/shortcuts'

const press = (key: string, code: string, held = ''): KeyPress => ({
  key, code, control: held.includes('c'), meta: held.includes('m'), alt: held.includes('a'), shift: held.includes('s'),
})
const PLATFORMS = ['win32', 'darwin'] as const

describe('the list of shortcuts', () => {
  it('has unique ids, a known group and a place for each, and no key it would refuse itself', () => {
    expect(new Set(SHORTCUT_COMMANDS.map((command) => command.id)).size).toBe(SHORTCUT_COMMANDS.length)
    for (const command of SHORTCUT_COMMANDS) {
      expect(SHORTCUT_GROUPS.some((group) => group.id === command.group)).toBe(true)
      expect(command.places.length).toBeGreaterThan(0)
      for (const platform of PLATFORMS) {
        for (const chord of defaultKeys(command.id, platform)) {
          expect(isChord(chord), chord).toBe(true)
          expect(refuseChord(command.id, chord, platform), `${platform} ${command.id} ${chord}`).toBeNull()
        }
      }
    }
  })

  it('never gives one key to two commands that can both be reached', () => {
    for (const platform of PLATFORMS) {
      const keys = resolveShortcuts(platform, {})
      for (const { id } of SHORTCUT_COMMANDS) for (const chord of keys[id]) expect(shortcutOwner(id, chord, keys), `${platform} ${id} ${chord}`).toBeNull()
    }
  })

  it('is the only place in the source that spells out a key which can be changed', () => {
    const files = (folder: string): string[] => readdirSync(folder, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory() ? files(join(folder, entry.name)) : /\.tsx?$/.test(entry.name) ? [join(folder, entry.name)] : [])
    const fixed = new Set(['Ctrl+C', 'Shift+Enter', 'Ctrl+Up', 'Ctrl+Down', 'Ctrl+↑', 'Ctrl+↓'])
    const found = files('src').filter((file) => !file.endsWith(join('shared', 'shortcuts.ts'))).flatMap((file) =>
      readFileSync(file, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ''))
        .split(/\r?\n/)
        .flatMap((line, index) => (line.replace(/(^|\s)\/\/.*$/, '').match(/\b(?:(?:Ctrl|Cmd|Alt|Shift)\+)+[A-Z0-9↑↓[\]][A-Za-z]*|[⌘⌃⌥][^\s'"`]|\bF(?:[2-9]|1[0-2])\b/g) ?? [])
          .filter((key) => !fixed.has(key))
          .map((key) => `${file}:${index + 1} ${key}`)))
    expect(found).toEqual([])
  })
})

describe('chordOf', () => {
  it('writes modifiers in one order and the key once', () => {
    expect(chordOf(press('F', 'KeyF', 'cs'))).toBe('Ctrl+Shift+F')
    expect(chordOf(press('f', 'KeyF', 'ms'))).toBe('Cmd+Shift+F')
    expect(chordOf(press('ArrowLeft', 'ArrowLeft', 'a'))).toBe('Alt+Left')
    expect(chordOf(press('Enter', 'NumpadEnter', 'c'))).toBe('Ctrl+Enter')
    expect(chordOf(press('q', 'KeyQ'))).toBe('Q')
    expect(chordOf(press('Control', 'ControlLeft', 'c'))).toBeNull()
  })

  it('follows the layout for Latin letters and the place of the key for others', () => {
    // Dvorak: the key labelled P sits where a US keyboard has R.
    expect(chordOf(press('p', 'KeyR', 'c'))).toBe('Ctrl+P')
    expect(chordOf(press('а', 'KeyF', 'c'))).toBe('Ctrl+F')
    // Shift+1 is ! or something else, and still the 1 key.
    expect(chordOf(press('!', 'Digit1', 'cs'))).toBe('Ctrl+Shift+1')
    // Option on a Mac types another character.
    expect(chordOf(press('å', 'KeyA', 'a'))).toBe('Alt+A')
    expect(chordOf(press('“', 'BracketLeft', 'a'))).toBe('Alt+[')
  })

  it('reads plus and minus however the keyboard makes them', () => {
    for (const plus of [press('+', 'Equal', 'cs'), press('=', 'Equal', 'c'), press('+', 'BracketRight', 'c'), press('+', 'NumpadAdd', 'c')]) {
      expect(chordOf(plus)).toBe('Ctrl+Plus')
    }
    expect(chordOf(press('_', 'Minus', 'cs'))).toBe('Ctrl+Minus')
  })
})

describe('changed keys', () => {
  it('keeps only what differs, and drops what is no command or no chord', () => {
    const keys = { ...resolveShortcuts('win32', {}), find: ['Ctrl+E'], quote: [] }
    expect(shortcutOverrides('win32', keys)).toEqual({ find: ['Ctrl+E'], quote: [] })
    expect(parseShortcutOverrides({ find: ['Ctrl+E', 'Shift+Ctrl+E', 3], nothing: ['Ctrl+E'], quote: 'Q' })).toEqual({ find: ['Ctrl+E'] })
    expect(parseShortcutOverrides(null)).toEqual({})
    expect(parseShortcutOverrides([])).toEqual({})
  })

  it('lets a chosen key win over one another command comes with', () => {
    const keys = resolveShortcuts('win32', { switcher: ['Ctrl+P'] })
    expect(keys.switcher).toEqual(['Ctrl+P'])
    expect(keys['go-to-file']).toEqual([])
  })
})

describe('refuseChord', () => {
  it('keeps the keys of the system, of text editing and of typing', () => {
    expect(refuseChord('find', 'Alt+F4', 'win32')).toContain('system')
    expect(refuseChord('find', 'Cmd+K', 'win32')).toContain('Windows key')
    expect(refuseChord('find', 'Cmd+Q', 'darwin')).toContain('⌘Q')
    expect(refuseChord('find', 'Ctrl+C', 'win32')).toContain('editing')
    expect(refuseChord('find', 'Ctrl+Alt+E', 'win32')).toContain('types characters')
    expect(refuseChord('find', 'Ctrl+Alt+E', 'darwin')).toBeNull()
    expect(refuseChord('find', 'K', 'win32')).toContain('Add Ctrl or Alt')
    expect(refuseChord('find', 'Shift+K', 'win32')).toContain('Add Ctrl or Alt')
    expect(refuseChord('find', 'Shift+Tab', 'win32')).toContain('Add Ctrl or Alt')
    expect(refuseChord('find', 'Ctrl+Esc', 'win32')).toContain('Esc')
  })

  it('allows what the command is made for, F-keys and free chords', () => {
    expect(refuseChord('quote', 'R', 'win32')).toBeNull()
    expect(refuseChord('next-agent', 'Shift+Tab', 'win32')).toBeNull()
    expect(refuseChord('find', 'F3', 'win32')).toBeNull()
    expect(refuseChord('find', 'Shift+F3', 'win32')).toBeNull()
    expect(refuseChord('find', 'Ctrl+K', 'win32')).toBeNull()
  })

  it('keeps fixed keys where they work, and only there', () => {
    expect(refuseChord('terminal-fullscreen', 'Ctrl+Shift+3', 'win32')).toContain('fixed: focus a terminal by its number')
    expect(refuseChord('new-thread', 'Ctrl+3', 'win32')).toContain('question card')
    expect(refuseChord('browser-reload', 'Ctrl+3', 'win32')).toBeNull()
    expect(fixedShortcuts('darwin').some((entry) => entry.keys.includes('Cmd+1–9'))).toBe(true)
  })
})

describe('terminalLoss', () => {
  it('says what a terminal loses, only for a key someone chose that works there', () => {
    expect(terminalLoss('new-thread', 'Ctrl+R', 'win32')).toBe('In a terminal, Ctrl+R no longer searches earlier commands.')
    expect(terminalLoss('new-thread', 'Alt+B', 'win32')).toBe('Programs in a terminal no longer get Alt+B.')
    expect(terminalLoss('new-thread', 'Ctrl+N', 'win32')).toBeNull()
    expect(terminalLoss('new-thread', 'Ctrl+Shift+R', 'win32')).toBeNull()
    expect(terminalLoss('go-to-file', 'Ctrl+R', 'win32')).toBeNull()
  })
})

describe('how a chord is written', () => {
  it('uses words on Windows and symbols on a Mac', () => {
    expect(formatChord('Ctrl+Shift+F', 'win32')).toBe('Ctrl+Shift+F')
    expect(formatChord('Cmd+Shift+F', 'darwin')).toBe('⌘⇧F')
    expect(formatChord('Ctrl+Shift+Enter', 'darwin')).toBe('⌃⇧ Enter')
    expect(formatChord('F9', 'darwin')).toBe('F9')
    expect(chordCaps('Alt+Left', 'win32')).toEqual(['Alt', '←'])
    expect(chordCaps('Hold Ctrl', 'win32')).toEqual(['Hold', 'Ctrl'])
    expect(ariaChord('Ctrl+Alt+Left')).toBe('Control+Alt+ArrowLeft')
  })
})

describe('the keys the main process catches', () => {
  const input = (key: string, code: string, held = '') => ({ type: 'keyDown', ...press(key, code, held) })

  it('follow the changes, and none does anything while a shortcut is recorded', () => {
    const keys = new ShortcutKeys('win32')
    expect(keys.find(input('F9', 'F9'), ['focus-message'])).toBe('focus-message')
    keys.setOverrides({ 'focus-message': ['Ctrl+Shift+Space'] })
    expect(keys.find(input('F9', 'F9'), ['focus-message'])).toBeNull()
    expect(keys.find(input(' ', 'Space', 'cs'), ['focus-message'])).toBe('focus-message')
    keys.setRecording(true)
    expect(keys.find(input(' ', 'Space', 'cs'), ['focus-message'])).toBeNull()
    expect(keys.overridesMenu(input('w', 'KeyW', 'c'))).toBe(true)
  })

  it('leave the window menu its keys unless the page has a command on them', () => {
    const keys = new ShortcutKeys('win32')
    // Caught by the main process where they apply; elsewhere F11 is full screen and Ctrl+W closes the window.
    expect(keys.overridesMenu(input('F11', 'F11'))).toBe(false)
    expect(keys.overridesMenu(input('w', 'KeyW', 'c'))).toBe(false)
    keys.setOverrides({ 'new-thread': ['Ctrl+W'] })
    expect(keys.overridesMenu(input('w', 'KeyW', 'c'))).toBe(true)
  })

  it('know a key a page lost, which must not fall through to the window menu', () => {
    const keys = new ShortcutKeys('win32')
    expect(keys.retired(input('r', 'KeyR', 'c'), ['browser-reload'])).toBe(false)
    keys.setOverrides({ 'browser-reload': ['F5'] })
    expect(keys.retired(input('r', 'KeyR', 'c'), ['browser-reload'])).toBe(true)
  })
})
