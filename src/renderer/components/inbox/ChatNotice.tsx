import { useLayoutEffect, useRef, useState } from 'react'
import { CircleAlert, CircleStop, TriangleAlert, type LucideIcon } from 'lucide-react'
import type { ChatNoticeTone } from '@shared/types'
import { CopyButton } from '@/components/inbox/chat-ui'
import { dayTimeLabel } from '@/lib/time-label'
import { cn } from '@/lib/utils'

const TONES: Record<ChatNoticeTone, { icon: LucideIcon; className: string }> = {
  quiet: { icon: CircleStop, className: 'text-fg-muted' },
  warn: { icon: CircleAlert, className: 'text-warn' },
  error: { icon: TriangleAlert, className: 'text-danger' },
}

/**
 * A notice at the end of a turn, one line like the rest of the conversation rather than a box: its colour says how
 * serious it is (grey for what the person did, amber for what passes, red for a failure), never who said it. Who said
 * it sits quietly at the end, so two notices about one event (OpenCode's own error and MDE's note) read as two voices.
 * A long text shows two lines and opens on request; the time and a copy button show on hover. Only a failure is
 * announced.
 */
export function ChatNotice({
  tone,
  text,
  detail,
  source,
  time,
  testId,
}: {
  tone: ChatNoticeTone
  text: string
  detail?: string
  source: 'OpenCode' | 'MDE'
  time?: number
  testId?: string
}): JSX.Element {
  const { icon: Icon, className } = TONES[tone]
  const copy = detail ? `${text}\n\n${detail}` : text
  return (
    <div
      data-testid={testId}
      data-notice={tone}
      role={tone === 'error' ? 'alert' : undefined}
      className="group/notice flex min-w-0 items-start gap-2 rounded-md px-1.5 py-[5px] text-[14px] leading-5"
    >
      <Icon aria-hidden strokeWidth={1.75} className={cn('mt-[3px] h-[15px] w-[15px] shrink-0', className)} />
      <div className="min-w-0 flex-1">
        <Clamp text={text} className={className} testId={testId && `${testId}-text`} />
        {detail && <Clamp text={detail} className="mt-0.5 text-[13.5px] text-[var(--chat-text)] opacity-85" testId={testId && `${testId}-detail`} />}
      </div>
      <span className="flex h-5 shrink-0 items-center gap-2 pl-2 text-[11px] text-fg-subtle">
        <span className="flex items-center gap-1 opacity-0 transition-opacity group-focus-within/notice:opacity-100 group-hover/notice:opacity-100">
          {time !== undefined && time > 0 && (
            <time dateTime={new Date(time).toISOString()} title={new Date(time).toLocaleString()} className="select-none tabular-nums">
              {dayTimeLabel(time, Date.now())}
            </time>
          )}
          <CopyButton text={copy} label="Copy notice" />
        </span>
        <span data-testid={testId && `${testId}-source`} title={source === 'MDE' ? 'From MDE' : 'From OpenCode'} className="select-none">{source}</span>
      </span>
    </div>
  )
}

/** Text cut to two lines, with "Show more" when it runs longer. */
function Clamp({ text, className, testId }: { text: string; className?: string; testId?: string }): JSX.Element {
  const ref = useRef<HTMLParagraphElement>(null)
  const [open, setOpen] = useState(false)
  const [long, setLong] = useState(false)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element || open) return
    setLong(element.scrollHeight > element.clientHeight + 1)
  }, [text, open])
  return (
    <div className="min-w-0">
      <p ref={ref} data-testid={testId} className={cn('chat-selectable whitespace-pre-wrap break-words', open ? 'max-h-80 overflow-y-auto' : 'line-clamp-2', className)}>
        {text}
      </p>
      {(long || open) && (
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          className="mt-0.5 cursor-pointer text-[11.5px] text-fg-subtle transition-colors hover:text-fg-muted focus-visible:text-fg-muted focus-visible:outline-none"
        >
          {open ? 'Show less' : 'Show more'}
        </button>
      )}
    </div>
  )
}
