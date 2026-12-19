import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ResizeHandle } from '@/components/ui/resize-handle'
import {
  INBOX_CONVERSATION_MIN_WIDTH,
  INBOX_SIDEBAR_DEFAULT_WIDTH,
  INBOX_SIDEBAR_MAX_WIDTH,
  INBOX_SIDEBAR_MIN_WIDTH,
} from '@/lib/inbox-settings'
import { useInboxView } from '@/store/inbox-view'

/**
 * The Inbox's right-hand sidebar: whichever panel it shows (files, changes or the terminal) fills it, and
 * dragging its left edge makes it wider or narrower. The width is one setting for all three, kept between runs,
 * and it never takes more than 70% of the window, nor so much that the conversation beside it (the `<main>` next to
 * it) gets narrower than INBOX_CONVERSATION_MIN_WIDTH, whatever was set on a bigger window.
 */
export function InboxSidebarFrame({ children }: { children: ReactNode }): JSX.Element {
  const width = useInboxView((state) => state.sidebarWidth)
  const setWidth = useInboxView((state) => state.setSidebarWidth)
  const frame = useRef<HTMLDivElement>(null)
  /** The widest the sidebar can be in this window; Infinity when there is no conversation beside it to make room for. */
  const [room, setRoom] = useState(Infinity)
  const limit = Math.max(INBOX_SIDEBAR_MIN_WIDTH, Math.min(INBOX_SIDEBAR_MAX_WIDTH, room))

  useLayoutEffect(() => {
    const element = frame.current
    const row = element?.parentElement
    const main = row?.querySelector<HTMLElement>(':scope > main')
    if (!element || !row || !main) return
    // From the conversation's left edge to the sidebar's right edge is all the two of them have. Watching both the
    // row and the conversation catches a window resize and the thread list on the left changing width.
    const measure = (): void => {
      setRoom(Math.floor(element.getBoundingClientRect().right - main.getBoundingClientRect().left - INBOX_CONVERSATION_MIN_WIDTH))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(row)
    observer.observe(main)
    return () => observer.disconnect()
  }, [])

  /** The width the sidebar has on screen, which the window can hold below the one that was set. */
  const shownWidth = (): number => frame.current?.getBoundingClientRect().width || width

  return (
    <div
      ref={frame}
      data-testid="inbox-sidebar-frame"
      className="relative flex h-full min-h-0 shrink"
      // Sized by CSS alone (see useThreadListResize): the measured room only limits a drag.
      style={{ width, maxWidth: '70vw', minWidth: INBOX_SIDEBAR_MIN_WIDTH }}
    >
      <ResizeHandle
        edge="left"
        width={width}
        min={INBOX_SIDEBAR_MIN_WIDTH}
        limit={limit}
        defaultWidth={INBOX_SIDEBAR_DEFAULT_WIDTH}
        shownWidth={shownWidth}
        onResize={setWidth}
        label="Resize sidebar"
        testId="inbox-sidebar-resize"
      />
      {children}
    </div>
  )
}
