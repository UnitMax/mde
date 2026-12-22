import { useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import { ChevronRight, CircleAlert, CircleStop, TriangleAlert, type LucideIcon } from 'lucide-react'
import type { ChatNoticeTone, ChatProviderError } from '@shared/types'
import { ACTIVITY_BUTTON, CopyButton, Rail, useFoldAnchor } from '@/components/inbox/chat-ui'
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
 * A provider's failure opens, as a row of activity does, onto what is known about it, with its text in full. Any other
 * long text shows two lines and opens on request. The time (where there is room)
 * and a copy button show on hover. Only a failure is announced.
 */
export function ChatNotice({
  tone,
  text,
  detail,
  providerError,
  provider,
  model,
  source,
  time,
  testId,
}: {
  tone: ChatNoticeTone
  text: string
  detail?: string
  providerError?: ChatProviderError
  /** The provider's name and the model's ID, where the notice belongs to a response. */
  provider?: string
  model?: string
  source: 'OpenCode' | 'MDE'
  time?: number
  testId?: string
}): JSX.Element {
  const { icon: Icon, className } = TONES[tone]
  const [open, setOpen] = useState(false)
  const { headerRef, keepPlace } = useFoldAnchor<HTMLDivElement>(open)
  const facts = providerError ? providerFacts(providerError, provider, model) : []
  const speaker = (providerError && providerSpeaker(providerError, provider)) ?? source
  const copy = [text, detail, facts.map(({ label, value }) => `${label}: ${value}`).join('\n')].filter(Boolean).join('\n\n')
  const toggle = (clientY?: number): void => {
    if (open) keepPlace(clientY)
    setOpen(!open)
  }
  // The row is no button itself, so that its text can be selected; the chevron is the one for the keyboard.
  const onRowClick = (event: MouseEvent): void => {
    if ((event.target as Element).closest('button') || window.getSelection()?.toString()) return
    toggle()
  }
  return (
    <>
      <div
        ref={headerRef}
        data-testid={testId}
        data-notice={tone}
        role={tone === 'error' ? 'alert' : undefined}
        onClick={providerError && onRowClick}
        className={cn('group/notice @container flex min-w-0 items-start gap-2 rounded-md px-1.5 py-[5px] text-[14px] leading-5', providerError && ACTIVITY_BUTTON)}
      >
        <Icon aria-hidden strokeWidth={1.75} className={cn('mt-[3px] h-[15px] w-[15px] shrink-0', className)} />
        <div className="min-w-0 flex-1">
          <Clamp text={text} className={className} testId={testId && `${testId}-text`} full={providerError && open} />
          {detail && <Clamp text={detail} className="mt-0.5 text-[13.5px] text-[var(--chat-text)] opacity-85" testId={testId && `${testId}-detail`} />}
        </div>
        <span className="flex h-5 shrink-0 items-center gap-2 pl-2 text-[11px] text-fg-subtle">
          <span className="flex items-center gap-1 opacity-0 transition-opacity group-focus-within/notice:opacity-100 group-hover/notice:opacity-100">
            {time !== undefined && time > 0 && (
              <time dateTime={new Date(time).toISOString()} title={new Date(time).toLocaleString()} className="hidden select-none tabular-nums @lg:inline">
                {dayTimeLabel(time, Date.now())}
              </time>
            )}
            <CopyButton text={copy} label="Copy notice" />
          </span>
          <span data-testid={testId && `${testId}-source`} title={`From ${speaker}`} className="max-w-24 select-none truncate @lg:max-w-48">{speaker}</span>
          {providerError && (
            <button
              type="button"
              aria-expanded={open}
              aria-label="Error details"
              onClick={() => toggle()}
              className="cursor-pointer rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
            >
              <ChevronRight aria-hidden className={cn('h-3.5 w-3.5 transition-transform duration-150', open && 'rotate-90')} />
            </button>
          )}
        </span>
      </div>
      {open && providerError && (
        <Rail onCollapse={toggle}>
          <dl data-testid={testId && `${testId}-facts`} className="chat-selectable grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 py-1 text-[13px] leading-5">
            {facts.map(({ label, value, code }) => (
              <div key={label} className="contents">
                <dt className="text-fg-muted">{label}</dt>
                <dd className={cn('min-w-0 whitespace-pre-wrap break-words text-[var(--chat-text)]', code && 'inbox-code-font text-[12.5px]')}>{value}</dd>
              </div>
            ))}
          </dl>
        </Rail>
      )}
    </>
  )
}

/** What is known about a provider's failure. A part nobody reported has no line. */
function providerFacts(error: ChatProviderError, provider?: string, model?: string): Array<{ label: string; value: string; code?: boolean }> {
  return [
    { label: 'Provider', value: provider },
    { label: 'Upstream provider', value: error.upstream },
    { label: 'Model', value: model, code: true },
    { label: 'HTTP status', value: error.status },
    { label: 'Error type', value: error.type, code: true },
    { label: 'Provider message', value: error.providerMessage },
    { label: 'OpenCode message', value: error.opencodeMessage },
  ].flatMap(({ value, ...fact }) => value ? [{ ...fact, value }] : [])
}

/** Whose words the notice's text is, as far as that is known; undefined for OpenCode's own. */
function providerSpeaker(error: ChatProviderError, provider?: string): string | undefined {
  if (error.from !== 'upstream' || !error.upstream) return error.from && provider
  return provider && provider.toLowerCase() !== error.upstream.toLowerCase() ? `${error.upstream} via ${provider}` : error.upstream
}

/** Text cut to two lines, with "Show more" when it runs longer, unless what it is in opens it (`full`). */
function Clamp({ text, className, testId, full }: { text: string; className?: string; testId?: string; full?: boolean }): JSX.Element {
  const ref = useRef<HTMLParagraphElement>(null)
  const [own, setOpen] = useState(false)
  const [long, setLong] = useState(false)
  const open = full ?? own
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
      {full === undefined && (long || open) && (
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
