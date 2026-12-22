import { useCallback, useEffect, useRef, useState } from 'react'
import { cn } from '@/lib/utils'
import { InboxPanel } from '@/components/InboxPanel'
import { InboxSidebarTools } from '@/components/inbox/InboxSidebarTools'
import { SettingsButton } from '@/components/SettingsButton'
import { useThreadListPeek } from '@/components/inbox/thread-list-peek'
import { useThreadListResize } from '@/components/inbox/ThreadListResize'
import { WslResourceMeter } from '@/components/WslResourceMeter'
import { useInboxView } from '@/store/inbox-view'
import { useWorkspace } from '@/store/workspace'
import { getTerminalSettings, subscribeTerminalSettings } from '@/terminal/terminal-settings'

/** The Inbox's thread list, down the left of the window. */
export function Sidebar(): JSX.Element {
  // Hidden, not unmounted: the Inbox panel also listens for Ctrl+N and keeps the drafts read.
  const threadListHidden = useInboxView((state) => state.threadListHidden)
  const peek = useThreadListPeek(threadListHidden)
  const isMac = useWorkspace((state) => state.platform?.platform === 'darwin')
  const isWindows = useWorkspace((state) => state.platform?.isWindows === true)
  const [resourceMeter, setResourceMeter] = useState(() => getTerminalSettings().wslResourceMeter)
  useEffect(() => subscribeTerminalSettings(() => setResourceMeter(getTerminalSettings().wslResourceMeter)), [])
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
      {/* On a Mac the traffic lights have a row of their own above the search field. */}
      {isMac && <div aria-hidden className="app-drag h-(--window-row) shrink-0" />}
      {/* The search field lines up with the thread's header beside it. */}
      <div className={cn('min-h-0 flex-1 px-2 pb-2', !isMac && 'pt-1.5')}>
        <InboxPanel />
      </div>

      {/* Out of sight it takes no readings. */}
      {resourceMeter && isWindows && (!threadListHidden || peek.shown) && (
        <div className="flex shrink-0 border-t border-line px-2 py-1 empty:hidden"><WslResourceMeter /></div>
      )}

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
