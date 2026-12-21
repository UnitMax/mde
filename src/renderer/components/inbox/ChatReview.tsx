import { createContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ShieldAlert, ShieldCheck, ShieldX, Shield } from 'lucide-react'
import type { ChatPermission, ChatPart, ChatReviewedCall } from '@shared/types'
import type { ReviewAnswer } from '@/store/review-answers'
import { ACTIVITY_LINE } from '@/components/inbox/chat-ui'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { cn } from '@/lib/utils'

/** A permission request waiting on a tool call shown in the conversation, and how to answer it from the call's row. */
export interface CallRequest {
  permission: ChatPermission
  reply: (decision: 'once' | 'reject', revision: string) => Promise<void>
}

/** The open thread's permission requests by the tool call they are for, so the call's row can show the review. */
export const CallRequestsContext = createContext<Readonly<Record<string, CallRequest>> | undefined>(undefined)

/** The person's own answers in a reviewed thread, by tool call. */
export const ReviewAnswersContext = createContext<Readonly<Record<string, ReviewAnswer>> | undefined>(undefined)

type ToolPart = Extract<ChatPart, { kind: 'tool' }>

/** How long Allow stays off after the request changed under the pointer, as on the card. */
const CHANGE_HOLD_MS = 1500

/** "nvidia/nemotron-3.5-super-vl:free" → "nemotron-3.5-super-vl": the model's own name, without its route. */
export function reviewerModelName(model: string): string {
  return model.split('/').filter(Boolean).pop()!.replace(/:[a-z]+$/i, '') || model
}

