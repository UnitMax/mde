import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { FileDiff, Pin, Split, Wrench, X } from 'lucide-react'
import type { InboxThread } from '@shared/types'
import { Button } from '@/components/ui/button'
import { ChangesPeekBody } from './InboxChanges'
import { InboxSubagents } from './InboxSubagents'
import { InboxToolCalls } from './InboxToolCalls'
import { useInboxChanges, inboxChangesKey } from '@/store/inbox-changes'
import { useInboxView, type InboxPinnableView } from '@/store/inbox-view'
import { useWorkspace } from '@/store/workspace'

const PEEK_LABELS: Record<InboxPinnableView, string> = { changes: 'Changes', tools: 'Tool calls', subagents: 'Subagents' }
const PEEK_ICONS = { changes: FileDiff, tools: Wrench, subagents: Split } as const
/** Kept this far from the window's bottom edge. */
const BOTTOM_MARGIN = 16
/** Past this, the list scrolls inside the card: a peek is a glance, and the sidebar is there for long reviews. */
const MAX_HEIGHT = 560

/**
 * Pins a view into the right-hand sidebar and shows it there: its count in the header now opens the sidebar instead
 * of a peek.
 */
export function pinInboxView(view: InboxPinnableView): void {
  useInboxView.getState().setPinned(view, true)
  useInboxChanges.getState().setTab(view)
  if (useWorkspace.getState().fileTreeCollapsed) useWorkspace.getState().toggleFileTree()
}

/**
 * The peek card under the thread header's counts: the thread's changes, its tool calls or its subagents, to check on at a glance
 * without changing the layout. It drops from the count it came from (its caret points there), another count swaps it,
 * and Escape or a click anywhere else closes it. Pin moves the view into the right-hand sidebar for good.
 *
 * It lies inside the header's cluster of tools, which it is placed under, so it moves with it.
 */
export function HeaderPeek({ thread }: { thread: InboxThread }): JSX.Element | null {
  const peek = useInboxView((state) => state.peek)
  const pinned = useInboxView((state) => state.pinned)
  const card = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState<{ caret: number; maxHeight: number } | null>(null)
  const open = peek !== null && !pinned.includes(peek)
  const close = (): void => useInboxView.getState().setPeek(null)
  const files = useInboxChanges((state) => {
    const value = state.entries[inboxChangesKey(thread.id)]?.value
    return value?.available ? value.fileCount : null
  })

  // The caret points at the middle of the count it came from, and the card ends above the window's bottom edge.
  useLayoutEffect(() => {
    const element = card.current
    if (!open || !element) {
      setPlace(null)
      return
    }
    const measure = (): void => {
      const box = element.getBoundingClientRect()
      const chip = document.querySelector(`[data-peek-anchor="${peek}"]`)?.getBoundingClientRect()
      const caret = chip ? Math.min(box.width - 20, Math.max(14, chip.left + chip.width / 2 - box.left)) : box.width - 28
      const maxHeight = Math.max(160, window.innerHeight - box.top - BOTTOM_MARGIN)
      setPlace((previous) => (previous?.caret === caret && previous.maxHeight === maxHeight ? previous : { caret, maxHeight }))
    }
    measure()
    window.addEventListener('resize', measure)
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(element)
    return () => {
      window.removeEventListener('resize', measure)
      observer?.disconnect()
    }
  }, [open, peek])

  // Opened, the card takes the keyboard, so Escape and Tab work from the count that opened it.
  useEffect(() => {
    if (open) card.current?.focus({ preventScroll: true })
  }, [open, peek])

  // Escape, or a press anywhere but the card, its counts and a menu opened from it, closes it.
  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target instanceof Element ? event.target : null
      if (!target || card.current?.contains(target)) return
      if (target.closest('[data-peek-anchor], [data-radix-popper-content-wrapper], [role="menu"], [role="dialog"]')) return
      close()
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      const target = event.target instanceof Element ? event.target : null
      // Escape in the message box or a terminal is theirs, unless the card or its count has the keyboard.
      const ours = !target || target === document.body || card.current?.contains(target) || target.closest('[data-peek-anchor]')
      if (!ours) return
      event.preventDefault()
      const back = document.querySelector<HTMLElement>(`[data-peek-anchor="${peek}"]`)
      close()
      back?.focus({ preventScroll: true })
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open, peek])

  if (!open) return null
  const Icon = PEEK_ICONS[peek]
  const label = PEEK_LABELS[peek]
  // It takes what its list needs, up to a limit, and the list scrolls within past that.
  const style: CSSProperties = place ? { maxHeight: Math.min(MAX_HEIGHT, place.maxHeight) } : { visibility: 'hidden' }
  return (
    <div
      ref={card}
      role="dialog"
      aria-label={label}
      tabIndex={-1}
      data-testid="inbox-peek"
      data-peek={peek}
      style={style}
      className="soft-card header-peek absolute right-0 top-[calc(100%+0.625rem)] z-30 flex w-[27rem] max-w-[calc(100vw-1.5rem)] flex-col rounded-2xl border bg-elevated text-fg [animation:mde-menu-in_120ms_ease-out] focus:outline-none"
    >
      {place && (
        <span
          aria-hidden="true"
          className="absolute -top-[6px] h-[11px] w-[11px] rotate-45 border-l border-t bg-elevated [border-color:inherit]"
          style={{ left: place.caret - 6 }}
        />
      )}
      <div className="flex shrink-0 items-center gap-2 py-2 pl-3.5 pr-2">
        <Icon aria-hidden className="h-4 w-4 shrink-0 text-fg-muted" />
        <h3 className="min-w-0 truncate text-[13px] font-semibold">{label}</h3>
        {peek === 'changes' && files !== null && (
          <span className="shrink-0 text-xs tabular-nums text-fg-subtle">{files} {files === 1 ? 'file' : 'files'}</span>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-0.5">
          <Button
            variant="ghost"
            size="sm"
            className="h-7 gap-1.5 px-2 text-fg-muted hover:text-fg"
            title={`Pin ${label.toLowerCase()} to the sidebar, where they stay in view`}
            data-testid="inbox-peek-pin"
            onClick={() => pinInboxView(peek)}
          >
            <Pin aria-hidden className="h-3.5 w-3.5" />
            Pin
          </Button>
          <Button variant="ghost" size="icon-sm" aria-label="Close" title="Close (Esc)" className="text-fg-subtle hover:text-fg" onClick={close}>
            <X aria-hidden className="h-4 w-4" />
          </Button>
        </span>
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-b-2xl border-t border-line">
        {peek === 'changes' && <ChangesPeekBody threadId={thread.id} onClose={close} />}
        {peek === 'tools' && <InboxToolCalls thread={thread} />}
        {peek === 'subagents' && <InboxSubagents thread={thread} onOpened={close} />}
      </div>
    </div>
  )
}
