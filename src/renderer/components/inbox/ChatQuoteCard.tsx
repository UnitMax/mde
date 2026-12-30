import { useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { ArrowUpRight, ChevronDown, X } from 'lucide-react'
import { ChatMarkdown } from '@/components/inbox/ChatMarkdown'
import { quoteColor } from '@/lib/chat-quote-marks'
import { isMarkdownQuote, quotePreview, type QuoteRun } from '@/lib/quote-markdown'
import { cn } from '@/lib/utils'

/** The number of a quote in its message, on the quote's colour: the same badge marks where it came from. */
export function QuoteNumber({ index, className }: { index: number; className?: string }): JSX.Element {
  return (
    <span
      aria-hidden
      data-testid="chat-quote-number"
      style={{ backgroundColor: quoteColor(index) }}
      className={cn('flex h-[18px] w-[18px] shrink-0 select-none items-center justify-center rounded-[6px] text-[11px] font-bold leading-none text-[#0b0e13]', className)}
    >
      {index + 1}
    </span>
  )
}

const ACTION = 'flex h-6 w-6 items-center justify-center rounded-md text-fg-subtle transition-colors hover:bg-hover hover:text-fg disabled:pointer-events-none disabled:opacity-50'

/** The first words of a Markdown quote: plain text in React, so nothing in it is a link, a picture or HTML. */
function Preview({ runs }: { runs: readonly QuoteRun[] }): JSX.Element {
  return (
    <>
      {runs.map(({ text, style }, index) => style === 'strong' ? <strong key={index} className="font-semibold text-fg">{text}</strong>
        : style === 'em' ? <em key={index}>{text}</em>
          : style === 'code' ? <code key={index} className="chat-quote-code">{text}</code>
            : text)}
    </>
  )
}

/**
 * A quote as a card, like an attachment: a mark beside the text, which is cut short and opens on request, so
 * that a long quote takes the room of a few lines and not of a page. In the message box (`onRemove` given) the
 * controls are on its right, with an X to take it off; in a sent message only the chevron. A click on the text
 * of a long quote opens it too. With `index` the mark is the quote's number in its colour instead of a bar.
 * A quote that is Markdown (an answer of a side chat, mostly) shows its first words without the marks while it is shut,
 * and opened it is drawn as a reply is, by the same renderer with the same checks of its links and pictures.
 * `bare` draws no ground of its own, for a card that sits inside another (a quote with its answer).
 */
export function ChatQuoteCard({
  text,
  index,
  source,
  onRemove,
  onReveal,
  actions,
  bare = false,
  disabled = false,
}: {
  text: string
  /** The quote's place in its message, counted from 0: shows its number and colour. */
  index?: number
  /** Where the quote was taken from, in a few words (“Reply · 14:32”). */
  source?: string
  /** Offered in the message box: takes the quote off the message. */
  onRemove?: () => void
  /** Scrolls the conversation to where the quote was taken from. */
  onReveal?: () => void
  /** More controls, before the others (a handle to drag the card by). */
  actions?: ReactNode
  bare?: boolean
  disabled?: boolean
}): JSX.Element {
  const draft = onRemove !== undefined
  const preview = draft ? 2 : 3
  const body = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  // Whether the text runs past the lines it is cut to, which depends on the width, so it is measured.
  const [overflowing, setOverflowing] = useState(false)
  const runs = useMemo(() => (isMarkdownQuote(text) ? quotePreview(text) : null), [text])
  // The lines of Markdown run on in the preview, so that more than one is more than it shows as it is.
  const long = text.split('\n').length > (runs ? 1 : preview) || overflowing

  useLayoutEffect(() => {
    const element = body.current
    if (!element || open) return
    const measure = (): void => setOverflowing(element.scrollHeight > element.clientHeight + 1)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [text, open])

  const toggle = (): void => setOpen((value) => !value)
  // Shut, a quote of many lines is drawn as one run of text, so that its first lines fill the preview instead
  // of ending at the first line break. Only the drawing: the text itself stays as it was written.
  const flowing = !open && text.split('\n').length > preview
  // A click on the text of a long quote opens or shuts it, unless it ended a selection of some of the text.
  const clickText = (event: MouseEvent): void => {
    // What can be pressed in an opened one (a link, a file, a code block's buttons) is not the card.
    if (event.defaultPrevented || (event.target as Element).closest('a, button, [data-file-path]')) return
    if (!long || !window.getSelection()?.isCollapsed) return
    toggle()
  }
  const numbered = index !== undefined
  const controls = draft || long || onReveal || actions
  return (
    <blockquote
      data-testid="chat-quote"
      data-quote-card=""
      data-open={open || undefined}
      className={cn(
        'group/quote relative flex min-w-0 items-start gap-1 rounded-lg py-1.5 text-[12.5px] leading-[1.45] text-fg-muted',
        numbered ? 'pl-2.5' : 'pl-[18px]',
        controls ? 'pr-1' : 'pr-3',
        bare ? '' : draft ? 'border border-line bg-panel/70' : 'my-1.5 bg-bg/35 first:mt-0 last:mb-0',
      )}
    >
      {numbered
        ? <QuoteNumber index={index} className="mr-1.5 mt-[1px]" />
        // The quote mark: a bar of its own, so that it stays straight against the rounded corners.
        : <span aria-hidden className="absolute bottom-2 left-2 top-2 w-[3px] rounded-full bg-accent/70" />}
      <div className="min-w-0 flex-1">
        <div
          ref={body}
          data-testid="chat-quote-text"
          onClick={clickText}
          className={cn(
            'min-w-0 break-words py-0.5',
            flowing || runs ? 'whitespace-normal' : 'whitespace-pre-wrap',
            long && 'cursor-pointer',
            open ? (draft ? 'max-h-48 overflow-y-auto' : 'max-h-80 overflow-y-auto') : draft ? 'line-clamp-2' : 'line-clamp-3',
          )}
        >
          {!runs ? text : open ? <div className="chat-quote-markdown"><ChatMarkdown text={text} variant="reasoning" label="Quote" /></div> : <Preview runs={runs} />}
        </div>
        {source && <span data-testid="chat-quote-source" className="block pb-0.5 text-[11px] text-fg-subtle">{source}</span>}
      </div>
      {controls && <div className="-my-0.5 flex shrink-0 items-center">
        {actions}
        {onReveal && (
          <button
            type="button"
            aria-label="Show where the quote came from"
            title="Show where it came from"
            data-testid="chat-quote-reveal"
            onMouseDown={(event) => event.preventDefault()}
            onClick={onReveal}
            // Shown while the card is hovered (or its answer has the focus), so a long conversation is not full of arrows.
            className={cn(ACTION, 'opacity-0 focus-visible:opacity-100 group-hover/quote:opacity-100 group-focus-within/pair:opacity-100')}
          >
            <ArrowUpRight aria-hidden className="h-3.5 w-3.5" />
          </button>
        )}
        {long && (
          <button
            type="button"
            aria-expanded={open}
            aria-label={open ? 'Show less of the quote' : 'Show all of the quote'}
            title={open ? 'Show less' : 'Show all'}
            data-testid="chat-quote-toggle"
            onMouseDown={(event) => event.preventDefault()}
            onClick={toggle}
            className={ACTION}
          >
            <ChevronDown aria-hidden className={cn('h-3.5 w-3.5 transition-transform', open && 'rotate-180')} />
          </button>
        )}
        {draft && (
          <button
            type="button"
            aria-label="Remove quote"
            title="Remove quote"
            data-testid="chat-quote-remove"
            disabled={disabled}
            onClick={onRemove}
            className={ACTION}
          >
            <X aria-hidden className="h-3.5 w-3.5" />
          </button>
        )}
      </div>}
    </blockquote>
  )
}
