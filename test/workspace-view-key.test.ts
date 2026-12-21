import { describe, expect, it } from 'vitest'
import { WorkspaceViewKey } from '../src/main/workspace-view-key'
import { ShortcutKeys } from '../src/main/shortcut-keys'

const key = { type: 'keyDown', key: 'F6', code: 'F6', control: false, meta: false, alt: false, shift: false, isAutoRepeat: false }

/** The answer to a press while the renderer says the key is wanted, or not. */
function answer(input: Parameters<WorkspaceViewKey['action']>[0], active: boolean): ReturnType<WorkspaceViewKey['action']> {
  const keys = new WorkspaceViewKey(new ShortcutKeys('win32'))
  keys.setActive(active)
  return keys.action(input)
}

describe('WorkspaceViewKey presses', () => {
  it('opens Sessions, To Do and the Inbox on F6, F7 and F8', () => {
    expect(answer(key, true)).toBe('sessions')
    expect(answer({ ...key, key: 'F7', code: 'F7' }, true)).toBe('todo')
    expect(answer({ ...key, key: 'F8', code: 'F8' }, true)).toBe('inbox')
  })

  it('reads the physical key when the key name is not reported', () => {
    expect(answer({ ...key, key: 'Unidentified', code: 'F8' }, true)).toBe('inbox')
  })

  it('leaves the keys alone until the renderer is ready', () => {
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
    ['F9, which is the message box', { key: 'F9', code: 'F9' }],
  ])('ignores %s', (_name, change) => {
    expect(answer({ ...key, ...change }, true)).toBeNull()
  })
})

describe('WorkspaceViewKey', () => {
  it('answers only while the renderer says it is active', () => {
    const viewKey = new WorkspaceViewKey(new ShortcutKeys('win32'))
    expect(viewKey.action(key)).toBeNull()
    viewKey.setActive(true)
    expect(viewKey.action(key)).toBe('sessions')
    viewKey.setActive(false)
    expect(viewKey.action(key)).toBeNull()
  })
})
