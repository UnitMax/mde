import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { formatImageDimensions } from '@/lib/images'
import type { ViewerImage } from '@/store/image-viewer'
import { useLoadedImage } from './use-loaded-image'

/** How long the pointer rests on a picture before its preview shows. */
export const PEEK_DELAY_MS = 280
const PEEK_WIDTH = 300
const GAP = 8

/** Where the preview card goes: above its anchor when there is room, else below, kept inside the window. */
function placeCard(anchor: DOMRect, height: number): { left: number; top: number } {
  const left = Math.max(8, Math.min(window.innerWidth - PEEK_WIDTH - 8, anchor.left + anchor.width / 2 - PEEK_WIDTH / 2))
  const above = anchor.top - GAP - height
  const top = above >= 8 ? above : Math.min(window.innerHeight - height - 8, anchor.bottom + GAP)
  return { left, top }
}

/** The preview card itself, placed by its anchor's box. */
export function ImagePeekCard({ image, anchor, label, hint }: { image: ViewerImage; anchor: DOMRect; label?: string; hint?: ReactNode }): JSX.Element {
  const load = useLoadedImage(image)
  const card = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null)
  const src = load.status === 'ready' ? load.image.url : image.thumbnail
  const width = load.status === 'ready' ? load.image.width ?? image.width : image.width
  const height = load.status === 'ready' ? load.image.height ?? image.height : image.height
  // A known size keeps the card from changing height when the picture arrives.
  const ratio = width && height ? Math.max(0.3, Math.min(2.5, height / width)) : 0.625
  useLayoutEffect(() => {
    if (card.current) setPlace(placeCard(anchor, card.current.offsetHeight))
  }, [anchor, ratio])
  const dimensions = formatImageDimensions(width, height)
  return (
    <div
      ref={card}
      role="tooltip"
      data-testid="image-peek"
      className="pointer-events-none fixed z-[65] rounded-xl border border-line-strong bg-elevated p-1.5 shadow-[0_18px_50px_rgb(0_0_0/0.55)] [animation:mde-menu-in_120ms_ease-out]"
      style={{ width: PEEK_WIDTH, ...(place ?? { left: -9999, top: -9999 }) }}
    >
      <div className="grid place-items-center overflow-hidden rounded-lg bg-bg" style={{ height: Math.round((PEEK_WIDTH - 12) * ratio) }}>
        {src ? <img src={src} alt="" className="max-h-full max-w-full object-contain" /> : null}
      </div>
      <div className="flex items-center gap-2 px-1 pb-0.5 pt-1.5 text-[11.5px] text-fg-muted">
        <span className="min-w-0 flex-1 truncate">{label ?? image.name}</span>
        {dimensions && <span className="shrink-0 tabular-nums text-fg-subtle">{dimensions}</span>}
        {hint}
      </div>
    </div>
  )
}

/**
 * A larger preview of a picture while the pointer rests on what shows it small (a tile, a thumbnail on a step's line,
 * a file chip), and while that has the keyboard. It never takes the pointer itself.
 */
export function ImagePeek({ image, label, hint, children }: {
  image: ViewerImage | null
  /** The card's caption; the picture's name when left out. */
  label?: string
  hint?: ReactNode
  children: ReactNode
}): JSX.Element {
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const timer = useRef<number | null>(null)
  const wrapper = useRef<HTMLSpanElement>(null)
  const stop = (): void => {
    if (timer.current !== null) window.clearTimeout(timer.current)
    timer.current = null
    setAnchor(null)
  }
  const start = (immediate = false): void => {
    if (!image) return
    if (timer.current !== null) window.clearTimeout(timer.current)
    const show = (): void => {
      // The wrapper takes no room of its own (display: contents); what it wraps is where the picture is.
      const box = wrapper.current?.firstElementChild?.getBoundingClientRect()
      if (box) setAnchor(box)
    }
    if (immediate) show()
    else timer.current = window.setTimeout(show, PEEK_DELAY_MS)
  }
  useEffect(() => () => { if (timer.current !== null) window.clearTimeout(timer.current) }, [])
  // Scrolling or a click moves on from it.
  useEffect(() => {
    if (!anchor) return
    const hide = (): void => setAnchor(null)
    window.addEventListener('scroll', hide, true)
    window.addEventListener('pointerdown', hide, true)
    return () => {
      window.removeEventListener('scroll', hide, true)
      window.removeEventListener('pointerdown', hide, true)
    }
  }, [anchor])
  return (
    <span
      ref={wrapper}
      className="contents"
      onPointerEnter={() => start()}
      onPointerLeave={stop}
      onFocus={(event) => { if (event.target.matches(':focus-visible')) start(true) }}
      onBlur={stop}
    >
      {children}
      {anchor && image && createPortal(<ImagePeekCard image={image} anchor={anchor} label={label} hint={hint} />, document.body)}
    </span>
  )
}
