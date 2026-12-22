import type { TerminalLayoutNode } from '@shared/types'
import { terminalPaneIds } from '@shared/terminal-layouts'
import {
  mapTerminalTree,
  paneKey,
  MAX_TERMINAL_COUNT,
  type SessionTerminalLayout,
  type TerminalPaneState,
  type TerminalSplitSide
} from './layout'

export function terminalIdForPane(sessionId: string, tabId: string, paneId: string): string {
  return `${sessionId}:tab:${tabId}:pane:${paneId}`
}

/**
 * A pane key no pane has had before: random, because an agent can be given a pane to read (see `@shared/terminal-references`), and a pane that took the
 * key of a closed one would also take what the agent was given.
 */
export function randomPaneId(panes: readonly TerminalPaneState[]): string {
  const used = new Set(panes.map((pane) => pane.paneId))
  for (;;) {
    const bytes = crypto.getRandomValues(new Uint8Array(6))
    const paneId = `pane-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`
    if (!used.has(paneId)) return paneId
  }
}

export function splitRuntimePane(
  sessionId: string,
  tabId: string,
  layout: SessionTerminalLayout,
  sourceTerminalId: string,
  side: TerminalSplitSide,
  newPaneId: (panes: readonly TerminalPaneState[]) => string = randomPaneId,
): SessionTerminalLayout | null {
  if (layout.panes.length >= MAX_TERMINAL_COUNT) return null
  const source = layout.panes.find((pane) => pane.terminalId === sourceTerminalId)
  if (!source) return null
  const paneId = newPaneId(layout.panes)
  const added: TerminalPaneState = {
    terminalId: terminalIdForPane(sessionId, tabId, paneId),
    paneId,
  }
  const before = side === 'left' || side === 'top'
  const tree = mapTerminalTree(layout.tree, (node) => node.type === 'pane' && node.paneId === paneKey(source)
    ? {
        type: 'split',
        id: crypto.randomUUID(),
        axis: side === 'left' || side === 'right' ? 'column' : 'row',
        ratio: 0.5,
        first: before ? { type: 'pane', paneId } : node,
        second: before ? node : { type: 'pane', paneId },
      }
    : node)
  const panes = [...layout.panes]
  panes.splice(panes.indexOf(source) + (before ? 0 : 1), 0, added)
  return { tree, panes }
}

/** A tab's arrangement as it runs, from the tree that was kept. */
export function createRuntimeLayout(sessionId: string, tabId: string, tree: TerminalLayoutNode): SessionTerminalLayout {
  return {
    tree,
    panes: terminalPaneIds(tree).map((paneId) => ({ terminalId: terminalIdForPane(sessionId, tabId, paneId), paneId })),
  }
}
