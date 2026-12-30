import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { ClipboardPaste, Trash2, X } from 'lucide-react'
import { CopyButton } from '@/components/inbox/chat-ui'
import { REVEAL_EVENT } from '@/lib/chat-find'
import { cn } from '@/lib/utils'
import { isFixedWidthPaste, pasteName, pasteSize } from '@shared/pasted-text'

const ACTION = 'flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-fg-subtle transition-colors hover:bg-hover hover:text-fg focus-visible:bg-hover focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50 [&_svg]:h-3.5 [&_svg]:w-3.5'

const CARD = 'soft-card flex flex-col overflow-hidden rounded-xl border bg-elevated text-fg [animation:mde-menu-in_120ms_ease-out] focus:outline-none'

const textClass = (fixed: boolean): string => cn(
  'min-h-0 w-full flex-1 overflow-y-auto whitespace-pre-wrap px-4 py-3 text-fg [overflow-wrap:anywhere]',
  fixed ? 'font-mono text-[12.5px] leading-[1.6]' : 'text-[14px] leading-[1.65]',
)

/** The strip over a paste's text: what it is on the left, what can be done with it on the right. */
function ReaderHeader({ content, onClose, children }: { content: string; onClose: () => void; children?: ReactNode }): JSX.Element {
  return (
    <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line pl-4 pr-1.5 text-[12.5px]">
      <ClipboardPaste aria-hidden className="h-3.5 w-3.5 shrink-0 text-fg-subtle" />
      <span className="min-w-0 truncate font-medium">{pasteName(content)}</span>
      <span className="shrink-0 tabular-nums text-fg-subtle">{pasteSize(content)}</span>
      <span className="ml-auto flex shrink-0 items-center gap-0.5">
        {children}
        <CopyButton text={content} label="Copy pasted text" className={ACTION} />
        <button type="button" aria-label="Close pasted text" title="Close (Esc)" onClick={onClose} className={ACTION}><X aria-hidden /></button>
      </span>
    </div>
  )
}

/** A press anywhere outside closes the reader. `inside` says what does not count as outside. */
function useOutsidePress(inside: (target: Node) => boolean, close: () => void): void {
  const latest = useRef({ inside, close })
  latest.current = { inside, close }
  useEffect(() => {
    const onPointerDown = (event: PointerEvent): void => {
      if (event.target instanceof Node && !latest.current.inside(event.target)) latest.current.close()
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [])
}

/**
 * The text behind a chip of the message box, over the box it belongs to, where it can be read and changed. It stays
 * open while the message is written, and goes with Escape or a press outside the box.
 */
export function PasteEditor({ content, disabled, onChange, onKeepAsText, onRemove, onClose, onLeave }: {
  content: string
  disabled: boolean
  onChange: (content: string) => void
  /** Puts the text into the message itself, in the chip's place. */
  onKeepAsText: () => void
  onRemove: () => void
  onClose: () => void
  /** Closes it without taking the focus: it went elsewhere. */
  onLeave: () => void
}): JSX.Element {
  const card = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  // Decided when it opens: the font must not change under the caret.
  const [fixed] = useState(() => isFixedWidthPaste(content))
  useLayoutEffect(() => {
    field.current?.focus({ preventScroll: true })
    field.current?.setSelectionRange(0, 0)
  }, [])
  useOutsidePress((target) => (card.current?.offsetParent ?? card.current?.parentElement)?.contains(target) ?? false, onLeave)
  return (
    <div
      ref={card}
      role="dialog"
      aria-label="Pasted text"
      data-testid="chat-paste-editor"
      className={cn(CARD, 'absolute inset-x-0 bottom-full z-20 mb-2')}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }}
    >
      <ReaderHeader content={content} onClose={onClose}>
        <button
          type="button"
          data-testid="chat-paste-keep"
          title="Put the text into the message itself"
          disabled={disabled}
          onClick={onKeepAsText}
          className="mr-1 h-6 rounded-md px-2 text-[12px] text-fg-muted transition-colors hover:bg-hover hover:text-fg focus-visible:bg-hover focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50"
        >
          Keep as text
        </button>
        <button type="button" aria-label="Remove pasted text" title="Remove from the message" disabled={disabled} onClick={onRemove} className={ACTION}><Trash2 aria-hidden /></button>
      </ReaderHeader>
      <textarea
        ref={field}
        value={content}
        readOnly={disabled}
        aria-label="Pasted text"
        spellCheck={false}
        onChange={(event) => onChange(event.target.value)}
        className={cn(textClass(fixed), 'block h-[min(20rem,40vh)] flex-none resize-none bg-transparent outline-none')}
      />
    </div>
  )
}

