import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { WorkPattern } from '@/lib/chat-tools'
import type { InboxStepTransition, InboxWorkStyle } from '@/lib/inbox-settings'
import { cn } from '@/lib/utils'
import { M_PIXELS, type Pixel } from '@/lib/work-mark'
import { MorphPlayer } from '@/lib/work-morph'
import { useInboxView } from '@/store/inbox-view'

/** How long the light of one kind of work takes to go out, with the delay of the last pixel (`.work-light`). */
const LIGHT_OUT_MS = 800

const DOTS: readonly Pixel[] = Array.from({ length: 9 }, (_, index) => [index % 3, Math.floor(index / 3)])

/** How long after the first pixel each one changes: along the way the transition goes through the line. */
function pixelDelay(transition: InboxStepTransition, look: InboxWorkStyle, [column, row]: Pixel, index: number): number {
  switch (transition) {
    case 'sweep':
      return look === 'dots' ? (column + row) * 55 : look === 'morph' ? index * 9 : index * 21
    case 'roll':
      return look === 'dots' ? (2 - row) * 60 : (4 - row) * 42
    case 'dissolve':
      return 0
  }
}

interface Lights {
  now: WorkPattern | null
  /** The patterns of light on the mark: that of the work under way, and those still going out. */
  shown: readonly WorkPattern[]
}

/**
 * The patterns to draw for the one under way. When it changes, the light of the last one goes out while the new one
 * comes in, and one that comes back before it is gone goes on from where it is.
 */
function useLights(pattern: WorkPattern | null, from: WorkPattern | null): readonly WorkPattern[] {
  const first = from ?? pattern
  const [lights, setLights] = useState<Lights>({ now: first, shown: first ? [first] : [] })
  let current = lights
  if (lights.now !== pattern) {
    current = { now: pattern, shown: pattern && !lights.shown.includes(pattern) ? [...lights.shown, pattern] : lights.shown }
    setLights(current)
  }
  const settled = current.shown.length === (pattern ? 1 : 0)
  useEffect(() => {
    if (settled) return undefined
    const timer = setTimeout(() => setLights({ now: pattern, shown: pattern ? [pattern] : [] }), LIGHT_OUT_MS)
    return () => clearTimeout(timer)
  }, [pattern, settled])
  return current.shown
}

/**
 * Running work in the 15px slot of a row's icon, rather than a spinning circle, in the look chosen in Settings: an M
 * of thirteen pixels that light runs through (`stroke`) or that turn into a sign for the work and back (`morph`), or a
 * 3×3 grid of dots (`dots`). How it moves tells what kind of work it is (see `WorkPattern`), and it stays one mark while
 * that changes: see `useLights` and `MorphPlayer`. The motion is CSS alone (`.work-m` and `.work-dots` in index.css), so a
 * row that runs costs no renders. With reduced motion it stands still. Without a pattern it goes out, and is then gone.
 */
export function WorkMark({ pattern, from = null, look, transition, large = false, className }: {
  pattern: WorkPattern | null
  /** What a mark that stood here before this one showed, for this one to go on from. */
  from?: WorkPattern | null
  /** Shows this look or transition instead of the chosen one, for the choice in Settings. */
  look?: InboxWorkStyle
  transition?: InboxStepTransition
  /** Twice the size. */
  large?: boolean
  className?: string
}): JSX.Element | null {
  const chosenLook = useInboxView((state) => state.workStyle)
  const chosenTransition = useInboxView((state) => state.stepTransition)
  const shownLook = look ?? chosenLook
  const shownTransition = transition ?? chosenTransition
  const lights = useLights(pattern, from)
  const [carried] = useState(from !== null)
  const root = useRef<HTMLSpanElement>(null)
  const player = useRef<MorphPlayer | null>(null)
  useLayoutEffect(() => {
    if (shownLook !== 'morph' || !root.current || !pattern) {
      player.current?.stop()
      return undefined
    }
    const first = player.current === null && !carried
    player.current ??= new MorphPlayer(Array.from(root.current.children) as HTMLElement[])
    player.current.play(pattern, first)
    return () => player.current?.stop()
  }, [pattern, shownLook, carried])
  useLayoutEffect(() => () => {
    player.current = null
  }, [shownLook])
  if (!pattern && lights.length === 0) return null
  return (
    <span
      key={shownLook}
      ref={root}
      aria-hidden
      data-testid="work-mark"
      data-look={shownLook}
      data-pattern={pattern ?? undefined}
      data-off={pattern ? undefined : ''}
      data-carried={carried ? '' : undefined}
      className={cn(
        shownLook === 'dots' ? 'work-dots' : 'work-m',
        'shrink-0 text-accent',
        large ? 'h-[30px] w-[30px] [--work-unit:2px]' : 'h-[15px] w-[15px]',
        className,
      )}
    >
      {(shownLook === 'dots' ? DOTS : M_PIXELS).map((place, index) => (
        <i
          key={index}
          style={{
            '--c': place[0],
            '--r': place[1],
            '--i': index,
            '--from-middle': Math.abs(index - 6),
            '--wait': `${pixelDelay(shownTransition, shownLook, place, index)}ms`,
          } as React.CSSProperties}
        >
          {shownLook !== 'morph' && lights.map((light) => (
            <s key={light} className="work-light" data-light={light} data-leaving={light === pattern ? undefined : ''}><b /></s>
          ))}
        </i>
      ))}
    </span>
  )
}

/**
 * The slot at the start of a line: the mark while there is work, and `children`, an icon, once there is none. The mark
 * goes out as the icon settles in. A line that never worked is the icon alone.
 */
export function WorkSlot({ pattern, from, className, children }: {
  pattern: WorkPattern | null
  from?: WorkPattern | null
  className?: string
  /** Draws the icon; `worked` when it takes the place of the mark. */
  children: (worked: boolean) => ReactNode
}): JSX.Element {
  const [worked, setWorked] = useState(pattern !== null || Boolean(from))
  if (pattern !== null && !worked) setWorked(true)
  if (!worked && pattern === null) return <>{children(false)}</>
  return (
    <span className={cn('work-slot relative block h-[15px] w-[15px] shrink-0', className)}>
      <WorkMark pattern={pattern} from={from} />
      {pattern === null && children(true)}
    </span>
  )
}
