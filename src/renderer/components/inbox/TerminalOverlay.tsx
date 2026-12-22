import { useEffect, useState } from 'react'
import { cn } from '@/lib/utils'
import { isTerminalShown, useTerminalPlace } from '@/store/terminal-place'
import { focusInboxTerminalWhenShown, InboxTerminal } from './InboxTerminal'
import { TerminalHeader } from './TerminalHeader'

function Overlay({ full }: { full: boolean }): JSX.Element {
  // Where the keyboard was, so putting the terminal away hands it back there instead of leaving it nowhere.
  const [before] = useState(() => document.activeElement)
  useEffect(() => () => {
    if (before instanceof HTMLElement && before.isConnected && (!document.activeElement || document.activeElement === document.body)) before.focus()
  }, [before])
  return (
    <>
      {!full && (
        <div
          aria-hidden
          data-terminal-backdrop
          data-testid="terminal-backdrop"
          className="absolute inset-0 z-30 bg-shade/20"
          onPointerDown={(event) => {
            event.preventDefault()
            useTerminalPlace.getState().hide()
          }}
        />
      )}
      <section
        aria-label={full ? 'Terminal, filling the window' : 'Drop-down terminal'}
        data-testid="terminal-overlay"
        data-full={full || undefined}
        className={cn(
          'absolute top-0 z-30 flex min-h-0 flex-col overflow-hidden bg-panel',
          full ? 'inset-0' : 'inset-x-[max(1rem,7%)] h-2/3 min-h-60 max-h-full rounded-b-xl border border-t-0 border-line-strong shadow-2xl shadow-shade/30'
        )}
      >
        <TerminalHeader className="h-9 border-b border-line px-2" />
        <div className="flex min-h-0 flex-1 flex-col">
          <InboxTerminal focusOnMount />
        </div>
      </section>
    </>
  )
}

/**
 * The terminal over the window, below the title bar: dropped down from the top (a click beside it puts it away), or
 * filling the window. It is the same terminal as the sidebar's and the bottom panel's (one set of shells), so only one
 * of them is ever on screen. Mounted once, in every view; it also hears the terminal's key (F11 unless changed), which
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
  return dropped || full ? <Overlay full={full} /> : null
}

/** Shows the terminal where it is and gives it the keyboard, or hides it. */
export function toggleTerminal(): void {
  if (!isTerminalShown()) focusInboxTerminalWhenShown()
  useTerminalPlace.getState().toggle()
}
