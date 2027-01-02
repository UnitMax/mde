import { useState } from 'react'
import { BellRing, BookOpen, Hourglass, LoaderCircle, MessagesSquare, X } from 'lucide-react'
import { waitsForSender, type ThreadAsk, type ThreadAskDecisionKind, type ThreadLinks } from '@shared/thread-links'
import type { InboxThread } from '@shared/types'
import { ProjectIcon } from '@/components/inbox/ProjectIcon'
import { useHold } from '@/components/ToastCard'
import { Button } from '@/components/ui/button'
import { inboxThreadFolder } from '@/lib/inbox'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { notifyActionError, threadDisplayTitle } from '@/lib/toasts'
import { useInboxChat } from '@/store/inbox-chat'
import { useWorkspace } from '@/store/workspace'

const ICON = 'h-[round(0.875rem,var(--device-pixel,1px))] w-[round(0.875rem,var(--device-pixel,1px))] shrink-0'

/**
 * Something a thread's agent wants to do with another thread: read it, or send it the message shown here whole. The
 * buttons wait a moment after the card came or moved, so that a click meant for something else approves nothing.
 */
function ThreadAskCard({ thread, ask, above }: {
  thread: InboxThread
  ask: ThreadAsk
  /** What is drawn above it, as text: when it changes, the card may have moved under the pointer. */
  above: string
}): JSX.Element {
  const folders = useInboxChat((state) => state.folders)
  const other = useWorkspace((state) => state.inboxThreads.find((item) => item.id === ask.threadId))
  const project = other && inboxThreadFolder(other, folders)
  const [pending, setPending] = useState<ThreadAskDecisionKind | null>(null)
  const [error, setError] = useState<string | null>(null)
  const holding = useHold(above)
  const name = other ? threadDisplayTitle(other) : 'Unknown thread'
  const reads = ask.kind === 'read'
  const busy = other?.status === 'working' || other?.status === 'attention'
  const decide = async (decision: ThreadAskDecisionKind): Promise<void> => {
    setPending(decision)
    setError(null)
    try {
      await window.api.chat.decideThreadAsk({ threadId: thread.id, askId: ask.id, decision })
    } catch (reason) {
      setError(ipcErrorMessage(reason, 'Could not carry this out.'))
      setPending(null)
    }
  }
  const button = (decision: ThreadAskDecisionKind, label: string, variant?: 'secondary' | 'ghost'): JSX.Element => (
    <Button size="sm" {...(variant ? { variant } : {})} data-testid={`thread-ask-${decision}`} disabled={holding || pending !== null || (!other && decision !== 'deny')} onClick={() => void decide(decision)}>
      {pending === decision && <LoaderCircle aria-hidden className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />}
      {label}
    </Button>
  )
  const Icon = reads ? BookOpen : MessagesSquare
  return (
    <section
      data-testid="thread-ask"
      data-ask={ask.id}
      aria-label={reads ? `The agent wants to read ${name}` : `The agent wants to send a message to ${name}`}
      className="overflow-hidden rounded-[14px] border border-accent/40 bg-panel"
    >
      <h3 className="flex min-w-0 items-center gap-2 px-3.5 pt-2.5 text-[12px] font-normal text-fg-muted">
        <Icon aria-hidden className={`${ICON} text-accent`} />
        {reads ? 'Read another thread?' : 'Send a message to another thread?'}
      </h3>
      <div className="flex min-w-0 items-center gap-2 px-3.5 pt-1.5">
        <ProjectIcon icon={project?.icon} name={project?.name} />
        {other
          ? <button type="button" className="min-w-0 cursor-pointer truncate text-[13px] font-medium text-fg hover:underline" title={`Open ${name}`} data-testid="thread-ask-open" onClick={() => useWorkspace.getState().selectInboxThread(other.id)}>{name}</button>
          : <span className="min-w-0 truncate text-[13px] font-medium text-fg">{name}</span>}
        {other?.archived && <span className="shrink-0 text-[12px] text-fg-subtle" data-testid="thread-ask-parked">Parked</span>}
      </div>
      <div className="px-3.5 pb-3 pt-2">
        {ask.kind === 'message' && (
          <p className="chat-selectable max-h-72 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-line bg-bg px-2.5 py-2 text-[13px] leading-[19px] text-fg" data-testid="thread-ask-text">{ask.text}</p>
        )}
        <div className="mt-1.5 flex flex-col gap-0.5 text-[12px] text-fg-subtle">
          {reads && <p>This agent and its model’s provider get what was said there, now and later. Tool calls are left out. “All threads” includes parked and future ones.</p>}
          {ask.kind === 'message' && ask.always === 'permissions' && <p className="text-warn" data-testid="thread-ask-always">That thread may do things without asking that this one may not, so each message needs your approval.</p>}
          {ask.kind === 'message' && ask.always === 'chain' && <p className="text-warn" data-testid="thread-ask-always">Agents have written to each other several times in a row, so this one needs your approval.</p>}
          {!reads && busy && <p data-testid="thread-ask-busy">Its agent is busy and gets this when it is done.</p>}
        </div>
        {(error || !other) && <p role="alert" className="mt-2 text-[12.5px] text-danger" data-testid="thread-ask-error">{error ?? 'This thread no longer exists.'}</p>}
        <div className="mt-2.5 flex flex-wrap gap-2">
          {button('allow', reads ? 'Allow' : 'Send')}
          {reads && button('allow-all', 'Allow for all threads', 'secondary')}
          {ask.kind === 'message' && !ask.always && button('allow-hour', 'Send, and allow all for an hour', 'secondary')}
          {button('deny', reads ? 'Don’t allow' : 'Don’t send', 'ghost')}
        </div>
      </div>
    </section>
  )
}

