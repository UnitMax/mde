import { useEffect } from 'react'
import { cn } from '@/lib/utils'
import { WindowOverlay } from '@/components/WindowOverlay'
import { useInboxTerminal } from '@/store/inbox-terminal'
import { isTerminalShown, useTerminalPlace } from '@/store/terminal-place'
import { focusInboxTerminalWhenShown, InboxTerminal } from './InboxTerminal'
import { TerminalHeader } from './TerminalHeader'

/**
 * The terminal over the window: dropped down from the top (a click beside it puts it away), or
 * filling the window. It is the same terminal as the sidebar's and the bottom panel's (one set of shells), so only one
 * of them is ever on screen. Mounted once; it also hears the terminal's key (F11 unless changed), which
 * the main process catches so that no shell or page gets it.
 */
export function TerminalOverlay(): JSX.Element | null {
  const dropped = useTerminalPlace((state) => state.dropped)
  const full = useTerminalPlace((state) => state.full)
  useEffect(() => {
    const api = window.api.terminalKey
    void api.setActive(true)
    const stop = api.onToggle(() => {
      if (!document.querySelector('[role="dialog"], [role="alertdialog"]')) toggleTerminal()
    })
    return () => {
      stop()
      void api.setActive(false)
    }
  }, [])
  if (!dropped && !full) return null
  return (
    <WindowOverlay
      id="terminal"
      label={full ? 'Terminal, filling the window' : 'Drop-down terminal'}
      full={full}
      onHide={() => useTerminalPlace.getState().hide()}
    >
      <TerminalHeader className={cn('app-drag border-b border-line pl-[calc(0.5rem+var(--lights-inset))] pr-[calc(0.5rem+var(--controls-inset))]', full ? 'h-(--window-row)' : 'h-9')} />
      <div className="flex min-h-0 flex-1 flex-col">
        <InboxTerminal focusOnMount />
      </div>
    </WindowOverlay>
  )
}

/** Shows the terminal where it is and gives it the keyboard, or hides it. */
export function toggleTerminal(): void {
  const place = useTerminalPlace.getState()
  if (isTerminalShown()) {
    place.hide()
    return
  }
  place.show()
  // It was there all along under To Do, or takes the keyboard once it is.
  if (!useInboxTerminal.getState().focusShown()) focusInboxTerminalWhenShown()
}
