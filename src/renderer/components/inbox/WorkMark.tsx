import type { WorkPattern } from '@/lib/chat-tools'
import type { InboxWorkStyle } from '@/lib/inbox-settings'
import { cn } from '@/lib/utils'
import { M_PIXELS, MORPH_ROUTES } from '@/lib/work-mark'
import { useInboxView } from '@/store/inbox-view'

const style = (values: Record<`--${string}`, number>): React.CSSProperties => values as React.CSSProperties

function pixels(look: InboxWorkStyle, pattern: WorkPattern): JSX.Element[] {
  if (look === 'dots') {
    return Array.from({ length: 9 }, (_, index) => (
      <i key={index} style={style({ '--r': Math.floor(index / 3), '--c': index % 3, '--i': index })} />
    ))
  }
  return M_PIXELS.map(([column, row], index) => {
    const place = { '--c': column, '--r': row, '--i': index } as const
    if (look === 'stroke') return <i key={index} style={style({ ...place, '--out': Math.abs(index - 6) })} />
    const [first, second, third] = MORPH_ROUTES[pattern][index]!
    return (
      <i
        key={index}
        style={style({
          ...place,
          '--c1': first![0], '--r1': first![1], '--c2': second![0], '--r2': second![1], '--c3': third![0], '--r3': third![1],
        })}
      />
    )
  })
}

/**
 * Running work in the 15px slot of a row's icon, rather than a spinning circle, in the look chosen in Settings: an M
 * of thirteen pixels that light runs through (`stroke`) or that turn into a sign for the work and back (`morph`), or a
 * 3×3 grid of dots (`dots`). How it moves tells what kind of work it is (see `WorkPattern`); the animation is CSS alone
 * (`.work-m` and `.work-dots` in index.css), so a row that runs costs no renders. With reduced motion it stands still.
 */
export function WorkMark({ pattern, look, large = false, className }: {
  pattern: WorkPattern
  /** Shows this look instead of the chosen one, for the choice in Settings. */
  look?: InboxWorkStyle
  /** Twice the size. */
  large?: boolean
  className?: string
}): JSX.Element {
  const chosen = useInboxView((state) => state.workStyle)
  const shown = look ?? chosen
  return (
    <span
      // A new kind of work starts its own pattern from the beginning rather than from the middle of the last one's.
      key={`${shown}:${pattern}`}
      aria-hidden
      data-testid="work-mark"
      data-look={shown}
      data-pattern={pattern}
      className={cn(
        shown === 'dots' ? 'work-dots' : 'work-m',
        'shrink-0 text-accent',
        large ? 'h-[30px] w-[30px] [--work-unit:2px]' : 'h-[15px] w-[15px]',
        className,
      )}
    >
      {pixels(shown, pattern)}
    </span>
  )
}
