import { createContext, type ReactNode } from 'react'

/**
 * Where the terminal's own header has room for the bar of a pane, a pane that is alone in its tab puts its Git state and
 * its actions there instead of a second bar that would only repeat the tab's name.
 */
export interface TerminalSoloHeader {
  /** Where they go; null until it is on the page. */
  slot: HTMLElement | null
  /** The header's own choices, which then share the pane's menu. */
  menu: ReactNode
  /** The name in the header, the tab's: Rename changes it, and emptied it follows the folder again. */
  name: string
  rename: (name: string) => void
}

export const TerminalSoloHeaderContext = createContext<TerminalSoloHeader | null>(null)
