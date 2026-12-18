import { useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { cn } from '@/lib/utils'

const KEY_STEP = 16
const KEY_STEP_LARGE = 64

interface ResizeHandleProps {
  /** The edge of the panel the handle sits on; pulling it away from the panel widens it. */
  edge: 'left' | 'right'
  /** The width that was set, which the window may show narrower. */
  width: number
  min: number
  /** The widest the panel can be right now. */
  limit: number
  /** Where a double-click puts it back. */
  defaultWidth: number
  /** The width the panel has on screen, where a drag or a widening key starts from. */
  shownWidth: () => number
  /** Dragging calls this with `keep` false on every step and true once at the end, so storage is written once. */
  onResize: (width: number, keep?: boolean) => void
  label: string
  testId?: string
}

/**
 * A thin vertical separator on one edge of a panel that resizes it: drag it, use the arrow keys (Shift for bigger
 * steps), Home and End for the limits, or double-click it to go back to the default.
 * Its parent must be positioned.
 */
export function ResizeHandle({
  edge,
  width,
  min,
  limit,
  defaultWidth,
  shownWidth,
  onResize,
  label,
  testId,
}: ResizeHandleProps): JSX.Element {
  const drag = useRef<{ pointerId: number; startX: number; startWidth: number; last: number | null } | null>(null)
  const [dragging, setDragging] = useState(false)
  /** Which way along the x axis widens the panel. */
  const outward = edge === 'left' ? -1 : 1

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    event.preventDefault()
    event.currentTarget.setPointerCapture?.(event.pointerId)
    drag.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: shownWidth(), last: null }
    setDragging(true)
  }
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const current = drag.current
    if (!current || current.pointerId !== event.pointerId) return
    current.last = Math.min(limit, current.startWidth + (event.clientX - current.startX) * outward)
    onResize(current.last, false)
  }
  const finish = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const current = drag.current
    if (!current || current.pointerId !== event.pointerId) return
    drag.current = null
    setDragging(false)
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    // The last step's width, which may not have reached this render yet.
    onResize(current.last ?? width)
  }
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    const step = event.shiftKey ? KEY_STEP_LARGE : KEY_STEP
    const widen = edge === 'left' ? 'ArrowLeft' : 'ArrowRight'
    const narrow = edge === 'left' ? 'ArrowRight' : 'ArrowLeft'
    // Widening starts from the width on screen, which a smaller window may hold below the one that was set.
    const next = event.key === widen ? Math.min(width, limit) + step
      : event.key === narrow ? width - step
        : event.key === 'Home' ? min
          : event.key === 'End' ? limit
            : null
    if (next === null) return
    event.preventDefault()
    onResize(Math.min(limit, next))
  }

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={limit}
      aria-valuenow={Math.min(width, limit)}
      tabIndex={0}
      title="Drag to resize. Double-click to reset."
      data-testid={testId}
      data-dragging={dragging || undefined}
      className={cn(
        'group absolute inset-y-0 z-20 flex w-2 cursor-col-resize touch-none justify-center outline-none',
        edge === 'left' ? '-left-1' : '-right-1',
        'focus-visible:[&>span]:bg-accent data-[dragging]:[&>span]:bg-accent'
      )}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finish}
      onPointerCancel={finish}
      onDoubleClick={() => onResize(defaultWidth)}
      onKeyDown={onKeyDown}
    >
      <span aria-hidden className="h-full w-0.5 bg-transparent transition-colors group-hover:bg-accent/60" />
    </div>
  )
}
