import { describe, expect, it } from 'vitest'
import { outcomeWords } from '../src/renderer/components/inbox/ActivityLine'
import type { CommandResult } from '../src/renderer/lib/chat-tools'
import type { WordRoom } from '../src/renderer/lib/word-swap'

const result = (name: string, durationMs: number, extra: Partial<CommandResult> = {}): CommandResult =>
  ({ key: `ok:${name}`, name, icon: 'command', problem: null, count: 1, durationMs, full: [name], ...extra })
/** A line of this many pixels, where every letter is ten of them. */
const room = (width: number): WordRoom => ({ width, measure: (words) => words.map((word) => word.text.length * 10) })
const line = (results: CommandResult[], quiet: string | null, width = Infinity): string[] =>
  outcomeWords({ results, quiet }, room(width)).map((word) => `${word.text}${typeof word.mark === 'object' ? ` (${word.mark.problem})` : ''}`)

describe('the words of a finished line', () => {
  const four = [result('ls', 1), result('make', 900), result('npm test', 5000), result('git log', 40)]

  it('names three commands at most, then how many more, then the rest', () => {
    expect(line(four, 'Read 2 files')).toEqual(['make', 'npm test', 'git log', '+1 more', 'read 2 files'])
  })

  it('gives up the counts whole before a command, and then the quickest commands', () => {
    expect(line(four, 'Read 2 files', 300)).toEqual(['make', 'npm test', 'git log', '+1 more'])
    expect(line(four, 'Read 2 files', 200)).toEqual(['make', 'npm test', '+2 more'])
    expect(line(four, 'Read 2 files', 10)).toEqual(['npm test', '+3 more'])
  })

  it('says so when a command there is no room for failed', () => {
    const failed = (name: string): CommandResult => result(name, 1, { problem: 'exit 1', key: `exit 1:${name}` })
    expect(line([failed('npm test'), failed('vitest a.test.ts'), result('make', 9)], null, 10)).toEqual(['npm test (exit 1)', '+2 more (1 failed)'])
  })

  it('is the counts alone, as a sentence, where no command ran', () => {
    expect(line([], 'Read 2 files', 10)).toEqual(['Read 2 files'])
    expect(line([], null)).toEqual([])
  })
})
