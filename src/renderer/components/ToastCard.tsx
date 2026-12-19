import type { KeyboardEvent, ReactNode } from 'react'
import {
  AlarmClock,
  Bot,
  CalendarClock,
  CheckCircle2,
  CircleAlert,
  MessageCircleQuestion,
  Send,
  ShieldQuestion,
  SquareTerminal,
  TerminalSquare,
  X,
  type LucideIcon
} from 'lucide-react'
import { cn } from '@/lib/utils'
import type { DesktopToast, ToastIcon } from '@shared/desktop-toasts'

const ICONS: Record<ToastIcon, LucideIcon> = {
  done: CheckCircle2,
  input: MessageCircleQuestion,
  permission: ShieldQuestion,
  failed: CircleAlert,
  woke: AlarmClock,
  background: Send,
  'agent-thread': Bot,
  automation: CalendarClock,
  'agent-terminal': SquareTerminal,
  approval: TerminalSquare,
  error: CircleAlert
}

/** What a card draws: the same for a toast in the window and one on the desktop. */
export type ToastCardView = DesktopToast

/**
 * One toast: its icon, the kind of news, what it is about, and a bar that runs out with its time. The window's toaster
 * and the desktop's both draw these, so a toast looks the same wherever it is.
 */
export function ToastCard({
  toast,
  source,
  onOpen,
  onDismiss
}: {
  toast: ToastCardView
  /** Who the toast is from, before its label; the desktop's cards say MDE, since they sit among other windows. */
  source?: ReactNode
  onOpen: () => void
  onDismiss: () => void
}): JSX.Element {
  const Icon = ICONS[toast.icon]
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    onDismiss()
  }

  return (
    <div className="mde-toast-slot" data-leaving={toast.leaving || undefined}>
      <div className="min-h-0 overflow-hidden">
        <div className="pt-2">
          <div
            role="status"
            className="mde-toast group relative overflow-hidden rounded-lg border border-line-strong bg-elevated"
            data-tone={toast.tone}
            data-testid="toast"
            onKeyDown={onKeyDown}
          >
            <button
              type="button"
              className="flex w-full items-start gap-3 py-2.5 pl-3 pr-9 text-left outline-none focus-visible:bg-hover"
              onClick={onOpen}
              disabled={!toast.openable}
              data-testid="toast-open"
              title={toast.openable ? 'Go there' : undefined}
            >
              <span className="mde-toast-icon mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-full">
                <Icon className="h-4 w-4" aria-hidden />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex min-w-0 items-baseline gap-1.5 text-[11px] font-medium leading-4">
                  {source && (
                    <>
                      <span className="shrink-0 text-fg-muted" data-testid="toast-source">{source}</span>
                      <span className="shrink-0 text-fg-subtle" aria-hidden>·</span>
                    </>
                  )}
                  <span className="mde-toast-label truncate">{toast.label}</span>
                </span>
                <span
                  className={cn(
                    'block truncate text-[13px] font-medium leading-5 text-fg',
                    toast.icon === 'approval' && 'font-mono text-[12px]'
                  )}
                  data-testid="toast-title"
                >
                  {toast.title}
                </span>
                {toast.detail && (
                  <span className="block truncate text-[11.5px] leading-4 text-fg-subtle" data-testid="toast-detail">
                    {toast.detail}
                  </span>
                )}
              </span>
            </button>
            <button
              type="button"
              className="absolute right-1.5 top-1.5 grid h-6 w-6 place-items-center rounded text-fg-subtle opacity-0 outline-none transition-opacity hover:bg-hover hover:text-fg focus-visible:opacity-100 group-hover:opacity-100"
              onClick={onDismiss}
              aria-label="Dismiss"
              // The desktop's window never has the keyboard, so Esc is only for the window's own.
              title={source ? 'Dismiss' : 'Dismiss (Esc)'}
              data-testid="toast-dismiss"
            >
              <X className="h-3.5 w-3.5" />
            </button>
            {!toast.leaving && (
              <span
                className="mde-toast-countdown"
                style={{ animationDuration: `${toast.duration}ms` }}
                onAnimationEnd={onDismiss}
                data-testid="toast-countdown"
                aria-hidden
              />
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
