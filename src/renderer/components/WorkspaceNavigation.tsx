import { TitleBarButton } from '@/components/TitleBar'
import { countUnreadInboxThreads } from '@/lib/inbox'
import { cn } from '@/lib/utils'
import { useWorkspace } from '@/store/workspace'
import { useShortcutLabel } from '@/store/shortcuts'

/** The key that opens each section is caught in the main process (`src/main/workspace-view-key.ts`). */
const sections = [
  { id: 'sessions' as const, label: 'Sessions', command: 'view-sessions' as const },
  { id: 'todo' as const, label: 'To Do', command: 'view-todo' as const },
  { id: 'inbox' as const, label: 'Inbox', command: 'view-inbox' as const },
]

export function WorkspaceNavigation(): JSX.Element {
  const active = useWorkspace((state) => state.activeWorkspaceView)
  const select = useWorkspace((state) => state.setWorkspaceView)
  const unread = useWorkspace((state) => countUnreadInboxThreads(state.inboxThreads))

  const keys = {
    'view-sessions': useShortcutLabel('view-sessions'), 'view-todo': useShortcutLabel('view-todo'), 'view-inbox': useShortcutLabel('view-inbox'),
  }

  return (
    <nav aria-label="Workspace sections" className="app-no-drag flex min-w-0 items-center gap-1 overflow-x-auto">
      {sections.map((section) => {
        const key = keys[section.command]
        const count = section.id === 'inbox' ? unread : 0
        const unreadLabel = `${count} unread Inbox thread${count === 1 ? '' : 's'}`
        return (
          <TitleBarButton
            key={section.id}
            aria-label={count ? `${section.label}, ${unreadLabel}` : section.label}
            aria-pressed={active === section.id}
            aria-keyshortcuts={key.aria}
            title={`${section.label}${key.hint}`}
            onClick={() => select(section.id)}
            className={cn('shrink-0 text-[12px]', active === section.id && 'bg-active text-fg')}
          >
            {section.label}
            {key.text && <kbd
              data-testid="workspace-section-key"
              aria-hidden
              className={cn(
                'rounded border border-line px-1 font-sans text-[9px] leading-[13px] text-fg-subtle opacity-70',
                active === section.id && 'opacity-100'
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
