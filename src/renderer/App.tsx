import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Terminal } from 'lucide-react'
import { FileViewer } from '@/components/FileViewer'
import { cn } from '@/lib/utils'
import { BottomTerminal } from '@/components/inbox/BottomTerminal'
import { TerminalOverlay } from '@/components/inbox/TerminalOverlay'
import { TerminalTitleButton } from '@/components/inbox/TerminalTitleButton'
import { useTerminalPlace } from '@/store/terminal-place'
import { InboxChangeViewer, InboxSidebar } from '@/components/inbox/InboxChanges'
import { GitGraphView } from '@/components/inbox/GitGraphView'
import { InboxTerminalGitGraph } from '@/components/inbox/InboxTerminalGitGraph'
import { NewTodoProjectDialog } from '@/components/NewTodoProjectDialog'
import { Sidebar } from '@/components/Sidebar'
import { InboxThreadSwitcher } from '@/components/inbox/InboxThreadSwitcher'
import { InboxFilePicker } from '@/components/inbox/InboxFilePicker'
import { inTerminal } from '@/lib/inbox-file-picker'
import { TitleBar } from '@/components/TitleBar'
import { WslResourceMeter } from '@/components/WslResourceMeter'
import { getTerminalSettings, subscribeTerminalSettings } from '@/terminal/terminal-settings'
import { WorkspaceNavigation } from '@/components/WorkspaceNavigation'
import { TodoProjectView } from '@/components/TodoProjectView'
import { InboxThreadView } from '@/components/InboxThreadView'
import { BesideFilePane } from '@/components/inbox/BesideFilePane'
import { SettingsDialog } from '@/components/SettingsDialog'
import { FancyBackground } from '@/components/FancyBackground'
import { OpenCodeConfigDialog } from '@/components/inbox/OpenCodeConfigDialog'
import { TodoSearch } from '@/components/TodoSearch'
import { TodoProjectSettingsDialog } from '@/components/TodoProjectSettingsDialog'
import { TodoTaskDialog } from '@/components/TodoTaskDialog'
import { InboxSearchDialog } from '@/components/inbox/InboxSearchDialog'
import { isShortcut, sendShortcuts } from '@/store/shortcuts'
import { startAlerts } from '@/lib/alert-controller'
import { startToasts } from '@/lib/toast-controller'
import { startDesktopToasts } from '@/lib/desktop-toasts'
import { ImageViewer } from '@/components/images/ImageViewer'
import { Toaster } from '@/components/Toaster'
import { SandboxBringBackDialog } from '@/components/inbox/SandboxBringBack'
import { useInboxBrowser } from '@/store/inbox-browser'
import { useWorkspace } from '@/store/workspace'
import { useInboxView } from '@/store/inbox-view'
import { useFancyBackgroundOn } from '@/store/fancy-mode'
import type { TodoTask } from '@shared/types'
import { useInboxChat } from '@/store/inbox-chat'
import { useInboxLock, useInboxRoot } from '@/lib/inbox-root'
import { useInboxTerminal } from '@/store/inbox-terminal'
import { toggleInboxSidebar, useInboxChanges } from '@/store/inbox-changes'
import { useTerminalGitGraph } from '@/store/terminal-git-graph'
import { focusInboxComposerWhenReady, requestInboxComposerFocus } from '@/lib/inbox-composer-focus'
import { conversationMinWidth, panelSqueezedOut, useInboxRoom } from '@/store/inbox-room'