/** One thing that waits, with a way to take it back. */
function Waiting({ thread, kind, id, title, children }: { thread: InboxThread; kind: 'mail' | 'watch'; id: string; title?: string; children: string }): JSX.Element {
  const [pending, setPending] = useState(false)
  const Icon = kind === 'mail' ? Hourglass : BellRing
  const cancel = (): void => {
    setPending(true)
    window.api.chat.cancelThreadLink({ threadId: thread.id, kind, id }).catch((reason: unknown) => {
      setPending(false)
      notifyActionError({ key: `thread-link:${id}`, label: 'Could not cancel it', title: threadDisplayTitle(thread), detail: ipcErrorMessage(reason, 'Try again.') })
    })
  }
  return (
    <li className="flex min-w-0 items-center gap-1.5 text-[12.5px] text-fg-muted" data-testid={`thread-waiting-${kind}`}>
      <Icon aria-hidden className={`${ICON} text-fg-subtle`} />
      <span className="min-w-0 truncate" title={title}>{children}</span>
      <button type="button" aria-label="Cancel" title="Cancel" disabled={pending} onClick={cancel} data-testid="thread-waiting-cancel" className="grid h-5 w-5 shrink-0 place-items-center rounded text-fg-subtle hover:bg-hover hover:text-fg disabled:opacity-50">
        <X aria-hidden className="h-3 w-3" />
      </button>
    </li>
  )
}

/** The end of a conversation: what its agent asked about other threads, and what waits between them. */
export function ThreadLinksCards({ thread, links }: { thread: InboxThread; links: ThreadLinks }): JSX.Element | null {
  const threads = useWorkspace((state) => state.inboxThreads)
  const asks = links.asks ?? []
  const messages = (links.mail ?? []).filter((mail) => mail.kind === 'message')
  const watches = links.watches ?? []
  if (asks.length + messages.length + watches.length === 0) return null
  const name = (id: string): string => {
    const other = threads.find((item) => item.id === id)
    return other ? threadDisplayTitle(other) : 'a deleted thread'
  }
  const waiting = messages.length + watches.length > 0
  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="thread-links">
      {waiting && (
        <ul className="flex min-w-0 flex-col gap-1">
          {messages.map((mail) => (
            <Waiting key={mail.id} thread={thread} kind="mail" id={mail.id} title={mail.text}>
              {`Message from “${mail.title}” ${links.held ? 'waits until you write here, as you stopped the agent' : thread.archived ? 'waits while this thread is parked' : waitsForSender(links, mail) ? 'waits until that thread is done' : 'waits until the agent is free'}`}
            </Waiting>
          ))}
          {watches.map((watch) => (
            <Waiting key={watch.threadId} thread={thread} kind="watch" id={watch.threadId}>{`Goes on when “${name(watch.threadId)}” is done`}</Waiting>
          ))}
        </ul>
      )}
      {asks.map((ask, index) => (
        <ThreadAskCard key={ask.id} thread={thread} ask={ask} above={[...messages, ...asks.slice(0, index)].map((item) => item.id).concat(watches.map((watch) => watch.threadId)).join()} />
      ))}
    </div>
  )
}
