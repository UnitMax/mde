import { create } from 'zustand'
import {
  INBOX_CONVERSATION_MIN_WIDTH,
  INBOX_SIDEBAR_MIN_WIDTH,
  INBOX_THREAD_LIST_MIN_WIDTH,
} from '@/lib/inbox-settings'

/**
 * How the Inbox fits a narrow window. Both sidebars first shrink to their minimums (CSS does that). When even
 * that leaves the conversation under INBOX_CONVERSATION_MIN_WIDTH, the right sidebar's panel steps aside and only
 * its icon column stays; a click on an icon opens it anyway, until the window has room again. Last of all the
 * conversation goes under its minimum, so nothing is cut off at the window's edge.
 *
 * Everything here follows from the row's width less the columns that never change width (the icon columns), never
 * from how wide the sidebars are drawn: measured widths of the sidebars fed back into their layout once made them
 * flip between two widths on every frame.
 */
interface InboxRoom {
  /** The row's width less its fixed columns; Infinity until measured. */
  available: number
  /** Whether the thread list takes room in the row (hidden, it floats over the conversation). */
  listInRow: boolean
  /** The right sidebar was opened while there was no room for it. */
  forced: boolean
  measure: (available: number, listInRow: boolean) => void
  force: () => void
}

const listRoom = (state: Pick<InboxRoom, 'listInRow'>): number => (state.listInRow ? INBOX_THREAD_LIST_MIN_WIDTH : 0)

/** Whether the right sidebar's panel fits beside the thread list and a conversation at its minimum width. */
export const panelFits = (state: Pick<InboxRoom, 'available' | 'listInRow'>): boolean =>
  state.available >= listRoom(state) + INBOX_CONVERSATION_MIN_WIDTH + INBOX_SIDEBAR_MIN_WIDTH

export const useInboxRoom = create<InboxRoom>((set) => ({
  available: Infinity,
  listInRow: true,
  forced: false,
  measure: (available, listInRow) => set(() => {
    const next = { available, listInRow }
    // Once there is room again, the panel goes back to following the window by itself.
    return panelFits(next) ? { ...next, forced: false } : next
  }),
  force: () => set({ forced: true }),
}))

/** The right sidebar's panel is put away for want of room (not by the person). */
export const panelSqueezedOut = (state: InboxRoom): boolean => !panelFits(state) && !state.forced

/**
 * The conversation's minimum width: INBOX_CONVERSATION_MIN_WIDTH while the sidebars can shrink to make it, and what
 * is left beside their minimums once they cannot.
 */
export function conversationMinWidth(state: InboxRoom, panelShown: boolean): number {
  if (!Number.isFinite(state.available)) return INBOX_CONVERSATION_MIN_WIDTH
  const left = state.available - listRoom(state) - (panelShown ? INBOX_SIDEBAR_MIN_WIDTH : 0)
  return Math.max(0, Math.min(INBOX_CONVERSATION_MIN_WIDTH, Math.floor(left)))
}
