import { useEffect, useRef, useState } from 'react'
import type { ActivityNow } from '@/lib/chat-tools'

/** How long the line shows one action before it moves on to the next, so that each can be read. */
const HOLD_MS = 900
/** A pause between two steps shorter than this does not say "Thinking": the line stays on the step before it. */
const PAUSE_MS = 550
/** How long a step the model is still writing down may take to say what it is about, to be shown with that. */
const SUBJECT_MS = 350

/**
 * The action a live line shows, at a pace that can be followed. A change waits until the last one was up for a moment,
 * and one that is over before its turn is left out. What it says of the same action, and the end (null), show at once.
 */
export function usePacedAction(current: ActivityNow | null): ActivityNow | null {
  const [, redraw] = useState(0)
  const shown = useRef<{ action: ActivityNow; since: number } | null>(null)
  const latest = useRef(current)
  latest.current = current
  if (!current) shown.current = null
  else if (!shown.current) shown.current = { action: current, since: Date.now() }
  else if (shown.current.action.key === current.key) shown.current.action = current
  const shownKey = shown.current?.action.key
  const key = current?.key
  const least = !current ? 0 : current.key === 'thinking' ? PAUSE_MS : current.subject === null ? SUBJECT_MS : 0
  useEffect(() => {
    if (key === undefined || shownKey === undefined || key === shownKey) return undefined
    const show = (): void => {
      if (!latest.current) return
      shown.current = { action: latest.current, since: Date.now() }
      redraw((count) => count + 1)
    }
    const timer = setTimeout(show, Math.max(least, shown.current!.since + HOLD_MS - Date.now(), 0))
    return () => clearTimeout(timer)
  }, [key, shownKey, least])
  return shown.current?.action ?? null
}
