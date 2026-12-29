import { useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import type { ChatSearchHit, InboxFolder, InboxThread } from '@shared/types'
import type { SearchTerms } from '@shared/text-search'
import { ProjectIcon } from '@/components/inbox/ProjectIcon'
import { SearchMarks } from '@/components/inbox/SearchMarks'
import { ThreadHoverCardBody } from '@/components/inbox/ThreadHoverCard'
import { inboxFolderLabel, inboxThreadFolder, inboxThreadHome, sessionAge } from '@/lib/inbox'
import { useInboxDrafts } from '@/store/inbox-drafts'

const CARD_WIDTH = 344
const GAP = 14
const MARGIN = 8

/**
 * The card beside the highlighted result: the passages that were found, long enough to tell whether this is the right
 * conversation without opening it. The search's answer has them, so it follows the arrow keys at once. A click on a
 * passage opens the thread there. A thread found only by its title has what the thread is, as when resting on its row.
 */
export function InboxSearchCard({
  rowId,
  thread,
  hits,
  hitCount,
  folders,
  terms,
  onOpen,
  onLeave,
}: {
  /** The element ID of the row it sits beside. */
  rowId: string
  thread: InboxThread
  hits: readonly ChatSearchHit[]
  hitCount: number
  folders: readonly InboxFolder[]
  terms: SearchTerms | null
  onOpen: (thread: InboxThread, hit: ChatSearchHit) => void
  onLeave: () => void
}): JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const hasDraft = useInboxDrafts((state) => state.threadDrafts.includes(thread.id))

  // Beside the row, its top level with the row's and kept inside the window; it stays there while the list scrolls.
  // Put there directly and not through state: this runs after every drawing, and a state set in it draws again.
  useLayoutEffect(() => {
    const put = (): void => {
      const card = ref.current
      const row = document.getElementById(rowId)?.closest('[data-search-row]')
      if (!card || !row) return
      const box = row.getBoundingClientRect()
      const left = Math.max(MARGIN, Math.min(box.right + GAP, window.innerWidth - MARGIN - CARD_WIDTH))
      const top = Math.max(MARGIN, Math.min(box.top, window.innerHeight - MARGIN - card.offsetHeight))
      card.style.left = `${left}px`
      card.style.top = `${top}px`
    }
    put()
    window.addEventListener('scroll', put, true)
    window.addEventListener('resize', put)
    return () => {
      window.removeEventListener('scroll', put, true)
      window.removeEventListener('resize', put)
    }
  })

  const project = inboxThreadFolder(thread, folders)
  const more = hitCount - hits.length
  return createPortal(
    <div
      ref={ref}
      data-testid="inbox-search-card"
      data-search-card
      // The keyboard stays in the search field.
      onMouseDown={(event) => event.preventDefault()}
      onPointerLeave={onLeave}
      className="soft-card header-peek fixed z-50 overflow-hidden rounded-xl border bg-elevated text-left [animation:mde-menu-in_120ms_ease-out] motion-reduce:animate-none"
      style={{ width: CARD_WIDTH, maxWidth: `calc(100vw - ${2 * MARGIN}px)` }}
    >
      {hits.length === 0 ? (
        <ThreadHoverCardBody thread={thread} project={project} branch={thread.branch} hasDraft={hasDraft} />
      ) : (
        <>
          <div className="border-b border-line px-3.5 pb-2.5 pt-3">
            <p className="line-clamp-2 break-words text-[13.5px] font-semibold leading-[18px] text-fg">
              <SearchMarks text={thread.customTitle ?? thread.title} terms={terms} />
            </p>
            <p className="mt-1 flex min-w-0 items-center gap-1.5 text-[11.5px] text-fg-muted">
              <ProjectIcon icon={project?.icon} name={project?.name} />
              <span className="min-w-0 truncate">{project?.name ?? inboxFolderLabel(inboxThreadHome(thread))}</span>
              <span className="shrink-0">· {sessionAge(thread.lastActivityAt)} · {hitCount} {hitCount === 1 ? 'message' : 'messages'}</span>
            </p>
          </div>
          {hits.map((hit) => (
            <button
              key={hit.messageId}
              type="button"
              tabIndex={-1}
              data-testid="inbox-search-passage"
              onClick={() => onOpen(thread, hit)}
              className="block w-full border-t border-line px-3.5 py-2.5 text-left first-of-type:border-t-0 hover:bg-hover"
            >
              <span className="mb-0.5 block text-[11.5px] font-medium text-fg-muted">{hit.role === 'user' ? 'You' : 'Agent'}</span>
              <span className="search-passage line-clamp-5 text-[12.5px] leading-[19px] [overflow-wrap:anywhere]">
                <SearchMarks text={hit.before + hit.match + hit.after} terms={terms} />
              </span>
            </button>
          ))}
          {more > 0 && (
            <p className="border-t border-line px-3.5 py-2 text-[11.5px] text-fg-subtle">{more} more {more === 1 ? 'message' : 'messages'} in this thread</p>
          )}
        </>
      )}
    </div>,
    document.body,
  )
}
