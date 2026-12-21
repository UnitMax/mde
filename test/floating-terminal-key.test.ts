import { describe, expect, it } from 'vitest'
import { FloatingTerminalKey } from '../src/main/floating-terminal-key'
import { ShortcutKeys } from '../src/main/shortcut-keys'

const key = { type: 'keyDown', key: 'F11', code: 'F11', control: false, meta: false, alt: false, shift: false, isAutoRepeat: false }

/** The answer to a press while the renderer says the key is wanted, or not. */
function answer(input: Parameters<FloatingTerminalKey['action']>[0], active: boolean): ReturnType<FloatingTerminalKey['action']> {
  const keys = new FloatingTerminalKey(new ShortcutKeys('win32'))
  keys.setActive(active)
  return keys.action(input)
}

describe('FloatingTerminalKey presses', () => {
  it('toggles on a fresh F11 press while the terminal floats', () => {
    expect(answer(key, true)).toBe('toggle')
    expect(answer({ ...key, key: 'Unidentified' }, true)).toBe('toggle')
  })

  it('leaves F11 alone while there is no floating terminal, so it keeps putting the window in full screen', () => {
    expect(answer(key, false)).toBeNull()
    expect(answer({ ...key, isAutoRepeat: true }, false)).toBeNull()
  })

  it('swallows auto-repeat so a held key neither flickers the window nor reaches the shell', () => {
    expect(answer({ ...key, isAutoRepeat: true }, true)).toBe('ignore')
  })

  it.each([
    ['key release', { type: 'keyUp' }],
    ['Ctrl', { control: true }],
    ['Shift', { shift: true }],
    ['Alt', { alt: true }],
    ['Meta', { meta: true }],
    ['a letter', { key: 'f', code: 'KeyF' }],
  ])('ignores %s', (_name, change) => {
    expect(answer({ ...key, ...change }, true)).toBeNull()
  })
})

describe('FloatingTerminalKey', () => {
  it('follows what the renderer last said', () => {
    const floating = new FloatingTerminalKey(new ShortcutKeys('win32'))
    expect(floating.action(key)).toBeNull()
    floating.setActive(true)
    expect(floating.action(key)).toBe('toggle')
    floating.setActive(false)
    expect(floating.action(key)).toBeNull()
  })
})
