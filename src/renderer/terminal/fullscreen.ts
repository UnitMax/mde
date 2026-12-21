import type { TerminalPaneState } from './layout'

export interface TerminalFullscreenKeyInput {
  key: string
  escapeExitsFullscreen: boolean
  fullscreenTerminalId: string | null
  inDialog: boolean
}

export function terminalFullscreenPane(
  panes: readonly TerminalPaneState[],
  terminalId: string | null
): TerminalPaneState | null {
  if (!terminalId) return null
  return panes.find((pane) => pane.terminalId === terminalId) ?? null
}

export function shouldExitTerminalFullscreen(input: TerminalFullscreenKeyInput): boolean {
  return (
    input.key === 'Escape' &&
    input.escapeExitsFullscreen &&
    input.fullscreenTerminalId !== null &&
    !input.inDialog
  )
}
