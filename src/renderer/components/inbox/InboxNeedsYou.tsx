import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, CheckCheck, Inbox } from 'lucide-react'
import type { ToastDetails } from '@shared/desktop-toasts'
import type { InboxThread } from '@shared/types'
import { useInboxClock } from '@/components/InboxPanel'
import { ToastDetailsBody } from '@/components/ToastCard'
import { SIDEBAR_SAYS, SidebarTool, SidebarTools } from '@/components/ui/sidebar-sheet'
import { ChiefProposalCard } from '@/components/inbox/ChiefProposals'
import { ProjectIcon } from '@/components/inbox/ProjectIcon'
import { inboxStatusChip, inboxThreadFolder, shortAge } from '@/lib/inbox'
import { needsYou, needsYouWords } from '@/lib/needs-you'
import { answerDetails, readThreadNews, TOAST_ANSWERED_MS, type ToastRequest } from '@/lib/toast-details'
import { threadDisplayTitle } from '@/lib/toasts'
import { useInboxChat } from '@/store/inbox-chat'
import { useWorkspace } from '@/store/workspace'

/** How many results are read and drawn before the rest is asked for. */
export const NEEDS_YOU_READY_SHOWN = 8

function markRead(thread: InboxThread): void {
  void useWorkspace.getState().setInboxThreadRead(thread.id, true)
}

/**
 * What a thread asks, why it failed or how its reply starts, read when the card comes and again with each news of the
 * thread. The answer goes the same way as one from a toast, so what is allowed is only what the card shows.
 */
function useNews(thread: InboxThread): { details?: ToastDetails; answer: (action: string) => void } {
  const [request, setRequest] = useState<ToastRequest | null>(null)
  const [round, setRound] = useState(0)
  // The open conversation knows when one of several requests was answered there, which the thread's state does not show.
  const asked = useInboxChat((store) => store.threads[thread.id]?.requests)
  const current = useRef(0)
  const timer = useRef<number>()
  const busy = useRef(false)

  useEffect(() => {
    if (busy.current) return
    const read = current.current += 1
    readThreadNews(thread)
      .then((news) => { if (read === current.current) setRequest(news) })
      .catch(() => { if (read === current.current) setRequest(null) })
    // Not `thread` itself: marking it read, renaming or pinning it is no news.
  }, [thread.id, thread.status, thread.attentionReason, thread.lastActivityAt, thread.sendError, asked, round])

  useEffect(() => () => {
    current.current += 1
    window.clearTimeout(timer.current)
  }, [])

  const answer = (action: string): void => {
    if (!request || busy.current) return
    const mine = current.current += 1
    busy.current = true
    void answerDetails(request, action, (details) => {
      if (mine === current.current) setRequest({ ...request, details })
    }).then((sent) => {
      busy.current = false
      if (mine !== current.current || !sent) return
      // An agent can wait for several answers, and the thread's state then stays the same: the next one takes its place.
      timer.current = window.setTimeout(() => setRound((value) => value + 1), TOAST_ANSWERED_MS)
    })
  }
  // The card has the age of the news, beside which how long the turn took would read as a second age.
  const { duration: _duration, ...details } = request?.details ?? {}
  return { ...(request ? { details } : {}), answer }
}

function Card({ thread, now, above }: {
  thread: InboxThread
  now: number
  /** The cards above, as text: when it changes, this one may have moved under the pointer. */
  above: string
}): JSX.Element {
  const folders = useInboxChat((store) => store.folders)
  const project = inboxThreadFolder(thread, folders)
  const { details, answer } = useNews(thread)
  const chip = inboxStatusChip(thread)
  const title = threadDisplayTitle(thread)
  const open = (): void => useWorkspace.getState().selectInboxThread(thread.id)
  const waiting = thread.status === 'attention'
  return (
    <li
      className="mde-toast soft-card relative overflow-hidden rounded-xl border bg-elevated"
      data-tone={chip?.tone === 'muted' ? undefined : chip?.tone}
      data-testid="needs-you-card"
      data-thread={thread.id}
    >
      {/* The whole card, under its words, so that the buttons on it are not buttons inside a button. */}
      <button
        type="button"
        className="absolute inset-0 cursor-pointer rounded-[11px] outline-none transition-colors hover:bg-hover/40 focus-visible:bg-hover"
        onClick={open}
        data-testid="needs-you-open"
        aria-label={`${chip?.label ?? 'News'}: ${title}`}
      />
      <div className="pointer-events-none relative flex items-start gap-2 px-3 py-2.5">
        {/* As tall as the title's line, in whole screen pixels, so the icon sits on its middle in every card. */}
        <span className="flex h-[round(19px,var(--device-pixel,1px))] shrink-0 items-center">
          <ProjectIcon icon={project?.icon} name={project?.name} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-medium leading-[19px] text-fg" title={title}>{title}</p>
          <p className="flex min-w-0 gap-2 text-[12px] leading-[17px] text-fg-subtle">
            {chip && <span className="mde-toast-label shrink-0">{chip.label}</span>}
            {project && <span className="min-w-0 truncate">{project.name}</span>}
            <span className="shrink-0 tabular-nums">{shortAge(thread.lastActivityAt, now)}</span>
          </p>
        </div>
        {!waiting && (
          <SidebarTool label="Mark as read" className="pointer-events-auto -mr-1.5 -mt-0.5 shrink-0" data-testid="needs-you-read" onClick={() => markRead(thread)}>
            <Check aria-hidden />
          </SidebarTool>
        )}
      </div>
      {details && <ToastDetailsBody details={details} openable below={above} onOpen={open} onAnswer={answer} />}
    </li>
  )
}

