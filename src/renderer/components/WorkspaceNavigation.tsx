import { TitleBarButton } from '@/components/TitleBar'
import { toggleTodo } from '@/components/TodoOverlay'
import { countUnreadInboxThreads } from '@/lib/inbox'
import { requestInboxComposerFocus } from '@/lib/inbox-composer-focus'
import { cn } from '@/lib/utils'
import { useTerminalPlace } from '@/store/terminal-place'
import { useWorkspace } from '@/store/workspace'
import { useShortcutLabel } from '@/store/shortcuts'

/** Goes back to the Inbox: puts away what lies over it (To Do or the terminal) and gives its message box the keyboard. */
export function showInbox(): void {
  const { dropped, full, uncover } = useTerminalPlace.getState()
  if (useWorkspace.getState().todoPlace === 'hidden' && !dropped && !full) return
  uncover()
  // After the cover is gone, so nothing hands the keyboard elsewhere as it closes.
  requestAnimationFrame(requestInboxComposerFocus)
}

/** The key of each button is caught in the main process (`src/main/workspace-view-key.ts`). */
const sections = [
  { id: 'inbox' as const, label: 'Inbox', command: 'view-inbox' as const, press: showInbox },
  { id: 'todo' as const, label: 'To Do', command: 'view-todo' as const, press: toggleTodo },
]

export function WorkspaceNavigation(): JSX.Element {
  const todo = useWorkspace((state) => state.todoPlace !== 'hidden')
  const unread = useWorkspace((state) => countUnreadInboxThreads(state.inboxThreads))

  const keys = {
    'view-todo': useShortcutLabel('view-todo'), 'view-inbox': useShortcutLabel('view-inbox'),
  }

  return (
    <nav aria-label="Workspace sections" className="app-no-drag flex min-w-0 items-center gap-1 overflow-x-auto">
      {sections.map((section) => {
        const key = keys[section.command]
        const on = todo === (section.id === 'todo')
        const count = section.id === 'inbox' ? unread : 0
        const unreadLabel = `${count} unread Inbox thread${count === 1 ? '' : 's'}`
        return (
          <TitleBarButton
            key={section.id}
            aria-label={count ? `${section.label}, ${unreadLabel}` : section.label}
            aria-pressed={on}
            aria-keyshortcuts={key.aria}
            title={`${section.label}${key.hint}`}
            onClick={section.press}
            className={cn('shrink-0 text-[12px]', on && 'bg-active text-fg')}
          >
            {section.label}
            {key.text && <kbd
              data-testid="workspace-section-key"
              aria-hidden
              className={cn(
                'rounded border border-line px-1 font-sans text-[9px] leading-[13px] text-fg-subtle opacity-70',
                on && 'opacity-100'
              )}
            >
              {key.text}
            </kbd>}
            {count > 0 && (
              <span data-testid="inbox-unread-count" title={unreadLabel} className="flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-medium leading-none text-accent-fg">
                {count}
              </span>
            )}
          </TitleBarButton>
        )
      })}
    </nav>
  )
}
