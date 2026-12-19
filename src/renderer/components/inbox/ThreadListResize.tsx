import { useCallback, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { ResizeHandle } from '@/components/ui/resize-handle'
import {
  INBOX_CONVERSATION_MIN_WIDTH,
  INBOX_THREAD_LIST_DEFAULT_WIDTH,
  INBOX_THREAD_LIST_MAX_WIDTH,
  INBOX_THREAD_LIST_MIN_WIDTH,
} from '@/lib/inbox-settings'
import { useInboxView } from '@/store/inbox-view'

/** However wide the thread list was set, it never takes more of the window than this. */
const WINDOW_SHARE = '40vw'

interface ThreadListResize {
  /** Goes on the thread list's `<aside>`. */
  ref: (element: HTMLElement | null) => void
  /** The width and the most it may take, for the `<aside>`. */
  style: CSSProperties
  /** The handle on its right edge; null when the list cannot be resized. */
  handle: JSX.Element | null
}

/**
 * The Inbox's thread list, on the left, is made wider or narrower by dragging its right edge. The width is kept
 * between runs, and the list never takes so much that the conversation beside it (the `<main>` next to it) gets
 * narrower than INBOX_CONVERSATION_MIN_WIDTH. Hidden (peeking over the conversation) it keeps its width but has no
 * handle. Off, the list keeps the plain width of the other views.
 */
export function useThreadListResize(active: boolean, resizable: boolean): ThreadListResize {
  const width = useInboxView((state) => state.threadListWidth)
  const setWidth = useInboxView((state) => state.setThreadListWidth)
  const [element, setElement] = useState<HTMLElement | null>(null)
  const elementRef = useRef<HTMLElement | null>(null)
  /** The widest the list can be in this window; Infinity until measured. */
  const [room, setRoom] = useState(Infinity)
  const limit = Math.max(INBOX_THREAD_LIST_MIN_WIDTH, Math.min(INBOX_THREAD_LIST_MAX_WIDTH, room))

  const ref = useCallback((next: HTMLElement | null) => {
    elementRef.current = next
    setElement(next)
  }, [])

  useLayoutEffect(() => {
    const row = element?.parentElement
    const main = row?.querySelector<HTMLElement>(':scope > main')
    if (!active || !resizable || !element || !row || !main) return
    // The list and the conversation share what they have together; the conversation keeps its minimum of it.
    const measure = (): void => {
      setRoom(Math.floor(element.getBoundingClientRect().width + main.getBoundingClientRect().width - INBOX_CONVERSATION_MIN_WIDTH))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(row)
    observer.observe(main)
    return () => observer.disconnect()
  }, [active, resizable, element])

  if (!active) return { ref, style: {}, handle: null }
  const shownWidth = (): number => elementRef.current?.getBoundingClientRect().width || width
  return {
    ref,
    // The layout itself is CSS only: the conversation has a minimum width and the list may shrink. A cap taken from
    // measuring would feed back into the measurement, and with the right sidebar measuring too the two took turns
    // growing into the room the other had just given up, flipping on every frame. The measure only limits a drag.
    style: { width, maxWidth: WINDOW_SHARE, minWidth: INBOX_THREAD_LIST_MIN_WIDTH, flexShrink: 1 },
    handle: resizable ? (
      <ResizeHandle
        edge="right"
        width={width}
        min={INBOX_THREAD_LIST_MIN_WIDTH}
        limit={limit}
        defaultWidth={INBOX_THREAD_LIST_DEFAULT_WIDTH}
        shownWidth={shownWidth}
        onResize={setWidth}
        label="Resize thread list"
        testId="inbox-thread-list-resize"
      />
    ) : null,
  }
}
