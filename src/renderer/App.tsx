import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { PictureInPicture2, Plus, Settings2, Terminal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { AddSessionDialog } from '@/components/AddSessionDialog'
import { MiniInboxWindow } from '@/components/MiniInboxWindow'
import { FileTreePanel } from '@/components/FileTreePanel'
import { FileViewer } from '@/components/FileViewer'
import { cn } from '@/lib/utils'
import { BottomTerminal } from '@/components/inbox/BottomTerminal'
import { FloatingTerminal } from '@/components/inbox/FloatingTerminal'
import { InboxChangeViewer, InboxSidebar } from '@/components/inbox/InboxChanges'
import { GitGraphView } from '@/components/inbox/GitGraphView'
import { InboxTerminalGitGraph } from '@/components/inbox/InboxTerminalGitGraph'
import { SessionGitGraph } from '@/components/SessionGitGraph'
import { NewTodoProjectDialog } from '@/components/NewTodoProjectDialog'
import { Sidebar } from '@/components/Sidebar'
import { SessionSwitcher } from '@/components/SessionSwitcher'
import { InboxThreadSwitcher } from '@/components/inbox/InboxThreadSwitcher'
import { InboxFilePicker } from '@/components/inbox/InboxFilePicker'
import { inTerminal, isFilePickerShortcut } from '@/lib/inbox-file-picker'
import { TerminalView } from '@/components/TerminalView'
import { TitleBar, TitleBarButton } from '@/components/TitleBar'
import { WslResourceMeter } from '@/components/WslResourceMeter'
import { getTerminalSettings, subscribeTerminalSettings } from '@/terminal/terminal-settings'
import { WorkspaceNavigation } from '@/components/WorkspaceNavigation'
import { TodoProjectView } from '@/components/TodoProjectView'
import { InboxThreadView } from '@/components/InboxThreadView'
import { BesideFilePane } from '@/components/inbox/BesideFilePane'
import { FileBesideContext } from '@/components/inbox/use-floating-reserve'
import { useInboxLock } from '@/components/InboxPanel'
import { inboxFileRoot } from '@/lib/inbox'
import { SettingsDialog } from '@/components/SettingsDialog'
import { FancyBackground } from '@/components/FancyBackground'
import { OpenCodeConfigDialog } from '@/components/inbox/OpenCodeConfigDialog'
import { TodoSearch } from '@/components/TodoSearch'
import { TodoProjectSettingsDialog } from '@/components/TodoProjectSettingsDialog'
import { TodoTaskDialog } from '@/components/TodoTaskDialog'
import { isSessionSwitcherShortcut } from '@/lib/session-switcher'
import { isInboxSearchShortcut } from '@/lib/inbox-search'
import { InboxSearchDialog } from '@/components/inbox/InboxSearchDialog'
import { isTodoNewTaskShortcut, isTodoSearchShortcut } from '@/lib/todo-search'
import { startAlerts } from '@/lib/alert-controller'
import { startToasts } from '@/lib/toast-controller'
import { Toaster } from '@/components/Toaster'
import { SandboxBringBackDialog } from '@/components/inbox/SandboxBringBack'
import { useInboxBrowser } from '@/store/inbox-browser'
import { useWorkspace } from '@/store/workspace'
import { useInboxView } from '@/store/inbox-view'
import { useFancyBackgroundOn } from '@/store/fancy-mode'
import { focusTerminalWhenReady } from '@/terminal/focus'
import { disposeRuntimeTerminal } from '@/terminal/dispose'
import {
  layoutReordered,
  layoutResized,
  layoutTitled
} from '@/terminal/layout-edits'
import {
  activeSessionTab,
  splitRuntimePane,
  createRuntimeLayout,
  persistRuntimeLayout,
  sessionTabs,
  terminalIdForPane
} from '@/terminal/tabs'
import {
  removeTerminalPane,
  terminalFocusTargetAfterRemoval,
  type SessionTerminalLayout,
  type TerminalSplitSide,
} from '@/terminal/layout'
import type { PersistedTerminalLayout, Session, TodoTask } from '@shared/types'
import type { FilesListRequest, TerminalDirectoryRequest } from '@shared/ipc'
import { fileRootKey } from '@/lib/file-root'
import { useInboxChat } from '@/store/inbox-chat'
import { useInboxTerminal } from '@/store/inbox-terminal'
import { useInboxChanges } from '@/store/inbox-changes'
import { useSessionGitGraph } from '@/store/session-git-graph'
import { focusInboxComposerWhenReady, requestInboxComposerFocus } from '@/lib/inbox-composer-focus'
import { conversationMinWidth, panelSqueezedOut, useInboxRoom } from '@/store/inbox-room'

type RuntimeLayouts = Record<string, Record<string, SessionTerminalLayout>>

function EmptyState({ onNewSession }: { onNewSession: () => void }): JSX.Element {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
      <Terminal className="h-6 w-6 text-fg-subtle" />
      <div>
        <p className="text-[13px] text-fg-muted">No session selected</p>
        <p className="mt-1 text-xs text-fg-subtle">
          Pick a session in the sidebar, or create one to group your terminals.
        </p>
      </div>
      <Button size="sm" onClick={onNewSession}>
        <Plus className="h-3.5 w-3.5" />
        New session
      </Button>
    </div>
  )
}

