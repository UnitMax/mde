import { describe, expect, it } from 'vitest'
import { codeLines, foldsCode, languageLabel, lineCount, lineHang, linedText } from '../src/renderer/lib/chat-code-lines'

describe('lines of a chat code block', () => {
  it('keeps every character of the code', () => {
    for (const code of ['', 'a', 'a\n', '\n\na\n\n  b\n', 'x\r\ny']) {
      expect(codeLines(code).join('')).toBe(code)
      expect(linedText(code).map((piece) => piece.text).join('')).toBe(code)
    }
    expect(lineCount('a\n\nb')).toBe(3)
  })

  it('goes on under the own indent of a line, on a tab stop where there are tabs', () => {
    expect(lineHang('x')).toBe(2)
    expect(lineHang('    x')).toBe(6)
    expect(lineHang('\tx')).toBe(8)
    expect(lineHang('x\ty')).toBe(4)
    expect(lineHang(`${' '.repeat(80)}x`)).toBe(26)
  })

  it('leaves a huge block in one piece', () => {
    expect(linedText('x\n'.repeat(100_001))).toHaveLength(1)
  })

  it('folds many lines, and few lines that wrap into many rows', () => {
    expect(foldsCode('x\n'.repeat(25))).toBe(false)
    expect(foldsCode('x\n'.repeat(26))).toBe(true)
    expect(foldsCode('x'.repeat(5_000))).toBe(true)
  })

  it('names the language, and not plain text', () => {
    expect(languageLabel('py')).toBe('Python')
    expect(languageLabel('csharp title="a"')).toBe('csharp')
    for (const fence of [null, '', 'text', 'plaintext']) expect(languageLabel(fence)).toBeNull()
  })
})
