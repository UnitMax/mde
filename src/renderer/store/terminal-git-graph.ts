import { create } from 'zustand'

interface Store {
  /** The terminal whose checkout the Git graph shows. */
  terminalId: string | null
  /** Opens the graph for a terminal, or closes it when that terminal's graph is already open. */
  toggle: (terminalId: string) => void
  close: () => void
}

export const useTerminalGitGraph = create<Store>((set, get) => ({
  terminalId: null,
  toggle: (terminalId) => set({ terminalId: get().terminalId === terminalId ? null : terminalId }),
  close: () => set({ terminalId: null }),
}))
