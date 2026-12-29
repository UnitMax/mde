import { create } from 'zustand'

/** The longest query the main process takes. */
const QUERY_LIMIT = 200

/**
 * What is typed in the thread list's search field. It is kept apart from the list, so that a key press draws the field
 * and the results again and not the panel with all its threads. Nothing is stored.
 */
interface InboxSearchState {
  query: string
  /** The element ID of the highlighted result, which the field tells a screen reader. */
  activeId: string | null
  setQuery: (query: string) => void
  setActiveId: (id: string | null) => void
}

export const useInboxSearch = create<InboxSearchState>((set) => ({
  query: '',
  activeId: null,
  setQuery: (query) => set({ query: query.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').slice(0, QUERY_LIMIT) }),
  setActiveId: (activeId) => set({ activeId }),
}))

/** Whether the list shows results in place of its groups. */
export const useInboxSearching = (): boolean => useInboxSearch((state) => state.query.trim() !== '')
