import { useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react'
import { CornerDownRight, FoldVertical, GripVertical, UnfoldVertical } from 'lucide-react'
import { ChatQuoteCard, QuoteNumber } from '@/components/inbox/ChatQuoteCard'
import { cn } from '@/lib/utils'
import { useShortcutLabel } from '@/store/shortcuts'

/** Where a quote in the message box was taken from. */
export interface QuoteSource {
  /** The message it was selected in, when it was selected in the conversation. */
  messageId?: string
  /** Which of the places of its text in that message it was selected at (the same words can be there twice). */
  occurrence?: number
  /** In a few words, for the card (“Reply · 14:32”, “Terminal”). */
  label?: string
}

/** A quote attached to the message, with the answer written to it; the id keeps a card's state with it when another is taken off. */
export interface DraftQuote {
  id: number
  text: string
  note: string
  source?: QuoteSource
}

/** Whether a quote is from outside the conversation (a side chat, the terminal), which then has no place to show for it. */
export const quotedFromOutside = ({ source }: DraftQuote): boolean => source !== undefined && source.messageId === undefined

/** More quotes than this and the ones not being answered fold to one line each. */
export const QUOTE_FOLD_AFTER = 3

/** The type a quote card is dragged as, to put it elsewhere in the list. */
const DRAG_TYPE = 'application/x-mde-quote'

/** An answer's field: as tall as what is written in it, up to a point. */
function NoteField({
  quote,
  index,
  disabled,
  registerNote,
  onChange,
  onKeyDown,
  onFocus,
}: {
  quote: DraftQuote
  index: number
  disabled: boolean
  registerNote: (id: number, element: HTMLTextAreaElement | null) => void
  onChange: (note: string) => void
  onKeyDown: (event: ReactKeyboardEvent<HTMLTextAreaElement>) => void
  onFocus: () => void
}): JSX.Element {
  const field = useRef<HTMLTextAreaElement | null>(null)
  useLayoutEffect(() => {
    const element = field.current
    if (!element) return
    element.style.height = '0px'
    element.style.height = `${element.scrollHeight}px`
  }, [quote.note])
  return (
    <div className="flex items-start gap-2 pb-2 pl-2.5 pr-3">
      <CornerDownRight aria-hidden className="mt-[5px] h-3.5 w-[18px] shrink-0 text-fg-subtle transition-colors group-focus-within/pair:text-accent" />
      <textarea
        ref={(element) => {
          field.current = element
          registerNote(quote.id, element)
        }}
        rows={1}
        value={quote.note}
        disabled={disabled}
        aria-label={`Answer to quote ${index + 1}`}
        placeholder="Answer this quote… (optional)"
        data-testid="chat-quote-note"
        spellCheck
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
        onFocus={onFocus}
        className="max-h-40 min-h-[22px] w-full min-w-0 flex-1 resize-none overflow-y-auto bg-transparent text-[14px] leading-[1.6] text-fg outline-none placeholder:text-fg-subtle disabled:opacity-60"
      />
    </div>
  )
}

/**
 * The quotes attached to a message, each with a line for the answer to it, above the message box. The first
 * quote's number is 1, and the conversation marks where each came from with the same number and colour. With
 * many quotes, the ones not being answered fold to one line (quote → answer) so the box stays small; a click
 * opens one. A card is put elsewhere in the list by dragging its handle, or with Alt+Up and Alt+Down.
 */
export function ChatQuotePairs({
  quotes,
  active,
  disabled,
  regionRef,
  registerNote,
  onNoteChange,
  onNoteKeyDown,
  onFocusNote,
  onOpen,
  onRemove,
  onReveal,
  onMove,
  onClear,
}: {
  quotes: readonly DraftQuote[]
  /** The quote whose answer is being written: it stays open while the rest are folded. None while writing in the box. */
  active: number | null
  disabled: boolean
  regionRef: RefObject<HTMLDivElement>
  registerNote: (id: number, element: HTMLTextAreaElement | null) => void
  onNoteChange: (id: number, note: string) => void
  onNoteKeyDown: (event: ReactKeyboardEvent<HTMLTextAreaElement>, quote: DraftQuote) => void
  onFocusNote: (id: number) => void
  /** A folded quote was clicked: its answer is to take the focus. */
  onOpen: (id: number) => void
  onRemove: (id: number) => void
  onReveal?: (quote: DraftQuote) => void
  /** Puts the quote at another place in the list. */
  onMove: (id: number, to: number) => void
  onClear: () => void
}): JSX.Element {
  const quoteUp = useShortcutLabel('quote-up').text
  const quoteDown = useShortcutLabel('quote-down').text
  const moveKeys = [quoteUp, quoteDown].filter(Boolean).join(', ')
  // Whether every card is shown open, folded, or left to the count (`null`).
  const [unfold, setUnfold] = useState<boolean | null>(null)
  const folding = unfold === null ? quotes.length > QUOTE_FOLD_AFTER : !unfold
  const answered = quotes.filter((quote) => quote.note.trim()).length
  // The card being dragged, and the place it would go.
  const [drag, setDrag] = useState<{ id: number; to: number } | null>(null)
  const [armed, setArmed] = useState<number | null>(null)

  const dropAt = (event: DragEvent, index: number): number => {
    const box = event.currentTarget.getBoundingClientRect()
    return event.clientY > box.top + box.height / 2 ? index + 1 : index
  }

  return (
    <div className="flex flex-col px-2.5 pt-2.5" data-testid="chat-quote-pairs">
      {quotes.length > 1 && (
        <div className="flex items-center gap-1.5 px-1 pb-1.5 text-[11.5px] text-fg-subtle" data-testid="chat-quotes-head">
          <span className="font-medium text-fg-muted">{quotes.length} quotes</span>
          <span aria-hidden>·</span>
          <span data-testid="chat-quotes-answered">{answered} answered</span>
          <span className="ml-auto flex items-center gap-0.5">
            <button
              type="button"
              data-testid="chat-quotes-fold"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setUnfold(folding)}
              className="flex h-6 items-center gap-1 rounded-md px-1.5 transition-colors hover:bg-hover hover:text-fg"
            >
              {folding ? <UnfoldVertical aria-hidden className="h-3 w-3" /> : <FoldVertical aria-hidden className="h-3 w-3" />}
              {folding ? 'Unfold all' : 'Fold'}
            </button>
            <button
              type="button"
              data-testid="chat-quotes-clear"
              disabled={disabled}
              onClick={onClear}
              className="flex h-6 items-center rounded-md px-1.5 transition-colors hover:bg-hover hover:text-fg disabled:pointer-events-none disabled:opacity-50"
            >
              Clear all
            </button>
          </span>
        </div>
      )}
      <div
        ref={regionRef}
        role="group"
        aria-label="Quotes"
        data-testid="chat-quotes"
        className="-mx-1 flex max-h-[min(24rem,45vh)] flex-col gap-1.5 overflow-y-auto px-1 pb-0.5"
      >
        {quotes.map((quote, index) => {
          const open = !folding || quote.id === active
          const dropLine = drag && drag.id !== quote.id && (drag.to === index || drag.to === index + 1)
            ? (drag.to === index ? 'before' : 'after') : null
          return (
            <div
              key={quote.id}
              data-testid="chat-quote-pair"
              data-quote-id={quote.id}
              data-folded={open ? undefined : ''}
              draggable={armed === quote.id}
              onDragStart={(event) => {
                event.dataTransfer.setData(DRAG_TYPE, String(quote.id))
                event.dataTransfer.effectAllowed = 'move'
                setDrag({ id: quote.id, to: index })
              }}
              onDragEnd={() => {
                setDrag(null)
                setArmed(null)
              }}
              onDragOver={(event) => {
                if (!drag || !event.dataTransfer.types.includes(DRAG_TYPE)) return
                event.preventDefault()
                event.stopPropagation()
                const to = dropAt(event, index)
                if (to !== drag.to) setDrag({ ...drag, to })
              }}
              onDrop={(event) => {
                if (!drag || !event.dataTransfer.types.includes(DRAG_TYPE)) return
                event.preventDefault()
                event.stopPropagation()
                const from = quotes.findIndex((item) => item.id === drag.id)
                const to = drag.to > from ? drag.to - 1 : drag.to
                if (from >= 0 && to !== from) onMove(drag.id, to)
                setDrag(null)
                setArmed(null)
              }}
              className={cn(
                'group/pair relative shrink-0 rounded-xl border transition-colors',
                'border-line bg-[color-mix(in_oklab,var(--color-panel)_60%,var(--color-elevated))]',
                'focus-within:border-[color-mix(in_oklab,var(--color-accent)_45%,var(--color-line-strong))] focus-within:bg-elevated',
                drag?.id === quote.id && 'opacity-50',
              )}
            >
              {dropLine && <span aria-hidden className={cn('absolute inset-x-2 h-0.5 rounded-full bg-accent', dropLine === 'before' ? '-top-1' : '-bottom-1')} />}
              {open ? (
                <>
                  <ChatQuoteCard
                    bare
                    text={quote.text}
                    index={index}
                    source={quote.source?.label}
                    disabled={disabled}
                    onRemove={() => onRemove(quote.id)}
                    onReveal={onReveal && !quotedFromOutside(quote) ? () => onReveal(quote) : undefined}
                    actions={quotes.length > 1 ? (
                      <span
                        aria-hidden
                        title={`Drag to reorder${moveKeys && ` (${moveKeys})`}`}
                        data-testid="chat-quote-grip"
                        onPointerDown={() => setArmed(quote.id)}
                        onPointerUp={() => setArmed(null)}
                        className="flex h-6 w-5 cursor-grab items-center justify-center rounded-md text-fg-subtle opacity-0 transition-opacity hover:text-fg group-hover/pair:opacity-100"
                      >
                        <GripVertical className="h-3.5 w-3.5" />
                      </span>
                    ) : undefined}
                  />
                  <NoteField
                    quote={quote}
                    index={index}
                    disabled={disabled}
                    registerNote={registerNote}
                    onChange={(note) => onNoteChange(quote.id, note)}
                    onKeyDown={(event) => onNoteKeyDown(event, quote)}
                    onFocus={() => onFocusNote(quote.id)}
                  />
                </>
              ) : (
                <button
                  type="button"
                  data-testid="chat-quote-folded"
                  aria-label={`Quote ${index + 1}: ${quote.note.trim() ? 'answered' : 'not answered'}. Open to answer.`}
                  onClick={() => onOpen(quote.id)}
                  className="flex w-full min-w-0 items-center gap-2 px-2.5 py-1.5 text-left text-[12.5px]"
                >
                  <QuoteNumber index={index} />
                  <span className="min-w-0 max-w-[46%] shrink truncate pr-1 italic text-fg-muted">“{quote.text.replace(/\s+/g, ' ')}”</span>
                  <span aria-hidden className="shrink-0 text-fg-subtle">→</span>
                  <span className={cn('min-w-0 flex-1 truncate', quote.note.trim() ? 'text-fg' : 'text-fg-subtle')}>
                    {quote.note.trim() ? quote.note.replace(/\s+/g, ' ') : 'No answer: sent as a plain quote'}
                  </span>
                </button>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
