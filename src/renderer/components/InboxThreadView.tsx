import { InboxAutomationsDialog } from '@/components/inbox/InboxAutomationsDialog'
import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react'
import type { InboxThread } from '@shared/types'
import { InboxLockedNotice } from '@/components/InboxPanel'
import { useInboxLock } from '@/lib/inbox-root'
import { ChatThreadView } from '@/components/inbox/ChatThreadView'
import { THREAD_HEADER_SPACE, ThreadHeader } from '@/components/inbox/ThreadHeader'
import { ThreadListToggle } from '@/components/inbox/ThreadListToggle'
import { NewThreadView } from '@/components/inbox/NewThreadView'
import { SubagentView } from '@/components/inbox/SubagentView'
import { useSubagentNav } from '@/store/subagent-nav'
import { useInboxHistory } from '@/store/inbox-history'
import { cn } from '@/lib/utils'
import { useWorkspace } from '@/store/workspace'
import { isShortcut } from '@/store/shortcuts'

/** The area under the thread's header, which the conversation (or the new-thread page) fills. */
function ThreadArea({ page = false, hidden = false, children }: { page?: boolean; hidden?: boolean; children: ReactNode }): JSX.Element {
  return <div className={cn('flex min-h-0 flex-1 flex-col', page && 'h-full', hidden && 'hidden')}>{children}</div>
}

/** How many chats stay drawn, hidden, after they were left, besides the open one. */
export const KEPT_CHATS = 2

/**
 * The open chat, and the ones left last, which stay drawn but hidden: drawing a chat's messages is most of the work of
 * opening it, so going back to one of these shows it at once. A hidden chat does nothing (`active` in ChatThreadView)
 * and gets the thread as it was when it was left, so that news about it does not draw it again out of sight. With no
 * thread open (the new-thread page) all of them are hidden.
 */
function KeptChats({ threads, open }: { threads: readonly InboxThread[]; open: InboxThread | null }): JSX.Element {
  /** The chats that are drawn, the last one opened first. */
  const kept = useRef<InboxThread[]>([])
  kept.current = [...(open ? [open] : []), ...kept.current.filter((chat) => chat.id !== open?.id && threads.some((thread) => thread.id === chat.id))]
    .slice(0, KEPT_CHATS + 1)
  return (
    <>
      {/* In one fixed order, so that opening another chat moves none of them in the page. */}
      {[...kept.current].sort((a, b) => (a.id < b.id ? -1 : 1)).map((chat) => (
        <ThreadArea key={chat.id} hidden={chat.id !== open?.id}>
          <ChatThreadView thread={chat} active={chat.id === open?.id} />
        </ThreadArea>
      ))}
    </>
  )
}

/**
 * Back and Forward through the threads opened in the Inbox: Alt+Left and Alt+Right (Cmd+[ and Cmd+] on a Mac), and the
 * mouse's side buttons. Not from a terminal, where Alt+Left moves the shell's cursor by a word.
 */
function useInboxHistoryKeys(): void {
  useEffect(() => {
    // Not while To Do lies over the conversation.
    const inInbox = (): boolean => useWorkspace.getState().todoPlace === 'hidden'
    const onKeyDown = (event: KeyboardEvent): void => {
      const direction = isShortcut(event, 'back') ? 'back' : isShortcut(event, 'forward') ? 'forward' : null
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

  // Without a thread there is no header to hold the thread list's button, so it sits in the corner, in the row the
  // window is dragged by.
  const corner = (
    <div className="app-drag h-(--window-row) shrink-0 pl-[calc(0.75rem+var(--lights-inset))] pt-2">
      <ThreadListToggle />
    </div>
  )
  if (lock) return <div className="flex h-full flex-col">{corner}<div className="min-h-0 flex-1 pb-(--window-row)"><InboxLockedNotice /></div></div>
  const covered = Boolean(trail && trail.length > 0)
  // One tree with and without an open thread, so that the chats kept drawn (KeptChats) outlive a visit to the new-thread page.
  return (
    // Something new in the open thread stays unread until the person acts in it: a click anywhere in the thread,
    // or a key (typing a reply). Capture, so an editor that stops the event still counts.
    <div className="flex h-full min-h-0 flex-col" onPointerDownCapture={thread ? markSeen : undefined} onKeyDownCapture={thread ? markSeen : undefined}>
      {!thread && (
        <div key="page" className="flex h-full flex-col">
          {corner}
          <ThreadArea page><NewThreadView /></ThreadArea>
        </div>
      )}
      {/* A subagent opened from the thread is read in its place. The thread stays drawn underneath, hidden, so going
          back finds it as it was left, with its message box and scroll place. */}
      {thread && trail && covered && (
        <ThreadArea key="subagent"><SubagentView key={trail[trail.length - 1]!.sessionId} thread={thread} trail={trail} /></ThreadArea>
      )}
      {/* The header floats over the top of the conversation, which starts below it and scrolls on beneath it. Its
          peeks open above what floats over the conversation, such as the find bar; isolated, so what opens over the
          whole area (a diff, the Git graph) still covers the header. */}
      <div
        key="thread"
        className={cn('@container/conversation relative isolate flex min-h-0 flex-1 flex-col', (!thread || covered) && 'hidden')}
        style={{ '--thread-header-space': THREAD_HEADER_SPACE } as CSSProperties}
      >
        {thread && <ThreadHeader thread={thread} />}
        <KeptChats threads={threads} open={thread} />
      </div>
      <InboxAutomationsDialog />
    </div>
  )
}
