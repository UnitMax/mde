import { create } from 'zustand'
import {
  getTerminalPlace,
  INBOX_BOTTOM_TERMINAL_MIN_HEIGHT,
  saveTerminalPlace,
  type InboxTerminalPlacement,
} from '@/lib/inbox-settings'
import { inboxLocked } from '@/lib/inbox'
import { useInboxChanges } from '@/store/inbox-changes'
import { useWorkspace } from '@/store/workspace'

interface Store {
  /** Where the terminal is in the Inbox: the sidebar's Terminal view, the panel below the conversation, or dropping down. Kept between runs. */
  placement: InboxTerminalPlacement
  /** The bottom panel was put away. Kept between runs. */
  bottomHidden: boolean
  /** The bottom panel's height in pixels. Kept between runs. */
  bottomHeight: number
  /** The terminal is dropped down over the window. Where the Inbox, which has the other places, cannot be used, it always drops down. */
  dropped: boolean
  /** The terminal fills the window below the title bar, wherever it is. Ends with a place chosen or the terminal hidden. */
  full: boolean
  /** Moves the terminal to `placement` and shows it there. */
  place: (placement: InboxTerminalPlacement) => void
  /** Shows the terminal where it is, or hides it. */
  toggle: () => void
  show: () => void
  hide: () => void
  toggleFull: () => void
  /** Puts away what lies over the window (the terminal or To Do), for what was just opened beneath it. */
  uncover: () => void
  /** Dragging sets the height without keeping it; `settle` is for the last step, so storage is written once. */
  setBottomHeight: (height: number, settle?: boolean) => void
}

type Place = Pick<Store, 'placement' | 'bottomHidden' | 'dropped' | 'full'>

type Workspace = ReturnType<typeof useWorkspace.getState>

/** The Inbox can be used, so the terminal can be in its sidebar or below its conversation. */
const hasPlaces = ({ platform, wslAvailable }: Workspace): boolean => !inboxLocked(platform, wslAvailable)
/** The Inbox can be used and To Do does not lie over it, so a terminal in its sidebar or below its conversation is in view. */
const placesInView = (state: Workspace): boolean => hasPlaces(state) && state.todoPlace === 'hidden'

function shownInPlace({ placement, bottomHidden }: Place, inView: boolean, sidebarOnTerminal: boolean): boolean {
  if (!inView) return false
  return placement === 'sidebar' ? sidebarOnTerminal : placement === 'bottom' && !bottomHidden
}

/** Whether the terminal is on screen anywhere. */
export function useTerminalShown(): boolean {
  const inView = useWorkspace(placesInView)
  const sidebarOnTerminal = useSidebarOnTerminal()
  return useTerminalPlace((state) => state.full || state.dropped || shownInPlace(state, inView, sidebarOnTerminal))
}

function useSidebarOnTerminal(): boolean {
  const open = useWorkspace((state) => !state.fileTreeCollapsed)
  const onTerminal = useInboxChanges((state) => state.tab === 'terminal')
  return open && onTerminal
}

export function isTerminalShown(): boolean {
  const state = useTerminalPlace.getState()
  return state.full || state.dropped
    || shownInPlace(state, placesInView(useWorkspace.getState()), !useWorkspace.getState().fileTreeCollapsed && useInboxChanges.getState().tab === 'terminal')
}

/** The terminal is wide where it is, so a new pane goes beside the last one rather than below it. */
export function terminalIsWide(): boolean {
  const { placement, dropped, full } = useTerminalPlace.getState()
  return placement !== 'sidebar' || dropped || full
}

/** Where the terminal is and whether it is on screen there. The tabs and shells are `useInboxTerminal`'s. */
export const useTerminalPlace = create<Store>((set, get) => {
  const keep = (): void => {
    const { placement, bottomHeight, bottomHidden } = get()
    saveTerminalPlace({ placement, bottomHeight, bottomHidden })
  }
  return {
    ...getTerminalPlace(),
    // It covers the window, so it never comes back by itself at the next start.
    dropped: false,
    full: false,

    place: (placement) => {
      set({ placement, bottomHidden: false, dropped: placement === 'drop-down', full: false })
      keep()
      if (placement === 'sidebar') {
        useWorkspace.setState({ fileTreeCollapsed: false })
        useInboxChanges.getState().setTab('terminal')
      } else if (useInboxChanges.getState().tab === 'terminal') {
        // The sidebar no longer has the terminal, so it offers the files again.
        useInboxChanges.getState().setTab('files')
      }
    },

    toggle: () => (isTerminalShown() ? get().hide() : get().show()),

    show: () => {
      if (isTerminalShown()) return
      const { placement } = get()
      useWorkspace.getState().setTodoPlace('hidden')
      if (!hasPlaces(useWorkspace.getState()) || placement === 'drop-down') set({ dropped: true })
      else if (placement === 'bottom') {
        set({ bottomHidden: false })
        keep()
      } else {
        useWorkspace.setState({ fileTreeCollapsed: false })
        useInboxChanges.getState().setTab('terminal')
      }
    },

    hide: () => {
      const { placement, dropped } = get()
      set({ dropped: false, full: false })
      // Dropped down, what the Inbox shows beneath it stays as it was.
      if (dropped || !hasPlaces(useWorkspace.getState())) return
      if (placement === 'bottom') {
        set({ bottomHidden: true })
        keep()
      } else if (placement === 'sidebar' && useInboxChanges.getState().tab === 'terminal') {
        useWorkspace.setState({ fileTreeCollapsed: true })
      }
    },

    toggleFull: () => set({ full: !get().full }),

    uncover: () => {
      useWorkspace.getState().setTodoPlace('hidden')
      if (get().dropped || get().full) set({ dropped: false, full: false })
    },

    setBottomHeight: (height, settle = true) => {
      set({ bottomHeight: Math.max(INBOX_BOTTOM_TERMINAL_MIN_HEIGHT, Math.round(height)) })
      if (settle) keep()
    },
  }
})

// Only one thing lies over the window: To Do puts such a terminal away as it opens, and the terminal To Do.
useWorkspace.subscribe((state, previous) => {
  if (state.todoPlace !== 'hidden' && previous.todoPlace === 'hidden') useTerminalPlace.setState({ dropped: false, full: false })
})
useTerminalPlace.subscribe((state, previous) => {
  if ((state.dropped || state.full) && !previous.dropped && !previous.full) useWorkspace.getState().setTodoPlace('hidden')
})
