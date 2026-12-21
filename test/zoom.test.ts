import { describe, expect, it } from 'vitest'
import {
  adjustZoomFactor,
  DEFAULT_ZOOM_FACTOR,
  getZoomAction,
  MAX_ZOOM_FACTOR,
  MIN_ZOOM_FACTOR
} from '../src/main/zoom'
import { ShortcutKeys } from '../src/main/shortcut-keys'

const windows = new ShortcutKeys('win32')
const mac = new ShortcutKeys('darwin')

function input(overrides: Partial<Parameters<typeof getZoomAction>[0]> = {}) {
  return {
    type: 'keyDown',
    key: '',
    code: '',
    control: true,
    meta: false,
    alt: false,
    shift: false,
    ...overrides
  }
}

describe('getZoomAction', () => {
  it('recognises control plus and minus in browser keyboard events', () => {
    expect(getZoomAction(input({ key: '+' }), windows)).toBe('in')
    expect(getZoomAction(input({ key: '=' }), windows)).toBe('in')
    expect(getZoomAction(input({ code: 'Equal' }), windows)).toBe('in')
    expect(getZoomAction(input({ key: '-' }), windows)).toBe('out')
    expect(getZoomAction(input({ key: '_' }), windows)).toBe('out')
    expect(getZoomAction(input({ code: 'Minus' }), windows)).toBe('out')
  })

  it('recognises the numeric keypad and reset shortcuts', () => {
    expect(getZoomAction(input({ code: 'NumpadAdd' }), windows)).toBe('in')
    expect(getZoomAction(input({ code: 'NumpadSubtract' }), windows)).toBe('out')
    expect(getZoomAction(input({ key: '0' }), windows)).toBe('reset')
    expect(getZoomAction(input({ code: 'Numpad0' }), windows)).toBe('reset')
  })

  it('supports command on macOS and ignores unrelated modifiers/events', () => {
    expect(getZoomAction(input({ control: false, meta: true, key: '+' }), mac)).toBe('in')
    expect(getZoomAction(input({ key: '+', shift: true }), windows)).toBe('in')
    expect(getZoomAction(input({ key: '+', alt: true }), windows)).toBeNull()
    expect(getZoomAction(input({ key: '+', type: 'keyUp' }), windows)).toBeNull()
    expect(getZoomAction(input({ key: 'a' }), windows)).toBeNull()
  })
})

describe('adjustZoomFactor', () => {
  it('changes zoom in ten percent steps and resets to the default', () => {
    expect(adjustZoomFactor(1, 'in')).toBe(1.1)
    expect(adjustZoomFactor(1, 'out')).toBe(0.9)
    expect(adjustZoomFactor(1.7, 'reset')).toBe(DEFAULT_ZOOM_FACTOR)
  })

  it('clamps the zoom range', () => {
    expect(adjustZoomFactor(MAX_ZOOM_FACTOR, 'in')).toBe(MAX_ZOOM_FACTOR)
    expect(adjustZoomFactor(MIN_ZOOM_FACTOR, 'out')).toBe(MIN_ZOOM_FACTOR)
  })
})
