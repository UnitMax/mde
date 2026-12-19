import { create } from 'zustand'
import {
  getInboxFloatingTerminal,
  INBOX_BOTTOM_TERMINAL_MIN_HEIGHT,
  saveInboxFloatingTerminal,
  type InboxTerminalPlacement,
} from '@/lib/inbox-settings'
import type { FloatingRect } from '@/lib/floating-window'
import { useInboxChanges } from '@/store/inbox-changes'
import { useWorkspace } from '@/store/workspace'

interface Store {
  /** Where the terminal is: the sidebar's Terminal tab, the panel below the conversation, or floating. Kept between runs. */
  placement: InboxTerminalPlacement
  /** The terminal is out of the sidebar and floats over the conversation (`placement === 'floating'`). */
  floating: boolean
  /**
   * The bottom panel or the floating window is on screen (F11 shows and hides either). The floating window starts
   * hidden on every run, so a restart never covers the conversation; the bottom panel covers nothing and starts as it
   * was left.
   */
  visible: boolean
  /** Where the window was left; null until it has been moved or resized. Kept between runs. */
  rect: FloatingRect | null
  /** The window fills the conversation area. Kept between runs. */
  maximized: boolean
  /**
   * Where the terminal was before Fill the window lifted it out of the sidebar or the bottom panel into a filled
   * floating window; restoring puts it back there. Null when it was not lifted (a floating window filled, or no fill).
   */
  filledFrom: InboxTerminalPlacement | null
  /** The bottom panel's height in pixels. Kept between runs. */
  bottomHeight: number
  /** Moves the terminal to `placement` and shows it there. */
  place: (placement: InboxTerminalPlacement) => void
  /** Takes the terminal out of the sidebar and shows it floating. */
  breakOut: () => void
  /** Puts the terminal back in the sidebar's Terminal tab. */
  dock: () => void
  /**
   * Shows or hides the terminal where it is (F11): the floating window, the bottom panel, or, in the sidebar, the
   * sidebar opened on its Terminal view.
   */
  toggle: () => void
  hide: () => void
  show: () => void
  /** Dragging sets the place without keeping it; `settle` is for the last step, so storage is written once. */
  setRect: (rect: FloatingRect, settle?: boolean) => void
  /**
   * Fill the window, from any place, and back. A floating window is filled where it is; the sidebar's or the bottom
   * panel's terminal is lifted into a filled floating window, and restoring puts it back where it was.
   */
  toggleMaximized: () => void
  /** Like `setRect`, for the bottom panel's height. */
  setBottomHeight: (height: number, settle?: boolean) => void
}

/** Where the Inbox's terminal is, and the window or panel it is in outside the sidebar. The shells are `useInboxTerminal`'s. */
export const useInboxFloatingTerminal = create<Store>((set, get) => {
  const saved = getInboxFloatingTerminal()
  const keep = (): void => {
    const { placement, visible, rect, maximized, bottomHeight, filledFrom } = get()
    // A lifted terminal is kept as where it came from, so the next run finds it in its place rather than filled.
    if (filledFrom) saveInboxFloatingTerminal({ placement: filledFrom, rect, maximized: false, bottomHeight, bottomHidden: false })
    else saveInboxFloatingTerminal({ placement, rect, maximized, bottomHeight, bottomHidden: placement === 'bottom' && !visible })
  }
  const sidebarShown = (): boolean => !useWorkspace.getState().fileTreeCollapsed && useInboxChanges.getState().tab === 'terminal'
  const showSidebar = (): void => {
    useWorkspace.setState({ fileTreeCollapsed: false })
    useInboxChanges.getState().setTab('terminal')
  }
  const move = (placement: InboxTerminalPlacement): void => {
    set({ placement, floating: placement === 'floating', visible: placement !== 'sidebar' })
    keep()
    if (placement === 'sidebar') showSidebar()
    else if (useInboxChanges.getState().tab === 'terminal') {
      // The sidebar would show a notice in place of the terminal, so offer it the files again.
      useInboxChanges.getState().setTab('files')
    }
  }
  // Choosing a place ends a fill: the terminal goes there as an ordinary window or panel.
  const place = (placement: InboxTerminalPlacement): void => {
    if (get().filledFrom) set({ filledFrom: null, maximized: false })
    move(placement)
  }
  return {
    placement: saved.placement,
    floating: saved.placement === 'floating',
    visible: saved.placement === 'bottom' && !saved.bottomHidden,
    rect: saved.rect,
    maximized: saved.maximized,
    filledFrom: null,
    bottomHeight: saved.bottomHeight,

    place,
    breakOut: () => place('floating'),
    dock: () => place('sidebar'),

    toggle: () => {
      if (get().placement === 'sidebar') {
        if (sidebarShown()) useWorkspace.setState({ fileTreeCollapsed: true })
        else showSidebar()
        return
      }
      set({ visible: !get().visible })
      keep()
    },
    hide: () => {
      if (get().placement === 'sidebar') {
        if (sidebarShown()) useWorkspace.setState({ fileTreeCollapsed: true })
        return
      }
      set({ visible: false })
      keep()
    },
    show: () => {
      if (get().placement === 'sidebar') {
        showSidebar()
        return
      }
      set({ visible: true })
      keep()
    },

    setRect: (rect, settle = true) => {
      set({ rect })
      if (settle) keep()
    },

    toggleMaximized: () => {
      const { placement, maximized, filledFrom } = get()
      if (placement !== 'floating') {
        set({ filledFrom: placement, maximized: true })
        move('floating')
        return
      }
      if (maximized && filledFrom) {
        set({ filledFrom: null, maximized: false })
        move(filledFrom)
        return
      }
      set({ maximized: !maximized })
      keep()
    },

    setBottomHeight: (height, settle = true) => {
      set({ bottomHeight: Math.max(INBOX_BOTTOM_TERMINAL_MIN_HEIGHT, Math.round(height)) })
      if (settle) keep()
    },
  }
})
