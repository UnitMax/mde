import {
  Activity, AlarmClock, AlarmClockOff, ArrowLeft, ArrowRight, Bot, Box, CalendarClock, ChartColumn, ClipboardList, Code, FileDiff, FileSearch, Folder,
  FolderCog, FolderOpen, GitFork, GitGraph, Globe, Inbox, ListTodo, MailOpen, NotebookPen, MessageCircleQuestionMark, PanelLeftClose, PanelLeftOpen,
  PanelRightClose, PanelRightOpen, PenLine, Pin, PinOff, RefreshCw, Search, Settings2, SquareParking, SquarePen, SquareTerminal, type LucideIcon,
} from 'lucide-react'
import type { ShortcutId } from '@shared/shortcuts'
import type { InboxFolder, InboxThread } from '@shared/types'
import { toggleTerminal } from '@/components/inbox/TerminalOverlay'
import { briefMe, chiefThread, openChief } from '@/lib/chief'
import { inboxProjects, inboxSnoozeOptions, isInboxThreadSnoozed, isInboxThreadUnread } from '@/lib/inbox'
import { focusComposer, newThread } from '@/lib/inbox-navigation'
import { useInboxAutomations } from '@/store/inbox-automations'
import { useInboxBrowser } from '@/store/inbox-browser'
import { inboxChangesKey, toggleInboxSidebar, useInboxChanges } from '@/store/inbox-changes'
import { useInboxChat } from '@/store/inbox-chat'
import { useInboxDialogs } from '@/store/inbox-dialogs'
import { useInboxFind } from '@/store/inbox-find'
import { useInboxHistory } from '@/store/inbox-history'
import { panelSqueezedOut, useInboxRoom } from '@/store/inbox-room'
import { useInboxView } from '@/store/inbox-view'
import { useLiveView } from '@/store/live-view'
import { useSandboxOverview } from '@/store/sandbox-overview'
import { useSideChats } from '@/store/side-chats'
import { isTerminalShown, useTerminalPlace } from '@/store/terminal-place'
import { toggleTodo } from '@/store/todo-panel'
import { useWorkspace } from '@/store/workspace'

export interface GoAction {
  id: string
  title: string
  keywords?: string
  icon: LucideIcon
  /** The command whose key does the same. */
  shortcut?: ShortcutId
  /** Its project, whose icon it then has. */
  project?: InboxFolder
  /** Only found by typing: one of many alike. */
  typedOnly?: true
  /** Runs once the box is closed and the keyboard is back where it was. A rejection is told to the person. */
  run: () => void | Promise<unknown>
}

export function showSidebar(tab: 'files' | 'browser' | 'changes' | 'needs'): void {
  useTerminalPlace.getState().uncover()
  useInboxChanges.getState().setTab(tab)
  if (useWorkspace.getState().fileTreeCollapsed || panelSqueezedOut(useInboxRoom.getState())) toggleInboxSidebar()
}

/** What can be done to the open thread. */
const CHIEF_ACTIONS = new Set(['find', 'rename', 'unread'])

export function threadActions(thread: InboxThread, rename: () => void): GoAction[] {
  const actions = allThreadActions(thread, rename)
  // The chief of staff has no project, and its place in the list is fixed.
  return thread.chief ? actions.filter((action) => CHIEF_ACTIONS.has(action.id)) : actions
}

