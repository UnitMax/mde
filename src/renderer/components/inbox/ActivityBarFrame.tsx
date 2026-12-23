import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { cn } from '@/lib/utils'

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
 * The column along the window's right edge. The window's own buttons lie over its top, so it starts below them: beside
 * an open sidebar that room carries on the sidebar's title row, and otherwise the conversation's ground. `foot`
 * sits below the views (`children`), at the bottom.
 */
export function ActivityBarFrame({ sidebarOpen, foot, children, ...props }: { sidebarOpen: boolean; foot?: ReactNode; children: ReactNode } & ButtonHTMLAttributes<HTMLElement>): JSX.Element {
  return (
    <nav className="flex h-full min-h-0 w-11 shrink-0 flex-col" {...props}>
      <div aria-hidden className={cn('app-drag h-(--window-row) shrink-0', sidebarOpen && 'fancy-glass border-b border-line bg-panel')} />
      <div className="fancy-glass flex min-h-0 flex-1 flex-col items-center border-l border-line bg-panel py-2">
        {children}
        {foot}
      </div>
    </nav>
  )
}
