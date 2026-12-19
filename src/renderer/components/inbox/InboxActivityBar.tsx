import { FileDiff, Folder, Globe, PanelRightClose, PanelRightOpen, PictureInPicture2, ShieldCheck, SquareTerminal, Wrench, type LucideIcon } from 'lucide-react'
import { focusInboxTerminalWhenShown } from './InboxTerminal'
import { useInboxChanges, inboxChangesKey } from '@/store/inbox-changes'
import { useInboxChat } from '@/store/inbox-chat'
import { useInboxView } from '@/store/inbox-view'
import { useWorkspace } from '@/store/workspace'
import { toolCallCount } from '@/lib/tool-review'
import { cn } from '@/lib/utils'
import { panelSqueezedOut, useInboxRoom } from '@/store/inbox-room'

export const SIDEBAR_TABS = ['files', 'changes', 'tools', 'permissions', 'terminal', 'browser'] as const
export type SidebarTab = (typeof SIDEBAR_TABS)[number]
export const SIDEBAR_TAB_LABELS: Record<SidebarTab, string> = { files: 'Files', changes: 'Changes', tools: 'Tools', permissions: 'Permissions', terminal: 'Terminal', browser: 'Browser' }
const SIDEBAR_TAB_ICONS: Record<SidebarTab, LucideIcon> = { files: Folder, changes: FileDiff, tools: Wrench, permissions: ShieldCheck, terminal: SquareTerminal, browser: Globe }

/**
 * A thread has changes and tool calls to show; the page for a new one has none yet, so it offers Files, Terminal and
 * Browser. Permissions is there only while the thread's project has "Always allow" approvals saved.
 */
export const tabsFor = (threadId: string | undefined, saved: number, browserEnabled: boolean): readonly SidebarTab[] =>
  SIDEBAR_TABS.filter((item) =>
    (item !== 'browser' || browserEnabled) && (item !== 'changes' || threadId) && (item !== 'tools' || threadId) && (item !== 'permissions' || (threadId && saved > 0)))

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`

/**
 * The column of icons along the Inbox's right edge, as in VS Code's activity bar: each icon chooses what the sidebar
 * beside it shows, and the one already shown hides the sidebar again. Being a column, it takes no more width however
 * many views are offered. Up and Down (or Home and End) move between the views.
 */
export function InboxActivityBar({ threadId, tabs, tab, collapsed, saved }: {
  threadId?: string
  /** The views on offer, in order. */
  tabs: readonly SidebarTab[]
  /** The view the sidebar shows, or would show once opened. */
  tab: SidebarTab
  /** The sidebar is hidden: only this bar is on screen, and no view is marked as shown. */
  collapsed: boolean
  /** "Always allow" approvals saved for the thread's project, counted on Permissions. */
  saved: number
}): JSX.Element {
  const changed = useInboxChanges((s) => {
    const value = threadId ? s.entries[inboxChangesKey(threadId)]?.value : undefined
    return value?.available ? value.fileCount : 0
  })
  const calls = useInboxChat((s) => (threadId ? toolCallCount(s.threads[threadId]?.messages ?? []) : 0))
  const counts: Partial<Record<SidebarTab, number>> = { changes: changed, tools: calls, permissions: saved }
  const spoken = (item: SidebarTab, count: number): string => {
    const label = SIDEBAR_TAB_LABELS[item]
    if (count === 0) return label
    if (item === 'changes') return `${label}, ${plural(count, 'file', 'files')} changed`
    if (item === 'tools') return `${label}, ${plural(count, 'call', 'calls')}`
    if (item === 'permissions') return `${label}, ${count} always allowed`
    return label
  }

  const choose = (next: SidebarTab, pointer: boolean): void => {
    const workspace = useWorkspace.getState()
    // As in VS Code, the view already shown hides the sidebar; any view opens it.
    if (next === tab && !collapsed) {
      workspace.toggleFileTree()
      return
    }
    // Put away for want of room, it opens anyway when asked for, until the window has room again.
    if (panelSqueezedOut(useInboxRoom.getState())) useInboxRoom.getState().force()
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
        {tabs.map((item) => {
          const Icon = SIDEBAR_TAB_ICONS[item]
          const shown = !collapsed && item === tab
          const count = counts[item] ?? 0
          const name = spoken(item, count)
          return (
            <button
              key={item}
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
          )
        })}
      </div>
      <div className="mt-auto flex flex-col items-center gap-1">
        <BarButton
          label="Float as a menu"
          title="Float as a menu over the conversation"
          testId="inbox-sidebar-float"
          icon={PictureInPicture2}
          onClick={() => {
            useInboxView.getState().setSidebarFloating(true)
            if (collapsed) useWorkspace.getState().toggleFileTree()
          }}
        />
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
