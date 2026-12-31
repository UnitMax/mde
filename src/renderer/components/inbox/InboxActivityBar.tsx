import { Fragment, useMemo } from 'react'
import { FileDiff, Folder, Globe, Image as ImageIcon, Inbox, ListTodo, MessageCircleQuestionMark, PanelBottom, PanelRightClose, PanelRightOpen, PanelTop, Split, SquareTerminal, Wrench, type LucideIcon } from 'lucide-react'
import { ActivityBarFrame, activityButtonClass, TerminalNewsDot } from './ActivityBarFrame'
import { focusInboxTerminalWhenShown } from './InboxTerminal'
import { useHiddenTerminalNews } from './terminal-news'
import { toggleTerminal } from './TerminalOverlay'
import { useTerminalPlace, useTerminalShown } from '@/store/terminal-place'
import { toggleInboxSidebar, useInboxChanges, inboxChangesKey } from '@/store/inbox-changes'
import { useInboxChat } from '@/store/inbox-chat'
import type { InboxPinnableView } from '@/store/inbox-view'
import { useWorkspace } from '@/store/workspace'
import { subagentTally } from '@/lib/subagent-list'
import { countThreadImages } from '@/lib/chat-images'
import { toolCallCount } from '@/lib/tool-review'
import { needsYou, needsYouCount, needsYouWords } from '@/lib/needs-you'
import { cn } from '@/lib/utils'
import { sideChatList } from '@/lib/side-chats'
import { useShortcutLabel } from '@/store/shortcuts'
import { useSideChats } from '@/store/side-chats'

export const SIDEBAR_TABS = ['files', 'terminal', 'browser', 'todo', 'needs', 'side', 'changes', 'tools', 'subagents', 'images'] as const
export type SidebarTab = (typeof SIDEBAR_TABS)[number]
export const SIDEBAR_TAB_LABELS: Record<SidebarTab, string> = { files: 'Files', changes: 'Changes', tools: 'Tools', subagents: 'Subagents', images: 'Images', terminal: 'Terminal', browser: 'Browser', todo: 'To Do', needs: 'Needs you', side: 'Side chats' }
const SIDEBAR_TAB_ICONS: Record<SidebarTab, LucideIcon> = { files: Folder, changes: FileDiff, tools: Wrench, subagents: Split, images: ImageIcon, terminal: SquareTerminal, browser: Globe, todo: ListTodo, needs: Inbox, side: MessageCircleQuestionMark }

/**
 * The sidebar always offers Files, Terminal, To Do and Needs you, and Browser while it is turned on: what is worked in. A thread
 * has its side chats there too. Changes and Tools,
 * which are checked on, open as peeks from the thread header's counts; only one pinned there joins the sidebar, after
 * the others and in the order pinned. A new thread has neither yet.
 */
export const tabsFor = (threadId: string | undefined, pinned: readonly InboxPinnableView[], browserEnabled: boolean): readonly SidebarTab[] => [
  'files',
  'terminal',
  ...(browserEnabled ? ['browser' as const] : []),
  'todo',
  'needs',
  ...(threadId ? ['side' as const, ...pinned] : []),
]

