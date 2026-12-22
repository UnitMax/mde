// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkMark } from '../src/renderer/components/inbox/WorkMark'
import { getInboxWorkStyle, INBOX_WORK_STYLE_STORAGE_KEY } from '../src/renderer/lib/inbox-settings'
import { M_PIXELS, pairPixels, type Pixel, WORK_SHAPES } from '../src/renderer/lib/work-mark'
import type { WorkPattern } from '../src/renderer/lib/chat-tools'
import { useInboxView } from '../src/renderer/store/inbox-view'

const places = (pixels: readonly Pixel[]): string[] => [...new Set(pixels.map(([column, row]) => `${column},${row}`))].sort()

/** The grid as text, a row a line, for reading a shape off the test. */
const draw = (pixels: readonly Pixel[]): string[] => {
  const on = new Set(places(pixels))
  return Array.from({ length: 5 }, (_, row) => Array.from({ length: 5 }, (__, column) => on.has(`${column},${row}`) ? '#' : '.').join(''))
}

describe('The pixel M', () => {
  it('is an M of thirteen pixels', () => {
    expect(M_PIXELS).toHaveLength(13)
    expect(draw(M_PIXELS)).toEqual(['#...#', '##.##', '#.#.#', '#...#', '#...#'])
  })

  it.each([
    ['think', 0, ['.###.', '#...#', '#.#.#', '#...#', '.###.']],
    ['run', 0, ['#....', '.#...', '..#..', '.#...', '#.#..']],
    ['run', 2, ['#....', '.#...', '..#..', '.#...', '#.###']],
    ['read', 0, ['#####', '.....', '#####', '.....', '###..']],
    ['read', 2, ['#####', '.....', '###..', '.....', '#####']],
    ['write', 2, ['..#..', '..#..', '#####', '..#..', '..#..']],
  ] as const)('turns into a sign for %s (shape %i)', (pattern, step, shape) => {
    expect(WORK_SHAPES[pattern][step]).toHaveLength(13)
    expect(draw(WORK_SHAPES[pattern][step]!)).toEqual(shape)
  })

  it('gives each pixel a place of its own in the next shape, from any shape', () => {
    const all = [M_PIXELS, ...Object.values(WORK_SHAPES).flat()]
    for (const from of all) for (const to of all) expect([...pairPixels(from, to)].sort((a, b) => a - b)).toEqual(M_PIXELS.map((_, index) => index))
    expect(pairPixels(M_PIXELS, M_PIXELS)).toEqual(M_PIXELS.map((_, index) => index))
  })
})

describe('WorkMark', () => {
  let root: Root
  let container: HTMLDivElement
  const mark = (): HTMLElement => container.querySelector<HTMLElement>('[data-testid="work-mark"]')!

  beforeEach(() => {
    localStorage.clear()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    localStorage.clear()
    useInboxView.setState({ workStyle: 'stroke' })
    vi.unstubAllGlobals()
  })

  it('is the M that light runs through until another look is chosen, and an unknown stored one counts as none', () => {
    expect(getInboxWorkStyle()).toBe('stroke')
    localStorage.setItem(INBOX_WORK_STYLE_STORAGE_KEY, 'dots')
    expect(getInboxWorkStyle()).toBe('dots')
    localStorage.setItem(INBOX_WORK_STYLE_STORAGE_KEY, 'spiral')
    expect(getInboxWorkStyle()).toBe('stroke')
  })

  it('names none of its variables like a registered one, whose type would make its animations invalid', async () => {
    const css = readFileSync(resolve(__dirname, '../src/renderer/index.css'), 'utf8')
    const registered = Array.from(css.matchAll(/@property (--[\w-]+)/g), ([, name]) => name!)
    expect(registered.length).toBeGreaterThan(0)
    await act(async () => root.render(createElement(WorkMark, { pattern: 'think' })))
    const style = (mark().children[0] as HTMLElement).getAttribute('style')!
    expect(style).toContain('--from-middle')
    for (const name of registered) expect(style).not.toMatch(new RegExp(`${name}\\s*:`))
  })

  it('follows the chosen look at once', async () => {
    await act(async () => root.render(createElement(WorkMark, { pattern: 'run' })))
    expect(mark().dataset.look).toBe('stroke')
    expect(mark().children).toHaveLength(13)
    await act(async () => useInboxView.getState().setWorkStyle('dots'))
    expect(mark().dataset.look).toBe('dots')
    expect(mark().children).toHaveLength(9)
    await act(async () => useInboxView.getState().setWorkStyle('morph'))
    expect(mark().children).toHaveLength(13)
  })

  const lights = (): string[] => Array.from(mark().children[0]!.children, (light) => `${(light as HTMLElement).dataset.light}${(light as HTMLElement).dataset.leaving === undefined ? '' : ' leaving'}`)
  const render = (pattern: WorkPattern | null): Promise<void> => act(async () => root.render(createElement(WorkMark, { pattern })))

  it('stays one mark while the work changes: the old light goes out as the new one comes in', async () => {
    vi.useFakeTimers()
    try {
      await render('run')
      const before = mark()
      const run = before.children[0]!.children[0]
      await render('read')
      expect(mark()).toBe(before)
      expect(mark().dataset.pattern).toBe('read')
      expect(lights()).toEqual(['run leaving', 'read'])
      // Back before it was gone: the same light comes up again, it does not start over.
      await render('run')
      expect(lights()).toEqual(['run', 'read leaving'])
      expect(mark().children[0]!.children[0]).toBe(run)
      await act(async () => vi.advanceTimersByTime(1000))
      expect(lights()).toEqual(['run'])
      // Without work it goes out, and is then gone.
      await render(null)
      expect(mark().dataset.off).toBe('')
      await act(async () => vi.advanceTimersByTime(1000))
      expect(mark()).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('sends the pixels of the M that changes shape to the next sign from where they are', async () => {
    vi.useFakeTimers()
    try {
      useInboxView.setState({ workStyle: 'morph' })
      const shape = (): string[] => draw(Array.from(mark().children, (pixel) => {
        const { style } = pixel as HTMLElement
        return [Number(style.getPropertyValue('--c')), Number(style.getPropertyValue('--r'))] as const
      }))
      await render('run')
      expect(shape()).toEqual(draw(M_PIXELS))
      await act(async () => vi.advanceTimersByTime(400))
      expect(shape()).toEqual(draw(WORK_SHAPES.run[0]!))
      await render('write')
      expect(shape()).toEqual(draw(WORK_SHAPES.write[0]!))
    } finally {
      vi.useRealTimers()
    }
  })
})