const READER_WIDTH = 640
const GAP = 6
const MARGIN = 12

/** Under the chip, or above it where there is more room, and inside the window. */
function placeReader(anchor: DOMRect): CSSProperties {
  const width = Math.min(READER_WIDTH, window.innerWidth - 2 * MARGIN)
  const left = Math.max(MARGIN, Math.min(anchor.left, window.innerWidth - width - MARGIN))
  const below = window.innerHeight - anchor.bottom - GAP - MARGIN
  const above = anchor.top - GAP - MARGIN
  const down = below >= 320 || below >= above
  return {
    width,
    left,
    maxHeight: Math.min(420, down ? below : above),
    ...(down ? { top: anchor.bottom + GAP } : { bottom: window.innerHeight - anchor.top + GAP }),
  }
}

/** The text behind a chip of a sent message, at the chip. */
function SentPasteReader({ content, chip, onClose }: { content: string; chip: RefObject<HTMLButtonElement>; onClose: () => void }): JSX.Element {
  const card = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState<CSSProperties>({ visibility: 'hidden' })
  // It stays where it opened when the conversation moves on under it, as while the agent writes.
  useLayoutEffect(() => {
    const measure = (): void => { if (chip.current) setPlace(placeReader(chip.current.getBoundingClientRect())) }
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [chip])
  const placed = place.visibility !== 'hidden'
  useEffect(() => { if (placed) card.current?.focus({ preventScroll: true }) }, [placed])
  useOutsidePress((target) => Boolean(card.current?.contains(target) || chip.current?.contains(target)), onClose)
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    onClose()
    chip.current?.focus({ preventScroll: true })
  }
  return createPortal(
    <div ref={card} role="dialog" aria-label="Pasted text" tabIndex={-1} data-testid="chat-paste-reader" style={place} onKeyDown={onKeyDown} className={cn(CARD, 'header-peek fixed z-[60]')}>
      <ReaderHeader content={content} onClose={onClose} />
      <div tabIndex={0} className={cn(textClass(isFixedWidthPaste(content)), 'chat-selectable focus:outline-none')}>{content}</div>
    </div>,
    document.body,
  )
}

/** How long the chip stays lit when find goes to a match in its text. */
const LIT_MS = 1600

/** A paste in a sent message: the chip it was in the message box. A click shows the text. */
export function PastedTextChip({ content }: { content: string }): JSX.Element {
  const chip = useRef<HTMLButtonElement>(null)
  const words = useRef<HTMLSpanElement>(null)
  const [open, setOpen] = useState(false)
  const [lit, setLit] = useState(false)
  useEffect(() => {
    const element = words.current
    if (!element) return undefined
    let timer: number | undefined
    const reveal = (): void => {
      setLit(true)
      window.clearTimeout(timer)
      timer = window.setTimeout(() => setLit(false), LIT_MS)
    }
    element.addEventListener(REVEAL_EVENT, reveal)
    return () => {
      window.clearTimeout(timer)
      element.removeEventListener(REVEAL_EVENT, reveal)
    }
  }, [])
  const name = pasteName(content)
  const size = pasteSize(content)
  return (
    <>
      <button
        ref={chip}
        type="button"
        data-testid="chat-pasted-text"
        data-lit={lit || undefined}
        title="Pasted text. Click to read it."
        aria-label={`Pasted text: ${name}, ${size}`}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="mx-px inline-flex max-w-full select-none items-baseline gap-[5px] whitespace-nowrap rounded-[5px] border border-accent/40 bg-accent/12 px-1.5 align-baseline text-[12.5px] leading-normal text-fg transition-[background-color,box-shadow] hover:bg-accent/22 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent aria-expanded:bg-accent/22 data-[lit]:bg-accent/30 data-[lit]:ring-2 data-[lit]:ring-accent"
      >
        <ClipboardPaste aria-hidden className="h-3 w-3 shrink-0 self-center text-accent" />
        {/* Drawn by CSS, so that find, quotes and a selection see the pasted text once and not its name as well. */}
        <span data-label={name} className="min-w-0 max-w-60 truncate before:content-[attr(data-label)]" />
        <span data-label={size} className="shrink-0 tabular-nums text-fg-muted before:content-[attr(data-label)]" />
      </button>
      {/* The text itself stays in the page, unseen, for find and for copying the message. */}
      <span ref={words} aria-hidden className="sr-only">{content}</span>
      {open && <SentPasteReader content={content} chip={chip} onClose={() => setOpen(false)} />}
    </>
  )
}
