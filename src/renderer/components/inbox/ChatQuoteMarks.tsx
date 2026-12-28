import { useEffect, useRef, useState, type RefObject } from 'react'
import { quotedFromOutside, type DraftQuote } from '@/components/inbox/ChatQuotePairs'
import { findQuoteRange, paintQuoteSources, quoteColor, quoteSearchElements } from '@/lib/chat-quote-marks'

interface Pin {
  index: number
  left: number
  top: number
}

/** The size of a number pin. */
const PIN = 13
/** The least time between two looks for where the quotes are, while the conversation changes. */
const RESEARCH_MS = 150

/**
 * Marks in the conversation where each quote attached to the message box came from: the text in the quote's
 * colour, and its number at the end of it, as the card in the box shows it. Drawn over the conversation (it must
 * be placed in it), it follows the conversation as it scrolls and as it is drawn again.
 */
export function ChatQuoteMarks({
  transcriptRef,
  contentRef,
  quotes,
  redraw,
}: {
  transcriptRef: RefObject<HTMLElement | null>
  contentRef: RefObject<HTMLElement | null>
  quotes: readonly DraftQuote[]
  /** Anything that changes what the conversation draws (its messages): the places are looked for again. */
  redraw: unknown
}): JSX.Element | null {
  const layer = useRef<HTMLDivElement>(null)
  const ranges = useRef<(Range | null)[]>([])
  const [pins, setPins] = useState<Pin[]>([])

  useEffect(() => {
    const transcript = transcriptRef.current
    if (!transcript || quotes.length === 0) {
      ranges.current = []
      paintQuoteSources([])
      setPins([])
      return undefined
    }
    let frame = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    let search = true
    const place = (): void => {
      frame = 0
      if (search) {
        search = false
        ranges.current = quotes.map((quote) => quotedFromOutside(quote) ? null : findQuoteRange(
          quoteSearchElements(transcript, quote.source?.messageId ? { messageId: quote.source.messageId } : {}),
          quote.text,
          !quote.source?.messageId,
          quote.source?.occurrence,
        ))
        paintQuoteSources(ranges.current)
      }
      const frameBox = layer.current?.getBoundingClientRect()
      const view = transcript.getBoundingClientRect()
      if (!frameBox) return
      const next: Pin[] = []
      ranges.current.forEach((range, index) => {
        if (!range) return
        const rects = Array.from(range.getClientRects()).filter((rect) => rect.width > 0 && rect.height > 0)
        const end = rects[rects.length - 1]
        if (!end || end.bottom < view.top || end.top > view.bottom) return
        // Like a footnote mark: at the top right of the last line of the quoted text.
        next.push({ index, left: end.right - frameBox.left, top: end.top - frameBox.top - PIN + 2 })
      })
      setPins((current) => (current.length === next.length && current.every((pin, at) => pin.index === next[at]!.index && pin.left === next[at]!.left && pin.top === next[at]!.top) ? current : next))
    }
    const schedule = (): void => {
      if (!frame) frame = requestAnimationFrame(place)
    }
    // Looking for the places again reads the text of the messages, so it waits for a streaming reply to settle a little.
    const research = (): void => {
      search = true
      if (timer === undefined) timer = setTimeout(() => {
        timer = undefined
        schedule()
      }, RESEARCH_MS)
    }
    schedule()
    transcript.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', research)
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(research)
    if (contentRef.current) observer?.observe(contentRef.current)
    return () => {
      if (frame) cancelAnimationFrame(frame)
      clearTimeout(timer)
      transcript.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', research)
      observer?.disconnect()
    }
  }, [transcriptRef, contentRef, quotes, redraw])

  // Nothing is left painted once the box has no quotes, or the conversation is closed.
  useEffect(() => () => paintQuoteSources([]), [])

  if (quotes.length === 0) return null
  return (
    <div ref={layer} aria-hidden className="pointer-events-none absolute inset-0 z-10 overflow-hidden" data-testid="chat-quote-marks">
      {pins.map((pin) => (
        <span
          key={pin.index}
          data-testid="chat-quote-pin"
          style={{ left: pin.left, top: pin.top, width: PIN, height: PIN, backgroundColor: quoteColor(pin.index) }}
          className="absolute flex select-none items-center justify-center rounded-[4px] text-[9px] font-bold leading-none text-[#0b0e13] shadow-[0_0_0_2px_var(--color-bg)]"
        >
          {pin.index + 1}
        </span>
      ))}
    </div>
  )
}