function allThreadActions(thread: InboxThread, rename: () => void): GoAction[] {
  const workspace = useWorkspace.getState()
  const changes = useInboxChanges.getState()
  const checkout = changes.entries[inboxChangesKey(thread.id)]?.value
  const graphOpen = changes.graphThreadId === thread.id
  const removed = thread.worktreeRemovedAt !== undefined
  const snoozed = isInboxThreadSnoozed(thread)
  const unread = isInboxThreadUnread(thread)
  const { platform, wslAvailable } = workspace
  return [
    ...(removed ? [] : [{
      id: 'git-graph', title: graphOpen ? 'Hide the Git graph' : 'Show the Git graph', keywords: 'commits history branches log', icon: GitGraph, shortcut: 'git-graph' as const,
      run: () => {
        if (graphOpen) return changes.closeGraph()
        useTerminalPlace.getState().uncover()
        changes.openGraph(thread.id)
      },
    }]),
    ...(checkout?.available && checkout.fileCount > 0 ? [{
      id: 'changes', title: 'Show the changes', keywords: 'git diff files modified review', icon: FileDiff,
      run: () => {
        if (useInboxView.getState().pinned.includes('changes')) showSidebar('changes')
        else {
          useTerminalPlace.getState().uncover()
          useInboxView.getState().setPeek('changes')
        }
      },
    }] : []),
    { id: 'find', title: 'Find in this thread', keywords: 'search conversation', icon: Search, shortcut: 'find', run: () => {
      useTerminalPlace.getState().uncover()
      useInboxFind.getState().ask({ threadId: thread.id, query: '' })
    } },
    { id: 'rename', title: 'Rename this thread', keywords: 'title name', icon: PenLine, run: rename },
    { id: 'regenerate-title', title: 'Regenerate the title', keywords: 'rename name thread', icon: RefreshCw, typedOnly: true, run: () => useInboxChat.getState().regenerateTitle(thread.id) },
    { id: 'fork', title: 'Fork this thread', keywords: 'copy branch duplicate', icon: GitFork, run: async () => {
      await useInboxChat.getState().forkThread(thread.id)
      focusComposer()
    } },
    { id: 'pin', title: thread.pinned ? 'Unpin this thread' : 'Pin this thread', icon: thread.pinned ? PinOff : Pin, run: () => workspace.setInboxThreadPinned(thread.id, !thread.pinned) },
    ...(unread ? [] : [{ id: 'unread', title: 'Mark this thread as unread', icon: MailOpen, run: () => workspace.setInboxThreadRead(thread.id, false) }]),
    ...(snoozed
      ? [{ id: 'unsnooze', title: 'Wake this thread now', keywords: 'snooze unsnooze', icon: AlarmClockOff, run: () => workspace.setInboxThreadSnoozed(thread.id, null) }]
      : inboxSnoozeOptions().map((option) => ({
          id: `snooze-${option.id}`,
          title: option.id === 'morning' ? 'Snooze until tomorrow morning' : `Snooze for ${option.label}`,
          keywords: 'thread later remind',
          icon: AlarmClock,
          ...(option.id === 'morning' ? {} : { typedOnly: true as const }),
          run: () => workspace.setInboxThreadSnoozed(thread.id, inboxSnoozeOptions().find((choice) => choice.id === option.id)!.until),
        }))),
    { id: 'park', title: thread.archived ? 'Move this thread to the Inbox' : 'Park this thread', keywords: 'archive unpark', icon: thread.archived ? Inbox : SquareParking, run: () => workspace.setInboxThreadArchived(thread.id, !thread.archived) },
    ...(removed || thread.target.kind === 'sandbox' ? [] : [
      { id: 'reveal', title: platform?.platform === 'darwin' ? 'Open the folder in Finder' : 'Open the folder in File Explorer', keywords: 'directory reveal project', icon: FolderOpen, run: () => window.api.paths.revealInbox(thread.id) },
      ...(platform?.isWindows && wslAvailable && thread.target.kind === 'wsl'
        ? [{ id: 'vscode', title: 'Open the folder in VS Code', keywords: 'directory editor project vscode', icon: Code, run: () => window.api.paths.openInboxInVsCode(thread.id) }]
        : []),
    ]),
  ]
}

