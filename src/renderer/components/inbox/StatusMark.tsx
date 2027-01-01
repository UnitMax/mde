import type { HTMLAttributes, ReactNode } from 'react'
import { LoaderCircle } from 'lucide-react'
import type { InboxThread } from '@shared/types'
import type { InboxStatusChip } from '@/lib/inbox'
import { cn } from '@/lib/utils'

/** The signs, drawn in pixels like the project pictures: seven rows of seven. */
const SIGNS = {
  check: ['.......', '......x', '.....xx', 'x...xx.', 'xx.xx..', '.xxx...', '..x....'],
  cross: ['xx...xx', 'xxx.xxx', '.xxxxx.', '..xxx..', '.xxxxx.', 'xxx.xxx', 'xx...xx'],
  question: ['.xxxxx.', 'xx...xx', '....xxx', '...xx..', '...xx..', '.......', '...xx..'],
  lock: ['..xxx..', '.x...x.', '.x...x.', 'xxxxxxx', 'xxx.xxx', 'xxx.xxx', 'xxxxxxx'],
  sun: ['...x...', '.x...x.', '..xxx..', 'x.xxx.x', '..xxx..', '.x...x.', '...x...'],
  // Not states but what a row's button does: a parking sign, a tray to put the thread back in, and a bin.
  park: ['.xxxxx.', '.xx..xx', '.xx..xx', '.xx..xx', '.xxxxx.', '.xx....', '.xx....'],
  tray: ['...x...', '...x...', '.xxxxx.', '..xxx..', 'x..x..x', 'x.....x', 'xxxxxxx'],
  bin: ['..xxx..', 'xxxxxxx', '.......', '.xxxxx.', '.x.x.x.', '.x.x.x.', '.xxxxx.'],
} as const

type Sign = keyof typeof SIGNS
type ActionSign = 'park' | 'tray' | 'bin'

/**
 * What leads the label: a spinner while working, a question mark or a lock where the person is wanted, a check or a
 * cross for how it ended, a sun for a thread back from a snooze.
 */
export type StatusGlyph = 'spinner' | Exclude<Sign, ActionSign> | 'none'

const PATHS = Object.fromEntries(Object.entries(SIGNS).map(([sign, rows]) =>
  [sign, rows.map((row, y) => Array.from(row, (cell, x) => (cell === 'x' ? `M${x} ${y}h1v1h-1z` : '')).join('')).join('')],
)) as Record<Sign, string>

/** A small tile in the color of what it is in (`--mark`), with a sign cut into it. */
function SignTile({ sign }: { sign: Sign }): JSX.Element {
  return (
    <span aria-hidden="true" data-sign={sign} className="status-tile">
      {/* The check is six rows tall: half a cell up is its middle. */}
      <svg viewBox={sign === 'check' ? '0 0.5 7 7' : '0 0 7 7'} shapeRendering="crispEdges"><path d={PATHS[sign]} /></svg>
    </span>
  )
}

/**
 * What a row's button does, drawn as a state's mark is, since it takes the mark's place while the row is pointed at. It
 * is gray, so that it is not taken for a state, until the button itself is (see `.row-action` in index.css).
 */
export function RowActionMark({ sign, children }: { sign: ActionSign; children: ReactNode }): JSX.Element {
  return <span className="status-mark row-action"><SignTile sign={sign} />{children}</span>
}

/**
 * What state a thread is in: a small tile in the state's color with a sign cut into it, and the label in that color
 * (see `.status-mark` in index.css). The tile has the shape and the pixels of the project pictures, so that a row's
 * two marks belong together; the sign tells the states apart without the color. Working is the quiet one, a spinner
 * with no tile, since it wants nothing.
 */
export function StatusMark({
  tone,
  glyph = 'none',
  className,
  children,
  ...props
}: {
  tone: InboxStatusChip['tone']
  glyph?: StatusGlyph
  children: ReactNode
} & HTMLAttributes<HTMLSpanElement>): JSX.Element {
  return (
    <span data-tone={tone} className={cn('status-mark', className)} {...props}>
      {glyph === 'spinner' && <LoaderCircle aria-hidden="true" className="status-mark-spinner animate-spin motion-reduce:animate-none" />}
      {glyph !== 'spinner' && glyph !== 'none' && <SignTile sign={glyph} />}
      {children}
    </span>
  )
}

/** The glyph for a thread's state. */
export function statusGlyph({ status, attentionReason, woke, links }: Pick<InboxThread, 'status' | 'attentionReason' | 'woke' | 'links'>): StatusGlyph {
  if (links?.asks?.length && status !== 'attention') return 'lock'
  if (status === 'working') return 'spinner'
  if (status === 'attention') return attentionReason === 'permission' ? 'lock' : 'question'
  // Back from a snooze says so before it says how it ended, as its label does (inboxStatusChip).
  if (woke) return 'sun'
  return status === 'completed' ? 'check' : status === 'error' ? 'cross' : 'none'
}
