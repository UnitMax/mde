import { useEffect, useRef, useState, type CSSProperties } from 'react'
import type { InboxTerminalPlacement } from '@/lib/inbox-settings'
import { cn } from '@/lib/utils'
import { useInboxChanges } from '@/store/inbox-changes'
import { useInboxFloatingTerminal } from '@/store/inbox-floating-terminal'
import { useInboxTerminal } from '@/store/inbox-terminal'
import { useInboxView } from '@/store/inbox-view'
import { useWorkspace } from '@/store/workspace'
import { focusInboxTerminalWhenShown } from './InboxTerminal'
import { placeTerminal, TERMINAL_PLACES } from './TerminalHeader'
import { useShortcutLabel } from '@/store/shortcuts'

/** How long an agent's new terminal is announced, before the tile goes back to its quiet dot. */
export const AGENT_ARRIVAL_MS = 4000
/** The most panes the tile's picture draws side by side. */
const PREVIEW_PANES = 3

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

/** Widths of the faint lines in each pane of the picture: a drawing of a terminal, not what it shows. */
const LINES: readonly (readonly number[])[] = [[70, 46, 84], [56, 78], [64, 42]]

/**
 * The tile's picture, in the app's own colours like the cards around it: a small screen with a column for each pane
 * (up to three), faint lines, and the prompt and cursor in the accent in the first.
 */
function TerminalPicture({ panes }: { panes: number }): JSX.Element {
  const columns = Math.max(1, Math.min(PREVIEW_PANES, panes))
  return (
    <span aria-hidden className="flex h-[30px] w-full overflow-hidden rounded-[6px] border border-line bg-bg">
      {Array.from({ length: columns }, (_, column) => (
        <span key={column} className={cn('flex min-w-0 flex-1 flex-col gap-[3px] px-[4px] pt-[5px]', column > 0 && 'border-l border-line')}>
          {(LINES[column] ?? LINES[0]!).map((width, line) => (
            <span key={line} className="flex items-center gap-[2px]">
              {line === 0 && <span className="h-[2px] w-[3px] shrink-0 rounded-full bg-accent/70" />}
              <span className="h-[2px] rounded-full bg-fg-subtle/45" style={{ width: `${width}%` }} />
            </span>
          ))}
          {column === 0 && (
            <span className="flex items-center gap-[2px]">
              <span className="h-[2px] w-[3px] shrink-0 rounded-full bg-accent/70" />
              <span className="h-[4px] w-[2px] rounded-[0.5px] bg-accent/80" />
            </span>
          )}
        </span>
      ))}
    </span>
  )
}

/** Where a place would put the terminal, drawn: the window, and the terminal's spot in it. */
const PLACE_SHAPES: Record<InboxTerminalPlacement, CSSProperties> = {
  sidebar: { top: 3, right: 3, bottom: 3, width: '32%' },
  bottom: { left: 3, right: 3, bottom: 3, height: '40%' },
  floating: { left: '24%', top: '22%', width: '56%', height: '54%' },
}

/**
 * The Inbox terminal's tile, in the conversation's bottom-left corner like the layers tile of a map: a small picture of
 * the terminal (its panes) on a card like the others in the app, that shows or hides it with a click, wherever it is.
 * A right-click opens a card beside it with the three places, drawn, to move it to. It is there only while shells
 * run (the terminal has been open in this run, or an agent opened one), carries a dot when an agent opened a terminal
 * or waits for a command's approval while it was hidden, and can be turned off in Settings → Terminal.
 */
export function TerminalTile(): JSX.Element | null {
  const enabled = useInboxView((state) => state.terminalTile)
  const started = useInboxTerminal((state) => state.started)
  const panes = useInboxTerminal((state) => state.layout.panes)
  const running = panes.some((pane) => !pane.exited)
  if (!enabled || !started || !running) return null
  return <Tile panes={panes.length} />
}

