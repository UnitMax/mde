import { createContext, useContext, useEffect, useLayoutEffect, useRef } from 'react'
import type { WorkPattern } from '@/lib/chat-tools'
import type { InboxStepTransition } from '@/lib/inbox-settings'
import { cn } from '@/lib/utils'
import { WordSwap, type Word, type WordRoom } from '@/lib/word-swap'
import { useInboxView } from '@/store/inbox-view'

/** What a line said, for the one that takes its place to go on from. */
export interface LineBefore {
  work: WorkPattern
  verb: string
  subject: string | null
}

/**
 * Set around a row that takes the place of a line that was at work, or the other way about: it starts as that one
 * looked and changes from there, rather than cutting over. Read once, when the row is first drawn.
 */
export const LineBeforeContext = createContext<LineBefore | null>(null)

/**
 * The words of a line of activity, each of which changes on its own (see `WordSwap`), in the transition chosen in
 * Settings. The first words are simply there, unless a line before this one is given to go on from.
 */
export function SwapWords({ words, before, transition, className, testId, lead = 0 }: {
  /** The words, with null for one that is not there; or what chooses them by the room there is, asked again when that changes. */
  words: readonly (Word | null)[] | ((room: WordRoom) => readonly (Word | null)[])
  /** The words that stood here before these, on the first drawing. */
  before?: readonly (Word | null)[]
  transition?: InboxStepTransition
  className?: string
  testId?: string
  /** Where in its parent the line of words starts once everything before it stands still, for the room there is. */
  lead?: number
}): JSX.Element {
  const chosen = useInboxView((state) => state.stepTransition)
  const root = useRef<HTMLSpanElement>(null)
  const swap = useRef<WordSwap | null>(null)
  const shown = transition ?? chosen
  const first = useRef(before)
  useLayoutEffect(() => {
    swap.current = new WordSwap(root.current!)
    if (first.current) swap.current.show(first.current, 'sweep')
    return () => {
      swap.current?.dispose()
      swap.current = null
    }
  }, [])
  const draw = useRef<(still?: boolean) => void>(() => undefined)
  draw.current = (still) => {
    const line = swap.current
    if (!line) return
    line.show(typeof words === 'function' ? words(line.room(root.current!.parentElement!.getBoundingClientRect().left + lead)) : words, shown, still)
  }
  useLayoutEffect(() => draw.current())
  const fitted = typeof words === 'function'
  useEffect(() => {
    const line = root.current?.parentElement
    if (!fitted || !line || typeof ResizeObserver === 'undefined') return undefined
    let width = line.clientWidth
    const observer = new ResizeObserver(() => {
      if (line.clientWidth === width) return
      width = line.clientWidth
      draw.current(true)
    })
    observer.observe(line)
    return () => observer.disconnect()
  }, [fitted])
  return <span ref={root} data-testid={testId} className={cn('swap-words min-w-0', className)} />
}

/** The line that stood here before this row, if any, as it was when the row was first drawn. */
export function useLineBefore(): LineBefore | null {
  return useRef(useContext(LineBeforeContext)).current
}
