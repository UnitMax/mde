import { createContext, useContext, useLayoutEffect, useRef } from 'react'
import type { WorkPattern } from '@/lib/chat-tools'
import type { InboxStepTransition } from '@/lib/inbox-settings'
import { cn } from '@/lib/utils'
import { WordSwap, type Word } from '@/lib/word-swap'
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
export function SwapWords({ words, before, transition, className, testId }: {
  /** Always as many, with null for one that is not there. */
  words: readonly (Word | null)[]
  /** The words that stood here before these, on the first drawing. */
  before?: readonly (Word | null)[]
  transition?: InboxStepTransition
  className?: string
  testId?: string
}): JSX.Element {
  const chosen = useInboxView((state) => state.stepTransition)
  const root = useRef<HTMLSpanElement>(null)
  const swap = useRef<WordSwap | null>(null)
  const shown = transition ?? chosen
  const slots = useRef(words.length)
  const first = useRef(before)
  useLayoutEffect(() => {
    swap.current = new WordSwap(root.current!, slots.current)
    if (first.current) swap.current.show(first.current, 'sweep')
    return () => {
      swap.current?.dispose()
      swap.current = null
    }
  }, [])
  useLayoutEffect(() => swap.current?.show(words, shown))
  return <span ref={root} data-testid={testId} className={cn('swap-words min-w-0', className)} />
}

/** The line that stood here before this row, if any, as it was when the row was first drawn. */
export function useLineBefore(): LineBefore | null {
  return useRef(useContext(LineBeforeContext)).current
}
