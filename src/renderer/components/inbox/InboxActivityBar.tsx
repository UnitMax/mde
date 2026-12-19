import { Fragment } from 'react'
import { FileDiff, Folder, Globe, PanelRightClose, PanelRightOpen, Pin, SquareTerminal, Wrench, type LucideIcon } from 'lucide-react'
import { focusInboxTerminalWhenShown } from './InboxTerminal'
import { useInboxChanges, inboxChangesKey } from '@/store/inbox-changes'
import { useInboxChat } from '@/store/inbox-chat'
import type { InboxPinnableView } from '@/store/inbox-view'
import { useWorkspace } from '@/store/workspace'
import { toolCallCount } from '@/lib/tool-review'
import { cn } from '@/lib/utils'

export const SIDEBAR_TABS = ['files', 'terminal', 'browser', 'changes', 'tools'] as const
export type SidebarTab = (typeof SIDEBAR_TABS)[number]
export const SIDEBAR_TAB_LABELS: Record<SidebarTab, string> = { files: 'Files', changes: 'Changes', tools: 'Tools', terminal: 'Terminal', browser: 'Browser' }
const SIDEBAR_TAB_ICONS: Record<SidebarTab, LucideIcon> = { files: Folder, changes: FileDiff, tools: Wrench, terminal: SquareTerminal, browser: Globe }

/**
 * The sidebar always offers Files and Terminal, and Browser while it is turned on: what is worked in. Changes and Tools,
 * which are checked on, open as peeks from the thread header's counts; only one pinned there joins the sidebar, after
 * the others and in the order pinned. A new thread has neither yet.
 */
export const tabsFor = (threadId: string | undefined, pinned: readonly InboxPinnableView[], browserEnabled: boolean): readonly SidebarTab[] => [
  'files',
  'terminal',
  ...(browserEnabled ? ['browser' as const] : []),
  ...(threadId ? pinned : []),
]

