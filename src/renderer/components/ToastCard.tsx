import { useEffect, useState, type KeyboardEvent, type ReactNode } from 'react'
import { AlarmClock, Bot, CalendarClock, Send, SquareTerminal, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { toastAsks, type DesktopToast, type ToastDetails, type ToastIcon } from '@shared/desktop-toasts'

/** How long a card that came or moved takes no click while there are buttons to press, so one already on its way hits nothing else. */
export const TOAST_HOLD_MS = 1000

const CHECK = <path d="m8.6 13.3 3 3 5.8-6.4" />
const QUESTION = <><path d="M10.4 10.6a2.7 2.7 0 0 1 5.2.9c0 1.8-2.6 2.1-2.6 3.6" /><path d="M13 18.1v.01" /></>
const ALARM = <><path d="M13 8.3v5.6" /><path d="M13 17.6v.01" /></>
const icon = (Icon: typeof X): ReactNode => <Icon x={7} y={7} width={12} height={12} strokeWidth={2.25} />

/** The sign inside the ring, on its 26 × 26 grid. */
const SIGNS: Record<ToastIcon, ReactNode> = {
  done: CHECK,
  input: QUESTION,
  permission: QUESTION,
  failed: ALARM,
  error: ALARM,
  woke: icon(AlarmClock),
  background: icon(Send),
  'agent-thread': icon(Bot),
  automation: icon(CalendarClock),
  'agent-terminal': icon(SquareTerminal),
  approval: icon(SquareTerminal),
}

/** What a card draws: the same for a toast in the window and one on the desktop. */
export type ToastCardView = DesktopToast

/** What is under a card, as text that changes when the card may have moved: cards stack up from the bottom. */
export function toastsBelow(toasts: readonly Pick<DesktopToast, 'id' | 'leaving' | 'details'>[], index: number): string {
  return toasts.slice(index + 1).map((toast) => `${toast.id}${toast.leaving ? '-' : ''}${toast.details ? '+' : ''}${toast.details?.state ?? ''}`).join()
}

/** Whether any of the cards has buttons that answer: a click may then be on its way to one when the cards move. */
export function toastsAsk(toasts: readonly Pick<DesktopToast, 'details'>[]): boolean {
  return toasts.some((toast) => Boolean(toast.details?.actions?.length))
}

/**
 * One toast: a sign in a ring that runs out with its time (if it has one), what it is about, the kind of news, and below that its
 * details and buttons, if it has any. The window's toaster and the desktop's both draw these, so a toast looks the same
 * wherever it is.
 */
export function ToastCard({
  toast,
  desktop = false,
  below = '',
  guard = false,
  stays = toastAsks(toast),
  onOpen,
  onDismiss,
  onAnswer,
}: {
  toast: ToastCardView
  /** On the desktop, whose window never has the keyboard. */
  desktop?: boolean
  /** From `toastsBelow`. */
  below?: string
  /** From `toastsAsk`. */
  guard?: boolean
  /** No time runs out on it. */
  stays?: boolean
  onOpen: () => void
  onDismiss: () => void
  onAnswer: (action: string) => void
}): JSX.Element {
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    onDismiss()
  }
  const { details } = toast
  const holding = useHold(`${below}|${details ? '+' : ''}`)
  // A second click on "Allow once" lands where the button was, and one meant for a card that has just moved on another:
  // neither is meant to open a thread and bring MDE forward.
  const open = (): void => {
    if (!details?.state && !(guard && holding)) onOpen()
  }
  // Why something failed is always shown in full, not cut to the end of a line.
  const failure = toast.icon === 'error' ? toast.detail : undefined

  return (
    <div className="mde-toast-slot" data-leaving={toast.leaving || undefined}>
      <div className="min-h-0 overflow-hidden">
        <div className="pt-2">
          <div
            role="status"
            className="mde-toast group relative overflow-hidden rounded-xl border bg-elevated"
            data-tone={toast.tone}
            data-testid="toast"
            onKeyDown={onKeyDown}
          >
            {/* The whole card, under its words, so that the buttons on it are not buttons inside a button. */}
            <button
              type="button"
              className="absolute inset-0 cursor-pointer rounded-[11px] outline-none focus-visible:bg-hover disabled:cursor-default"
              onClick={open}
              disabled={!toast.openable}
              data-testid="toast-open"
              aria-label={`${toast.label}: ${toast.title}`}
            />
            <div className="pointer-events-none relative flex items-center gap-[11px] py-[10px] pl-3 pr-3.5">
              <svg className="mde-toast-ring h-[26px] w-[26px] shrink-0" viewBox="0 0 26 26" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <circle className="mde-toast-track" cx={13} cy={13} r={11} strokeWidth={1.5} />
                {!toast.leaving && !stays && (
                  <circle
                    className="mde-toast-countdown"
                    cx={13}
                    cy={13}
                    r={11}
                    strokeWidth={1.5}
                    transform="rotate(-90 13 13)"
                    style={{ animationDuration: `${toast.duration}ms` }}
                    data-held={toast.details?.state}
                    onAnimationEnd={onDismiss}
                    data-testid="toast-countdown"
                  />
                )}
                {SIGNS[toast.icon]}
              </svg>
              <span className="min-w-0 flex-1">
                <span
                  className={cn('mde-toast-title block truncate text-[13px] font-medium leading-[19px] text-fg', toast.icon === 'approval' && 'font-mono text-[12px]')}
                  data-testid="toast-title"
                >
                  {toast.title}
                </span>
                <span className="mt-px flex min-w-0 items-baseline gap-2 text-[12px] leading-[17px]">
                  <span className="mde-toast-label min-w-0 max-w-full shrink-0 truncate">{toast.label}</span>
                  {toast.detail && !failure && <span className="min-w-0 truncate text-fg-subtle" data-testid="toast-detail">{toast.detail}</span>}
                </span>
              </span>
            </div>
            {failure && <p className="pointer-events-none relative line-clamp-4 break-words px-3 pb-3 text-[12.5px] leading-[18px] text-fg-muted" data-testid="toast-detail">{failure}</p>}
            {details && <Details details={details} openable={toast.openable} holding={holding} onOpen={onOpen} onAnswer={onAnswer} />}
            <button
              type="button"
              className="mde-toast-close absolute right-2 top-[14px] grid h-6 w-6 place-items-center rounded-[7px] text-fg-muted opacity-0 outline-none transition-opacity hover:bg-hover hover:text-fg focus-visible:opacity-100 group-hover:opacity-100"
              onClick={onDismiss}
              aria-label="Dismiss"
              title={desktop ? 'Dismiss' : 'Dismiss (Esc)'}
              data-testid="toast-dismiss"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

/** True for a moment after the card came, or whenever something under it changed and it may have moved. */
export function useHold(below: string): boolean {
  const [settled, setSettled] = useState<string | null>(null)
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(below), TOAST_HOLD_MS)
    return () => window.clearTimeout(timer)
  }, [below])
  return settled !== below
}

