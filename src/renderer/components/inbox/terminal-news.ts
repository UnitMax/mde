import { useEffect, useRef, useState } from 'react'
import { useInboxTerminal } from '@/store/inbox-terminal'
import { useTerminalShown } from '@/store/terminal-place'

/**
 * What happened in the terminal while it could not be seen, in words, or null: commands of agents that wait to be
 * approved, or a terminal an agent opened since it was last shown.
 */
export function useHiddenTerminalNews(): string | null {
  const shown = useTerminalShown()
  const arrivals = useInboxTerminal((state) => state.agentArrivals)
  const waiting = useInboxTerminal((state) => Object.keys(state.agentCommands).length)
  const seen = useRef(arrivals)
  const [unseen, setUnseen] = useState(false)
  useEffect(() => {
    // Only an arrival while hidden: one the person saw come in needs no reminder.
    if (shown) setUnseen(false)
    else if (arrivals !== seen.current) setUnseen(true)
    seen.current = arrivals
  }, [arrivals, shown])
  if (shown) return null
  if (waiting > 0) return waiting === 1 ? 'a command waits for approval' : `${waiting} commands wait for approval`
  return unseen ? 'an agent opened a terminal' : null
}
