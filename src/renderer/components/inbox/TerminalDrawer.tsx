import { useEffect, useRef, useState } from 'react'
import { ChevronUp, Terminal } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useInboxChanges } from '@/store/inbox-changes'
import { useInboxFloatingTerminal } from '@/store/inbox-floating-terminal'
import { useInboxTerminal } from '@/store/inbox-terminal'
import { useWorkspace } from '@/store/workspace'
import { focusInboxTerminalWhenShown } from './InboxTerminal'

/** How long the slim bar says that an agent opened a terminal, before it goes back to listing the panes. */
export const AGENT_ARRIVAL_MS = 4000
/** The most pane names the slim bar lists; the rest are counted. */
const DRAWER_PANE_NAMES = 3

/** Whether the Inbox terminal is on screen: in the open sidebar's Terminal view, the bottom panel or the floating window. */
export function useInboxTerminalShown(): boolean {
  const sidebar = useInboxFloatingTerminal((state) => state.placement === 'sidebar')
  const visible = useInboxFloatingTerminal((state) => state.visible)
  const sidebarOpen = useWorkspace((state) => !state.fileTreeCollapsed)
  const onTerminal = useInboxChanges((state) => state.tab === 'terminal')
  return sidebar ? sidebarOpen && onTerminal : visible
}

/**
 * What happened in the terminal while it could not be seen: `fresh` for a few seconds after an agent opened a pane
 * (`arrival` changes with each, to replay an animation), `unseen` until the terminal is shown again, and the commands
 * agents are waiting to have approved.
 */
export function useHiddenTerminalNews(): { fresh: boolean; arrival: number | null; unseen: boolean; waiting: number } {
  const shown = useInboxTerminalShown()
  const arrivals = useInboxTerminal((state) => state.agentArrivals)
  const waiting = useInboxTerminal((state) => Object.keys(state.agentCommands).length)
  const seen = useRef(arrivals)
  const [arrival, setArrival] = useState<number | null>(null)
  const [unseen, setUnseen] = useState(false)

  useEffect(() => {
    if (arrivals === seen.current) return
    seen.current = arrivals
    // Only an arrival while hidden: one the person saw come in needs no reminder.
    if (shown) return
    setArrival(arrivals)
    setUnseen(true)
    const timer = window.setTimeout(() => setArrival(null), AGENT_ARRIVAL_MS)
    return () => window.clearTimeout(timer)
  }, [arrivals, shown])

  useEffect(() => {
    if (!shown) return
    setArrival(null)
    setUnseen(false)
  }, [shown])

  return { fresh: arrival !== null, arrival, unseen: !shown && unseen, waiting: shown ? 0 : waiting }
}

/**
 * The bottom panel folded away (F11 or Hide): a slim bar under the conversation that says the terminal is there and
 * what is in it, its named panes, and lights up when an agent opens a terminal or waits for a command's approval.
 * A click, or F11, unfolds it.
 */
export function TerminalDrawer(): JSX.Element {
  const panes = useInboxTerminal((state) => state.layout.panes)
  const { fresh, arrival, waiting } = useHiddenTerminalNews()
  const named = panes.map((pane) => pane.title?.trim()).filter((title): title is string => Boolean(title))
  const news = fresh
    ? 'Agent opened a terminal'
    : waiting > 0
      ? `${waiting} ${waiting === 1 ? 'command' : 'commands'} to approve`
      : null
  return (
    <button
      type="button"
      data-testid="terminal-drawer"
      data-arrival={fresh ? 'true' : 'false'}
      data-waiting={waiting > 0 ? 'true' : 'false'}
      title={waiting > 0 && !fresh ? 'An agent asked to run a command. Show the terminal to approve (F11)' : 'Show the terminal (F11)'}
      aria-label={`${news ? `${news}. ` : ''}Show the terminal (F11)`}
      onClick={() => {
        focusInboxTerminalWhenShown()
        useInboxFloatingTerminal.getState().show()
      }}
      className="hidden-terminal-indicator group flex h-[30px] w-full shrink-0 items-center gap-2 border-t border-line bg-panel pl-3 pr-2 text-left text-[11.5px] text-fg-muted outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent"
    >
      <Terminal className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden />
      <span className="shrink-0 text-[11px] font-medium uppercase tracking-wide">Terminal</span>
      {panes.length > 1 && named.length === 0 && <span className="shrink-0 text-fg-subtle">{panes.length} panes</span>}
      <span className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
        {named.slice(0, DRAWER_PANE_NAMES).map((title, index) => (
          <span key={`${index}:${title}`} className="min-w-0 max-w-[12rem] truncate rounded bg-hover px-1.5 font-mono text-[10.5px] leading-[18px] text-fg group-hover:bg-active">
            {title}
          </span>
        ))}
        {named.length > DRAWER_PANE_NAMES && <span className="shrink-0 text-fg-subtle">+{named.length - DRAWER_PANE_NAMES}</span>}
        {news && (
          <span
            // A new key replays the animation for every arrival.
            key={arrival ?? 'waiting'}
            aria-live="polite"
            className={cn(
              'relative flex shrink-0 items-center gap-1.5 rounded border border-accent/50 bg-accent/10 px-1.5 leading-[18px] text-accent',
              fresh && 'hidden-terminal-arrival'
            )}
          >
            <span className="relative h-1.5 w-1.5 rounded-full bg-accent hidden-terminal-ping" aria-hidden />
            {news}
          </span>
        )}
      </span>
      <kbd className="shrink-0 rounded border border-line-strong px-1.5 font-sans text-[10px] leading-4 text-fg-subtle" aria-hidden>F11</kbd>
      <ChevronUp className="h-3.5 w-3.5 shrink-0 text-fg-subtle group-hover:text-fg" aria-hidden />
    </button>
  )
}
