import type { HTMLAttributes } from 'react'
import { Check, Ellipsis, Maximize2, Minimize2, Minus, PanelBottom, PanelRight, PanelTop, type LucideIcon } from 'lucide-react'
import { DropdownMenu, DropdownMenuContent, DropdownMenuHint, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { SidebarTool, SidebarTools } from '@/components/ui/sidebar-sheet'
import { WindowOverlayButtons } from '@/components/WindowOverlay'
import { useInboxLock } from '@/lib/inbox-root'
import type { InboxTerminalPlacement } from '@/lib/inbox-settings'
import { cn } from '@/lib/utils'
import { useTerminalPlace } from '@/store/terminal-place'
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
 * The Inbox terminal's header below the conversation, dropped down or filling the window: its tabs and a new one, then
 * where it goes (a switch of three, the current place pressed), Fill the window and Hide. The sidebar has less room, and
 * `TerminalSidebarHeader` instead.
 */
export function TerminalHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>): JSX.Element {
  const terminalKey = useShortcutLabel('toggle-terminal')
  const placement = useTerminalPlace((state) => state.placement)
  const filled = useTerminalPlace((state) => state.full)
  // Where the Inbox cannot be used it only drops down, so there is nothing to choose.
  const placeable = !useInboxLock()
  return (
    <div data-testid="terminal-header" className={cn('@container/terminal-header flex shrink-0 select-none items-center gap-1', className)} {...props}>
      <TerminalTabs />
      {placeable && <div role="radiogroup" aria-label="Where the terminal is" className="flex shrink-0 gap-px rounded-md bg-hover p-0.5 ring-1 ring-inset ring-line">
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
      {placeable && <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-line @max-[20rem]/terminal-header:hidden" />}
      <WindowOverlayButtons
        id="terminal"
        name="the terminal"
        full={filled}
        onToggleFull={() => useTerminalPlace.getState().toggleFull()}
        onHide={() => useTerminalPlace.getState().hide()}
        hideHint={terminalKey.hint}
      />
    </div>
  )
}

/** The same choices as rows of a menu: where the terminal is, Fill the window and Hide. */
export function TerminalPlaceItems(): JSX.Element {
  const terminalKey = useShortcutLabel('toggle-terminal')
  const placement = useTerminalPlace((state) => state.placement)
  const filled = useTerminalPlace((state) => state.full)
  return (
    <>
      <DropdownMenuLabel>Show the terminal in</DropdownMenuLabel>
      {TERMINAL_PLACES.map(({ id, label, icon: Icon }) => (
        <DropdownMenuItem
          key={id}
          data-testid={`terminal-place-${id}`}
          aria-current={id === placement || undefined}
          onSelect={() => { if (id !== placement || filled) placeTerminal(id) }}
        >
          <Icon aria-hidden />
          {label}
          {id === placement && <Check aria-label="Here now" className="ml-auto" />}
        </DropdownMenuItem>
      ))}
      <DropdownMenuSeparator />
      <DropdownMenuItem data-testid="terminal-fill" onSelect={() => useTerminalPlace.getState().toggleFull()}>
        {filled ? <Minimize2 aria-hidden /> : <Maximize2 aria-hidden />}
        {filled ? 'Restore size' : 'Fill the window'}
      </DropdownMenuItem>
      <DropdownMenuItem data-testid="terminal-hide" onSelect={() => useTerminalPlace.getState().hide()}>
        <Minus aria-hidden />
        Hide
        <DropdownMenuHint>{terminalKey.text}</DropdownMenuHint>
      </DropdownMenuItem>
    </>
  )
}

/**
 * The terminal's header as the row of tools of the sidebar's Terminal view: the tabs, and the rest behind one menu. A
 * pane alone in its tab has no bar of its own there: its Git state and its actions come into `slotRef`, with the
 * choices above in the same menu (`TerminalSoloHeaderContext`). Without one (a split tab, a terminal still opening) the
 * slot is empty and the menu has those choices alone.
 */
export function TerminalSidebarHeader({ slotRef }: { slotRef: (element: HTMLElement | null) => void }): JSX.Element {
  return (
    // The name `pane` is what the Git state's narrow form goes by.
    <div className="@container/pane shrink-0">
      <SidebarTools data-testid="terminal-sidebar-header" className="@container/terminal-header pl-2">
        <TerminalTabs />
        <div ref={slotRef} data-testid="terminal-solo-slot" className="peer flex shrink-0 items-center gap-px empty:hidden" />
        <div className="hidden shrink-0 peer-empty:block">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <SidebarTool label="Terminal actions" data-testid="terminal-place-menu"><Ellipsis /></SidebarTool>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56"><TerminalPlaceItems /></DropdownMenuContent>
          </DropdownMenu>
        </div>
      </SidebarTools>
    </div>
  )
}
