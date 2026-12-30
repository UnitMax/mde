import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { useWorkspace } from '@/store/workspace'

/** A button of the activity bar; `on` is what it shows being on screen. */
export function activityButtonClass(on: boolean): string {
  return cn(
    'relative flex h-9 w-9 shrink-0 items-center justify-center rounded-md transition-colors',
    'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent',
    on ? 'bg-active text-fg' : 'text-fg-subtle hover:bg-hover hover:text-fg'
  )
}

/** The dot on the Terminal icon: something happened there that has not been seen. */
export function TerminalNewsDot(): JSX.Element {
  return <span aria-hidden data-testid="inbox-sidebar-terminal-news" className="absolute right-1 top-1 h-[7px] w-[7px] rounded-full bg-accent ring-2 ring-panel hidden-terminal-ping" />
}

/**
 * The column along the window's right edge, with the views (`children`) and the sidebar's Show/Hide button (`toggle`).
 * It is part of the frame that also holds the window's own buttons.
 *
 * On Windows and Linux those lie over its top, Close right above the icons, so the views start below them. Beside an
 * open sidebar the frame goes on in the view's name row; otherwise a foot reaches out to the left under the other
 * buttons, with the conversation rounded where it meets it. The toggle is at the bottom.
 * A Mac has its buttons at the left, so there the toggle is in the corner; without a toggle the views start there.
 */
export function ActivityBarFrame({ sidebarOpen, toggle, children, ...props }: { sidebarOpen: boolean; toggle?: ReactNode; children: ReactNode } & ButtonHTMLAttributes<HTMLElement>): JSX.Element {
  const isMac = useWorkspace((state) => state.platform?.platform === 'darwin')
  return (
    // Above whatever is open over the conversation, which the foot lies over. An open view's sheet draws the line itself.
    <nav className={cn('relative z-30 flex h-full min-h-0 w-(--rail) shrink-0 flex-col bg-panel', !sidebarOpen && 'border-l border-line')} {...props}>
      {!sidebarOpen && (
        <div aria-hidden className="frame-foot-room" data-testid="window-frame-foot">
          <div className="frame-foot">
            <span className="frame-corner frame-corner-top right-full top-0" />
            <span className="frame-corner right-0 top-full" />
          </div>
        </div>
      )}
      {isMac
        ? toggle && <div className="app-drag flex h-(--window-row) shrink-0 items-center justify-center">{toggle}</div>
        : <div aria-hidden className="app-drag h-(--window-row) shrink-0" />}
      <div className={cn('flex min-h-0 flex-1 flex-col items-center pb-2', isMac && !toggle ? 'pt-1' : 'pt-2')}>
        {children}
        {!isMac && toggle && <div className="mt-auto">{toggle}</div>}
      </div>
    </nav>
  )
}
