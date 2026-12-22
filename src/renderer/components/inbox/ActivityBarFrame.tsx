import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { ListTodo, SquareTerminal } from 'lucide-react'
import { toggleTodo } from '@/components/TodoOverlay'
import { cn } from '@/lib/utils'
import { useShortcutLabel } from '@/store/shortcuts'
import { useTerminalShown } from '@/store/terminal-place'
import { useWorkspace } from '@/store/workspace'
import { useHiddenTerminalNews } from './terminal-news'
import { toggleTerminal } from './TerminalOverlay'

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

/** Shows and hides To Do, which drops down over the window. */
function TodoButton(): JSX.Element {
  const key = useShortcutLabel('view-todo')
  const shown = useWorkspace((state) => state.todoPlace !== 'hidden')
  return (
    <button
      type="button"
      data-testid="activity-todo"
      aria-label="To Do"
      aria-pressed={shown}
      aria-keyshortcuts={key.aria}
      title={`${shown ? 'Hide' : 'Show'} To Do${key.hint}`}
      onClick={toggleTodo}
      className={activityButtonClass(shown)}
    >
      <ListTodo aria-hidden className="h-[18px] w-[18px]" />
    </button>
  )
}

/**
 * The column along the window's right edge. The window's own buttons lie over its top, so it starts below them: beside
 * an open sidebar that room carries on the sidebar's title row, and otherwise the conversation's ground. To Do has its
 * place after the views (`children`), and `foot` sits at the bottom.
 */
export function ActivityBarFrame({ sidebarOpen, foot, children, ...props }: { sidebarOpen: boolean; foot?: ReactNode; children: ReactNode } & ButtonHTMLAttributes<HTMLElement>): JSX.Element {
  return (
    <nav className="flex h-full min-h-0 w-11 shrink-0 flex-col" {...props}>
      <div aria-hidden className={cn('app-drag h-(--window-row) shrink-0', sidebarOpen && 'fancy-glass border-b border-line bg-panel')} />
      <div className="fancy-glass flex min-h-0 flex-1 flex-col items-center border-l border-line bg-panel py-2">
        {children}
        <span aria-hidden className="my-1.5 h-px w-5 shrink-0 bg-line" />
        <TodoButton />
        {foot}
      </div>
    </nav>
  )
}

/** The activity bar where there is no project or no usable Inbox, and so no sidebar: the terminal and To Do still are. */
export function BareActivityBar(): JSX.Element {
  const key = useShortcutLabel('toggle-terminal')
  const shown = useTerminalShown()
  const news = useHiddenTerminalNews()
  return (
    <ActivityBarFrame sidebarOpen={false} aria-label="Tools" data-testid="bare-activity-bar">
      <button
        type="button"
        data-testid="activity-terminal"
        aria-label={`Terminal${news ? `, ${news}` : ''}`}
        aria-pressed={shown}
        aria-keyshortcuts={key.aria}
        title={`${shown ? 'Hide' : 'Show'} the terminal${key.hint}${news ? `: ${news}` : ''}`}
        onClick={toggleTerminal}
        className={activityButtonClass(shown)}
      >
        <SquareTerminal aria-hidden className="h-[18px] w-[18px]" />
        {news && <TerminalNewsDot />}
      </button>
    </ActivityBarFrame>
  )
}