/** Whether a view is one of those pinned in, after the line on the activity bar. */
const isPinnable = (tab: SidebarTab): tab is InboxPinnableView => tab === 'changes' || tab === 'tools' || tab === 'subagents' || tab === 'images'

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
  const terminalKey = useShortcutLabel('toggle-terminal')
  const todoKey = useShortcutLabel('view-todo')
  const changed = useInboxChanges((s) => {
    const value = threadId ? s.entries[inboxChangesKey(threadId)]?.value : undefined
    return value?.available ? value.fileCount : 0
  })
  const calls = useInboxChat((s) => (threadId ? toolCallCount(s.threads[threadId]?.messages ?? []) : 0))
  const subagents = useInboxChat((s) => (threadId ? s.threads[threadId]?.messages : undefined))
  const helpers = useMemo(() => subagentTally(subagents ?? []).all, [subagents])
  const pictures = useMemo(() => countThreadImages(subagents ?? []), [subagents])
  const sideState = useSideChats((s) => (threadId ? s.threads[threadId] : undefined))
  const sideChats = useMemo(() => (sideState ? sideChatList(sideState.turns, sideState.asking).length : 0), [sideState])
  const threads = useWorkspace((s) => s.inboxThreads)
  const needs = useMemo(() => needsYou(threads), [threads])
  const urgent = needs.waiting.length + needs.failed.length > 0
  const sideNews = (sideState?.unseen.length ?? 0) > 0
  const counts: Partial<Record<SidebarTab, number>> = { needs: needsYouCount(needs), side: sideChats, changes: changed, tools: calls, subagents: helpers, images: pictures }
  const spoken = (item: SidebarTab, count: number): string => {
    const label = SIDEBAR_TAB_LABELS[item]
    if (count === 0) return label
    if (item === 'changes') return `${label}, ${plural(count, 'file', 'files')} changed`
    if (item === 'tools') return `${label}, ${plural(count, 'call', 'calls')}`
    if (item === 'subagents') return `${label}, ${count}`
    if (item === 'images') return `${label}, ${count}`
    if (item === 'needs') return `${label}: ${needsYouWords(needs)}`
    if (item === 'side') return `${label}, ${count}${sideNews ? ', new answer' : ''}`
    return label
  }

  // Out of the sidebar, the terminal keeps its icon here: marked with where it is, it shows and hides it there.
  const away = useTerminalPlace((s) => (s.placement === 'sidebar' ? null : s.placement))
  const awayShown = useTerminalShown() && away !== null
  const terminalNews = useHiddenTerminalNews()
  // The views the keyboard moves between: a terminal that is elsewhere is no view of the sidebar.
  const views = away ? tabs.filter((item) => item !== 'terminal') : tabs

  const choose = (next: SidebarTab, pointer: boolean): void => {
    if (next === 'terminal' && away) {
      toggleTerminal()
      return
    }
    const workspace = useWorkspace.getState()
    // As in VS Code, the view already shown hides the sidebar; any view opens it.
    if (next === tab && !collapsed) {
      workspace.toggleFileTree()
      return
    }
    if (next === 'side' && threadId) {
      useSideChats.getState().show(threadId, undefined, pointer)
      return
    }
    // A view chosen with the pointer hands the keyboard to the terminal; one chosen with the keyboard keeps it.
    if (next === 'terminal' && pointer) focusInboxTerminalWhenShown()
    useInboxChanges.getState().setTab(next)
    if (workspace.fileTreeCollapsed) workspace.toggleFileTree()
  }

  return (
    <ActivityBarFrame
      sidebarOpen={!collapsed}
      aria-label="Thread sidebar views"
      data-testid="inbox-activity-bar"
      toggle={<InboxSidebarToggle collapsed={collapsed} />}
    >
      <div
        role="tablist"
        aria-label="Thread sidebar"
        aria-orientation="vertical"
        className="flex flex-col items-center gap-1"
        onKeyDown={(event) => {
          if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
          event.preventDefault()
          const at = views.indexOf(tab)
          const next = event.key === 'Home' ? views[0]
            : event.key === 'End' ? views[views.length - 1]
              : views[(at + (event.key === 'ArrowDown' ? 1 : views.length - 1)) % views.length]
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
          const elsewhere = item === 'terminal' && away !== null
          const where = away === 'bottom' ? 'the bottom panel' : 'the drop-down'
          const name = elsewhere
            ? `Terminal, in ${where}, ${awayShown ? 'shown' : 'hidden'}${terminalNews ? `, ${terminalNews}` : ''}`
            : spoken(item, count)
          const Where = away === 'bottom' ? PanelBottom : PanelTop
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
              title={elsewhere
                ? `${awayShown ? 'Hide' : 'Show'} the terminal, in ${where}${terminalKey.hint}`
                : `${name}${item === 'todo' ? todoKey.hint : ''}${shown ? ' (click to hide the sidebar)' : ''}`}
              aria-keyshortcuts={item === 'todo' ? todoKey.aria : undefined}
              tabIndex={item === tab ? 0 : -1}
              onClick={(event) => choose(item, event.detail > 0)}
              className={cn(activityButtonClass(shown), elsewhere && awayShown && 'text-fg')}
            >
              <Icon aria-hidden className="h-[18px] w-[18px]" />
              {elsewhere && (
                <span
                  aria-hidden
                  data-testid="inbox-sidebar-terminal-where"
                  data-where={away}
                  className="absolute bottom-0.5 right-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-[4px] bg-elevated text-accent ring-1 ring-line-strong"
                >
                  <Where className="h-2.5 w-2.5" strokeWidth={2.25} />
                </span>
              )}
              {item === 'terminal' && terminalNews && <TerminalNewsDot />}
              {count > 0 && (
                <span
                  aria-hidden
                  data-testid={`inbox-sidebar-count-${item}`}
                  className={cn(
                    'absolute bottom-0.5 right-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full px-[3px] text-[9px] font-semibold leading-none tabular-nums ring-1',
                    (item === 'side' && sideNews) || (item === 'needs' && urgent) ? 'bg-accent text-accent-fg ring-accent' : 'bg-elevated text-fg-muted ring-line-strong',
                  )}
                >
                  {count > 99 ? '99+' : count}
                </span>
              )}
            </button>
            </Fragment>
          )
        })}
      </div>
    </ActivityBarFrame>
  )
}

function InboxSidebarToggle({ collapsed }: { collapsed: boolean }): JSX.Element {
  const sidebarKey = useShortcutLabel('toggle-sidebar')
  const label = collapsed ? 'Show the sidebar' : 'Hide the sidebar'
  const Icon = collapsed ? PanelRightOpen : PanelRightClose
  return (
    <button
      type="button"
      data-testid="inbox-sidebar-toggle"
      onClick={toggleInboxSidebar}
      title={`${label}${sidebarKey.hint}`}
      aria-label={label}
      aria-expanded={!collapsed}
      className={activityButtonClass(false)}
    >
      <Icon aria-hidden className="h-[18px] w-[18px]" />
    </button>
  )
}
