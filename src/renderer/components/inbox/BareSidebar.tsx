import { ListTodo, SquareTerminal } from 'lucide-react'
import { TodoPanel } from '@/components/todo/TodoPanel'
import { cn } from '@/lib/utils'
import { useShortcutLabel } from '@/store/shortcuts'
import { useTerminalShown } from '@/store/terminal-place'
import { showTodo, useTodoShown } from '@/store/todo-panel'
import { useWorkspace } from '@/store/workspace'
import { ActivityBarFrame, activityButtonClass, TerminalNewsDot } from './ActivityBarFrame'
import { InboxSidebarFrame } from './InboxSidebarFrame'
import { useHiddenTerminalNews } from './terminal-news'
import { toggleTerminal } from './TerminalOverlay'

/**
 * The right-hand side where there is no project or no usable Inbox: no files or browser to show, but the terminal and To
 * Do still work, To Do in the same resizable sidebar as elsewhere.
 */
export function BareSidebar(): JSX.Element {
  const key = useShortcutLabel('toggle-terminal')
  const shown = useTerminalShown()
  const news = useHiddenTerminalNews()
  const todoKey = useShortcutLabel('view-todo')
  const todoShown = useTodoShown()
  return (
    <>
    {todoShown && <InboxSidebarFrame><TodoPanel /></InboxSidebarFrame>}
    <ActivityBarFrame sidebarOpen={todoShown} aria-label="Tools" data-testid="bare-activity-bar">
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
      <button
        type="button"
        data-testid="activity-todo"
        aria-label="To Do"
        aria-pressed={todoShown}
        aria-keyshortcuts={todoKey.aria}
        title={`${todoShown ? 'Hide' : 'Show'} To Do${todoKey.hint}`}
        onClick={() => (todoShown ? useWorkspace.setState({ fileTreeCollapsed: true }) : showTodo())}
        className={cn('mt-1', activityButtonClass(todoShown))}
      >
        <ListTodo aria-hidden className="h-[18px] w-[18px]" />
      </button>
    </ActivityBarFrame>
    </>
  )
}
