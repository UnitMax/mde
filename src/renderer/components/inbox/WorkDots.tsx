import type { WorkPattern } from '@/lib/chat-tools'
import { cn } from '@/lib/utils'

/**
 * Running work as a 3×3 grid of small lit dots in the 15px slot of a row's icon, rather than a spinning circle. How they
 * move tells what kind of work it is (see `WorkPattern`); the animation is CSS alone (`.work-dots` in index.css), so a
 * row that runs costs no renders. With reduced motion the dots stand still, half lit.
 */
export function WorkDots({ pattern, className }: { pattern: WorkPattern; className?: string }): JSX.Element {
  return (
    <span
      aria-hidden
      data-testid="work-dots"
      data-pattern={pattern}
      className={cn('work-dots h-[15px] w-[15px] shrink-0 text-accent', className)}
    >
      {Array.from({ length: 9 }, (_, index) => (
        <i key={index} style={{ '--r': Math.floor(index / 3), '--c': index % 3, '--i': index } as React.CSSProperties} />
      ))}
    </span>
  )
}
