import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { SlashCommandIcon } from '@/components/inbox/SlashCommandIcon'
import { findQuoteRange, messageElements, paintSideSource, quoteSearchElements } from '@/lib/chat-quote-marks'
import { sideChatAnchor, sideChatList, sideQuestion, type SideChat } from '@/lib/side-chats'
import { cn } from '@/lib/utils'
import { useInboxChanges } from '@/store/inbox-changes'
import { useSideChats } from '@/store/side-chats'
import { useWorkspace } from '@/store/workspace'

/** The least time between two looks for where the marks go, while the conversation changes. */
const RESEARCH_MS = 150
/** Marks closer than this to one another are one. */
const SAME_PLACE = 18

interface Place { chats: SideChat[]; left: number; top: number }

const drawn = (element: Element): boolean => element.getClientRects().length > 0

/**
 * Marks beside the conversation where each side chat was asked, which open it again: at the passage it is about, or else
 * at the message that was the newest then. While a side chat about a passage is open, the passage is marked too. Drawn
 * over the conversation (it must be placed in it), it follows it as it scrolls and as it is drawn again.
 */
export function SideChatMarks({ threadId, transcriptRef, contentRef, redraw }: {
  threadId: string
  transcriptRef: RefObject<HTMLElement | null>
  contentRef: RefObject<HTMLElement | null>
  /** Anything that changes what the conversation draws (its messages): the places are looked for again. */
  redraw: unknown
}): JSX.Element | null {
  const state = useSideChats((store) => store.threads[threadId])
  const onTab = useInboxChanges((store) => store.tab === 'side')
  const hidden = useWorkspace((store) => store.fileTreeCollapsed)
  const chats = useMemo(() => (state ? sideChatList(state.turns, state.asking).filter(sideChatAnchor) : []), [state])
  const open = onTab && !hidden ? state?.open ?? null : null
  const layer = useRef<HTMLDivElement>(null)
  const [places, setPlaces] = useState<Place[]>([])

  useEffect(() => {
    const transcript = transcriptRef.current
    if (!transcript || chats.length === 0) {
      setPlaces([])
      paintSideSource(null)
      return undefined
    }
    let frame = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    let search = true
    let targets: { chat: SideChat; at: Element | Range }[] = []
    const find = (): void => {
      const elements = messageElements(transcript)
      targets = chats.flatMap((chat): { chat: SideChat; at: Element | Range }[] => {
        const id = sideChatAnchor(chat)!
        const passage = sideQuestion((chat.turns[0] ?? chat.ask)!.question).quotes[0]?.quote
        const range = passage ? findQuoteRange(quoteSearchElements(transcript, { messageId: id }), passage, true) : null
        if (chat.id === open) paintSideSource(range)
        if (range && range.getClientRects().length > 0) return [{ chat, at: range }]
        // Nothing to mark while the messages back to it are not drawn.
        if (!elements[0] || elements[0].dataset.chatMessage! > id) return []
        // A step can be folded into its turn's line: the last thing still showing before it stands in for it.
        const near = elements.filter((element) => element.dataset.chatMessage! <= id && drawn(element)).at(-1)
        return near ? [{ chat, at: near }] : []
      })
      if (!chats.some((chat) => chat.id === open)) paintSideSource(null)
    }
    const place = (): void => {
      frame = 0
      if (search) {
        search = false
        find()
      }
      const box = layer.current?.getBoundingClientRect()
      const column = contentRef.current?.getBoundingClientRect()
      if (!box || !column) return
      const next: Place[] = []
      for (const { chat, at } of targets) {
        const rects = Array.from(at.getClientRects()).filter((rect) => rect.height > 0)
        const rect = rects.at(-1)
        if (!rect) continue
        // Beside the line the passage ends on; a message is marked at its last line.
        const top = (at instanceof Range ? rect.top + rect.height / 2 : rect.bottom - 12) - box.top - 10
        const same = next.find((item) => Math.abs(item.top - top) < SAME_PLACE)
        if (same) same.chats.push(chat)
        else next.push({ chats: [chat], left: column.right - box.left - 23, top })
      }
      setPlaces(next.filter((item) => item.top > -20 && item.top < box.height))
    }
    const schedule = (): void => { if (!frame) frame = requestAnimationFrame(place) }
    // Looking for the places again reads the text of the messages, so it waits for a streaming reply to settle a little.
    const research = (): void => {
      search = true
      timer ??= setTimeout(() => {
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
  }, [transcriptRef, contentRef, chats, open, redraw])
  useEffect(() => () => paintSideSource(null), [])

  if (chats.length === 0) return null
  return (
    <div ref={layer} className="pointer-events-none absolute inset-0 z-10 overflow-hidden" data-testid="side-chat-marks">
      {places.map(({ chats: here, left, top }) => {
        const shown = here.findIndex((chat) => chat.id === open)
        // The newest one first; pressed again, the one before it.
        const next = here[shown > 0 ? shown - 1 : here.length - 1]!
        const label = here.length === 1 ? `Side chat: ${here[0]!.title}` : `${here.length} side chats: ${here.map((chat) => chat.title).join(' · ')}`
        return (
          <button
            key={here[0]!.id}
            type="button"
            data-testid="side-chat-mark"
            aria-label={label}
            aria-pressed={shown >= 0}
            title={label}
            onClick={() => useSideChats.getState().show(threadId, next.id)}
            style={{ left, top }}
            className={cn('pointer-events-auto absolute flex h-5 w-5 items-center justify-center rounded-md transition-colors hover:bg-accent/15 hover:text-accent', shown >= 0 ? 'bg-accent/15 text-accent' : 'text-fg-subtle')}
          >
            <SlashCommandIcon name="btw" className="h-3.5 w-3.5" />
            {here.length > 1 && <span className="absolute -bottom-1 -right-1 flex h-3 min-w-3 items-center justify-center rounded-full bg-elevated px-0.5 text-[8.5px] font-semibold leading-none tabular-nums text-fg-muted ring-1 ring-line-strong">{here.length}</span>}
          </button>
        )
      })}
    </div>
  )
}
