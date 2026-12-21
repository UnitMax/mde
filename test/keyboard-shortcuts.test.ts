// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KeyboardShortcutsSettings, ResetShortcuts, ShortcutNotice } from '../src/renderer/components/KeyboardShortcutsSettings'
import { useShortcutEditor } from '../src/renderer/store/shortcut-editor'
import { isShortcut, SHORTCUTS_STORAGE_KEY, useShortcutLabel, useShortcuts } from '../src/renderer/store/shortcuts'
import { useWorkspace } from '../src/renderer/store/workspace'
import { SHORTCUT_COMMANDS, SHORTCUT_GROUPS, type ShortcutId } from '../src/shared/shortcuts'

let root: Root
let container: HTMLDivElement
const api = { set: vi.fn(async () => undefined), setRecording: vi.fn(async () => undefined) }

const q = (testId: string, inside: ParentNode = document): HTMLElement | null => inside.querySelector(`[data-testid="${testId}"]`)
const row = (id: ShortcutId): HTMLElement => q(`keyboard-shortcut-row-${id}`)!
const rows = (): string[] => Array.from(document.querySelectorAll('[data-testid^="keyboard-shortcut-row-"]'))
  .map((element) => element.getAttribute('data-testid')!.slice('keyboard-shortcut-row-'.length))
const caps = (id: ShortcutId): string => Array.from(q(`keyboard-shortcut-keys-${id}`)!.querySelectorAll('kbd')).map((cap) => cap.textContent).join(' ')
const click = (element: Element | null): void => act(() => (element as HTMLElement).click())
const chip = (id: ShortcutId, index = 0): HTMLElement => row(id).querySelectorAll<HTMLElement>('[data-shortcut-key]')[index]!

function key(type: 'keydown' | 'keyup', init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init })
  act(() => { (document.activeElement ?? document.body).dispatchEvent(event) })
  return event
}
/** A whole press: down and up again. */
function press(init: KeyboardEventInit): void {
  key('keydown', init)
  key('keyup', { key: init.key })
}
const ctrl = (letter: string): KeyboardEventInit => ({ key: letter, code: `Key${letter.toUpperCase()}`, ctrlKey: true })

