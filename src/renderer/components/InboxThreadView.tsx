import { InboxAutomationsDialog } from '@/components/inbox/InboxAutomationsDialog'
import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react'
import { InboxLockedNotice, useInboxLock } from '@/components/InboxPanel'
import { ChatThreadView } from '@/components/inbox/ChatThreadView'
import { THREAD_HEADER_SPACE, ThreadHeader } from '@/components/inbox/ThreadHeader'
import { ThreadListToggle } from '@/components/inbox/ThreadListToggle'
import { NewThreadView } from '@/components/inbox/NewThreadView'
import { SubagentView } from '@/components/inbox/SubagentView'
import { useSubagentNav } from '@/store/subagent-nav'
import { inboxHistoryKey, useInboxHistory } from '@/store/inbox-history'
import { useFloatingReserve } from '@/components/inbox/use-floating-reserve'
import { cn } from '@/lib/utils'
import { useWorkspace } from '@/store/workspace'

/**
 * Where the sidebar floats as a card over the conversation's corner, the conversation moves out from under it while
 * there is room for both side by side; with too little, the card floats over it.
 */
function MakesWayForCard({ page = false, children }: { page?: boolean; children: ReactNode }): JSX.Element {
  const area = useRef<HTMLDivElement>(null)
  const style = useFloatingReserve(area)
  return (
    <div ref={area} data-testid="inbox-card-reserve" style={style} className={cn('flex min-h-0 flex-1 flex-col transition-[padding] duration-150 motion-reduce:transition-none', page && 'h-full')}>
      {children}
    </div>
  )
}

/**
 * Back and Forward through the threads opened in the Inbox: Alt+Left and Alt+Right (Cmd+[ and Cmd+] on a Mac), and the
 * mouse's side buttons. Not from a terminal, where Alt+Left moves the shell's cursor by a word.
 */
function useInboxHistoryKeys(): void {
  useEffect(() => {
    const inInbox = (): boolean => {
      const { activeWorkspaceView, windowMode } = useWorkspace.getState()
      return activeWorkspaceView === 'inbox' && windowMode === 'normal'
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      const mac = useWorkspace.getState().platform?.platform === 'darwin'
      const direction = inboxHistoryKey(event, mac)
      if (!direction || event.defaultPrevented || !inInbox()) return
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest('.xterm, [role="dialog"], [role="alertdialog"], [role="menu"]')) return
      event.preventDefault()
      event.stopPropagation()
      const history = useInboxHistory.getState()
      if (direction === 'back') history.goBack()
      else history.goForward()
    }
    // Buttons 3 and 4 are the mouse's back and forward buttons.
    const onMouseUp = (event: MouseEvent): void => {
      if ((event.button !== 3 && event.button !== 4) || !inInbox()) return
      event.preventDefault()
      const history = useInboxHistory.getState()
      if (event.button === 3) history.goBack()
      else history.goForward()
    }
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('mouseup', onMouseUp)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('mouseup', onMouseUp)
    }
  }, [])
}

/**
 * Main area of the Inbox: the new-thread page when nothing is selected,
 * otherwise the selected thread's conversation.
 */
export function InboxThreadView(): JSX.Element {
  const threads = useWorkspace((state) => state.inboxThreads)
  const selectedId = useWorkspace((state) => state.selectedInboxThreadId)
  const lock = useInboxLock()
  const markSeen = useWorkspace((state) => state.markOpenInboxThreadSeen)
  const thread = threads.find((item) => item.id === selectedId) ?? null
  const trail = useSubagentNav((state) => (thread ? state.stacks[thread.id] : undefined))
  useInboxHistoryKeys()

  // Without a thread there is no title bar to hold the thread list's button, so it sits in the corner.
  const corner = <ThreadListToggle className="absolute left-3 top-2 z-10" />
  if (lock) return <div className="relative h-full">{corner}<InboxLockedNotice /></div>
  if (!thread) {
    return (
      <div className="relative h-full">
        {corner}
        <MakesWayForCard page><NewThreadView /></MakesWayForCard>
        <InboxAutomationsDialog />
      </div>
    )
  }

  return (
    // Something new in the open thread stays unread until the person acts in it: a click anywhere in the thread,
    // or a key (typing a reply). Capture, so an editor that stops the event still counts.
    <div className="flex h-full min-h-0 flex-col" onPointerDownCapture={markSeen} onKeyDownCapture={markSeen}>
      {/* A subagent opened from the thread is read in its place. The thread stays drawn underneath, hidden, so going
          back finds it as it was left, with its message box and scroll place. */}
      {trail && trail.length > 0 && (
        <MakesWayForCard><SubagentView key={trail[trail.length - 1]!.sessionId} thread={thread} trail={trail} /></MakesWayForCard>
      )}
      {/* The header floats over the top of the conversation, which starts below it and scrolls on beneath it. */}
      <div
        className={cn('relative flex min-h-0 flex-1 flex-col', trail && trail.length > 0 && 'hidden')}
        style={{ '--thread-header-space': THREAD_HEADER_SPACE } as CSSProperties}
      >
        <ThreadHeader thread={thread} />
        <MakesWayForCard><ChatThreadView key={thread.id} thread={thread} /></MakesWayForCard>
      </div>
      <InboxAutomationsDialog />
    </div>
  )
}
