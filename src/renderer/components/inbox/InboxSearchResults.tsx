import { startTransition, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { ChatSearchHit, ChatSearchResponse, InboxFolder, InboxThread } from '@shared/types'
import { searchTerms, type SearchTerms } from '@shared/text-search'
import { InboxSearchCard } from '@/components/inbox/InboxSearchCard'
import { SEARCH_RESULTS_ID } from '@/components/inbox/InboxSearchField'
import { conversationMatches, titleMatches } from '@/lib/inbox-search'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { useInboxSearch } from '@/store/inbox-search'

/** While conversations are still being read, the answer is asked for again this often. */
const POLL_MS = 200
/** The most titles listed at first, so that the conversations are in sight too; the rest are a click away. */
export const SEARCH_TITLE_ROWS = 8
/** Conversations drawn at first, more than fit in the list, and as many more each time its end comes near. */
export const SEARCH_CONVERSATION_ROWS = 16
/** How near, in pixels. */
const NEAR_END = 600

/** How a thread's row is drawn as a result; every part keeps its identity while it says the same, as the rows are memoized. */
export interface SearchRow {
  /** Element ID of the row's button. */
  id: string
  active: boolean
  terms: SearchTerms | null
  /** What it was found by, when that is not in its title. */
  hint?: string
  /** The message it was found by, for a result in the conversations. */
  hit?: ChatSearchHit
  hitCount?: number
}

interface Result {
  key: string
  id: string
  thread: InboxThread
  hint?: string
  hit?: ChatSearchHit
  hitCount?: number
}

interface Conversations {
  /** What the answer is for; it may be the query before the one that is typed. */
  query: string
  answer: ChatSearchResponse | null
  error: string | null
}

/**
 * What the conversations have for the query, asked for with every key press: the main process has the text in memory
 * and drops a search that a newer one replaces. The answer before stays until the next one is there.
 */
export function useConversations(query: string, includeParked: boolean, only: string | null): Conversations {
  const [state, setState] = useState<Conversations>({ query: '', answer: null, error: null })
  useEffect(() => {
    let stopped = false
    let timer: number | undefined
    const ask = async (): Promise<void> => {
      try {
        const answer = await window.api.chat.search({ query, includeParked, ...(only !== null ? { only: only ? only.split(' ') : [] } : {}) })
        if (stopped) return
        setState({ query, answer, error: null })
        if (answer.reading) timer = window.setTimeout(() => void ask(), POLL_MS)
      } catch (failure) {
        if (!stopped) setState({ query, answer: null, error: ipcErrorMessage(failure, 'Could not search the conversations.') })
      }
    }
    void ask()
    return () => {
      stopped = true
      window.clearTimeout(timer)
    }
  }, [query, includeParked, only])
  return state
}

function Heading({ label, count }: { label: string; count: number }): JSX.Element {
  return (
    <div className="flex items-center gap-1.5 pb-1 pl-[17px] pr-2 pt-2.5 text-[11.5px] font-medium text-fg-subtle">
      {label}
      <span className="font-normal tabular-nums opacity-80">{count}</span>
    </div>
  )
}

const countOf = (count: number, one: string, more: string): string => `${count} ${count === 1 ? one : more}`

/**
 * What the search field finds, in place of the thread list and in two tiers: the threads whose title (or project,
 * branch or model) has the words, found in the window with the key press itself, and under them the conversations
 * that have them, which the main process answers from memory. The second never moves the first. The arrow keys go
 * through both while the keyboard stays in the field, and a card beside the highlighted row shows the passages.
 */
export function InboxSearchResults({
  fieldRef,
  threads,
  only,
  includeParked,
  folders,
  place,
  renderRow,
  onOpen,
}: {
  fieldRef: RefObject<HTMLInputElement>
  /** The threads that can be found, as far as the list is narrowed. */
  threads: readonly InboxThread[]
  /** The list is narrowed, so the conversations are those of `threads` only. */
  only: boolean
  includeParked: boolean
  folders: readonly InboxFolder[]
  /** The name of the project the list is narrowed to. */
  place?: string
  renderRow: (thread: InboxThread, row: SearchRow) => JSX.Element
  onOpen: (thread: InboxThread, hit?: ChatSearchHit) => void
}): JSX.Element {
  const typed = useInboxSearch((state) => state.query)
  const setActiveId = useInboxSearch((state) => state.setActiveId)
  // The letters appear in the field first; the rows follow, and are given up for the next letter's when it comes sooner.
  const deferred = useDeferredValue(typed)
  // The first letter too: the results open empty, and their rows are drawn right after.
  const [opened, setOpened] = useState(false)
  useEffect(() => startTransition(() => setOpened(true)), [])
  const query = opened ? deferred : ''
  const phrase = query.trim()
  const terms = useMemo(() => searchTerms(phrase), [phrase])
  const { query: answered, answer, error } = useConversations(typed.trim(), includeParked, only ? threads.map((thread) => thread.id).join(' ') : null)

  const [allTitles, setAllTitles] = useState('')
  const titles = useMemo(() => (terms ? titleMatches(threads, folders, terms) : []), [threads, folders, terms])
  const conversations = useMemo(() => conversationMatches(answer, threads), [answer, threads])
  const listed = useMemo(() => (allTitles === phrase ? titles : titles.slice(0, SEARCH_TITLE_ROWS)), [titles, allTitles, phrase])
  const results = useMemo<Result[]>(() => [
    ...listed.map(({ thread, hint }) => ({ key: `title:${thread.id}`, id: `inbox-search-title-${thread.id}`, thread, hint })),
    ...conversations.map(({ thread, hits, hitCount }) => ({ key: `text:${thread.id}`, id: `inbox-search-text-${thread.id}`, thread, hit: hits[0]!, hitCount })),
  ], [listed, conversations])

  const [drawn, setDrawn] = useState({ query: '', rows: 0 })
  const drawnRows = listed.length + Math.max(SEARCH_CONVERSATION_ROWS, drawn.query === phrase ? drawn.rows : 0)
  const drawMore = (): void => {
    if (drawnRows < results.length) setDrawn({ query: phrase, rows: drawnRows - listed.length + SEARCH_CONVERSATION_ROWS })
  }

  // The highlighted row is the one that was moved to, as long as it is there; otherwise the first.
  const [moved, setMoved] = useState<{ query: string; key: string } | null>(null)
  const found = moved?.query === phrase ? results.findIndex((result) => result.key === moved.key) : -1
  const index = Math.max(0, found)
  // Moved to with the keys, a row past those that are drawn is drawn with the ones before it.
  const rowCount = Math.max(drawnRows, index + 1)
  const active = results[index]
  useEffect(() => {
    setActiveId(active?.id ?? null)
    return () => setActiveId(null)
  }, [active?.id, setActiveId])

  // The card is there while someone is choosing: it goes once a result is opened or the keyboard and the pointer leave.
  const [choosing, setChoosing] = useState(() => document.activeElement === fieldRef.current)
  useEffect(() => setChoosing(document.activeElement === fieldRef.current), [phrase, fieldRef])
  const open = useCallback((thread: InboxThread, hit?: ChatSearchHit): void => {
    setChoosing(false)
    onOpen(thread, hit)
  }, [onOpen])
  const leave = useCallback((): void => {
    if (document.activeElement !== fieldRef.current) setChoosing(false)
  }, [fieldRef])

  // Once it is drawn, the row moved to with the keys is brought into view.
  const follow = useRef(false)
  useLayoutEffect(() => {
    if (!follow.current || !active) return
    follow.current = false
    document.getElementById(active.id)?.scrollIntoView({ block: 'nearest' })
  }, [active])

  const keys = useRef<(event: KeyboardEvent) => void>(() => undefined)
  keys.current = (event) => {
    if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey || !active) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const next = results[(index + (event.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length]!
      setMoved({ query: phrase, key: next.key })
      setChoosing(true)
      follow.current = true
    } else if (event.key === 'Enter') {
      event.preventDefault()
      open(active.thread, active.hit)
    }
  }
  useEffect(() => {
    const field = fieldRef.current
    if (!field) return undefined
    const onKeyDown = (event: KeyboardEvent): void => keys.current(event)
    const onBlur = (): void => setChoosing(false)
    field.addEventListener('keydown', onKeyDown)
    field.addEventListener('blur', onBlur)
    return () => {
      field.removeEventListener('keydown', onKeyDown)
      field.removeEventListener('blur', onBlur)
    }
  }, [fieldRef])

  // A new query starts at the top.
  const listRef = useRef<HTMLDivElement>(null)
  useEffect(() => { if (listRef.current) listRef.current.scrollTop = 0 }, [phrase])

  const reading = answer !== null && answer.indexed < answer.total
  // Until the first answer nothing is said about the conversations: it is a moment away.
  const settled = answered === typed.trim() && phrase === answered && (error !== null || (answer !== null && !answer.reading))
  const incomplete = answer ? [
    answer.unread > 0 && `${countOf(answer.unread, 'conversation', 'conversations')} could not be read`,
    answer.leftOut > 0 && `${countOf(answer.leftOut, 'older one', 'older ones')} not searched`,
  ].filter(Boolean).join(' · ') : ''
  const rowOf = (result: Result): JSX.Element => renderRow(result.thread, {
    id: result.id, active: result === active, terms, hint: result.hint, hit: result.hit, hitCount: result.hitCount,
  })
  const activeHits = active && conversations.find(({ thread }) => thread.id === active.thread.id)

  return (
    <div className="absolute inset-0 flex flex-col bg-panel" data-testid="inbox-search">
      {reading && (
        <div aria-hidden="true" className="mx-1 h-0.5 shrink-0 overflow-hidden rounded-full bg-hover">
          <div className="h-full rounded-full bg-accent transition-[width] duration-200" style={{ width: `${(answer.indexed / Math.max(1, answer.total)) * 100}%` }} />
        </div>
      )}
      <div
        ref={listRef}
        id={SEARCH_RESULTS_ID}
        role="listbox"
        aria-label="Search results"
        data-testid="inbox-search-results"
        className="inbox-thread-list min-h-0 flex-1 overflow-y-auto pb-2"
        onScroll={(event) => {
          const { scrollHeight, scrollTop, clientHeight } = event.currentTarget
          if (scrollHeight - scrollTop - clientHeight < NEAR_END) drawMore()
        }}
        onPointerEnter={(event) => event.currentTarget.classList.add('inbox-thread-list-hovered')}
        // The keyboard stays in the field while the pointer chooses.
        onMouseDown={(event) => { if (event.target instanceof Element && event.target.closest('[data-search-row]')) event.preventDefault() }}
        onPointerMove={(event) => {
          // Rows sliding under a pointer at rest (the list was scrolled or changed) are not pointed at.
          if (event.pointerType === 'touch' || (event.movementX === 0 && event.movementY === 0)) return
          const id = (event.target as Element).closest('[data-search-row]')?.querySelector('[role="option"]')?.id
          const result = id && results.find((item) => item.id === id)
          if (!result) return
          if (result !== active) setMoved({ query: phrase, key: result.key })
          if (!choosing) setChoosing(true)
        }}
        onPointerLeave={(event) => {
          event.currentTarget.classList.remove('inbox-thread-list-hovered')
          if (!(event.relatedTarget instanceof Element && event.relatedTarget.closest('[data-search-card]'))) leave()
        }}
      >
        {listed.length > 0 && (
          <div role="group" aria-label="Titles" data-testid="inbox-search-titles">
            <Heading label="Titles" count={titles.length} />
            <div className="flex flex-col gap-px">{results.slice(0, listed.length).map(rowOf)}</div>
            {titles.length > listed.length && (
              <button type="button" tabIndex={-1} onClick={() => setAllTitles(phrase)} className="ml-[15px] mt-0.5 rounded px-1 py-0.5 text-[11.5px] text-fg-subtle hover:text-fg">
                Show {titles.length - listed.length} more
              </button>
            )}
          </div>
        )}
        {conversations.length > 0 && (
          <div role="group" aria-label="In conversations" data-testid="inbox-search-conversations" className="inbox-search-tier">
            <Heading label="In conversations" count={answer!.matched} />
            <div className="flex flex-col gap-px">{results.slice(listed.length, rowCount).map(rowOf)}</div>
            {rowCount >= results.length && answer!.matched > answer!.results.length && (
              <p className="py-1 pl-[19px] text-[11.5px] text-fg-subtle">The best {answer!.results.length} are shown.</p>
            )}
          </div>
        )}
        {error && <p role="alert" className="px-[17px] py-3 text-xs text-danger">{error}</p>}
        {!error && settled && results.length === 0 && (
          <div data-testid="inbox-search-empty" className="px-6 py-7 text-center text-[12.5px] leading-normal text-fg-muted">
            <p className="mb-0.5 text-[13px] font-medium text-fg [overflow-wrap:anywhere]">Nothing for “{phrase}”</p>
            <p>No title and no message{place ? ` in ${place}` : ''} has it.</p>
          </div>
        )}
      </div>
      {(reading || incomplete || results.length > 0) && (
        <div data-testid="inbox-search-status" className="-mx-2 flex h-[30px] shrink-0 items-center gap-2.5 overflow-hidden whitespace-nowrap border-t border-line pl-[25px] pr-3 text-[11.5px] text-fg-subtle">
          {reading ? (
            <>
              <span className="min-w-0 truncate">Reading conversations</span>
              <span className="ml-auto shrink-0 tabular-nums">{answer.indexed} of {answer.total}</span>
            </>
          ) : incomplete ? (
            <span className="min-w-0 truncate" title={incomplete}>{incomplete}</span>
          ) : (
            <>
              <span><b className="font-medium text-fg-muted">↑↓</b> choose</span>
              <span><b className="font-medium text-fg-muted">Enter</b> open</span>
              <span className="ml-auto"><b className="font-medium text-fg-muted">Esc</b> clear</span>
            </>
          )}
        </div>
      )}
      <span aria-live="polite" className="sr-only">
        {settled ? `${countOf(titles.length, 'title', 'titles')}, ${countOf(answer?.matched ?? 0, 'conversation', 'conversations')}` : ''}
      </span>
      {choosing && active && (
        <InboxSearchCard
          rowId={active.id}
          thread={active.thread}
          hits={activeHits?.hits ?? []}
          hitCount={activeHits?.hitCount ?? 0}
          folders={folders}
          terms={terms}
          onOpen={open}
          onLeave={leave}
        />
      )}
    </div>
  )
}