function Tooltip(): JSX.Element {
  return createElement('span', { 'data-testid': 'tooltip' }, `New thread${useShortcutLabel('new-thread').hint}`)
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  localStorage.clear()
  Object.assign(window, { api: { shortcuts: api } })
  useWorkspace.setState({ platform: { platform: 'win32', isWindows: true } })
  useShortcuts.setState({ overrides: {}, recording: false })
  useShortcutEditor.getState().clear()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  act(() => root.render(createElement('div', null,
    createElement(ResetShortcuts), createElement(KeyboardShortcutsSettings, { escapeExitsFullscreen: true }), createElement(ShortcutNotice), createElement(Tooltip))))
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('the keyboard shortcuts page', () => {
  it('lists every command in its group, with nothing to reset at first', () => {
    expect(rows().sort()).toEqual(SHORTCUT_COMMANDS.map((command) => command.id).sort())
    expect(Array.from(container.querySelectorAll('h3')).map((heading) => heading.textContent)).toEqual(SHORTCUT_GROUPS.map((group) => group.label))
    expect(caps('search-threads')).toBe('Ctrl Shift F')
    expect(caps('back')).toBe('Alt ←')
    expect(q('shortcuts-reset-all')).toBeNull()
    expect(q('shortcuts-changed')).toBeNull()
  })

  it('uses Mac symbols on a Mac', () => {
    act(() => useWorkspace.setState({ platform: { platform: 'darwin', isWindows: false } }))
    expect(caps('search-threads')).toBe('⌘ ⇧ F')
    expect(q('tooltip')?.textContent).toBe('New thread (⌃N)')
  })

  it('takes the next keys pressed, everywhere at once, and keeps them', () => {
    click(chip('new-thread'))
    expect(row('new-thread').textContent).toContain('Press keys')
    expect(api.setRecording).toHaveBeenLastCalledWith(true)
    // The modifiers show while they are held.
    key('keydown', { key: 'Control', ctrlKey: true })
    expect(caps('new-thread')).toBe('Ctrl')
    key('keydown', ctrl('k'))
    expect(caps('new-thread')).toBe('Ctrl K')
    expect(q('tooltip')?.textContent).toBe('New thread (Ctrl+K)')
    expect(api.set).toHaveBeenLastCalledWith({ 'new-thread': ['Ctrl+K'] })
    expect(JSON.parse(localStorage.getItem(SHORTCUTS_STORAGE_KEY)!)).toEqual({ 'new-thread': ['Ctrl+K'] })
    // Still held: the repeats must not set off the shortcut that was just made.
    const repeat = key('keydown', { ...ctrl('k'), repeat: true })
    expect(repeat.defaultPrevented).toBe(true)
    expect(isShortcut(new KeyboardEvent('keydown', ctrl('k')), 'new-thread')).toBe(false)
    key('keyup', { key: 'k' })
    expect(api.setRecording).toHaveBeenLastCalledWith(false)
    expect(isShortcut(new KeyboardEvent('keydown', ctrl('k')), 'new-thread')).toBe(true)
    expect(isShortcut(new KeyboardEvent('keydown', ctrl('n')), 'new-thread')).toBe(false)
    expect(document.activeElement).toBe(chip('new-thread'))
  })

  it('says why keys cannot be used and goes on waiting; Esc leaves everything as it was', () => {
    click(chip('new-thread'))
    press({ key: 'k', code: 'KeyK' })
    expect(q('shortcut-recording-hint')?.textContent).toContain('Add Ctrl or Alt')
    press(ctrl('c'))
    expect(q('shortcut-recording-hint')?.textContent).toContain('needed for editing text')
    const escape = key('keydown', { key: 'Escape' })
    expect(escape.defaultPrevented).toBe(true)
    key('keyup', { key: 'Escape' })
    expect(caps('new-thread')).toBe('Ctrl N')
    expect(api.set).not.toHaveBeenCalled()
    expect(useShortcuts.getState().recording).toBe(false)
  })

  it('stops recording when something else is clicked, or when the page goes', () => {
    click(chip('new-thread'))
    act(() => { document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })) })
    expect(row('new-thread').textContent).not.toContain('Press keys')
    expect(useShortcuts.getState().recording).toBe(false)
    click(chip('new-thread'))
    expect(useShortcuts.getState().recording).toBe(true)
    act(() => root.render(createElement('div')))
    expect(useShortcuts.getState().recording).toBe(false)
    expect(useShortcutEditor.getState().target).toBeNull()
  })

  it('swaps a taken key, and undoes it', () => {
    click(chip('switcher'))
    press(ctrl('p'))
    expect(q('shortcut-clash')?.textContent).toContain('Go to file')
    expect(q('shortcut-clash')?.textContent).toContain('Swap gives it Ctrl+O. Replace leaves it without a shortcut.')
    expect(caps('switcher')).toContain('Ctrl O')
    expect(document.activeElement).toBe(q('shortcut-swap'))
    click(q('shortcut-swap'))
    expect([caps('switcher'), caps('go-to-file')]).toEqual(['Ctrl P', 'Ctrl O'])
    expect(q('shortcut-notice')?.textContent).toContain('Swapped with Go to file')
    click(q('shortcut-undo'))
    expect([caps('switcher'), caps('go-to-file')]).toEqual(['Ctrl O', 'Ctrl P'])
    expect(useShortcuts.getState().overrides).toEqual({})
  })

  it('takes a key over, and asks again when the other wants it back', () => {
    click(chip('switcher'))
    press(ctrl('p'))
    click(q('shortcut-replace'))
    expect(caps('switcher')).toBe('Ctrl P')
    expect(row('go-to-file').textContent).toContain('Not set')
    click(q('shortcut-reset', row('go-to-file')))
    expect(q('shortcut-clash', row('go-to-file'))?.textContent).toContain('Switch session or thread')
    // It has nothing to give in return.
    expect(q('shortcut-swap')).toBeNull()
    act(() => { expect(useShortcutEditor.getState().escape()).toBe(true) })
    expect(q('shortcut-clash')).toBeNull()
    expect(useShortcutEditor.getState().escape()).toBe(false)
  })

  it('lets commands that never meet share a key', () => {
    click(chip('terminal-newline'))
    press({ key: 's', code: 'KeyS', ctrlKey: true })
    expect(q('shortcut-clash')).toBeNull()
    expect(caps('terminal-newline')).toBe('Ctrl S')
  })

  it('adds a second key, removes one, and resets one command or all', () => {
    click(q('shortcut-add', row('new-thread')))
    press({ key: 'F3', code: 'F3' })
    expect(caps('new-thread')).toBe('Ctrl N F3')
    click(chip('new-thread'))
    press({ key: 'Backspace', code: 'Backspace' })
    expect(caps('new-thread')).toBe('F3')
    expect(q('shortcut-notice')?.textContent).toContain('Removed Ctrl+N from New thread')
    click(q('shortcut-reset', row('new-thread')))
    expect(caps('new-thread')).toBe('Ctrl N')
    click(chip('zoom-reset'))
    press({ key: 'F4', code: 'F4' })
    click(chip('quote'))
    press({ key: 'r', code: 'KeyR' })
    expect(q('shortcuts-changed')?.textContent).toBe('Changed 2')
    click(q('shortcuts-changed'))
    expect(rows()).toEqual(['zoom-reset', 'quote'])
    click(q('shortcuts-reset-all'))
    expect(useShortcuts.getState().overrides).toEqual({})
    expect(rows()).toHaveLength(SHORTCUT_COMMANDS.length)
    expect(q('shortcut-notice')?.textContent).toContain('Reset 2 shortcuts')
  })
  it('warns of what a terminal loses', () => {
    click(chip('new-thread'))
    press(ctrl('r'))
    expect(q('shortcut-terminal-loss', row('new-thread'))?.textContent).toBe('In a terminal, Ctrl+R no longer searches earlier commands.')
  })

  it('finds commands by words and by pressing their keys', () => {
    const search = q('keyboard-shortcuts-search') as HTMLInputElement
    const type = (value: string): void => act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(search, value)
      search.dispatchEvent(new Event('input', { bubbles: true }))
    })
    type('fullscreen')
    expect(rows()).toContain('terminal-fullscreen')
    expect(rows()).not.toContain('find')
    type('zzzz')
    expect(rows()).toEqual([])
    expect(q('keyboard-shortcuts-empty')?.textContent).toContain('zzzz')
    click(q('shortcut-lookup'))
    expect(q('shortcut-lookup-field')?.textContent).toBe('Press the keys to look up')
    press({ key: 'Enter', code: 'Enter', ctrlKey: true })
    expect(rows()).toEqual(['send-background', 'terminal-newline', 'save-task'])
    click(q('shortcut-lookup-field'))
    press(ctrl('k'))
    expect(q('keyboard-shortcuts-empty')?.textContent).toBe('Nothing uses Ctrl+K. It is free.')
    // A fixed key is found too.
    click(q('shortcut-lookup-field'))
    press({ key: '#', code: 'Digit3', ctrlKey: true, shiftKey: true })
    expect(q('fixed-shortcut')?.textContent).toContain('Focus a terminal by its number')
    click(q('shortcut-lookup'))
    expect(rows()).toHaveLength(SHORTCUT_COMMANDS.length)
  })
})
