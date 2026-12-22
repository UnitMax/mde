import { useCallback, useRef } from 'react'
import { cn } from '@/lib/utils'
import { InboxPanel } from '@/components/InboxPanel'
import { InboxSidebarTools } from '@/components/inbox/InboxSidebarTools'
import { SettingsButton } from '@/components/SettingsButton'
import { useThreadListPeek } from '@/components/inbox/thread-list-peek'
import { useThreadListResize } from '@/components/inbox/ThreadListResize'
import { useInboxView } from '@/store/inbox-view'

/** The Inbox's thread list, down the left of the window. */
export function Sidebar(): JSX.Element {
  // Hidden, not unmounted: the Inbox panel also listens for Ctrl+N and keeps the drafts read.
  const threadListHidden = useInboxView((state) => state.threadListHidden)
  const peek = useThreadListPeek(threadListHidden)
  const resize = useThreadListResize(!threadListHidden)
  // The peek's ref is a new function each render, so the latest one is called through a ref to keep this one stable.
  const peekRef = useRef(peek.list.ref)
  peekRef.current = peek.list.ref
  const resizeRef = resize.ref
  const asideRef = useCallback((element: HTMLElement | null) => {
    peekRef.current(element)
    resizeRef(element)
  }, [resizeRef])

  return (
    <>
    {threadListHidden && (
      <div aria-hidden data-testid="inbox-thread-list-edge" className="absolute inset-y-0 left-0 z-40 w-1.5" {...peek.edge} />
    )}
    <aside
      data-testid="sidebar"
      data-peek={peek.shown || undefined}
      ref={asideRef}
      style={resize.style}
      onPointerEnter={threadListHidden ? peek.list.onPointerEnter : undefined}
      onPointerLeave={threadListHidden ? peek.list.onPointerLeave : undefined}
      onBlur={threadListHidden ? peek.list.onBlur : undefined}
      className={cn(
        'fancy-glass flex shrink-0 flex-col border-r border-line bg-panel',
        // Its resize handle reaches a little over the conversation's edge.
        resize.handle && 'relative z-10',
        // Hidden, it slides in over the conversation from the left edge and out again, and takes no room.
        threadListHidden && 'absolute inset-y-0 left-0 z-40 transition-[transform,visibility] duration-150 ease-out',
        threadListHidden && (peek.shown ? 'translate-x-0 shadow-2xl' : 'invisible -translate-x-full'),
      )}
    >
      <div className="min-h-0 flex-1 px-2 pb-2 pt-3">
        <InboxPanel />
      </div>

      {/* The Inbox's tools on the left, MDE's settings on the right, as T3 Code has them. */}
      <div data-testid="inbox-sidebar-footer" className="flex shrink-0 items-center gap-0.5 border-t border-line px-2 py-1.5">
        <InboxSidebarTools />
        <SettingsButton className="ml-auto" />
      </div>
      {resize.handle}
    </aside>
    </>
  )
}
