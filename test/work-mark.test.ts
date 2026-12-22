// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkMark } from '../src/renderer/components/inbox/WorkMark'
import { getInboxWorkStyle, INBOX_WORK_STYLE_STORAGE_KEY } from '../src/renderer/lib/inbox-settings'
import { M_PIXELS, MORPH_ROUTES, type Pixel } from '../src/renderer/lib/work-mark'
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
    const routes = MORPH_ROUTES[pattern]
    expect(routes).toHaveLength(13)
    expect(draw(routes.map((route) => route[step]!))).toEqual(shape)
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

  it('starts over when the kind of work changes', async () => {
    await act(async () => root.render(createElement(WorkMark, { pattern: 'run' })))
    const before = mark()
    await act(async () => root.render(createElement(WorkMark, { pattern: 'read' })))
    expect(mark()).not.toBe(before)
    expect(mark().dataset.pattern).toBe('read')
  })
})