/** What can be done from anywhere. `locked`: the Inbox cannot be used here, only the terminal, To Do and Settings. */
export function appActions({ locked, thread, goToFile }: { locked: boolean; thread: InboxThread | null; goToFile: (() => void) | null }): GoAction[] {
  const workspace = useWorkspace.getState()
  const terminalShown = isTerminalShown()
  const sidebarHidden = workspace.fileTreeCollapsed || panelSqueezedOut(useInboxRoom.getState())
  const listHidden = useInboxView.getState().threadListHidden
  const { folders } = useInboxChat.getState()
  const history = useInboxHistory.getState()
  const settings: GoAction = { id: 'settings', title: 'Settings', keywords: 'preferences options configuration', icon: Settings2, run: () => workspace.openSettings() }
  const terminal: GoAction = { id: 'terminal', title: terminalShown ? 'Hide the terminal' : 'Show the terminal', keywords: 'shell console', icon: SquareTerminal, shortcut: 'toggle-terminal', run: toggleTerminal }
  const todo: GoAction = { id: 'todo', title: 'To Do', keywords: 'tasks todo list', icon: ListTodo, shortcut: 'view-todo', run: toggleTodo }
  if (locked) return [terminal, todo, settings]
  const projects = inboxProjects(folders)
  return [
    { id: 'new-thread', title: 'New thread', keywords: 'start chat conversation', icon: SquarePen, shortcut: 'new-thread', run: () => newThread() },
    ...(projects.length > 1 ? projects.map((project): GoAction => ({
      id: `new-thread:${project.id}`, title: `New thread in ${project.name}`, keywords: 'start chat project', icon: SquarePen, project, typedOnly: true, run: () => newThread(project.id),
    })) : []),
    ...(goToFile ? [{ id: 'go-to-file', title: 'Go to file…', keywords: 'open find', icon: FileSearch, shortcut: 'go-to-file' as const, run: goToFile }] : []),
    terminal,
    todo,
    { id: 'needs-you', title: 'Needs you', keywords: 'waiting questions permissions failed finished unread sidebar', icon: Inbox, run: () => showSidebar('needs') },
    { id: 'chief', title: 'Chief of staff', keywords: 'overview assistant orchestrate all threads', icon: Bot, run: openChief },
    ...(chiefThread() ? [{ id: 'chief-brief', title: 'Brief me', keywords: 'chief of staff briefing overview status report', icon: ClipboardList, run: briefMe }, { id: 'chief-notes', title: 'Notes of the chief of staff', keywords: 'memory remember preferences priorities', icon: NotebookPen, run: () => useInboxDialogs.getState().setChiefNotes(true) }] : []),
    { id: 'files', title: 'Files', keywords: 'tree folder sidebar', icon: Folder, run: () => showSidebar('files') },
    ...(useInboxBrowser.getState().state.enabled ? [{ id: 'browser', title: 'Browser', keywords: 'web page localhost sidebar', icon: Globe, run: () => showSidebar('browser') }] : []),
    ...(thread ? [{ id: 'side-chats', title: 'Side chats', keywords: 'btw question sidebar', icon: MessageCircleQuestionMark, run: () => useSideChats.getState().show(thread.id) }] : []),
    { id: 'projects', title: 'Projects', keywords: 'folders worktrees icons manage', icon: FolderCog, run: () => useInboxDialogs.getState().setProjects(true) },
    { id: 'sandboxes', title: 'Sandbox overview', keywords: 'sandboxes docker containers network', icon: Box, run: () => useSandboxOverview.getState().show() },
    { id: 'automations', title: 'Automations', keywords: 'schedule scheduled recurring cron', icon: CalendarClock, run: () => useInboxAutomations.getState().openManager() },
    { id: 'usage', title: 'Usage', keywords: 'tokens cost statistics stats models', icon: ChartColumn, run: () => useInboxDialogs.getState().setUsage(true) },
    { id: 'live-view', title: 'Live view', keywords: 'scene storm night city agents working', icon: Activity, shortcut: 'live-view', run: () => useLiveView.getState().show() },
    settings,
    { id: 'thread-list', title: listHidden ? 'Show the thread list' : 'Hide the thread list', keywords: 'left sidebar', icon: listHidden ? PanelLeftOpen : PanelLeftClose, run: () => useInboxView.getState().setThreadListHidden(!listHidden) },
    { id: 'sidebar', title: sidebarHidden ? 'Show the sidebar' : 'Hide the sidebar', keywords: 'right panel', icon: sidebarHidden ? PanelRightOpen : PanelRightClose, shortcut: 'toggle-sidebar', run: toggleInboxSidebar },
    ...(history.back.length > 0 ? [{ id: 'back', title: 'Back', keywords: 'previous thread history', icon: ArrowLeft, shortcut: 'back' as const, typedOnly: true as const, run: history.goBack }] : []),
    ...(history.forward.length > 0 ? [{ id: 'forward', title: 'Forward', keywords: 'next thread history', icon: ArrowRight, shortcut: 'forward' as const, typedOnly: true as const, run: history.goForward }] : []),
  ]
}