function Details({ details, openable, holding, onOpen, onAnswer }: {
  details: ToastDetails
  openable: boolean
  holding: boolean
  onOpen: () => void
  onAnswer: (action: string) => void
}): JSX.Element {
  const { ask, text, code, changes, duration, actions = [], state, said, problem } = details
  const openThread = details.openThread && openable
  const facts = changes || duration
  return (
    // All of it lets clicks through to the card's own button: its animation puts it above that one.
    <div className="mde-toast-details pointer-events-none">
      <div className="min-h-0 overflow-hidden">
        <div className="relative flex flex-col gap-2 px-3 pb-3 text-[12.5px] leading-[18px]" data-testid="toast-details">
          {ask && <p className="line-clamp-5 whitespace-pre-line break-words text-fg" data-testid="toast-ask">{ask}</p>}
          {text && <p className="line-clamp-3 break-words text-fg-muted" data-testid="toast-text">{text}</p>}
          {/* Never cut here: what can be allowed must all be in sight, and `toast-details.ts` keeps it short. */}
          {code?.map((entry, index) => (
            <code key={index} className="block whitespace-pre-wrap break-all rounded-[7px] bg-bg px-2.5 py-1.5 font-mono text-[11.5px] leading-[17px] text-fg [box-shadow:inset_0_0_0_1px_var(--color-line)]" data-testid="toast-code">{entry}</code>
          ))}
          {facts && (
            <p className="flex gap-2.5 text-[12px] leading-4 tabular-nums text-fg-subtle" data-testid="toast-facts">
              {changes && <span>{changes.files} {changes.files === 1 ? 'file' : 'files'}</span>}
              {changes && (changes.additions > 0 || changes.deletions > 0) && (
                <span>
                  {changes.additions > 0 && <span className="text-ok">+{changes.additions}</span>}
                  {changes.additions > 0 && changes.deletions > 0 && ' '}
                  {changes.deletions > 0 && <span className="text-danger">−{changes.deletions}</span>}
                </span>
              )}
              {duration && <span>{duration}</span>}
            </p>
          )}
          {problem && <p role="alert" className="break-words text-danger" data-testid="toast-problem">{problem}</p>}
          {state === 'answered' ? (
            <p className="flex min-h-7 items-center text-fg-muted" data-testid="toast-said">{said}</p>
          ) : (actions.length > 0 || openThread) && (
            // It takes the clicks between and on buttons that are off, which would otherwise open the thread.
            <div className="pointer-events-auto mt-0.5 flex w-fit max-w-full flex-wrap gap-[7px]">
              {actions.map((action) => (
                <button
                  key={action.id}
                  type="button"
                  className="mde-toast-button"
                  data-primary={action.primary || undefined}
                  disabled={state === 'sending' || holding}
                  onClick={() => onAnswer(action.id)}
                  data-testid={`toast-action-${action.id}`}
                >
                  {action.label}
                </button>
              ))}
              {openThread && <button type="button" className="mde-toast-button" disabled={holding} onClick={onOpen} data-testid="toast-open-thread">Open thread</button>}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
