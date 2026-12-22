import { describe, expect, it } from 'vitest'
import {
  isTerminalPaneClosable, removeTerminalPane,
  terminalFocusTargetAfterRemoval, swapTerminalPanes, orderTerminalPanes,
  terminalSplitRatio, terminalLayoutGeometry, MAX_TERMINAL_COUNT, TERMINAL_CARD_GAP_PX,
} from '../src/renderer/terminal/layout'
import { createRuntimeLayout, randomPaneId, splitRuntimePane } from '../src/renderer/terminal/tabs'
import { layoutResized } from '../src/renderer/terminal/layout-edits'
import { isTerminalLayoutTree, terminalPaneIds } from '../src/shared/terminal-layouts'

const single = () => createRuntimeLayout('s', 't', { type: 'pane', paneId: 'pane-1' })
const id = (pane: number) => `s:tab:t:pane:pane-${pane}`
const split = (layout: ReturnType<typeof single>, source: number, side: 'left' | 'right' | 'top' | 'bottom') =>
  splitRuntimePane('s', 't', layout, id(source), side, (panes) => `pane-${panes.length + 1}`)!

describe('dynamic terminal layouts', () => {
  it('starts with one neutral pane', () => {
    expect(single()).toEqual({ tree: { type: 'pane', paneId: 'pane-1' }, panes: [{ terminalId: id(1), paneId: 'pane-1' }] })
  })

  it.each(['left', 'right', 'top', 'bottom'] as const)('splits a pane to the %s', (side) => {
    const base = single()
    const next = split(base, 1, side)
    expect(next.tree).toMatchObject({ type: 'split', axis: side === 'left' || side === 'right' ? 'column' : 'row', ratio: 0.5 })
    expect(terminalPaneIds(next.tree)).toEqual(side === 'left' || side === 'top' ? ['pane-2', 'pane-1'] : ['pane-1', 'pane-2'])
    expect(next.panes.find((pane) => pane.terminalId === id(1))).toBe(base.panes[0])
    expect(isTerminalLayoutTree(next.tree)).toBe(true)
  })

  it('splits only the chosen pane and preserves other dividers', () => {
    const two = split(single(), 1, 'right')
    if (two.tree.type !== 'split') throw new Error('Expected split')
    const resized = layoutResized(two, two.tree.id, 0.3)
    const nested = split(resized, 2, 'bottom')
    expect(nested.tree).toMatchObject({ ratio: 0.3, first: { type: 'pane', paneId: 'pane-1' }, second: { type: 'split', axis: 'row' } })
    expect(nested.panes.map((pane) => pane.paneId)).toEqual(['pane-1', 'pane-2', 'pane-3'])
    expect(two.panes).toHaveLength(2)
  })

  it('collapses the closed pane’s parent and leaves the other branch intact', () => {
    const three = split(split(single(), 1, 'right'), 2, 'bottom')
    if (three.tree.type !== 'split') throw new Error('Expected split')
    expect(removeTerminalPane(three, id(1))?.tree).toEqual(three.tree.second)
    const two = removeTerminalPane(three, id(2))!
    expect(two.tree).toEqual({ ...three.tree, second: { type: 'pane', paneId: 'pane-3' } })
    const last = removeTerminalPane(two, id(1))!
    expect(last.tree).toEqual({ type: 'pane', paneId: 'pane-3' })
    expect(removeTerminalPane(last, id(3))).toBeNull()
    expect(removeTerminalPane(three, 'missing')).toBeNull()
  })

  it('allows layouts beyond nine panes and bounds resource use independently of geometry', () => {
    let layout = single()
    for (let count = 2; count <= MAX_TERMINAL_COUNT; count += 1) {
      layout = split(layout, 1, count % 2 ? 'right' : 'bottom')
      expect(layout.panes).toHaveLength(count)
      expect(isTerminalLayoutTree(layout.tree)).toBe(true)
    }
    expect(splitRuntimePane('s', 't', layout, id(1), 'right')).toBeNull()
  })

  it('keeps nested geometry and its dividers aligned including their one pixel gaps', () => {
    const three = split(split(single(), 1, 'right'), 2, 'bottom')
    const geometry = terminalLayoutGeometry(three.tree)
    expect(geometry.panes.map((pane) => pane.style)).toEqual([
      { left: 'calc(0% + 0px)', top: 'calc(0% + 0px)', width: 'calc(50% + -0.5px)', height: 'calc(100% + 0px)' },
      { left: 'calc(50% + 0.5px)', top: 'calc(0% + 0px)', width: 'calc(50% + -0.5px)', height: 'calc(50% + -0.5px)' },
      { left: 'calc(50% + 0.5px)', top: 'calc(50% + 0.5px)', width: 'calc(50% + -0.5px)', height: 'calc(50% + -0.5px)' },
    ])
    expect(geometry.splits[1]?.style).toEqual({ left: 'calc(50% + 0.5px)', top: 'calc(0% + 0px)', width: 'calc(50% + -0.5px)', height: 'calc(100% + 0px)' })
  })

  it('spaces nested geometry by a wider gap, centering each divider in it', () => {
    const three = split(split(single(), 1, 'right'), 2, 'bottom')
    const geometry = terminalLayoutGeometry(three.tree, TERMINAL_CARD_GAP_PX)
    const half = TERMINAL_CARD_GAP_PX / 2
    expect(geometry.panes.map((pane) => pane.style)).toEqual([
      { left: 'calc(0% + 0px)', top: 'calc(0% + 0px)', width: `calc(50% + -${half}px)`, height: 'calc(100% + 0px)' },
      { left: `calc(50% + ${half}px)`, top: 'calc(0% + 0px)', width: `calc(50% + -${half}px)`, height: `calc(50% + -${half}px)` },
      { left: `calc(50% + ${half}px)`, top: `calc(50% + ${half}px)`, width: `calc(50% + -${half}px)`, height: `calc(50% + -${half}px)` },
    ])
  })

  it('clamps a dragged divider so both sides remain usable', () => {
    expect(terminalSplitRatio(500, 1000)).toBeCloseTo(0.5)
    expect(terminalSplitRatio(0, 1000)).toBeCloseTo(120 / 999)
    expect(terminalSplitRatio(1000, 1000)).toBeCloseTo(879 / 999)
    expect(terminalSplitRatio(0, 100)).toBe(0.5)
    expect(terminalSplitRatio(0, 0)).toBe(0.5)
  })

  it('allows any existing pane to close while another pane remains', () => {
    const panes = [{ terminalId: 'pane-1' }, { terminalId: 'pane-2' }]

    expect(isTerminalPaneClosable(panes, 'pane-1')).toBe(true)
    expect(isTerminalPaneClosable(panes, 'pane-2')).toBe(true)
    expect(isTerminalPaneClosable(panes.slice(0, 1), 'pane-1')).toBe(false)
    expect(isTerminalPaneClosable(panes, 'missing')).toBe(false)
  })

  it('keeps focus on a surviving pane when a different pane is removed', () => {
    const panes = [
      { terminalId: 'pane-1' },
      { terminalId: 'pane-2' },
      { terminalId: 'pane-3' }
    ]

    expect(terminalFocusTargetAfterRemoval(panes, ['pane-1'], 'pane-3')).toBe('pane-3')
  })

  it('selects the preceding pane, or the next pane when the first is removed', () => {
    const panes = [
      { terminalId: 'pane-1' },
      { terminalId: 'pane-2' },
      { terminalId: 'pane-3' }
    ]

    expect(terminalFocusTargetAfterRemoval(panes, ['pane-3'], 'pane-3')).toBe('pane-2')
    expect(terminalFocusTargetAfterRemoval(panes, ['pane-1'], 'pane-1')).toBe('pane-2')
  })

  it('selects the nearest preceding survivor after a focused pane is removed with others', () => {
    const panes = [
      { terminalId: 'pane-1' },
      { terminalId: 'pane-2' },
      { terminalId: 'pane-3' },
      { terminalId: 'pane-4' },
      { terminalId: 'pane-5' }
    ]

    expect(
      terminalFocusTargetAfterRemoval(panes, ['pane-1', 'pane-3', 'pane-4'], 'pane-4')
    ).toBe('pane-2')
  })

  it('uses the first remaining pane when the focused pane is unknown', () => {
    const panes = [
      { terminalId: 'pane-1' },
      { terminalId: 'pane-2' },
      { terminalId: 'pane-3' }
    ]

    expect(terminalFocusTargetAfterRemoval(panes, ['pane-1'], null)).toBe('pane-2')
    expect(terminalFocusTargetAfterRemoval(panes, ['pane-1'], 'missing')).toBe('pane-2')
  })

  it('swaps pane positions while preserving pane metadata', () => {
    const panes = [
      { terminalId: 'pane-1', exited: true },
      { terminalId: 'pane-2' },
      { terminalId: 'pane-3', exited: true }
    ]

    expect(swapTerminalPanes(panes, 'pane-1', 'pane-3')).toEqual([
      panes[2],
      panes[1],
      panes[0]
    ])
    expect(panes).toEqual([
      { terminalId: 'pane-1', exited: true },
      { terminalId: 'pane-2' },
      { terminalId: 'pane-3', exited: true }
    ])
    expect(swapTerminalPanes(panes, 'pane-1', 'pane-1')).toEqual(panes)
    expect(swapTerminalPanes(panes, 'missing', 'pane-2')).toEqual(panes)
  })

  it('accepts only complete pane-order permutations', () => {
    const panes = [
      { terminalId: 'pane-1' },
      { terminalId: 'pane-2' }
    ]

    expect(orderTerminalPanes(panes, ['pane-2', 'pane-1'])).toEqual([panes[1], panes[0]])
    expect(orderTerminalPanes(panes, ['pane-1'])).toBeNull()
    expect(orderTerminalPanes(panes, ['pane-1', 'pane-1'])).toBeNull()
    expect(orderTerminalPanes(panes, ['pane-1', 'missing'])).toBeNull()
  })
})

