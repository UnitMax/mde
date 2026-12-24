// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { usePacedAction } from '../src/renderer/lib/use-paced-action'
import { WordSwap, type Word } from '../src/renderer/lib/word-swap'
import type { ActivityNow } from '../src/renderer/lib/chat-tools'

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('WordSwap', () => {
  const start = (...words: string[]): { root: HTMLElement; swap: WordSwap; show: (...next: (string | null)[]) => void } => {
    const root = document.createElement('span')
    document.body.append(root)
    const swap = new WordSwap(root)
    const show = (...next: (string | null)[]): void => swap.show(next.map((text) => text === null ? null : { text }), 'sweep')
    show(...words)
    return { root, swap, show }
  }
  const staying = (root: HTMLElement): (string | null)[] => Array.from(root.querySelectorAll('.swap-word:not([data-leaving])'), (word) => word.textContent)
  const leaving = (root: HTMLElement): (string | null)[] => Array.from(root.querySelectorAll('[data-leaving]'), (word) => word.textContent)

  it('has its first words there at once, read as a line', () => {
    const { root } = start('Running', 'sleep')
    expect(root.textContent).toBe('Running sleep')
    expect(root.querySelector('[data-moving]')).toBeNull()
  })

  it('replaces only the word that changed, and hides the one that goes from assistive technology', () => {
    const { root, show } = start('Running', 'sleep')
    const verb = root.firstElementChild
    show('Running', 'echo')
    expect(root.firstElementChild).toBe(verb)
    expect(staying(root)).toEqual(['Running', 'echo'])
    expect(leaving(root)).toEqual(['sleep'])
    expect(root.querySelector('[data-leaving]')!.getAttribute('aria-hidden')).toBe('true')
    vi.advanceTimersByTime(2000)
    expect(root.textContent).toBe('Running echo')
  })

  it('lets every word that was overtaken finish on its own', () => {
    const { root, show } = start('Thinking')
    show('Running', 'sleep')
    show('Reading', 'a.ts')
    show('Writing', null)
    expect(staying(root)).toEqual(['Writing'])
    expect(leaving(root)).toEqual(['Thinking', 'Running', 'Reading', 'sleep', 'a.ts'])
    vi.advanceTimersByTime(2000)
    expect(root.textContent).toBe('Writing')
  })

  it('writes over a word that is still growing, in its place', () => {
    const { root, swap } = start('Running', 'np')
    const word = root.lastElementChild
    swap.show([{ text: 'Running' }, { text: 'npm test', growing: true }], 'sweep')
    expect(root.lastElementChild).toBe(word)
    expect(root.textContent).toBe('Running npm test')
  })

  it('lets a keyed word come in among the others, which keep their place in the order and their element', () => {
    const { root, swap } = start('Running', 'npm test')
    const word = (text: string, extra: Partial<Word> = {}): Word => ({ key: text, text, mark: 'ok', ...extra })
    swap.show([word('make'), { key: 'quiet', text: 'read 1 file', growing: true }], 'sweep')
    expect(leaving(root)).toEqual(['Running', 'npm test'])
    vi.advanceTimersByTime(3000)
    const [make, quiet] = Array.from(root.children)
    swap.show([word('ls', { mark: { problem: 'exit 1' } }), word('make', { count: 2 }), { key: 'quiet', text: 'read 2 files', growing: true }], 'sweep')
    expect(leaving(root)).toEqual([])
    expect(Array.from(root.children).slice(1)).toEqual([make, quiet])
    expect(root.textContent!.replace(/\s+/g, ' ')).toBe('ls exit 1 make ×2 read 2 files')
  })

  it('puts words there at once for a change nothing happened for', () => {
    const { root, swap } = start('make', 'read 1 file')
    swap.show([{ text: 'make' }], 'sweep', true)
    expect(root.textContent).toBe('make')
    expect(leaving(root)).toEqual([])
  })

  it('cuts over with reduced motion', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    const { root, show } = start('Running', 'sleep')
    show('Reading', 'a.ts')
    expect(root.textContent).toBe('Reading a.ts')
    expect(leaving(root)).toEqual([])
  })
})

describe('usePacedAction', () => {
  let root: Root
  let container: HTMLElement
  const think: ActivityNow = { key: 'thinking', verb: 'Thinking', subject: null, work: 'think' }
  const run = (key: string, subject: string | null): ActivityNow => ({ key, verb: 'Running', subject, work: 'run' })
  function Probe({ now }: { now: ActivityNow | null }): string {
    const shown = usePacedAction(now)
    return shown ? `${shown.verb} ${shown.subject ?? ''}`.trim() : 'done'
  }
  const now = (action: ActivityNow | null): Promise<void> => act(async () => root.render(createElement(Probe, { now: action })))
  const pass = (ms: number): Promise<void> => act(async () => void vi.advanceTimersByTime(ms))
  const line = (): string | null => container.textContent

  beforeEach(() => {
    container = document.createElement('div')
    root = createRoot(container)
  })
  afterEach(async () => act(async () => root.unmount()))

  it('says nothing of a short pause between two steps, and of a longer one once it is', async () => {
    await now(run('a', 'sleep'))
    await pass(5000)
    await now(think)
    await pass(400)
    await now(run('b', 'echo'))
    await pass(0)
    expect(line()).toBe('Running echo')
    await pass(5000)
    await now(think)
    await pass(500)
    expect(line()).toBe('Running echo')
    await pass(50)
    expect(line()).toBe('Thinking')
  })

  it('waits for what a step is about, but not for long', async () => {
    await now(run('a', 'sleep'))
    await pass(5000)
    await now(run('b', null))
    await pass(200)
    expect(line()).toBe('Running sleep')
    await now(run('b', 'echo'))
    await pass(0)
    expect(line()).toBe('Running echo')
    await pass(5000)
    await now(run('c', null))
    await pass(350)
    expect(line()).toBe('Running')
  })

  it('keeps each action up for a moment, leaves out what is over by then, and ends at once', async () => {
    await now(run('a', 'one'))
    await now(run('b', 'two'))
    await pass(500)
    await now(run('c', 'three'))
    expect(line()).toBe('Running one')
    await pass(400)
    expect(line()).toBe('Running three')
    await now(null)
    expect(line()).toBe('done')
  })
})