export function App(): JSX.Element {
  const init = useWorkspace((state) => state.init)
  const ready = useWorkspace((state) => state.ready)
  const sessions = useWorkspace((state) => state.sessions)
  const todoProjects = useWorkspace((state) => state.todoProjects)
  const todoTasks = useWorkspace((state) => state.todoTasks)
  const windowMode = useWorkspace((state) => state.windowMode)
  const fancyBackground = useFancyBackgroundOn()
  const setWindowMode = useWorkspace((state) => state.setWindowMode)
  const selectedSessionId = useWorkspace((state) => state.selectedSessionId)
  const openFiles = useWorkspace((state) => state.openFiles)
  const openFileAction = useWorkspace((state) => state.openFile)
  const openSettings = useWorkspace((state) => state.openSettings)
  const opencodeConfigOpen = useWorkspace((state) => state.opencodeConfigDialog.open)
  const closeFileAction = useWorkspace((state) => state.closeFile)
  const selectedTodoProjectId = useWorkspace((state) => state.selectedTodoProjectId)
  const activeWorkspaceView = useWorkspace((state) => state.activeWorkspaceView)
  const addTabAction = useWorkspace((state) => state.addTab)
  const selectTabAction = useWorkspace((state) => state.selectTab)
  const renameTabAction = useWorkspace((state) => state.renameTab)
  const updateTabLayoutAction = useWorkspace((state) => state.updateTabLayout)
  const removeTabAction = useWorkspace((state) => state.removeTab)
  const [newSessionOpen, setNewSessionOpen] = useState(false)
  const isWindows = useWorkspace((state) => state.platform?.isWindows === true)
  const [resourceMeter, setResourceMeter] = useState(() => getTerminalSettings().wslResourceMeter)
  useEffect(() => subscribeTerminalSettings(() => setResourceMeter(getTerminalSettings().wslResourceMeter)), [])
  const [newTodoProjectOpen, setNewTodoProjectOpen] = useState(false)
  const [todoProjectSettingsOpen, setTodoProjectSettingsOpen] = useState(false)
  const [todoTaskDialogOpen, setTodoTaskDialogOpen] = useState(false)
  const [todoTaskDialogTaskId, setTodoTaskDialogTaskId] = useState<string | null>(null)
  const [todoTaskDialogColumnId, setTodoTaskDialogColumnId] = useState<string | null>(null)
  const [sessionSwitcherOpen, setSessionSwitcherOpen] = useState(false)
  const [threadSwitcherOpen, setThreadSwitcherOpen] = useState(false)
  const [filePickerOpen, setFilePickerOpen] = useState(false)
  const [inboxSearchOpen, setInboxSearchOpen] = useState(false)
  const [todoSearchOpen, setTodoSearchOpen] = useState(false)
  const [terminalLayouts, setTerminalLayouts] = useState<RuntimeLayouts>({})
  const [pendingTerminalFocus, setPendingTerminalFocus] = useState<{
    sessionId: string
    tabId: string
    terminalId: string
  } | null>(null)
  const terminalFocusRequestId = useRef(0)
  const [focusedTerminalId, setFocusedTerminalId] = useState<string | null>(null)
  const focusedTerminalIdRef = useRef<string | null>(null)
  const terminalLayoutsRef = useRef<RuntimeLayouts>({})
  const sessionsRef = useRef(sessions)
  const pendingLayoutPersistence = useRef<Record<string, PersistedTerminalLayout>>({})
  const layoutPersistenceTimers = useRef<Record<string, number>>({})

  useEffect(() => {
    terminalLayoutsRef.current = terminalLayouts
  }, [terminalLayouts])

  useEffect(() => {
    sessionsRef.current = sessions
  }, [sessions])

  useEffect(() => useInboxChat.getState().init(), [])
  useEffect(() => useInboxTerminal.getState().init(), [])
  useEffect(() => startAlerts(), [])
  useEffect(() => startToasts(), [])

  useEffect(() => {
    void init()
  }, [init])

  const flushLayoutPersistence = (key: string): void => {
    const layout = pendingLayoutPersistence.current[key]
    if (!layout) return
    delete pendingLayoutPersistence.current[key]
    const timer = layoutPersistenceTimers.current[key]
    if (timer !== undefined) {
      window.clearTimeout(timer)
      delete layoutPersistenceTimers.current[key]
    }
    const separator = key.indexOf('|')
    if (separator < 0) return
    const sessionId = key.slice(0, separator)
    const tabId = key.slice(separator + 1)
    void updateTabLayoutAction(sessionId, tabId, layout)
  }

  const queueLayoutPersistence = (
    sessionId: string,
    tabId: string,
    layout: SessionTerminalLayout,
    immediate = false
  ): void => {
    const key = `${sessionId}|${tabId}`
    pendingLayoutPersistence.current[key] = persistRuntimeLayout(layout)
    if (immediate) {
      flushLayoutPersistence(key)
      return
    }

    const currentTimer = layoutPersistenceTimers.current[key]
    if (currentTimer !== undefined) window.clearTimeout(currentTimer)
    layoutPersistenceTimers.current[key] = window.setTimeout(() => {
      flushLayoutPersistence(key)
    }, 180)
  }

  useEffect(() => {
    return () => {
      Object.keys(pendingLayoutPersistence.current).forEach(flushLayoutPersistence)
    }
  }, [])

  const setRuntimeLayout = (
    sessionId: string,
    tabId: string,
    layout: SessionTerminalLayout
  ): void => {
    const next: RuntimeLayouts = {
      ...terminalLayoutsRef.current,
      [sessionId]: {
        ...(terminalLayoutsRef.current[sessionId] ?? {}),
        [tabId]: layout
      }
    }
    terminalLayoutsRef.current = next
    setTerminalLayouts(next)
  }

  const layoutForTab = (session: Session, tabId: string): SessionTerminalLayout => {
    const tab = sessionTabs(session).find((candidate) => candidate.id === tabId) ?? activeSessionTab(session)
    return terminalLayoutsRef.current[session.id]?.[tabId] ?? createRuntimeLayout(session.id, tab)
  }

  const focusTerminalAfterPaneRemoval = (
    sessionId: string,
    tabId: string,
    previous: SessionTerminalLayout,
    removedTerminalIds: string[],
    next: SessionTerminalLayout
  ): void => {
    const terminalId = terminalFocusTargetAfterRemoval(
      previous.panes,
      removedTerminalIds,
      focusedTerminalIdRef.current
    )
    if (!terminalId || !next.panes.some((pane) => pane.terminalId === terminalId)) return

    const current = useWorkspace.getState()
    const session = current.sessions.find((candidate) => candidate.id === sessionId)
    if (
      current.activeWorkspaceView !== 'sessions' ||
      current.selectedSessionId !== sessionId ||
      !session ||
      activeSessionTab(session).id !== tabId
    ) {
      return
    }

    focusedTerminalIdRef.current = terminalId
    setFocusedTerminalId(terminalId)
    terminalFocusRequestId.current += 1
    setPendingTerminalFocus({ sessionId, tabId, terminalId })
  }

  useEffect(() => {
    const activeSessionIds = new Set(sessions.map((session) => session.id))
    const next: RuntimeLayouts = {}

    Object.entries(terminalLayoutsRef.current).forEach(([sessionId, layouts]) => {
      if (activeSessionIds.has(sessionId)) return
      Object.values(layouts).forEach((layout) => {
        layout.panes.forEach((pane) => disposeRuntimeTerminal(pane.terminalId))
      })
    })

    sessions.forEach((session) => {
      const existing = terminalLayoutsRef.current[session.id] ?? {}
      const validTabIds = new Set(sessionTabs(session).map((tab) => tab.id))
      Object.entries(existing).forEach(([tabId, layout]) => {
        if (!validTabIds.has(tabId)) {
          layout.panes.forEach((pane) => disposeRuntimeTerminal(pane.terminalId))
        }
      })
      next[session.id] = {}
      sessionTabs(session).forEach((tab) => {
        next[session.id]![tab.id] = existing[tab.id] ?? createRuntimeLayout(session.id, tab)
      })
    })

    terminalLayoutsRef.current = next
    setTerminalLayouts(next)
  }, [sessions])

  useEffect(() => {
    const unsubscribe = window.api.pty.onExit((info) => {
      const session = sessionsRef.current.find((candidate) => candidate.id === info.sessionId)
      if (!session) return
      const layouts = terminalLayoutsRef.current[session.id]
      const tabId = Object.entries(layouts ?? {}).find(([, layout]) =>
        layout.panes.some((pane) => pane.terminalId === info.terminalId)
      )?.[0]
      if (!tabId) return
      const layout = layouts?.[tabId]
      if (!layout) return
      const pane = layout.panes.find((candidate) => candidate.terminalId === info.terminalId)
      if (!pane) return

      if (layout.panes.length === 1) {
        setRuntimeLayout(session.id, tabId, {
          ...layout,
          panes: layout.panes.map((candidate) =>
            candidate.terminalId === info.terminalId ? { ...candidate, exited: true } : candidate
          )
        })
        return
      }

      const next = removeTerminalPane(layout, info.terminalId)
      if (!next) return
      disposeRuntimeTerminal(info.terminalId)
      setRuntimeLayout(session.id, tabId, next)
      queueLayoutPersistence(session.id, tabId, next, true)
      focusTerminalAfterPaneRemoval(session.id, tabId, layout, [info.terminalId], next)
    })
    return unsubscribe
  }, [])

  useEffect(() => {
    if (!pendingTerminalFocus) return
    const selected = sessionsRef.current.find((session) => session.id === pendingTerminalFocus.sessionId)
    if (
      !selected ||
      selectedSessionId !== pendingTerminalFocus.sessionId ||
      activeSessionTab(selected).id !== pendingTerminalFocus.tabId
    ) {
      return
    }

    return focusTerminalWhenReady(pendingTerminalFocus.terminalId, {
      done: () => setPendingTerminalFocus(null)
    })
  }, [pendingTerminalFocus, selectedSessionId, sessions])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        !isSessionSwitcherShortcut(event) ||
        sessionSwitcherOpen ||
        threadSwitcherOpen ||
        filePickerOpen ||
        inboxSearchOpen ||
        todoSearchOpen ||
        newSessionOpen ||
        newTodoProjectOpen ||
        todoProjectSettingsOpen ||
        todoTaskDialogOpen ||
        opencodeConfigOpen
      ) {
        return
      }

      event.preventDefault()
      event.stopPropagation()
      // In the Inbox, Ctrl+O switches between threads instead: the sessions are not what is on the screen there.
      if (activeWorkspaceView === 'inbox') setThreadSwitcherOpen(true)
      else setSessionSwitcherOpen(true)
    }

    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [
    activeWorkspaceView,
    filePickerOpen,
    inboxSearchOpen,
    threadSwitcherOpen,
    newSessionOpen,
    newTodoProjectOpen,
    opencodeConfigOpen,
    sessionSwitcherOpen,
    todoProjectSettingsOpen,
    todoSearchOpen,
    todoTaskDialogOpen
  ])

  // Ctrl+Shift+F searches the text of every Inbox thread. Terminal fullscreen is Ctrl+Shift+Enter, so the two never share a chord.
  useEffect(() => {
    if (activeWorkspaceView !== 'inbox') return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        !isInboxSearchShortcut(event) ||
        inboxSearchOpen ||
        sessionSwitcherOpen ||
        newSessionOpen ||
        opencodeConfigOpen ||
        document.querySelector('[role="dialog"], [role="alertdialog"]')
      ) {
        return
      }

      event.preventDefault()
      event.stopPropagation()
      setInboxSearchOpen(true)
    }

    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [activeWorkspaceView, inboxSearchOpen, newSessionOpen, opencodeConfigOpen, sessionSwitcherOpen])

  const todoSearchAvailable = activeWorkspaceView === 'todo' && selectedTodoProjectId !== null
  useEffect(() => {
    if (!todoSearchAvailable) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        !isTodoSearchShortcut(event) ||
        todoSearchOpen ||
        sessionSwitcherOpen ||
        newSessionOpen ||
        newTodoProjectOpen ||
        todoProjectSettingsOpen ||
        todoTaskDialogOpen ||
        opencodeConfigOpen
      ) {
        return
      }

      event.preventDefault()
      event.stopPropagation()
      setTodoSearchOpen(true)
    }

    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [
    newSessionOpen,
    newTodoProjectOpen,
    opencodeConfigOpen,
    sessionSwitcherOpen,
    todoProjectSettingsOpen,
    todoSearchAvailable,
    todoSearchOpen,
    todoTaskDialogOpen
  ])

  // Ctrl+N in a To Do project opens the new-task dialog for the first column, like its + button.
  const openNewTodoTaskRef = useRef<() => void>(() => {})
  useEffect(() => {
    if (!todoSearchAvailable) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        !isTodoNewTaskShortcut(event) ||
        event.repeat ||
        document.querySelector('[role="dialog"], [role="alertdialog"]')
      ) {
        return
      }

      event.preventDefault()
      event.stopPropagation()
      openNewTodoTaskRef.current()
    }

    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [todoSearchAvailable])

  const selected = sessions.find((session) => session.id === selectedSessionId) ?? null
  const selectedTodoProject =
    todoProjects.find((project) => project.id === selectedTodoProjectId) ?? null
  const selectedTodoTasks = selectedTodoProject
    ? todoTasks.filter((task) => task.todoProjectId === selectedTodoProject.id)
    : []
  const selectedTodoTask =
    todoTasks.find((task) => task.id === todoTaskDialogTaskId) ?? null
  const activeTab = selected ? activeSessionTab(selected) : null

  const openNewSession = (): void => {
    setNewSessionOpen(true)
  }

  const openNewTodoTask = (columnId?: string): void => {
    if (!selectedTodoProject) return
    const defaultColumnId = columnId ?? selectedTodoProject.columns[0]?.id
    if (!defaultColumnId) return
    setTodoTaskDialogTaskId(null)
    setTodoTaskDialogColumnId(defaultColumnId)
    setTodoTaskDialogOpen(true)
  }
  openNewTodoTaskRef.current = () => openNewTodoTask()

  const openTodoTask = (task: TodoTask): void => {
    setTodoTaskDialogTaskId(task.id)
    setTodoTaskDialogColumnId(task.columnId)
    setTodoTaskDialogOpen(true)
  }

  useEffect(() => {
    setTodoSearchOpen(false)
    setTodoTaskDialogOpen(false)
    setTodoTaskDialogTaskId(null)
    setTodoTaskDialogColumnId(null)
  }, [selectedTodoProjectId])

  const cancelTerminalFocus = (): void => {
    terminalFocusRequestId.current += 1
    setPendingTerminalFocus(null)
  }

  const selectTab = (sessionId: string, tabId: string): void => {
    const session = sessionsRef.current.find((candidate) => candidate.id === sessionId)
    if (!session || !sessionTabs(session).some((tab) => tab.id === tabId)) return
    const focusRequestId = ++terminalFocusRequestId.current
    void selectTabAction(sessionId, tabId).then((updated) => {
      if (!updated || terminalFocusRequestId.current !== focusRequestId) return
      const tab = activeSessionTab(updated)
      const pane = tab.layout.panes[0]
      if (pane) {
        setPendingTerminalFocus({
          sessionId,
          tabId: tab.id,
          terminalId: terminalIdForPane(sessionId, tab.id, pane.id)
        })
      }
    })
  }

  const addTab = (sessionId: string): void => {
    const focusRequestId = ++terminalFocusRequestId.current
    void addTabAction(sessionId).then((updated) => {
      if (!updated || terminalFocusRequestId.current !== focusRequestId) return
      const tab = activeSessionTab(updated)
      const pane = tab.layout.panes[0]
      if (pane) {
        setPendingTerminalFocus({
          sessionId,
          tabId: tab.id,
          terminalId: terminalIdForPane(sessionId, tab.id, pane.id)
        })
      }
    })
  }

  const renameTab = (sessionId: string, tabId: string, name: string): void => {
    void renameTabAction(sessionId, tabId, name)
  }

  const renameTerminalPane = (
    sessionId: string,
    tabId: string,
    terminalId: string,
    title: string | null
  ): void => {
    const session = sessionsRef.current.find((candidate) => candidate.id === sessionId)
    if (!session) return

    const next = layoutTitled(layoutForTab(session, tabId), terminalId, title)
    if (!next) return

    setRuntimeLayout(sessionId, tabId, next)
    queueLayoutPersistence(sessionId, tabId, next, true)
  }

  const closeTab = (sessionId: string, tabId: string): void => {
    const session = sessionsRef.current.find((candidate) => candidate.id === sessionId)
    if (!session || sessionTabs(session).length <= 1) return
    const focusRequestId = ++terminalFocusRequestId.current
    void removeTabAction(sessionId, tabId).then((updated) => {
      if (!updated) return
      terminalLayoutsRef.current[sessionId]?.[tabId]?.panes.forEach((pane) => {
        disposeRuntimeTerminal(pane.terminalId)
      })
      if (
        updated.id === selectedSessionId &&
        terminalFocusRequestId.current === focusRequestId
      ) {
        const tab = activeSessionTab(updated)
        const pane = tab.layout.panes[0]
        if (pane) {
          setPendingTerminalFocus({
            sessionId,
            tabId: tab.id,
            terminalId: terminalIdForPane(sessionId, tab.id, pane.id)
          })
        }
      }
    })
  }

  const splitTerminalPane = (sessionId: string, tabId: string, terminalId: string, side: TerminalSplitSide): void => {
    const session = sessionsRef.current.find((candidate) => candidate.id === sessionId)
    if (!session) return
    const existing = layoutForTab(session, tabId)
    const next = splitRuntimePane(sessionId, tabId, existing, terminalId, side)
    if (!next) return
    setRuntimeLayout(sessionId, tabId, next)
    queueLayoutPersistence(sessionId, tabId, next, true)
    const added = next.panes.find((pane) => !existing.panes.includes(pane))
    if (added) setPendingTerminalFocus({ sessionId, tabId, terminalId: added.terminalId })
  }

  /**
   * "Open in Terminal" from the Files tree: a new pane in the tab, beside the one the tree follows, whose shell
   * starts in that folder. Main is told the folder first, so the pane is only added once its shell can start there.
   */
  const openTerminalInFolder = async (sessionId: string, tabId: string, besideTerminalId: string, folder: FilesListRequest): Promise<void> => {
    const session = sessionsRef.current.find((candidate) => candidate.id === sessionId)
    if (!session) return
    const existing = layoutForTab(session, tabId)
    const next = splitRuntimePane(sessionId, tabId, existing, besideTerminalId, 'right')
    const added = next?.panes.find((pane) => !existing.panes.includes(pane))
    if (!next || !added) throw new Error('This tab has no room for another terminal.')
    await window.api.pty.startInFolder({ terminalId: added.terminalId, sessionId, folder })
    // The tab may have changed while main checked the folder: split what is there now. If that names another
    // pane than the one main was told about, nothing is added rather than a shell started in the wrong place.
    const current = sessionsRef.current.find((candidate) => candidate.id === sessionId)
    if (!current) return
    const latest = layoutForTab(current, tabId)
    const settled = splitRuntimePane(sessionId, tabId, latest, besideTerminalId, 'right')
    if (!settled?.panes.some((pane) => pane.terminalId === added.terminalId && !latest.panes.includes(pane))) return
    setRuntimeLayout(sessionId, tabId, settled)
    queueLayoutPersistence(sessionId, tabId, settled, true)
    terminalFocusRequestId.current += 1
    setPendingTerminalFocus({ sessionId, tabId, terminalId: added.terminalId })
  }

  const closeTerminalPane = (sessionId: string, tabId: string, terminalId: string): void => {
    const session = sessionsRef.current.find((candidate) => candidate.id === sessionId)
    if (!session) return
    const existing = layoutForTab(session, tabId)
    const next = removeTerminalPane(existing, terminalId)
    if (!next) return
    disposeRuntimeTerminal(terminalId)
    setRuntimeLayout(sessionId, tabId, next)
    queueLayoutPersistence(sessionId, tabId, next, true)
    focusTerminalAfterPaneRemoval(sessionId, tabId, existing, [terminalId], next)
  }

  const resizeTerminalLayout = (
    sessionId: string,
    tabId: string,
    splitId: string,
    ratio: number
  ): void => {
    const session = sessionsRef.current.find((candidate) => candidate.id === sessionId)
    if (!session) return
    const next = layoutResized(layoutForTab(session, tabId), splitId, ratio)
    setRuntimeLayout(sessionId, tabId, next)
    queueLayoutPersistence(sessionId, tabId, next)
  }

  const reorderTerminalPanes = (sessionId: string, tabId: string, terminalIds: readonly string[]): void => {
    const session = sessionsRef.current.find((candidate) => candidate.id === sessionId)
    if (!session) return
    const next = layoutReordered(layoutForTab(session, tabId), terminalIds)
    if (!next) return
    setRuntimeLayout(sessionId, tabId, next)
    queueLayoutPersistence(sessionId, tabId, next, true)
  }

  // The Inbox shows the files of the open thread's folder, or of the folder the new thread starts in.
  // The MDE browser's allowed hosts decide where a clicked link opens, so they are read up front.
  useEffect(() => useInboxBrowser.getState().init(), [])
  const inboxLock = useInboxLock()
  const inboxThreads = useWorkspace((state) => state.inboxThreads)
  const selectedInboxThreadId = useWorkspace((state) => state.selectedInboxThreadId)
  const inboxFolders = useInboxChat((state) => state.folders)
  const inboxComposerFolderId = useInboxChat((state) => state.composer.folderId)
  const inboxRoot = useMemo(() => {
    if (activeWorkspaceView !== 'inbox' || inboxLock) return null
    const thread = inboxThreads.find((item) => item.id === selectedInboxThreadId)
    if (thread) return inboxFileRoot(thread)
    const folder = inboxFolders.find((item) => item.id === inboxComposerFolderId) ?? inboxFolders[0]
    return folder ? inboxFileRoot(folder) : null
  }, [activeWorkspaceView, inboxLock, inboxThreads, selectedInboxThreadId, inboxFolders, inboxComposerFolderId])
  const inboxOpenFilePath = inboxRoot ? openFiles[inboxRoot.id] : undefined
  const inboxFileBeside = useWorkspace((state) => inboxRoot ? Boolean(state.besideFiles[inboxRoot.id]) : false)
  const placeFileAction = useWorkspace((state) => state.placeFile)
  // Over the conversation, or beside it in a column of its own.
  const inboxFileViewer = inboxRoot && inboxOpenFilePath !== undefined ? {
    beside: inboxFileBeside,
    viewer: (
      <FileViewer
        key={`viewer:${inboxRoot.id}`}
        session={inboxRoot}
        path={inboxOpenFilePath}
        beside={inboxFileBeside}
        onPlace={(beside) => placeFileAction(inboxRoot.id, beside)}
        onOpenFile={(path) => openFileAction(inboxRoot.id, path)}
        onClose={() => closeFileAction(inboxRoot.id)}
      />
    ),
  } : null
  // Ctrl+P searches the files of what the tree shows: the open thread's project, or the new thread's folder. A deleted
  // worktree has none.
  const inboxFilePlace = useMemo<{ threadId: string } | { folderId: string } | null>(() => {
    if (!inboxRoot) return null
    const thread = inboxThreads.find((item) => item.id === inboxRoot.id)
    if (thread) return thread.worktreeRemovedAt === undefined ? { threadId: thread.id } : null
    return { folderId: inboxRoot.id }
  }, [inboxRoot, inboxThreads])
  const filePickerAvailable = inboxFilePlace !== null

  // F9 puts the keyboard in the message box from anywhere in the Inbox: a terminal or a browser page included, so
  // the main process catches the key. Pressed in the box, it goes to the terminal instead, while one is on screen. What lies over the conversation (a file, a diff, a Git graph) is closed so the
  // box can be seen; an open dialog keeps the keyboard.
  const inboxRootId = inboxRoot?.id ?? null
  const composerKeyActive = ready && activeWorkspaceView === 'inbox' && windowMode !== 'mini' && !inboxLock
  useEffect(() => {
    if (!composerKeyActive) return
    const api = window.api.inboxComposerKey
    void api.setActive(true)
    const stop = api.onFocus(() => {
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return
      // From the message box, F9 goes over to the terminal while one is on screen; from anywhere else, to the box.
      if (document.activeElement?.closest('[data-testid="chat-input"]') && useInboxTerminal.getState().focusShown()) return
      // A file beside the conversation leaves the box in view, so it stays open.
      const files = useWorkspace.getState()
      if (inboxRootId && files.openFiles[inboxRootId] !== undefined && !files.besideFiles[inboxRootId]) files.closeFile(inboxRootId)
      const changes = useInboxChanges.getState()
      if (changes.selectedPath) changes.closeFile()
      if (changes.graphThreadId) changes.closeGraph()
      // The Sessions view has its own graphs; only one opened from an Inbox pane lies over the conversation.
      const graph = useSessionGitGraph.getState().terminalId
      if (graph && useInboxTerminal.getState().layout.panes.some((pane) => pane.terminalId === graph)) useSessionGitGraph.getState().close()
      // After the covers are gone, so nothing hands the keyboard elsewhere as it closes.
      requestAnimationFrame(requestInboxComposerFocus)
    })
    // F10 switches the right-hand sidebar between docked and the floating menu card. A hidden sidebar comes back
    // in the other mode, so the key always shows what it did.
    const stopSidebar = api.onSidebarToggle(() => {
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return
      const view = useInboxView.getState()
      view.setSidebarFloating(!view.sidebarFloating)
      if (useWorkspace.getState().fileTreeCollapsed) useWorkspace.getState().toggleFileTree()
    })
    return () => {
      stop()
      stopSidebar()
      void api.setActive(false)
    }
  }, [composerKeyActive, inboxRootId])
  // F6, F7 and F8 open Sessions, To Do and the Inbox, like the title bar's buttons, from anywhere in the window: the
  // main process catches them so a terminal or a browser page never sees them. The view that had the keyboard is gone,
  // so it goes where typing belongs in the new one: the session's terminal, or the Inbox's message box. An open dialog
  // keeps the keyboard and the view.
  const viewKeyActive = ready && windowMode !== 'mini'
  useEffect(() => {
    if (!viewKeyActive) return
    const api = window.api.workspaceViewKey
    void api.setActive(true)
    let stopFocus: (() => void) | undefined
    const stop = api.onSelect((view) => {
      if (view !== 'sessions' && view !== 'todo' && view !== 'inbox') return
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return
      stopFocus?.()
      stopFocus = undefined
      const workspace = useWorkspace.getState()
      if (workspace.activeWorkspaceView === view) return
      workspace.setWorkspaceView(view)
      if (view === 'inbox') {
        stopFocus = focusInboxComposerWhenReady()
        return
      }
      if (view !== 'sessions') return
      const session = workspace.sessions.find((candidate) => candidate.id === workspace.selectedSessionId)
      // A file viewer lies over the terminals; it keeps the view as it is.
      if (!session || workspace.openFiles[session.id] !== undefined) return
      const tabId = activeSessionTab(session).id
      const { panes } = layoutForTab(session, tabId)
      const terminalId = panes.some((pane) => pane.terminalId === focusedTerminalIdRef.current)
        ? focusedTerminalIdRef.current
        : panes[0]?.terminalId
      if (!terminalId) return
      terminalFocusRequestId.current += 1
      setPendingTerminalFocus({ sessionId: session.id, tabId, terminalId })
    })
    return () => {
      stop()
      stopFocus?.()
      void api.setActive(false)
    }
  }, [viewKeyActive])
  useEffect(() => {
    if (!filePickerAvailable) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        !isFilePickerShortcut(event) ||
        // In a terminal Ctrl+P is the shell's: the previous command.
        inTerminal(document.activeElement) ||
        document.querySelector('[role="dialog"], [role="alertdialog"]')
      ) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      setFilePickerOpen(true)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [filePickerAvailable])
  useEffect(() => {
    if (!filePickerAvailable) setFilePickerOpen(false)
  }, [filePickerAvailable])
  /** The conversation area, which a floating terminal over it gives up when something opens there. */
  const mainRef = useRef<HTMLElement>(null)
  // The Inbox in a narrow window (see store/inbox-room.ts): the row's width less its fixed icon columns decides
  // whether the right sidebar's panel fits and how narrow the conversation may get.
  const threadListHidden = useInboxView((s) => s.threadListHidden)
  const sidebarFloating = useInboxView((s) => s.sidebarFloating)
  const fileTreeCollapsed = useWorkspace((s) => s.fileTreeCollapsed)
  const inboxRoom = useInboxRoom()
  const inboxPanelShown = !fileTreeCollapsed && !sidebarFloating && !panelSqueezedOut(inboxRoom)
  useLayoutEffect(() => {
    const main = mainRef.current
    const row = main?.parentElement
    if (activeWorkspaceView !== 'inbox' || !main || !row) return
    const measure = (): void => {
      let fixed = 0
      for (const child of Array.from(row.children)) {
        if (child === main || child.matches('[data-testid="sidebar"], [data-testid="inbox-sidebar-frame"]')) continue
        if (['absolute', 'fixed'].includes(getComputedStyle(child).position)) continue
        fixed += child.getBoundingClientRect().width
      }
      useInboxRoom.getState().measure(row.clientWidth - fixed, !threadListHidden)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const resize = new ResizeObserver(measure)
    resize.observe(row)
    // A column coming or going (the activity bar, a file opened beside the thread list) changes what is fixed.
    const columns = new MutationObserver(measure)
    columns.observe(row, { childList: true })
    return () => { resize.disconnect(); columns.disconnect() }
  }, [activeWorkspaceView, threadListHidden])
  /** The Inbox's conversation area: the `<main>` column above the terminal's bottom panel, which overlays cover. */
  const inboxAreaRef = useRef<HTMLDivElement>(null)

  const closeOpenFile = (sessionId: string, rootId = sessionId): void => {
    closeFileAction(rootId)
    const session = sessionsRef.current.find((candidate) => candidate.id === sessionId)
    if (!session) return
    // Hand focus back to the terminal the viewer covered.
    const tabId = activeSessionTab(session).id
    const { panes } = layoutForTab(session, tabId)
    const terminalId = panes.some((pane) => pane.terminalId === focusedTerminalIdRef.current)
      ? focusedTerminalIdRef.current
      : panes[0]?.terminalId
    if (!terminalId) return
    terminalFocusRequestId.current += 1
    setPendingTerminalFocus({ sessionId, tabId, terminalId })
  }

  const layoutForSession = selected && activeTab
    ? layoutForTab(selected, activeTab.id)
    : undefined
  const activeTerminalId = layoutForSession?.panes.find((pane) => pane.terminalId === focusedTerminalId)?.terminalId
    ?? layoutForSession?.panes[0]?.terminalId
  const terminalDirectory = useWorkspace((state) => activeTerminalId ? state.terminalDirectories[activeTerminalId] : undefined)
  const terminalFileRoot = useMemo<TerminalDirectoryRequest | null>(
    () => selected && activeTerminalId && terminalDirectory
      ? { terminalId: activeTerminalId, directory: terminalDirectory }
      : null,
    [activeTerminalId, terminalDirectory, selected?.id]
  )
  const terminalFileRootId = terminalFileRoot ? fileRootKey(terminalFileRoot) : null
  const openFilePath = terminalFileRootId ? openFiles[terminalFileRootId] : undefined

  // The main process has already shrunk the window. Terminals are not mounted here,
  // so nothing resizes their PTYs; they stay alive and reattach when restored.
  if (windowMode === 'mini') {
    return (
      <MiniInboxWindow
        threads={inboxThreads}
        folders={inboxFolders}
        onRestore={() => void setWindowMode('normal')}
        onOpenThread={(threadId) => {
          void setWindowMode('normal').then(() => {
            if (useWorkspace.getState().inboxThreads.some((thread) => thread.id === threadId)) {
              useWorkspace.getState().selectInboxThread(threadId)
            }
          })
        }}
      />
    )
  }

  return (
    // Isolated, so the fancy background (a negative z-index) lands above this color and below every panel.
    <div className="relative isolate flex h-full w-full flex-col overflow-hidden bg-bg" data-fancy-bg={fancyBackground || undefined}>
      <FancyBackground />
      <TitleBar
        icon={<Terminal className="h-3.5 w-3.5 shrink-0 text-accent" />}
        title="MDE"
        navigation={<WorkspaceNavigation />}
      >
        {resourceMeter && isWindows && <WslResourceMeter />}
        <TitleBarButton
          data-testid="mini-window-open"
          onClick={() => void setWindowMode('mini')}
          title="Mini Inbox window (F12)"
          aria-label="Open the mini Inbox window"
        >
          <PictureInPicture2 className="h-3.5 w-3.5" />
        </TitleBarButton>
        <TitleBarButton
          data-testid="settings-open"
          onClick={() => openSettings()}
          title="Settings"
          aria-label="Open settings"
        >
          <Settings2 className="h-3.5 w-3.5" />
        </TitleBarButton>
      </TitleBar>
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <Sidebar
          onNewTodoProject={() => setNewTodoProjectOpen(true)}
          onNewTodoTask={() => openNewTodoTask()}
          onNewSession={openNewSession}
        />

        <main
          ref={mainRef}
          className={cn('relative h-full min-w-0 flex-1', activeWorkspaceView === 'inbox' && 'flex flex-col')}
          // The Inbox's sidebars shrink before the conversation gets narrower than this.
          style={activeWorkspaceView === 'inbox' ? { minWidth: conversationMinWidth(inboxRoom, inboxPanelShown) } : undefined}
        >
          {!ready ? null : activeWorkspaceView === 'inbox' ? (
            <>
              {/* What opens over the conversation covers only it, not the terminal's bottom panel below. */}
              <div ref={inboxAreaRef} className="relative min-h-0 flex-1">
                {/* A file opened beside the conversation takes a column at its right; the conversation stays mounted
                    in the same place either way. */}
                <div className="flex h-full min-h-0">
                  <div className="relative h-full min-w-0 flex-1">
                    <FileBesideContext.Provider value={inboxFileViewer?.beside ?? false}>
                      <InboxThreadView />
                    </FileBesideContext.Provider>
                  </div>
                  {inboxFileViewer?.beside && <BesideFilePane>{inboxFileViewer.viewer}</BesideFilePane>}
                </div>
                {selectedInboxThreadId && <InboxChangeViewer threadId={selectedInboxThreadId} />}
                {selectedInboxThreadId && <GitGraphView threadId={selectedInboxThreadId} />}
                <InboxTerminalGitGraph area={inboxAreaRef} filePath={inboxOpenFilePath} />
                {inboxFileViewer && !inboxFileViewer.beside && inboxFileViewer.viewer}
              </div>
              <BottomTerminal />
            </>
          ) : activeWorkspaceView === 'todo' ? (
            <TodoProjectView
              project={selectedTodoProject}
              tasks={selectedTodoTasks}
              onNewTask={openNewTodoTask}
              onEditTask={openTodoTask}
              onOpenSettings={() => setTodoProjectSettingsOpen(true)}
            />
          ) : selected && activeTab && layoutForSession ? (
            <>
              <TerminalView
                key={selected.id}
                session={selected}
                activeTab={activeTab}
                terminalLayout={layoutForSession}
                onSelectTab={(tabId) => selectTab(selected.id, tabId)}
                onAddTab={() => addTab(selected.id)}
                onTabRenameStart={cancelTerminalFocus}
                onRenameTab={(tabId, name) => renameTab(selected.id, tabId, name)}
                onCloseTab={(tabId) => closeTab(selected.id, tabId)}
                onSplitPane={(terminalId, side) => splitTerminalPane(selected.id, activeTab.id, terminalId, side)}
                onLayoutResize={(splitId, ratio) => resizeTerminalLayout(selected.id, activeTab.id, splitId, ratio)}
                onPaneOrderChange={(terminalIds) => reorderTerminalPanes(selected.id, activeTab.id, terminalIds)}
                onClosePane={(terminalId) => closeTerminalPane(selected.id, activeTab.id, terminalId)}
                onPaneFocus={(terminalId) => {
                  focusedTerminalIdRef.current = terminalId
                  setFocusedTerminalId(terminalId)
                }}
                onPaneTitleChange={(terminalId, title) =>
                  renameTerminalPane(selected.id, activeTab.id, terminalId, title)
                }
              />
              {openFilePath !== undefined && terminalFileRoot && terminalFileRootId && (
                // Layered over the terminals so they stay mounted at their size. Its key must differ
                // from the terminal view's: siblings that share one leave the previous session's
                // terminals mounted after a switch.
                <FileViewer
                  key={`viewer:${terminalFileRootId}`}
                  session={selected}
                  root={terminalFileRoot}
                  path={openFilePath}
                  onOpenFile={(path) => openFileAction(terminalFileRootId, path)}
                  onClose={() => closeOpenFile(selected.id, terminalFileRootId)}
                />
              )}
              <SessionGitGraph
                sessionId={selected.id}
                terminalIds={layoutForSession.panes.map((pane) => pane.terminalId)}
                filePath={openFilePath}
              />
            </>
          ) : (
            <EmptyState onNewSession={() => openNewSession()} />
          )}
        </main>

        {ready && activeWorkspaceView === 'sessions' && selected && <FileTreePanel session={selected} root={terminalFileRoot} openInTerminal={activeTab && activeTerminalId
            ? (folder) => openTerminalInFolder(selected.id, activeTab.id, activeTerminalId, folder)
            : undefined} />}
        {ready && inboxRoot && <InboxSidebar session={inboxRoot} threadId={selectedInboxThreadId ?? undefined} />}
        {/* Over everything below the title bar: both sidebars and the conversation. */}
        {ready && activeWorkspaceView === 'inbox' && <FloatingTerminal />}

        <SettingsDialog terminalIds={layoutForSession?.panes.map((pane) => pane.terminalId) ?? []} />
        <OpenCodeConfigDialog />

        <AddSessionDialog
          open={newSessionOpen}
          onOpenChange={setNewSessionOpen}
        />
        <NewTodoProjectDialog
          open={newTodoProjectOpen}
          onOpenChange={setNewTodoProjectOpen}
        />
        {selectedTodoProject && (
          <>
            <TodoProjectSettingsDialog
              project={selectedTodoProject}
              open={todoProjectSettingsOpen}
              onOpenChange={setTodoProjectSettingsOpen}
            />
            <TodoTaskDialog
              project={selectedTodoProject}
              task={selectedTodoTask}
              defaultColumnId={
                todoTaskDialogColumnId ?? selectedTodoProject.columns[0]?.id ?? 'todo'
              }
              open={todoTaskDialogOpen}
              onOpenChange={setTodoTaskDialogOpen}
            />
            <TodoSearch
              open={todoSearchOpen && activeWorkspaceView === 'todo'}
              onOpenChange={setTodoSearchOpen}
              project={selectedTodoProject}
              tasks={selectedTodoTasks}
              onSelectTask={openTodoTask}
            />
          </>
        )}
        <SessionSwitcher open={sessionSwitcherOpen} onOpenChange={setSessionSwitcherOpen} />
        <InboxThreadSwitcher open={threadSwitcherOpen} onOpenChange={setThreadSwitcherOpen} />
        {inboxRoot && inboxFilePlace && (
          <InboxFilePicker
            open={filePickerOpen}
            onOpenChange={setFilePickerOpen}
            place={inboxFilePlace}
            rootId={inboxRoot.id}
            project={inboxRoot.name}
          />
        )}
        <InboxSearchDialog open={inboxSearchOpen} onOpenChange={setInboxSearchOpen} />
      </div>
      <Toaster />
      <SandboxBringBackDialog />
    </div>
  )
}