/** Whether a view is one of those pinned in, after the line on the activity bar. */
const isPinnable = (tab: SidebarTab): tab is InboxPinnableView => tab === 'changes' || tab === 'tools'

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`

/**
 * The column of icons along the Inbox's right edge, as in VS Code's activity bar: each icon chooses what the sidebar
 * beside it shows, and the one already shown hides the sidebar again. Being a column, it takes no more width however
 * many views are offered. Up and Down (or Home and End) move between the views.
 */
export function InboxActivityBar({ threadId, tabs, tab, collapsed }: {
  threadId?: string
  /** The views on offer, in order. */
  tabs: readonly SidebarTab[]
  /** The view the sidebar shows, or would show once opened. */
  tab: SidebarTab
  /** The sidebar is hidden: only this bar is on screen, and no view is marked as shown. */
  collapsed: boolean
}): JSX.Element {
  const changed = useInboxChanges((s) => {
    const value = threadId ? s.entries[inboxChangesKey(threadId)]?.value : undefined
    return value?.available ? value.fileCount : 0
  })
  const calls = useInboxChat((s) => (threadId ? toolCallCount(s.threads[threadId]?.messages ?? []) : 0))
  const counts: Partial<Record<SidebarTab, number>> = { changes: changed, tools: calls }
  const spoken = (item: SidebarTab, count: number): string => {
    const label = SIDEBAR_TAB_LABELS[item]
    if (count === 0) return label
    if (item === 'changes') return `${label}, ${plural(count, 'file', 'files')} changed`
    if (item === 'tools') return `${label}, ${plural(count, 'call', 'calls')}`
    return label
  }

  const choose = (next: SidebarTab, pointer: boolean): void => {
    const workspace = useWorkspace.getState()
    // As in VS Code, the view already shown hides the sidebar; any view opens it.
    if (next === tab && !collapsed) {
      workspace.toggleFileTree()
      return
    }
    // A view chosen with the pointer hands the keyboard to the terminal; one chosen with the keyboard keeps it.
    if (next === 'terminal' && pointer) focusInboxTerminalWhenShown()
    useInboxChanges.getState().setTab(next)
    if (workspace.fileTreeCollapsed) workspace.toggleFileTree()
  }

  return (
    <nav
      aria-label="Thread sidebar views"
      data-testid="inbox-activity-bar"
      className="fancy-glass flex h-full min-h-0 w-11 shrink-0 flex-col items-center border-l border-line bg-panel py-2"
    >
      <div
        role="tablist"
        aria-label="Thread sidebar"
        aria-orientation="vertical"
        className="flex flex-col items-center gap-1"
        onKeyDown={(event) => {
          if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
          event.preventDefault()
          const at = tabs.indexOf(tab)
          const next = event.key === 'Home' ? tabs[0]
            : event.key === 'End' ? tabs[tabs.length - 1]
              : tabs[(at + (event.key === 'ArrowDown' ? 1 : tabs.length - 1)) % tabs.length]
          if (!next || next === tab) return
          // The bar stays where it is, so the focus moves along it with the choice.
          event.currentTarget.querySelector<HTMLButtonElement>(`[data-tab="${next}"]`)?.focus()
          useInboxChanges.getState().setTab(next)
        }}
      >
        {tabs.map((item, index) => {
          const Icon = SIDEBAR_TAB_ICONS[item]
          // A line sets the views pinned in apart from the sidebar's own.
          const first = isPinnable(item) && !isPinnable(tabs[index - 1] ?? 'files')
          const shown = !collapsed && item === tab
          const count = counts[item] ?? 0
          const name = spoken(item, count)
          return (
            <Fragment key={item}>
            {first && <span role="separator" aria-hidden className="my-1 h-px w-5 bg-line" />}
            <button
              type="button"
              role="tab"
              data-tab={item}
              data-testid={`inbox-sidebar-tab-${item}`}
              id={`inbox-${item}-tab`}
              aria-selected={shown}
              aria-controls={shown ? `inbox-${item}-panel` : undefined}
              aria-label={name}
              title={shown ? `${name} (click to hide the sidebar)` : name}
              tabIndex={item === tab ? 0 : -1}
              onClick={(event) => choose(item, event.detail > 0)}
              className={cn(
                'relative flex h-9 w-9 items-center justify-center rounded-md transition-colors',
                'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent',
                shown ? 'bg-active text-fg' : 'text-fg-subtle hover:bg-hover hover:text-fg'
              )}
            >
              <Icon aria-hidden className="h-[18px] w-[18px]" />
              {isPinnable(item) && <Pin aria-hidden data-testid={`inbox-sidebar-pinned-${item}`} className="absolute left-1 top-1 h-2 w-2 text-accent" strokeWidth={3} />}
              {count > 0 && (
                <span
                  aria-hidden
                  data-testid={`inbox-sidebar-count-${item}`}
                  className="absolute bottom-0.5 right-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-elevated px-[3px] text-[9px] font-semibold leading-none tabular-nums text-fg-muted ring-1 ring-line-strong"
                >
                  {count > 99 ? '99+' : count}
                </span>
              )}
            </button>
            </Fragment>
          )
        })}
      </div>
      <div className="mt-auto flex flex-col items-center gap-1">
        <BarButton
          label={collapsed ? 'Show sidebar' : 'Hide sidebar'}
          testId="inbox-sidebar-toggle"
          icon={collapsed ? PanelRightOpen : PanelRightClose}
          onClick={() => useWorkspace.getState().toggleFileTree()}
        />
      </div>
    </nav>
  )
}

function BarButton({ label, title = label, testId, icon: Icon, onClick }: { label: string; title?: string; testId: string; icon: LucideIcon; onClick: () => void }): JSX.Element {
  return (
    <button
      type="button"
      aria-label={label}
      title={title}
      data-testid={testId}
      onClick={onClick}
      className="flex h-8 w-8 items-center justify-center rounded-md text-fg-subtle transition-colors hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
    >
      <Icon aria-hidden className="h-4 w-4" />
    </button>
  )
}