function Group({ label, threads, now, above }: { label: string; threads: readonly InboxThread[]; now: number; above: readonly { id: string }[] }): JSX.Element | null {
  if (threads.length === 0) return null
  return (
    <section className="min-w-0" aria-label={label}>
      <h4 className="px-1 pb-1.5 pt-3 text-[11px] font-medium text-fg-subtle">{label}</h4>
      <ul className="flex min-w-0 flex-col gap-2">
        {threads.map((thread, index) => (
          <Card key={thread.id} thread={thread} now={now} above={[...above, ...threads.slice(0, index)].map((item) => item.id).join()} />
        ))}
      </ul>
    </section>
  )
}

/**
 * Everything that waits for the person, over all projects: the agents that asked, with buttons to answer them, what the
 * chief of staff proposed, what
 * failed and what is ready to look at. MDE works it out from the threads' states; no model is asked.
 */
export function InboxNeedsYou(): JSX.Element {
  const threads = useWorkspace((state) => state.inboxThreads)
  const now = useInboxClock()
  const [every, setEvery] = useState(false)
  const needs = useMemo(() => needsYou(threads), [threads])
  const { waiting, proposed, failed, ready } = needs
  const shown = every ? ready : ready.slice(0, NEEDS_YOU_READY_SHOWN)
  const seen = [...failed, ...ready]
  return (
    <>
      <SidebarTools>
        <span className={SIDEBAR_SAYS} role="status" data-testid="needs-you-words">{needsYouWords(needs)}</span>
        {seen.length > 0 && (
          <SidebarTool
            label="Mark all as read"
            title={waiting.length + proposed.length > 0 ? 'Mark all as read. What waits for an answer stays' : 'Mark all as read'}
            data-testid="needs-you-read-all"
            onClick={() => seen.forEach(markRead)}
          >
            <CheckCheck aria-hidden />
          </SidebarTool>
        )}
      </SidebarTools>
      {waiting.length + proposed.length + seen.length === 0 ? (
        <div data-testid="needs-you-empty" className="flex flex-1 flex-col items-center justify-center gap-2 px-6 py-10 text-center">
          <Inbox aria-hidden className="h-5 w-5 text-fg-subtle" />
          <p className="text-[13px] text-fg-muted">Nothing needs you.</p>
          <p className="text-[12px] leading-snug text-fg-subtle">Threads that ask, fail or finish show up here.</p>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-3" data-testid="needs-you-list">
          <Group label="Waiting for you" threads={waiting} now={now} above={[]} />
          {proposed.length > 0 && (
            <section className="min-w-0" aria-label="Proposed">
              <h4 className="px-1 pb-1.5 pt-3 text-[11px] font-medium text-fg-subtle">Proposed by your chief of staff</h4>
              <div className="flex min-w-0 flex-col gap-2">
                {proposed.map((proposal, index) => (
                  <ChiefProposalCard key={proposal.id} proposal={proposal} above={[...waiting, ...proposed.slice(0, index)].map((item) => item.id).join()} />
                ))}
              </div>
            </section>
          )}
          <Group label="Failed" threads={failed} now={now} above={[...waiting, ...proposed]} />
          <Group label="Ready to look at" threads={shown} now={now} above={[...waiting, ...proposed, ...failed]} />
          {shown.length < ready.length && (
            <button type="button" className="mde-toast-button mt-2" data-testid="needs-you-more" onClick={() => setEvery(true)}>
              Show {ready.length - shown.length} more
            </button>
          )}
        </div>
      )}
    </>
  )
}
