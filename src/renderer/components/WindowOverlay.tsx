import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Maximize2, Minimize2, Minus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

interface WindowOverlayProps {
  /** Which overlay it is, for its test IDs. */
  id: 'terminal' | 'todo'
  label: string
  /** Fills the window rather than hanging from its top. */
  full: boolean
  onHide: () => void
  /** Takes the keyboard as it opens. The terminal does so itself, once its shell is there. */
  focusOnOpen?: boolean
  children: ReactNode
}

/**
 * What lies over the window: dropped down from the top, with a veil beside it that puts it away
 * on a click, or filling the window. Neither gets under the window's own buttons. The terminal and To Do are shown this way.
 */
export function WindowOverlay({ id, label, full, onHide, focusOnOpen = false, children }: WindowOverlayProps): JSX.Element {
  // Where the keyboard was, so putting the overlay away hands it back there instead of leaving it nowhere.
  const [before] = useState(() => document.activeElement)
  const section = useRef<HTMLElement>(null)
  useEffect(() => {
    if (focusOnOpen) section.current?.focus({ preventScroll: true })
  }, [focusOnOpen])
  useEffect(() => () => {
    if (before instanceof HTMLElement && before.isConnected && (!document.activeElement || document.activeElement === document.body)) before.focus()
  }, [before])
  return (
    <>
      {!full && (
        <div
          aria-hidden
          data-window-overlay
          data-window-backdrop
          data-testid={`${id}-backdrop`}
          className="absolute inset-0 z-40 bg-shade/20"
          onPointerDown={(event) => {
            event.preventDefault()
            onHide()
          }}
        />
      )}
      <section
        ref={section}
        tabIndex={-1}
        aria-label={label}
        data-window-overlay
        data-testid={`${id}-overlay`}
        data-full={full || undefined}
        className={cn(
          'absolute top-0 z-40 flex min-h-0 flex-col overflow-hidden bg-panel outline-none',
          full
            ? 'inset-0'
            : 'left-[max(1rem,7%,calc(var(--window-lights)+0.75rem))] right-[max(1rem,7%,calc(var(--window-controls)+0.75rem))] h-2/3 min-h-60 max-h-full rounded-b-xl border border-t-0 border-line-strong shadow-2xl shadow-shade/30'
        )}
        style={(full ? { '--controls-inset': 'var(--window-controls)', '--lights-inset': 'var(--window-lights)' } : {}) as CSSProperties}
      >
        {children}
      </section>
    </>
  )
}

/** The last two buttons of the terminal's and To Do's header: Fill the window (or back to its size), and Hide. */
export function WindowOverlayButtons({ id, name, full, onToggleFull, onHide, hideHint }: {
  id: 'terminal' | 'todo'
  /** As it reads in "Hide …". */
  name: string
  full: boolean
  onToggleFull: () => void
  onHide: () => void
  /** The key that hides it, as `useShortcutLabel` gives it. */
  hideHint: string
}): JSX.Element {
  return (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        className="shrink-0 text-fg-subtle hover:text-fg"
        title={full ? 'Restore size' : 'Fill the window'}
        aria-label={full ? `Restore ${name} size` : `Fill the window with ${name}`}
        data-testid={`${id}-fill`}
        onClick={onToggleFull}
      >
        {full ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        className="shrink-0 text-fg-subtle hover:text-fg"
        title={`Hide${hideHint}`}
        aria-label={`Hide ${name}`}
        data-testid={`${id}-hide`}
        onClick={onHide}
      >
        <Minus className="h-3.5 w-3.5" />
      </Button>
    </>
  )
}
