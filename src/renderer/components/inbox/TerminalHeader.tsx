import type { HTMLAttributes } from 'react'
import { AppWindow, Maximize2, Minimize2, Minus, PanelBottom, PanelRight, Plus, Terminal, type LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { InboxTerminalPlacement } from '@/lib/inbox-settings'
import { cn } from '@/lib/utils'
import { useInboxFloatingTerminal } from '@/store/inbox-floating-terminal'
import { useInboxTerminal } from '@/store/inbox-terminal'
import { focusInboxTerminalWhenShown } from './InboxTerminal'
import { useShortcutLabel } from '@/store/shortcuts'

export const TERMINAL_PLACES: readonly { id: InboxTerminalPlacement; label: string; icon: LucideIcon }[] = [
  { id: 'sidebar', label: 'Sidebar', icon: PanelRight },
  { id: 'bottom', label: 'Bottom panel', icon: PanelBottom },
  { id: 'floating', label: 'Floating window', icon: AppWindow },
]

/** Moves the terminal to `placement`, shows it there and gives it the keyboard. */
export function placeTerminal(placement: InboxTerminalPlacement): void {
  focusInboxTerminalWhenShown()
  useInboxFloatingTerminal.getState().place(placement)
}

/**
 * The Inbox terminal's header, the same wherever the terminal is (the sidebar's Terminal view, the bottom panel, the
 * floating window): its name and pane count, then a new pane, where it goes (a switch of three, the current place
 * pressed), Fill the window and Hide. The floating window passes its drag handlers, as the header is what moves it.
 */
export function TerminalHeader({ className, inSidebar = false, ...props }: HTMLAttributes<HTMLDivElement> & {
  /** As the sidebar's Terminal view's title row: no icon, the name as the other views have theirs. */
  inSidebar?: boolean
}): JSX.Element {
  const terminalKey = useShortcutLabel('toggle-terminal')
  const placement = useInboxFloatingTerminal((state) => state.filledFrom ?? state.placement)
  const filled = useInboxFloatingTerminal((state) => state.placement === 'floating' && state.maximized)
  const panes = useInboxTerminal((state) => state.layout.panes.length)
  return (
    // In the narrowest sidebar, the name gives way to the buttons; the icon still says what this is.
    <div data-testid="terminal-header" className={cn('@container/terminal-header flex shrink-0 select-none items-center gap-1', className)} {...props}>
      {!inSidebar && <Terminal className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden />}
      <span className={cn('min-w-0 flex-1 truncate text-[11px] font-medium uppercase tracking-wide text-fg-muted', !inSidebar && 'ml-1')}>
        <span className="@max-[20rem]/terminal-header:sr-only">Terminal</span>
        {panes > 1 && <span className="ml-2 font-normal normal-case tracking-normal text-fg-subtle @max-[24rem]/terminal-header:hidden" data-testid="terminal-pane-count">{panes} panes</span>}
      </span>
      <Button
        variant="ghost"
        size="icon-sm"
        className="shrink-0 text-fg-subtle hover:text-fg"
        title="New terminal pane"
        aria-label="New terminal pane"
        data-testid="terminal-new-pane"
        onClick={() => useInboxTerminal.getState().newPane()}
      >
        <Plus className="h-3.5 w-3.5" />
      </Button>
      <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-line @max-[20rem]/terminal-header:hidden" />
      <div role="radiogroup" aria-label="Where the terminal is" className="flex shrink-0 gap-px rounded-md bg-hover p-0.5 ring-1 ring-inset ring-line">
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
      </div>
      <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-line @max-[20rem]/terminal-header:hidden" />
      <Button
        variant="ghost"
        size="icon-sm"
        className="shrink-0 text-fg-subtle hover:text-fg"
        title={filled ? 'Restore size' : 'Fill the window'}
        aria-label={filled ? 'Restore terminal size' : 'Fill the window with the terminal'}
        data-testid="terminal-fill"
        onClick={() => useInboxFloatingTerminal.getState().toggleMaximized()}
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
        onClick={() => useInboxFloatingTerminal.getState().hide()}
      >
        <Minus className="h-3.5 w-3.5" />
      </Button>
    </div>
  )
}
