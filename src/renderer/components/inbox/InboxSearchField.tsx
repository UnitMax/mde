import type { RefObject } from 'react'
import { Search, X } from 'lucide-react'
import { useInboxSearch } from '@/store/inbox-search'
import { getTerminalSettings } from '@/terminal/terminal-settings'

/** The results under the field, which it controls. */
export const SEARCH_RESULTS_ID = 'inbox-search-results'

/** The thread list's search field. The results listen to its keys themselves (`InboxSearchResults`). */
export function InboxSearchField({ fieldRef }: { fieldRef: RefObject<HTMLInputElement> }): JSX.Element {
  const query = useInboxSearch((state) => state.query)
  const setQuery = useInboxSearch((state) => state.setQuery)
  const activeId = useInboxSearch((state) => state.activeId)
  // Going to the field is a sign of what comes next: conversations that are not read yet are read from now on.
  const prepare = async (): Promise<void> => {
    try {
      await window.api.chat.search({ query: '', includeParked: getTerminalSettings().searchParkedThreads })
    } catch {
      // The search itself says so when it cannot be done.
    }
  }
  return (
    <div className="relative min-w-0 flex-1">
      <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-fg-subtle" />
      <input
        ref={fieldRef}
        type="text"
        role="combobox"
        data-testid="inbox-search-field"
        aria-label="Search inbox"
        aria-expanded={query.trim() !== ''}
        aria-controls={SEARCH_RESULTS_ID}
        aria-activedescendant={activeId ?? undefined}
        aria-autocomplete="list"
        autoComplete="off"
        spellCheck={false}
        placeholder="Search"
        value={query}
        onFocus={() => void prepare()}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return
          event.stopPropagation()
          // The first Escape clears what was typed, the next leaves the field.
          if (query) setQuery('')
          else event.currentTarget.blur()
        }}
        className="h-7 w-full min-w-0 rounded-md border border-transparent bg-transparent pl-8 pr-7 text-[13px] text-fg outline-none transition-colors placeholder:text-fg-muted hover:bg-hover focus:border-line-strong focus:bg-elevated"
      />
      {query.length > 0 && (
        <button
          type="button"
          aria-label="Clear search"
          title="Clear search"
          onClick={() => {
            setQuery('')
            fieldRef.current?.focus()
          }}
          className="absolute right-1 top-1/2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded text-fg-subtle transition-colors hover:bg-active hover:text-fg"
        >
          <X aria-hidden="true" className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  )
}
