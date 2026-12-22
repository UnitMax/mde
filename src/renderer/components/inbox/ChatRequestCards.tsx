import { useEffect, useRef, useState } from 'react'
import { Bot, LoaderCircle, Shield, ShieldAlert } from 'lucide-react'
import type { ChatPermission, ChatRequestSubagent } from '@shared/types'
import type { ChatPermissionReview } from '@shared/tool-reviewer'
import { alwaysAllowHint, hasHiddenCharacters, visibleSegments } from '@/lib/saved-permissions'
import { Button } from '@/components/ui/button'
import { permissionTitle } from '@/lib/chat'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { cn } from '@/lib/utils'
import { reviewElapsed, reviewerModelName } from '@/components/inbox/ChatReview'

export function RequestCard({
  icon,
  title,
  subagent,
  children,
  testId,
  tone = 'warn',
  aside,
  className,
}: {
  icon: React.ReactNode
  title: string
  /** At the end of the title's line, such as the time left to answer. */
  aside?: React.ReactNode
  className?: string
  /** Danger for a request whose approval can send data away in a way nothing else checks. */
  tone?: 'warn' | 'danger'
  /** A subagent of the thread asks, not the thread's own agent. */
  subagent?: ChatRequestSubagent
  children: React.ReactNode
  testId: string
}): JSX.Element {
  const from = subagent ? `Subagent${subagent.title ? ` “${subagent.title}”` : ''}` : null
  return (
    <section
      data-testid={testId}
      data-subagent={subagent?.sessionId}
      className={cn('rounded-lg border px-3.5 py-3', tone === 'danger' ? 'border-danger/60 bg-danger/10' : 'border-warn/40 bg-warn/5', className)}
      aria-label={from ? `${from}: ${title}` : title}
    >
      {from && (
        <p className="mb-1 flex min-w-0 items-center gap-1.5 text-[11.5px] text-fg-muted" data-testid="chat-request-subagent">
          <Bot aria-hidden className="h-3.5 w-3.5 shrink-0 text-fg-subtle" />
          <span className="min-w-0 truncate" title={from}>{from} asks</span>
        </p>
      )}
      <h3 className="mb-2 flex items-center gap-1.5 text-[13px] font-semibold text-fg">
        {icon}
        {aside ? <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{title}</span> : title}
        {aside}
      </h3>
      {children}
    </section>
  )
}

/**
 * How long Allow once and Always allow stay off after an open card's request changed, so a click already on its way
 * cannot approve what was on screen too briefly to read. Reject stays available.
 */
export const PERMISSION_CHANGE_HOLD_MS = 1500

/**
 * Asks the user to allow or reject something the agent wants to do. It is drawn like the question card: a quiet card at
 * the end of the conversation. In the "Auto (reviewed)" mode it is neutral while the reviewer still looks (only for a
 * call not shown in the conversation, such as a subagent's; a shown call says so on its own line) and turns amber once
 * the person is needed, with the reviewer's reason.
 */
