import { describe, expect, it } from 'vitest'
import { ComposerKey } from '../src/main/composer-key'
import { ShortcutKeys } from '../src/main/shortcut-keys'

const key = { type: 'keyDown', key: 'F9', code: 'F9', control: false, meta: false, alt: false, shift: false, isAutoRepeat: false }

/** The answer to a press while the renderer says the key is wanted, or not. */
function answer(input: Parameters<ComposerKey['action']>[0], active: boolean): ReturnType<ComposerKey['action']> {
  const keys = new ComposerKey(new ShortcutKeys('win32'))
  keys.setActive(active)
  return keys.action(input)
}

describe('ComposerKey presses', () => {
  it('puts the keyboard in the message box on F9 while the Inbox is on screen', () => {
    expect(answer(key, true)).toBe('focus')
    expect(answer({ ...key, key: 'Unidentified' }, true)).toBe('focus')
  })

  it('switches the sidebar on F10 while the Inbox is on screen', () => {
    expect(answer({ ...key, key: 'F10', code: 'F10' }, true)).toBe('sidebar')
    expect(answer({ ...key, key: 'Unidentified', code: 'F10' }, true)).toBe('sidebar')
    expect(answer({ ...key, key: 'F10', code: 'F10', isAutoRepeat: true }, true)).toBe('ignore')
    expect(answer({ ...key, key: 'F10', code: 'F10', shift: true }, true)).toBeNull()
  })

  it('leaves F9 and F10 alone outside the Inbox', () => {
    expect(answer(key, false)).toBeNull()
    expect(answer({ ...key, key: 'F10', code: 'F10' }, false)).toBeNull()
  })

  it('swallows auto-repeat so a held key never reaches a shell', () => {
    expect(answer({ ...key, isAutoRepeat: true }, true)).toBe('ignore')
  })

  it.each([
    ['key release', { type: 'keyUp' }],
    ['Ctrl', { control: true }],
    ['Shift', { shift: true }],
    ['Alt', { alt: true }],
    ['Meta', { meta: true }],
    ['F11, which is the terminal', { key: 'F11', code: 'F11' }],
    ['a letter', { key: 'q', code: 'KeyQ' }],
  ])('ignores %s', (_name, change) => {
    expect(answer({ ...key, ...change }, true)).toBeNull()
  })
})

describe('ComposerKey', () => {
  it('follows what the renderer last said', () => {
    const composer = new ComposerKey(new ShortcutKeys('win32'))
    expect(composer.action(key)).toBeNull()
    composer.setActive(true)
    expect(composer.action(key)).toBe('focus')
    composer.setActive(false)
    expect(composer.action(key)).toBeNull()
  })
})