describe('a stored arrangement', () => {
  it('runs again with the same splits, dividers and terminal IDs', () => {
    const layout = split(split(split(single(), 1, 'top'), 2, 'left'), 1, 'bottom')
    const stored: unknown = JSON.parse(JSON.stringify(layout.tree))
    if (!isTerminalLayoutTree(stored)) throw new Error('Expected a valid tree')
    const restored = createRuntimeLayout('s', 't', stored)
    expect(restored.tree).toEqual(layout.tree)
    expect(new Set(restored.panes.map((pane) => pane.terminalId))).toEqual(new Set(layout.panes.map((pane) => pane.terminalId)))
  })

  it('is refused when malformed, without reading a getter', () => {
    const tree = split(single(), 1, 'right').tree
    if (tree.type !== 'split') throw new Error('Expected split')
    const cycle = { ...tree }
    cycle.first = cycle
    for (const value of [
      null, [], 'tree', {}, { type: 'pane' }, { type: 'pane', paneId: 'line\nfeed' }, cycle,
      { ...tree, ratio: Infinity }, { ...tree, ratio: 0 }, { ...tree, ratio: 1 }, { ...tree, axis: 'diagonal' },
      { ...tree, second: tree.first }, { ...tree, unexpected: true }, Object.create(tree),
      { ...tree, get ratio() { throw new Error('Must not access getter') } },
    ]) expect(isTerminalLayoutTree(value)).toBe(false)
  })
})

describe('pane keys that are never handed out again', () => {
  it('are random, and used for a split', () => {
    const keys = new Set(Array.from({ length: 200 }, () => randomPaneId([])))
    expect(keys.size).toBe(200)
    for (const key of keys) expect(key).toMatch(/^pane-[0-9a-f]{12}$/)
    const added = splitRuntimePane('s', 't', single(), id(1), 'right')!.panes[1]!
    expect(added.paneId).toMatch(/^pane-[0-9a-f]{12}$/)
    expect(added.terminalId).toBe(`s:tab:t:pane:${added.paneId}`)
  })
})