export function PermissionCard({
  permission,
  onReply,
}: {
  permission: ChatPermission
  /** The decision, and the `revision` of the request as this card showed it when clicked. */
  onReply: (decision: 'once' | 'always' | 'reject', revision: string) => Promise<void>
}): JSX.Element {
  const [pending, setPending] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Set once the request changes while the card is open, and kept: the person should know what they read is not
  // what is asked now. Approving is held off briefly after each change.
  const [changed, setChanged] = useState(false)
  const [holding, setHolding] = useState(false)
  const shown = useRef(permission.revision)
  useEffect(() => {
    if (shown.current === permission.revision) return
    shown.current = permission.revision
    setChanged(true)
    setHolding(true)
    // The banner says it better than a refused answer's error would.
    setError(null)
    const timer = setTimeout(() => setHolding(false), PERMISSION_CHANGE_HOLD_MS)
    return () => clearTimeout(timer)
  }, [permission.revision])
  const hidden = hasHiddenCharacters(permission.resources, true) || hasHiddenCharacters(permission.save ?? [], false)
  const reply = async (decision: 'once' | 'always' | 'reject'): Promise<void> => {
    setPending(decision)
    setError(null)
    try {
      await onReply(decision, permission.revision)
    } catch (reason) {
      setError(ipcErrorMessage(reason, 'Could not send the answer.'))
      setPending(null)
    }
  }
  const review = permission.review
  const checking = review?.state === 'reviewing'
  const action = permissionTitle(permission.action)
  const from = permission.subagent ? `Subagent${permission.subagent.title ? ` “${permission.subagent.title}”` : ''}` : null
  // Without the reviewer the card says what is asked, as before; with it, what it needs from the person.
  const title = !review ? `Permission: ${action}` : checking ? 'Checking before it runs' : 'Needs your OK'
  return (
    <section
      data-testid={`chat-permission-${permission.id}`}
      data-subagent={permission.subagent?.sessionId}
      data-review={review?.state}
      aria-label={from ? `${from}: ${title}` : title}
      className={cn(
        'relative overflow-hidden rounded-[14px] border bg-panel',
        checking
          ? 'review-checking border-line-strong shadow-[0_0_0_3px_color-mix(in_oklab,var(--color-accent)_6%,transparent)]'
          : 'border-warn/45 shadow-[0_0_0_3px_color-mix(in_oklab,var(--color-warn)_7%,transparent)]',
      )}
    >
      {from && (
        <p className="flex min-w-0 items-center gap-1.5 px-4 pt-2.5 text-[11.5px] text-fg-muted" data-testid="chat-request-subagent">
          <Bot aria-hidden className="h-3.5 w-3.5 shrink-0 text-fg-subtle" />
          <span className="min-w-0 truncate" title={from}>{from} asks</span>
        </p>
      )}
      <h3 className="flex min-w-0 items-center gap-2 px-4 py-2.5 text-[13px] font-semibold text-fg">
        {checking
          ? <span aria-hidden className="review-orb relative grid h-4 w-4 shrink-0 place-items-center text-accent"><Shield className="h-3.5 w-3.5" /></span>
          : <ShieldAlert aria-hidden className="h-4 w-4 shrink-0 text-warn" />}
        <span className="min-w-0 truncate">{title}</span>
        {review?.state === 'asked' && <RiskPill risk={review.risk} />}
        {checking && review.model && <span className="shrink-0 rounded-full bg-active px-2 py-px text-[11px] font-normal text-fg-muted">{reviewerModelName(review.model)}</span>}
        <span className="ml-auto shrink-0 pl-2 text-[11.5px] font-normal text-fg-subtle">
          {checking && review.since ? <Elapsed since={review.since} /> : review ? action : null}
        </span>
      </h3>
      <div className="border-t border-line px-4 pb-3.5 pt-3">
        {permission.message && (
          <div data-testid="chat-permission-message" className="mb-2.5 max-h-48 overflow-auto whitespace-pre-wrap break-words text-[13px] text-fg-muted">
            <VisibleText text={permission.message} multiline />
            {permission.messageShortened && <p className="mt-1 text-[12px] text-fg-subtle">MDE shortened this explanation; what is asked is shown in full below.</p>}
          </div>
        )}
        {changed && (
          <p role="alert" data-testid="chat-permission-changed" className="mb-2.5 rounded-md border border-warn/60 bg-warn/10 px-2 py-1 text-[13px] font-medium text-warn">
            This request changed while it was open. Check it again before you answer.
          </p>
        )}
        {review && <ReviewLine review={review} />}
        {permission.incomplete && <p role="alert" className="mb-2.5 text-[13px] text-warn">MDE cannot read this permission request. Reject it here, or answer it in an OpenCode terminal.</p>}
        {hidden && <p role="alert" data-testid="chat-permission-hidden" className="mb-2.5 text-[13px] text-warn">This request contains invisible characters. Each one is shown as a marked code such as U+202E.</p>}
        {permission.resources.length > 0 && (
          <ul className={cn('mb-3 flex flex-col gap-0.5', permission.resources.length > 8 && 'max-h-72 overflow-auto')} data-testid="chat-permission-resources">
            {permission.resources.map((resource, index) => (
              <li key={index} className={cn('max-h-48 shrink-0 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-line bg-bg px-2.5 py-1.5 font-mono text-[12px] text-fg-muted', checking && 'review-reading')}>
                <VisibleText text={resource} multiline />
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap items-center gap-1.5">
          {checking && <span className="mr-auto text-[11.5px] text-fg-subtle">Usually a second or two. Or decide now:</span>}
          <Button size="sm" variant={checking ? 'secondary' : 'default'} className="cursor-pointer" disabled={pending !== null || holding || permission.incomplete} onClick={() => void reply('once')}>
            {pending === 'once' && <LoaderCircle className="h-3.5 w-3.5 animate-spin" />}
            Allow once
          </Button>
          {!checking && (
            <Button size="sm" variant="secondary" className="cursor-pointer" disabled={pending !== null || holding || permission.incomplete || permission.saveIncomplete} onClick={() => void reply('always')}>
              {pending === 'always' && <LoaderCircle className="h-3.5 w-3.5 animate-spin" />}
              Always allow
            </Button>
          )}
          <Button size="sm" variant="ghost" className="cursor-pointer text-danger hover:bg-danger/10 hover:text-danger" disabled={pending !== null} onClick={() => void reply('reject')}>
            {pending === 'reject' && <LoaderCircle className="h-3.5 w-3.5 animate-spin" />}
            Reject
          </Button>
        </div>
        {permission.saveIncomplete && !permission.incomplete && !checking && (
          <p data-testid="chat-permission-save-unreadable" className="mt-2 text-[12px] leading-snug text-fg-subtle">
            Always allow is off: MDE cannot read what it would save. Allow once still works.
          </p>
        )}
        {!checking && <AlwaysAllowHint permission={permission} />}
        {error && <p role="alert" className="mt-2 text-xs text-danger">{error}</p>}
      </div>
    </section>
  )
}

const RISK_LABEL: Record<'low' | 'medium' | 'high', string> = { low: 'Low risk', medium: 'Medium risk', high: 'High risk' }

function RiskPill({ risk }: { risk: 'low' | 'medium' | 'high' }): JSX.Element {
  return (
    <span data-testid="chat-permission-risk" className={cn('shrink-0 rounded-full px-2 py-px text-[11px] font-normal', risk === 'high' ? 'bg-danger/12 text-danger' : 'bg-warn/12 text-warn')}>
      {RISK_LABEL[risk]}
    </span>
  )
}

/** Seconds since the review began, counting up. */
function Elapsed({ since }: { since: number }): JSX.Element {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  return <span className="tabular-nums">{reviewElapsed(now - since)}</span>
}

/**
 * What the tool reviewer made of the request, in the "Auto (reviewed)" mode: still looking (the person may answer
 * meanwhile), why it asks, or why it could not judge.
 */
function ReviewLine({ review }: { review: ChatPermissionReview }): JSX.Element | null {
  if (review.state === 'reviewing') return null
  if (review.state === 'unavailable') {
    return (
      <p data-testid="chat-permission-review" data-state="unavailable" className="mb-2.5 border-l-2 border-warn/60 py-0.5 pl-2.5 text-[12.5px] leading-snug text-fg-muted">
        <span className="font-medium text-fg">Not reviewed:</span> {review.reason}
      </p>
    )
  }
  return (
    <p data-testid="chat-permission-review" data-state="asked" data-risk={review.risk} className={cn('mb-2.5 border-l-2 py-0.5 pl-2.5 text-[12.5px] leading-snug text-fg-muted', review.risk === 'high' ? 'border-danger/60' : 'border-warn/60')}>
      <VisibleText text={review.reason} />
      <span className="text-fg-subtle"> — {review.by === 'rules' ? 'MDE’s rules' : review.model ? reviewerModelName(review.model) : 'reviewer'}</span>
    </p>
  )
}

/** Text with each hidden character shown as a marked `U+XXXX` code. */
function VisibleText({ text, multiline = false }: { text: string; multiline?: boolean }): JSX.Element {
  return (
    <>
      {visibleSegments(text, multiline).map((segment, index) => segment.hidden
        ? <span key={index} title="Invisible character" className="mx-px rounded-sm border border-warn/60 px-0.5 text-[0.85em] text-warn">{segment.code}</span>
        : <span key={index}>{segment.text}</span>)}
    </>
  )
}

/** Up to this many saved patterns are listed inline in the sentence; more get a list of their own. */
const INLINE_PATTERNS = 5

/** What "Always allow" would save, said before it is chosen: it is for the whole project, and may be every such call. */
function AlwaysAllowHint({ permission }: { permission: ChatPermission }): JSX.Element | null {
  const hint = alwaysAllowHint(permission.action, permission.save)
  if (!hint || permission.incomplete || permission.saveIncomplete) return null
  // Whitespace kept as it is, so `one  two` and `one two` look different; long patterns wrap.
  const code = (pattern: string): JSX.Element => (
    <code className="inbox-code-font whitespace-pre-wrap break-all rounded bg-bg px-1 text-[11.5px] text-fg-muted"><VisibleText text={pattern} /></code>
  )
  const list = (patterns: readonly string[]): JSX.Element => (
    <ul className="mt-1 flex max-h-40 flex-col gap-0.5 overflow-auto" data-testid="chat-permission-always-patterns">
      {patterns.map((pattern, index) => <li key={index}>{code(pattern)}</li>)}
    </ul>
  )
  if (hint.broad) {
    // The warning says how broad it is; the list under it says exactly what is saved, `*` included.
    const save = permission.save ?? []
    return (
      <div data-testid="chat-permission-always-hint" data-broad className="mt-2 text-[12px] leading-snug text-warn">
        <p>
          Always allow covers <strong className="font-semibold">every {hint.noun}</strong> in this project from now on, in all its threads, not just this one.
          {' '}You can remove it under Permissions in the sidebar.
        </p>
        {save.length > 1 && (
          <>
            <p className="mt-1 text-fg-subtle">It saves these {save.length} patterns:</p>
            {list(save)}
          </>
        )}
      </div>
    )
  }
  if (hint.patterns.length > INLINE_PATTERNS) {
    return (
      <div data-testid="chat-permission-always-hint" className="mt-2 text-[12px] leading-snug text-fg-subtle">
        <p>Always allow saves these {hint.patterns.length} patterns for this project, in all its threads. You can remove them under Permissions in the sidebar.</p>
        {list(hint.patterns)}
      </div>
    )
  }
  return (
    <p data-testid="chat-permission-always-hint" className="mt-2 text-[12px] leading-snug text-fg-subtle">
      Always allow saves{' '}
      {hint.patterns.map((pattern, index) => (
        <span key={index}>
          {index > 0 && ', '}
          {code(pattern)}
        </span>
      ))}{' '}
      for this project, in all its threads.
      {' '}You can remove it under Permissions in the sidebar.
    </p>
  )
}
