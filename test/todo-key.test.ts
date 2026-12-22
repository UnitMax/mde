import { describe, expect, it } from 'vitest'
import { TodoKey } from '../src/main/todo-key'
import { ShortcutKeys } from '../src/main/shortcut-keys'

const key = { type: 'keyDown', key: 'F7', code: 'F7', control: false, meta: false, alt: false, shift: false, isAutoRepeat: false }

/** The answer to a press while the renderer says the key is wanted, or not. */
function answer(input: Parameters<TodoKey['action']>[0], active: boolean): ReturnType<TodoKey['action']> {
  const keys = new TodoKey(new ShortcutKeys('win32'))
  keys.setActive(active)
  return keys.action(input)
}

describe('TodoKey presses', () => {
  it('shows and hides To Do on F7', () => {
    expect(answer(key, true)).toBe('toggle')
  })

  it('reads the physical key when the key name is not reported', () => {
    expect(answer({ ...key, key: 'Unidentified', code: 'F7' }, true)).toBe('toggle')
  })

  it('leaves the key alone until the renderer is ready', () => {
    expect(answer(key, false)).toBeNull()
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
    ['F2, which renames', { key: 'F2', code: 'F2' }],
    ['F5, which reloads a browser page', { key: 'F5', code: 'F5' }],
    ['F6, which is the shell\'s', { key: 'F6', code: 'F6' }],
    ['F8, which is the shell\'s', { key: 'F8', code: 'F8' }],
    ['F9, which is the message box', { key: 'F9', code: 'F9' }],
  ])('ignores %s', (_name, change) => {
    expect(answer({ ...key, ...change }, true)).toBeNull()
  })
})

describe('TodoKey', () => {
  it('answers only while the renderer says it is active', () => {
    const todoKey = new TodoKey(new ShortcutKeys('win32'))
    expect(todoKey.action(key)).toBeNull()
    todoKey.setActive(true)
    expect(todoKey.action(key)).toBe('toggle')
    todoKey.setActive(false)
    expect(todoKey.action(key)).toBeNull()
  })
})