function Tile({ panes }: { panes: number }): JSX.Element {
  const terminalKey = useShortcutLabel('toggle-terminal')
  const shown = useInboxTerminalShown()
  const place = useInboxFloatingTerminal((state) => state.filledFrom ?? state.placement)
  const news = useHiddenTerminalNews()
  // The places open only on a right-click (or the keyboard's context-menu key), never on their own.
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (event: PointerEvent): void => {
      if (!root.current?.contains(event.target as Node | null)) setOpen(false)
    }
    document.addEventListener('pointerdown', away, true)
    return () => document.removeEventListener('pointerdown', away, true)
  }, [open])
  const placeName = TERMINAL_PLACES.find((item) => item.id === place)?.label.toLowerCase() ?? 'sidebar'
  const dot = news.unseen || news.waiting > 0
  const said = news.fresh ? 'An agent opened a terminal. ' : news.waiting > 0 ? `${news.waiting === 1 ? 'A command waits' : `${news.waiting} commands wait`} for approval. ` : ''

  return (
    <div
      ref={root}
      data-testid="terminal-tile"
      data-open={open || undefined}
      className="pointer-events-auto absolute bottom-4 left-4 z-20 flex items-end gap-2 @max-[60rem]/conversation:hidden"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open) return
        event.stopPropagation()
        setOpen(false)
      }}
    >
      <button
        type="button"
        data-testid="terminal-tile-toggle"
        data-shown={shown || undefined}
        aria-pressed={shown}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${said}${shown ? 'Hide' : 'Show'} the terminal, in the ${placeName}${terminalKey.hint}. Right-click to move it`}
        title={`${shown ? 'Hide' : 'Show'} the terminal${terminalKey.hint}. Right-click to move it`}
        onClick={() => {
          if (!shown) focusInboxTerminalWhenShown()
          useInboxFloatingTerminal.getState().toggle()
        }}
        onContextMenu={(event) => {
          event.preventDefault()
          setOpen((current) => !current)
        }}
        className={cn(
          'soft-card relative flex w-[60px] flex-col items-center gap-1 rounded-xl border p-1.5 pb-1 outline-none transition-colors',
          'focus-visible:ring-2 focus-visible:ring-accent',
          shown ? 'border-accent/40 bg-active' : 'bg-elevated hover:bg-hover'
        )}
      >
        <TerminalPicture panes={panes} />
        <span className={cn('text-[10.5px] leading-4', shown ? 'font-medium text-fg' : 'text-fg-muted')}>Terminal</span>
        {panes > 1 && (
          <span
            aria-hidden
            data-testid="terminal-tile-panes"
            className="absolute -right-1.5 -top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-elevated px-1 text-[9.5px] font-semibold tabular-nums leading-none text-fg-muted ring-1 ring-line-strong"
          >
            {panes}
          </span>
        )}
        {dot && (
          <span
            aria-hidden
            data-testid="terminal-tile-news"
            className={cn('absolute h-2 w-2 rounded-full bg-accent ring-2 ring-elevated', panes > 1 ? '-left-1 -top-1' : '-right-1 -top-1')}
          />
        )}
      </button>

      {open && (
        <div
          role="menu"
          aria-label="Where the terminal is"
          data-testid="terminal-tile-places"
          className="soft-card flex items-end gap-1 rounded-xl border bg-elevated p-1.5"
        >
          {TERMINAL_PLACES.map(({ id, label }, index) => {
            const on = id === place
            return (
              <button
                key={id}
                type="button"
                role="menuitemradio"
                aria-checked={on}
                aria-label={`Terminal in the ${label.toLowerCase()}`}
                data-testid={`terminal-tile-place-${id}`}
                // The keyboard lands on the first place as the menu opens.
                autoFocus={index === 0}
                onClick={() => {
                  placeTerminal(id)
                  setOpen(false)
                }}
                className={cn(
                  'flex w-[52px] flex-col items-center gap-1 rounded-lg px-1 pb-1 pt-1.5 text-[10px] outline-none transition-colors',
                  'focus-visible:ring-2 focus-visible:ring-accent',
                  on ? 'text-fg' : 'text-fg-subtle hover:bg-hover hover:text-fg'
                )}
              >
                <span
                  aria-hidden
                  className={cn('relative h-[30px] w-[42px] rounded-[5px] border bg-hover', on ? 'border-accent' : 'border-line')}
                >
                  <span
                    className={cn('absolute rounded-[2px] border', on ? 'border-accent/70 bg-accent/25' : 'border-fg-subtle/40 bg-fg-subtle/20')}
                    style={PLACE_SHAPES[id]}
                  />
                </span>
                <span className={cn('leading-none', on && 'font-medium')}>{label === 'Bottom panel' ? 'Bottom' : label === 'Floating window' ? 'Floating' : label}</span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
