import { describe, expect, it } from 'vitest'
import { terminalKeyboardAction } from '../src/renderer/terminal/keyboard'

describe('terminal keyboard compatibility', () => {
  it('turns the new-line key into a newline in full-screen programs only', () => {
    expect(terminalKeyboardAction(true, true)).toBe('\n')
    expect(terminalKeyboardAction(true, false)).toBeNull()
    expect(terminalKeyboardAction(false, true)).toBeNull()
  })
})