/** 4s, 1m 05s */
export function reviewElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`
}

/** How long a review took, for its note: "in 1.4s". */
function tookText(ms: number | undefined): string {
  if (ms === undefined) return ''
  return ms < 10_000 ? ` in ${(ms / 1000).toFixed(1)}s` : ` in ${reviewElapsed(ms)}`
}

function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [active])
  return now
}

/** What the request is for, in a line: the command, the file, the address. */
function requestSubject(permission: ChatPermission, part: ToolPart): string {
  const first = permission.resources[0]?.replace(/\s+/g, ' ').trim()
  if (first) return permission.resources.length > 1 ? `${first} +${permission.resources.length - 1}` : first
  return part.name
}

/**
 * A tool call the tool reviewer is looking at, on the call's own line: a still shield, "Reviewing", the model and how
 * long it has taken, and Allow and Reject, so the person can step in at any moment. The only motion is a soft light
 * passing over the line now and then (`review-pass`), apart from the turn's spinner above it.
 */
export function ReviewingRow({ part, request }: { part: ToolPart; request: CallRequest }): JSX.Element {
  const { permission } = request
  const review = permission.review?.state === 'reviewing' ? permission.review : null
  const now = useNow(true)
  const [pending, setPending] = useState<'once' | 'reject' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [holding, setHolding] = useState(false)
  const shown = useRef(permission.revision)
  useEffect(() => {
    if (shown.current === permission.revision) return
    shown.current = permission.revision
    setHolding(true)
    const timer = setTimeout(() => setHolding(false), CHANGE_HOLD_MS)
    return () => clearTimeout(timer)
  }, [permission.revision])
  const answer = async (decision: 'once' | 'reject'): Promise<void> => {
    setPending(decision)
    setError(null)
    try {
      await request.reply(decision, permission.revision)
    } catch (reason) {
      setError(ipcErrorMessage(reason, 'Could not send the answer.'))
      setPending(null)
    }
  }
  const subject = requestSubject(permission, part)
  const elapsed = review?.since ? reviewElapsed(now - review.since) : null
  const model = review?.model ? reviewerModelName(review.model) : null
  return (
    <div data-testid={`chat-tool-${part.id}`} data-review="reviewing" role="group" aria-label={`Reviewing: ${subject}`} className="min-w-0">
      <div className={cn(ACTIVITY_LINE, 'review-pass')}>
        <span aria-hidden className="grid h-[15px] w-[15px] shrink-0 place-items-center text-accent">
          <Shield strokeWidth={1.75} className="h-[15px] w-[15px]" />
        </span>
        <span className="shrink-0 text-fg-muted">Reviewing</span>{' '}
        <span className="inbox-code-font min-w-0 flex-1 truncate text-[12.5px] text-[var(--chat-step)]" title={permission.resources.join('\n')}>{subject}</span>
        <span className="ml-auto flex shrink-0 items-center gap-1.5 pl-2 text-[11.5px] tabular-nums text-fg-subtle">
          {(model || elapsed) && (
            <span data-testid="chat-review-status" title={review?.model ? `The tool reviewer (${review.model}) is checking this call` : 'The tool reviewer is checking this call'}>
              {[model, elapsed].filter(Boolean).join(' · ')}
            </span>
          )}
          <button
            type="button"
            data-testid="chat-review-allow"
            disabled={pending !== null || holding || permission.incomplete}
            onClick={() => void answer('once')}
            title="Allow this call once, without waiting for the reviewer"
            className="h-[22px] cursor-pointer rounded-md border border-line-strong px-2 text-[11.5px] text-fg transition-colors hover:bg-hover disabled:cursor-default disabled:opacity-50"
          >
            Allow
          </button>
          <button
            type="button"
            data-testid="chat-review-reject"
            disabled={pending !== null}
            onClick={() => void answer('reject')}
            title="Reject this call"
            className="h-[22px] cursor-pointer rounded-md px-2 text-[11.5px] text-fg-muted transition-colors hover:bg-danger/10 hover:text-danger disabled:cursor-default disabled:opacity-50"
          >
            Reject
          </button>
        </span>
      </div>
      {error && <p role="alert" className="pl-7 pt-1 text-[12px] text-danger">{error}</p>}
    </div>
  )
}

/**
 * A tool call whose request needs the person: the reviewer asked, could not judge, or the thread asks for everything.
 * The line says so; the request's card at the end of the conversation is where it is answered, and a click goes there.
 */
export function WaitingRow({ part, request }: { part: ToolPart; request: CallRequest }): JSX.Element {
  const { permission } = request
  const subject = requestSubject(permission, part)
  const goToCard = (): void => {
    const card = document.querySelector<HTMLElement>(`[data-testid="chat-permission-${CSS.escape(permission.id)}"]`)
    card?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    card?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true })
  }
  return (
    <div data-testid={`chat-tool-${part.id}`} data-review="waiting" className="min-w-0">
      <button type="button" onClick={goToCard} title="Go to the request" className={cn(ACTIVITY_LINE, 'cursor-pointer transition-colors hover:bg-hover/70')}>
        <ShieldAlert aria-hidden strokeWidth={1.75} className="h-[15px] w-[15px] shrink-0 text-warn" />
        <span className="shrink-0 text-fg">Waiting for you</span>{' '}
        <span className="inbox-code-font min-w-0 flex-1 truncate text-[12.5px] text-[var(--chat-step)]">{subject}</span>
        <span className="ml-auto shrink-0 pl-2 text-[11.5px] text-fg-subtle">Answer below ↓</span>
      </button>
    </div>
  )
}

/** A note under the pointer, placed above the chip it explains (or below when there is no room). */
function HoverNote({ children, note }: { children: ReactNode; note: ReactNode }): JSX.Element {
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const timer = useRef<number | null>(null)
  const card = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null)
  useEffect(() => () => { if (timer.current !== null) window.clearTimeout(timer.current) }, [])
  useEffect(() => {
    if (!anchor || !card.current) return setPlace(null)
    const width = card.current.offsetWidth
    const height = card.current.offsetHeight
    const left = Math.max(8, Math.min(window.innerWidth - width - 8, anchor.right - width))
    const top = anchor.top - height - 8 >= 8 ? anchor.top - height - 8 : anchor.bottom + 8
    setPlace({ left, top })
  }, [anchor])
  return (
    <span
      className="inline-flex"
      onPointerEnter={(event) => {
        const target = event.currentTarget
        timer.current = window.setTimeout(() => setAnchor(target.getBoundingClientRect()), 250)
      }}
      onPointerLeave={() => {
        if (timer.current !== null) window.clearTimeout(timer.current)
        setAnchor(null)
      }}
    >
      {children}
      {anchor && createPortal(
        <div
          ref={card}
          role="tooltip"
          data-testid="chat-review-note"
          className="pointer-events-none fixed z-[65] w-[21rem] rounded-xl border border-line-strong bg-elevated px-3 py-2.5 text-[12px] leading-relaxed text-fg-muted shadow-[0_14px_40px_rgb(0_0_0/0.5)] [animation:mde-menu-in_120ms_ease-out]"
          style={place ?? { left: -9999, top: -9999 }}
        >
          {note}
        </div>,
        document.body,
      )}
    </span>
  )
}

/**
 * The verdict on a tool call, at the start of its line's small print: let through by the reviewer's model (green) or
 * by MDE's rules (quiet), or answered by the person. The pointer on it says who and why.
 */
export function ReviewBadge({ reviewed, answer }: { reviewed?: ChatReviewedCall; answer?: ReviewAnswer }): JSX.Element | null {
  const pill = 'inline-flex h-[18px] items-center gap-1 rounded-full px-2 text-[11px] font-normal leading-none'
  if (answer) {
    const rejected = answer === 'reject'
    const label = rejected ? 'Rejected by you' : answer === 'always' ? 'Always allowed' : 'Allowed by you'
    return (
      <span data-testid="chat-review-badge" data-verdict={answer} className={cn(pill, rejected ? 'bg-danger/10 text-danger' : 'bg-active text-fg-muted')}>
        {rejected && <ShieldX aria-hidden className="h-3 w-3" />}
        {label}
      </span>
    )
  }
  if (!reviewed) return null
  const model = reviewed.by === 'model'
  const title = model ? `Approved by the reviewer${tookText(reviewed.ms)}` : 'Approved by MDE’s rules'
  return (
    <HoverNote note={(
      <>
        <span className="mb-0.5 flex items-center gap-1.5 font-medium text-fg">
          <ShieldCheck aria-hidden className={cn('h-3.5 w-3.5', model ? 'text-ok' : 'text-fg-muted')} />
          {title}
        </span>
        <span className="block">{reviewed.reason}</span>
        <span className="mt-1 block text-[11px] text-fg-subtle">
          {model ? `${reviewed.model ? `${reviewed.model} · ` : ''}Auto (reviewed)` : 'A fixed rule, checked before any model · Auto (reviewed)'}
        </span>
      </>
    )}>
      <span
        data-testid="chat-review-badge"
        data-verdict={reviewed.by}
        aria-label={`${title}: ${reviewed.reason}`}
        className={cn(pill, model ? 'bg-ok/10 text-[color-mix(in_oklab,var(--color-ok)_85%,var(--color-fg))]' : 'bg-active text-fg-muted')}
      >
        <ShieldCheck aria-hidden className="h-3 w-3" />
        {model ? 'Reviewed' : 'Rule'}
      </span>
    </HoverNote>
  )
}
