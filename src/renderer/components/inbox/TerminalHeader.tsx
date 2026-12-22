import type { HTMLAttributes } from 'react'
import { Maximize2, Minimize2, Minus, PanelBottom, PanelRight, PanelTop, type LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { InboxTerminalPlacement } from '@/lib/inbox-settings'
import { cn } from '@/lib/utils'
import { useTerminalInInbox, useTerminalPlace } from '@/store/terminal-place'
import { focusInboxTerminalWhenShown } from './InboxTerminal'
import { TerminalTabs } from './TerminalTabs'
import { useShortcutLabel } from '@/store/shortcuts'

export const TERMINAL_PLACES: readonly { id: InboxTerminalPlacement; label: string; icon: LucideIcon }[] = [
  { id: 'sidebar', label: 'Sidebar', icon: PanelRight },
  { id: 'bottom', label: 'Bottom panel', icon: PanelBottom },
  { id: 'drop-down', label: 'Drop-down', icon: PanelTop },
]

/** Moves the terminal to `placement`, shows it there and gives it the keyboard. */
export function placeTerminal(placement: InboxTerminalPlacement): void {
  focusInboxTerminalWhenShown()
  useTerminalPlace.getState().place(placement)
}

/**
 * The Inbox terminal's header, the same wherever the terminal is (the sidebar's Terminal view, the bottom panel,
 * dropped down or filling the window): its tabs and a new one, then where it goes (a switch of three, the current place
 * pressed), Fill the window and Hide.
 */
export function TerminalHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>): JSX.Element {
  const terminalKey = useShortcutLabel('toggle-terminal')
  const placement = useTerminalPlace((state) => state.placement)
  const filled = useTerminalPlace((state) => state.full)
  // Outside the Inbox it only drops down, so there is nothing to choose.
  const inInbox = useTerminalInInbox()
  return (
    <div data-testid="terminal-header" className={cn('@container/terminal-header flex shrink-0 select-none items-center gap-1', className)} {...props}>
      <TerminalTabs />
      {inInbox && <div role="radiogroup" aria-label="Where the terminal is" className="flex shrink-0 gap-px rounded-md bg-hover p-0.5 ring-1 ring-inset ring-line">
        {TERMINAL_PLACES.map(({ id, label, icon: Icon }) => {
          const on = id === placement
          return (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={label}
              title={on ? `${label} (here now)` : `Move to the ${label.toLowerCase()}`}
              data-testid={`terminal-place-${id}`}
              onClick={() => { if (!on || filled) placeTerminal(id) }}
              className={cn(
                'flex h-5 w-6 items-center justify-center rounded-[5px] transition-colors',
                'focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-accent',
                on ? 'bg-elevated text-fg shadow-sm ring-1 ring-line' : 'text-fg-subtle hover:text-fg'
              )}
            >
              <Icon aria-hidden className="h-3.5 w-3.5" />
            </button>
          )
        })}
      </div>}
      {inInbox && <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-line @max-[20rem]/terminal-header:hidden" />}
      <Button
        variant="ghost"
        size="icon-sm"
        className="shrink-0 text-fg-subtle hover:text-fg"
        title={filled ? 'Restore size' : 'Fill the window'}
        aria-label={filled ? 'Restore terminal size' : 'Fill the window with the terminal'}
        data-testid="terminal-fill"
        onClick={() => useTerminalPlace.getState().toggleFull()}
      >
        {filled ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        className="shrink-0 text-fg-subtle hover:text-fg"
        title={`Hide${terminalKey.hint}`}
        aria-label="Hide terminal"
        data-testid="terminal-hide"
        onClick={() => useTerminalPlace.getState().hide()}
      >
        <Minus className="h-3.5 w-3.5" />
      </Button>
    </div>
  )
}