export function App(): JSX.Element {
  const init = useWorkspace((state) => state.init)
  const ready = useWorkspace((state) => state.ready)
  const todoProjects = useWorkspace((state) => state.todoProjects)
  const todoTasks = useWorkspace((state) => state.todoTasks)
  const fancyBackground = useFancyBackgroundOn()
  const openFiles = useWorkspace((state) => state.openFiles)
  const openFileAction = useWorkspace((state) => state.openFile)
  const opencodeConfigOpen = useWorkspace((state) => state.opencodeConfigDialog.open)
  const closeFileAction = useWorkspace((state) => state.closeFile)
  const selectedTodoProjectId = useWorkspace((state) => state.selectedTodoProjectId)
  const activeWorkspaceView = useWorkspace((state) => state.activeWorkspaceView)
  const isWindows = useWorkspace((state) => state.platform?.isWindows === true)
  const [resourceMeter, setResourceMeter] = useState(() => getTerminalSettings().wslResourceMeter)
  useEffect(() => subscribeTerminalSettings(() => setResourceMeter(getTerminalSettings().wslResourceMeter)), [])
  const [newTodoProjectOpen, setNewTodoProjectOpen] = useState(false)
  const [todoProjectSettingsOpen, setTodoProjectSettingsOpen] = useState(false)
  const [todoTaskDialogOpen, setTodoTaskDialogOpen] = useState(false)
  const [todoTaskDialogTaskId, setTodoTaskDialogTaskId] = useState<string | null>(null)
  const [todoTaskDialogColumnId, setTodoTaskDialogColumnId] = useState<string | null>(null)
  const [threadSwitcherOpen, setThreadSwitcherOpen] = useState(false)
  const [filePickerOpen, setFilePickerOpen] = useState(false)
  const [inboxSearchOpen, setInboxSearchOpen] = useState(false)
  const [todoSearchOpen, setTodoSearchOpen] = useState(false)
  useEffect(() => useInboxChat.getState().init(), [])
  // The main process keeps the thread list's previews only while their line is on; it is told at start and on each
  // change, wherever the app is, so a turn that ends meanwhile still updates its thread's (and off deletes them).
  const inboxPreviews = useInboxView((s) => s.previews)
  useEffect(() => {
    void window.api.inbox.previews({ enabled: inboxPreviews, ids: [] }).catch(() => undefined)
  }, [inboxPreviews])
  useEffect(() => useInboxTerminal.getState().init(), [])
  useEffect(() => startAlerts(), [])
  useEffect(() => startToasts(), [])
  useEffect(() => startDesktopToasts(), [])

  useEffect(() => {
    void init()
  }, [init])

  // Ctrl+O switches between threads.
  useEffect(() => {
    if (activeWorkspaceView !== 'inbox') return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        !isShortcut(event, 'switcher') ||
        threadSwitcherOpen ||
        filePickerOpen ||
        inboxSearchOpen ||
        todoSearchOpen ||
        newTodoProjectOpen ||
        todoProjectSettingsOpen ||
        todoTaskDialogOpen ||
        opencodeConfigOpen
      ) {
        return
      }

      event.preventDefault()
      event.stopPropagation()
      setThreadSwitcherOpen(true)
    }

    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [
    activeWorkspaceView,
    filePickerOpen,
    inboxSearchOpen,
    threadSwitcherOpen,
    newTodoProjectOpen,
    opencodeConfigOpen,
    todoProjectSettingsOpen,
    todoSearchOpen,
    todoTaskDialogOpen
  ])

  // Ctrl+Shift+F searches the text of every Inbox thread.
  useEffect(() => {
    if (activeWorkspaceView !== 'inbox') return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        !isShortcut(event, 'search-threads') ||
        inboxSearchOpen ||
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
  }, [activeWorkspaceView, inboxSearchOpen, opencodeConfigOpen])

  const todoSearchAvailable = activeWorkspaceView === 'todo' && selectedTodoProjectId !== null
  useEffect(() => {
    if (!todoSearchAvailable) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        !isShortcut(event, 'find') ||
        todoSearchOpen ||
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
    newTodoProjectOpen,
    opencodeConfigOpen,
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
        !isShortcut(event, 'new-task') ||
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

  const selectedTodoProject =
    todoProjects.find((project) => project.id === selectedTodoProjectId) ?? null
  const selectedTodoTasks = selectedTodoProject
    ? todoTasks.filter((task) => task.todoProjectId === selectedTodoProject.id)
    : []
  const selectedTodoTask =
    todoTasks.find((task) => task.id === todoTaskDialogTaskId) ?? null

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

  // The Inbox shows the files of the open thread's folder, or of the folder the new thread starts in.
  // The MDE browser's allowed hosts decide where a clicked link opens, so they are read up front.
  useEffect(() => useInboxBrowser.getState().init(), [])
  const inboxLock = useInboxLock()
  const inboxThreads = useWorkspace((state) => state.inboxThreads)
  const selectedInboxThreadId = useWorkspace((state) => state.selectedInboxThreadId)
  const inboxRoot = useInboxRoot()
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

  // The main process catches some shortcuts itself (F9 and the like below), so it has to know the keys that were changed.
  useEffect(sendShortcuts, [])
  // F9 puts the keyboard in the message box from anywhere in the Inbox: a terminal or a browser page included, so
  // the main process catches the key. Pressed in the box, it goes to the terminal instead, while one is on screen. What lies over the conversation (a file, a diff, a Git graph) is closed so the
  // box can be seen; an open dialog keeps the keyboard.
  const inboxRootId = inboxRoot?.id ?? null
  const composerKeyActive = ready && activeWorkspaceView === 'inbox' && !inboxLock
  useEffect(() => {
    if (!composerKeyActive) return
    const api = window.api.inboxComposerKey
    void api.setActive(true)
    const stop = api.onFocus(() => {
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return
      // From the message box, F9 goes over to the terminal while one is on screen; from anywhere else, to the box.
      if (document.activeElement?.closest('[data-testid="chat-input"]') && useInboxTerminal.getState().focusShown()) return
      useTerminalPlace.getState().uncover()
      // A file beside the conversation leaves the box in view, so it stays open.
      const files = useWorkspace.getState()
      if (inboxRootId && files.openFiles[inboxRootId] !== undefined && !files.besideFiles[inboxRootId]) files.closeFile(inboxRootId)
      const changes = useInboxChanges.getState()
      if (changes.selectedPath) changes.closeFile()
      if (changes.graphThreadId) changes.closeGraph()
      useTerminalGitGraph.getState().close()
      // After the covers are gone, so nothing hands the keyboard elsewhere as it closes.
      requestAnimationFrame(requestInboxComposerFocus)
    })
    // F10 shows or hides the right-hand sidebar, like the button at the bottom of the activity bar.
    const stopSidebar = api.onSidebarToggle(() => {
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return
      if (inboxRootId) toggleInboxSidebar()
    })
    return () => {
      stop()
      stopSidebar()
      void api.setActive(false)
    }
  }, [composerKeyActive, inboxRootId])
  // F7 and F8 open To Do and the Inbox, like the title bar's buttons, from anywhere in the window: the main process
  // catches them so a terminal or a browser page never sees them. The view that had the keyboard is gone, so in the
  // Inbox it goes to the message box. An open dialog keeps the keyboard and the view.
  useEffect(() => {
    if (!ready) return
    const api = window.api.workspaceViewKey
    void api.setActive(true)
    let stopFocus: (() => void) | undefined
    const stop = api.onSelect((view) => {
      if (view !== 'todo' && view !== 'inbox') return
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return
      stopFocus?.()
      stopFocus = undefined
      const workspace = useWorkspace.getState()
      if (workspace.activeWorkspaceView === view) return
      workspace.setWorkspaceView(view)
      if (view === 'inbox') stopFocus = focusInboxComposerWhenReady()
    })
    return () => {
      stop()
      stopFocus?.()
      void api.setActive(false)
    }
  }, [ready])
  useEffect(() => {
    if (!filePickerAvailable) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        !isShortcut(event, 'go-to-file') ||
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
  const mainRef = useRef<HTMLElement>(null)
  // The Inbox in a narrow window (see store/inbox-room.ts): the row's width less its fixed icon columns decides
  // whether the right sidebar's panel fits and how narrow the conversation may get.
  const threadListHidden = useInboxView((s) => s.threadListHidden)
  const fileTreeCollapsed = useWorkspace((s) => s.fileTreeCollapsed)
  const inboxRoom = useInboxRoom()
  const inboxPanelShown = !fileTreeCollapsed && !panelSqueezedOut(inboxRoom)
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

  return (
    // Isolated, so the fancy background (a negative z-index) lands above this color and below every panel.
    <div className="relative isolate flex h-full w-full flex-col overflow-hidden bg-bg" data-fancy-bg={fancyBackground || undefined}>
      <FancyBackground />
      <TitleBar
        icon={<Terminal className="h-3.5 w-3.5 shrink-0 text-accent" />}
        title="MDE"
        navigation={<WorkspaceNavigation />}
      >
        {ready && <TerminalTitleButton />}
        {resourceMeter && isWindows && (
          <>
            <span aria-hidden className="mx-1.5 h-4 w-px bg-line" />
            <WslResourceMeter />
          </>
        )}
      </TitleBar>
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <Sidebar
          onNewTodoProject={() => setNewTodoProjectOpen(true)}
          onNewTodoTask={() => openNewTodoTask()}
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
              <div className="relative min-h-0 flex-1">
                {/* A file opened beside the conversation takes a column at its right; the conversation stays mounted
                    in the same place either way. */}
                <div className="flex h-full min-h-0">
                  <div className="relative h-full min-w-0 flex-1">
                    <InboxThreadView />
                  </div>
                  {inboxFileViewer?.beside && <BesideFilePane>{inboxFileViewer.viewer}</BesideFilePane>}
                </div>
                {selectedInboxThreadId && <InboxChangeViewer threadId={selectedInboxThreadId} />}
                {selectedInboxThreadId && <GitGraphView threadId={selectedInboxThreadId} />}
                <InboxTerminalGitGraph filePath={inboxOpenFilePath} />
                {inboxFileViewer && !inboxFileViewer.beside && inboxFileViewer.viewer}
              </div>
              <BottomTerminal />
            </>
          ) : (
            <>
              <TodoProjectView
                project={selectedTodoProject}
                tasks={selectedTodoTasks}
                onNewTask={openNewTodoTask}
                onEditTask={openTodoTask}
                onOpenSettings={() => setTodoProjectSettingsOpen(true)}
              />
              <InboxTerminalGitGraph backLabel="To Do" />
            </>
          )}
        </main>

        {ready && inboxRoot && <InboxSidebar session={inboxRoot} threadId={selectedInboxThreadId ?? undefined} />}
        {/* Over everything below the title bar, in every view. */}
        {ready && <TerminalOverlay />}

        <SettingsDialog />
        <OpenCodeConfigDialog />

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
      <ImageViewer />
      <SandboxBringBackDialog />
    </div>
  )
}
