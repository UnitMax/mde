import { create } from 'zustand'
import type { PlatformInfo, WorkspaceData } from '@shared/ipc'
import type {
  Distro,
  InboxThread,
  NewTodoProject,
  NewTodoTask,
  NewSession,
  TodoProject,
  TodoTask,
  PersistedTerminalLayout,
  PtyDirectoryUpdate,
  PtyExitInfo,
  PtyStatus,
  Session,
  SessionColor,
  SessionIcon,
} from '@shared/types'
import { fileRootTerminalId } from '@/lib/file-root'
import { disposeSession } from '@/terminal/sessions'
import { isInboxThreadUnread } from '@/lib/inbox'
import { getWorkspaceNavigation, saveWorkspaceNavigation, type WorkspaceView } from '@/lib/workspace-navigation'

let eventBridgeReady = false

export type { WorkspaceView } from '@/lib/workspace-navigation'

export type SettingsSection =
  | 'appearance'
  | 'voice'
  | 'notifications'
  | 'shortcuts'
  | 'inbox'
  | 'terminal'
  | 'browser'
  | 'opencode'
  | 'mcp'
  | 'sandboxes'
  | 'about'

export interface SettingsDialogState {
  open: boolean
  section: SettingsSection
}

/** Newest activity first, matching the main process order. */
function sortInboxThreads(threads: InboxThread[]): InboxThread[] {
  return [...threads].sort(
    (a, b) => b.lastActivityAt - a.lastActivityAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)
  )
}

function withInboxThread(threads: readonly InboxThread[], thread: InboxThread): InboxThread[] {
  return sortInboxThreads([...threads.filter((item) => item.id !== thread.id), thread])
}

function withBeside(besideFiles: Record<string, true>, rootId: string, beside: boolean): Record<string, true> {
  if (beside === Boolean(besideFiles[rootId])) return besideFiles
  const next = { ...besideFiles }
  if (beside) next[rootId] = true
  else delete next[rootId]
  return next
}

function belongsToSession(runtimeId: string, sessionId: string): boolean {
  return runtimeId === sessionId || runtimeId.startsWith(`${sessionId}:`)
}

interface WorkspaceState {
  todoProjects: TodoProject[]
  todoTasks: TodoTask[]
  sessions: Session[]
  selectedSessionId: string | null
  selectedTodoProjectId: string | null
  activeWorkspaceView: WorkspaceView
  statuses: Record<string, PtyStatus>
  terminalDirectories: Record<string, string>
  exits: Record<string, PtyExitInfo>
  /** MDE's own record of OpenCode threads, newest activity first. */
  inboxThreads: InboxThread[]
  selectedInboxThreadId: string | null
  /** When something new last happened in a thread being read, by thread; drives a brief cue. */
  inboxCues: Record<string, number>
  settingsDialog: SettingsDialogState
  /** The OpenCode configuration editor, opened from Settings → OpenCode. */
  /** `returnTo`: the Settings section that opened the editor, which closing it opens again. */
  opencodeConfigDialog: { open: boolean; returnTo?: SettingsSection }
  platform: PlatformInfo | null
  wslAvailable: boolean
  distros: Distro[]
  sidebarCollapsed: boolean
  fileTreeCollapsed: boolean
  /** File open in the viewer per session, relative to the session root. */
  openFiles: Record<string, string>
  /** The replaceable preview belongs to the root, independently of which tab is active. */
  fileTabs: Record<string, { paths: string[]; preview: string | null }>
  /** The Inbox roots whose open file stands beside the conversation instead of over it. */
  besideFiles: Record<string, true>
  ready: boolean

  init: () => Promise<void>
  selectSession: (id: string | null) => void
  setWorkspaceView: (view: WorkspaceView) => void
  selectTodoProject: (id: string) => void
  toggleSidebar: () => void
  toggleFileTree: () => void
  /**
   * Shows a file in the viewer. `beside` puts it next to the Inbox conversation (true) or over it (false); left out,
   * the viewer keeps the place it has, and a viewer that was closed opens over the conversation.
   */
  openFile: (rootId: string, path: string, beside?: boolean, retain?: boolean) => void
  /** Moves the open file beside the Inbox conversation or back over it. */
  placeFile: (rootId: string, beside: boolean) => void
  closeFile: (rootId: string, path?: string) => void

  addTodoProject: (input: NewTodoProject) => Promise<TodoProject>
  renameTodoProject: (id: string, name: string) => Promise<void>
  updateTodoProject: (
    id: string,
    patch: Partial<Pick<TodoProject, 'name'>> & { shorthand?: string }
  ) => Promise<TodoProject | null>
  removeTodoProject: (id: string) => Promise<void>

  addTodoTask: (input: NewTodoTask) => Promise<TodoTask>
  updateTodoTask: (
    id: string,
    patch: Partial<Pick<TodoTask, 'title' | 'description' | 'columnId'>>
  ) => Promise<TodoTask | null>
  moveTodoTask: (id: string, columnId: string, beforeId: string | null) => Promise<boolean>
  removeTodoTask: (id: string) => Promise<void>

  addSession: (input: NewSession) => Promise<Session>
  duplicateSession: (id: string) => Promise<Session | null>
  addTab: (sessionId: string) => Promise<Session | null>
  selectTab: (sessionId: string, tabId: string) => Promise<Session | null>
  renameTab: (sessionId: string, tabId: string, name: string) => Promise<Session | null>
  updateTabLayout: (sessionId: string, tabId: string, layout: PersistedTerminalLayout) => Promise<Session | null>
  removeTab: (sessionId: string, tabId: string) => Promise<Session | null>
  renameSession: (id: string, name: string) => Promise<void>
  setSessionColor: (id: string, color: SessionColor) => Promise<void>
  setSessionIcon: (id: string, icon: SessionIcon | null) => Promise<void>
  reorderSession: (id: string, beforeId: string | null) => Promise<void>
  removeSession: (id: string) => Promise<void>

  setStatus: (id: string, status: PtyStatus) => void
  setTerminalDirectory: (update: PtyDirectoryUpdate) => void
  noteExit: (info: PtyExitInfo) => void
  clearExit: (id: string) => void
  openSettings: (section?: SettingsSection) => void
  closeSettings: () => void
  openOpenCodeConfig: (returnTo?: SettingsSection) => void
  closeOpenCodeConfig: () => void
  selectInboxThread: (id: string | null) => void
  setInboxThreadRead: (id: string, read: boolean) => Promise<void>
  /** Counts the open thread as read; called when the person clicks or types in it. */
  markOpenInboxThreadSeen: () => void
  setInboxThreadArchived: (id: string, archived: boolean) => Promise<void>
  setInboxThreadPinned: (id: string, pinned: boolean) => Promise<void>
  /** Snoozes a thread until `until`, or brings it back now with null. */
  setInboxThreadSnoozed: (id: string, until: number | null) => Promise<void>
  setInboxThreadCustomTitle: (id: string, customTitle: string | null) => Promise<void>
  /** Removes a thread from the Inbox; with `removeWorktree`, its Git worktree goes too, or nothing does. */
  removeInboxThread: (id: string, options?: { removeWorktree?: boolean }) => Promise<void>
  /** Drops threads main already deleted (with their sandbox) from the list. */
  forgetInboxThreads: (ids: string[]) => void
  /** Applies a thread pushed by the main process. */
  upsertInboxThread: (thread: InboxThread) => void
  refreshDistros: () => Promise<void>
}

export const useWorkspace = create<WorkspaceState>((set, get) => ({
  todoProjects: [],
  todoTasks: [],
  sessions: [],
  selectedSessionId: null,
  selectedTodoProjectId: null,
  activeWorkspaceView: 'sessions',
  statuses: {},
  terminalDirectories: {},
  exits: {},
  inboxThreads: [],
  selectedInboxThreadId: null,
  inboxCues: {},
  settingsDialog: { open: false, section: 'appearance' },
  opencodeConfigDialog: { open: false },
  platform: null,
  wslAvailable: false,
  distros: [],
  sidebarCollapsed: false,
  fileTreeCollapsed: false,
  openFiles: {},
  fileTabs: {},
  besideFiles: {},
  ready: false,

  init: async () => {
    // React StrictMode may run the mount effect more than once in development.
    // These are process-lifetime push subscriptions, so install them once.
    if (!eventBridgeReady) {
      eventBridgeReady = true
      window.api.pty.onExit((info) => get().noteExit(info))
      window.api.pty.onDirectory((update) => get().setTerminalDirectory(update))
      window.api.inbox.onChanged((thread) => get().upsertInboxThread(thread))
    }

    const [
      platform,
      workspace,
      statuses,
      directories,
      wslAvailable,
      inboxThreads
    ] = await Promise.all([
      window.api.platform.info(),
      window.api.workspace.list(),
      window.api.pty.statuses(),
      window.api.pty.directories(),
      window.api.wsl.available(),
      // A local file read; the inbox must never hold up the rest of the workspace.
      window.api.inbox.list().catch(() => [] as InboxThread[])
    ])

    const { todoProjects, todoTasks, sessions } = workspace as WorkspaceData
    const navigation = getWorkspaceNavigation()
    // Pushes that arrived during startup are newer than the listed snapshot.
    const currentInboxThreads = get().inboxThreads.reduce(withInboxThread, sortInboxThreads(inboxThreads))
    set({
      platform,
      todoProjects,
      todoTasks,
      sessions,
      statuses,
      // The event bridge may receive a report while these startup requests
      // are in flight. Preserve that newer event over the initial snapshot.
      terminalDirectories: { ...directories, ...get().terminalDirectories },
      inboxThreads: currentInboxThreads,
      wslAvailable,
      selectedSessionId: null,
      selectedTodoProjectId: todoProjects[0]?.id ?? null,
      activeWorkspaceView: navigation.view,
      selectedInboxThreadId: currentInboxThreads.some((thread) => thread.id === navigation.selectedInboxThreadId)
        ? navigation.selectedInboxThreadId
        : null,
      ready: true
    })

    if (wslAvailable) void get().refreshDistros()
  },

  selectSession: (id) => set({ selectedSessionId: id, ...(id ? { activeWorkspaceView: 'sessions' as const } : {}) }),

  setWorkspaceView: (view) => {
    set((state) => ({
      activeWorkspaceView: view,
      ...(view === 'todo' && !state.todoProjects.some(
        (project) => project.id === state.selectedTodoProjectId
      )
        ? { selectedTodoProjectId: state.todoProjects[0]?.id ?? null }
        : {})
    }))
    if (view === 'inbox') {
      const { inboxThreads, selectedInboxThreadId } = get()
      const thread = inboxThreads.find((item) => item.id === selectedInboxThreadId)
      if (thread && thread.lastActivityAt > thread.readAt) void get().setInboxThreadRead(thread.id, true)
    }
  },

  selectTodoProject: (id) =>
    set((state) =>
      state.todoProjects.some((project) => project.id === id)
        ? { selectedTodoProjectId: id, activeWorkspaceView: 'todo' }
        : {}
    ),

  toggleSidebar: () => set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),
  toggleFileTree: () => set((state) => ({ fileTreeCollapsed: !state.fileTreeCollapsed })),
  openFile: (rootId, path, beside, retain = beside === true) =>
    set((state) => {
      const current = state.openFiles[rootId]
      const tabs = current === undefined ? undefined : state.fileTabs[rootId]
      const paths = tabs?.paths ?? (current ? [current] : [])
      const preview = tabs ? tabs.preview : current ?? null
      const existing = paths.includes(path)
      // Selecting a tab only changes focus. Opening a new retained tab keeps the previous preview too.
      const next = existing ? paths : [...paths.filter(item => retain || item !== preview), path]
      const nextPreview = existing ? (retain && preview === path ? null : preview) : (retain ? null : path)
      return {
        openFiles: { ...state.openFiles, [rootId]: path },
        fileTabs: { ...state.fileTabs, [rootId]: { paths: next, preview: nextPreview } },
        ...(beside === undefined ? {} : { besideFiles: withBeside(state.besideFiles, rootId, beside) }),
      }
    }),
  placeFile: (rootId, beside) =>
    set((state) => rootId in state.openFiles && beside !== Boolean(state.besideFiles[rootId])
      ? { besideFiles: withBeside(state.besideFiles, rootId, beside) }
      : {}),
  closeFile: (rootId, path) =>
    set((state) => {
      const current = state.openFiles[rootId]
      if (current === undefined) return {}
      const openFiles = { ...state.openFiles }
      const fileTabs = { ...state.fileTabs }
      if (path !== undefined) {
        const tabs = fileTabs[rootId]
        if (!tabs && current !== path) return {}
        const paths = tabs?.paths ?? [current]
        const remaining = paths.filter(item => item !== path)
        fileTabs[rootId] = {
          paths: remaining,
          preview: tabs && tabs.preview !== path ? tabs.preview : null,
        }
        if (path !== current) return { fileTabs }
        if (remaining.length) {
          openFiles[rootId] = remaining[paths.indexOf(path)] ?? remaining[remaining.length - 1]!
          return { openFiles, fileTabs }
        }
      }
      delete openFiles[rootId]
      delete fileTabs[rootId]
      return { openFiles, fileTabs, besideFiles: withBeside(state.besideFiles, rootId, false) }
    }),

  addTodoProject: async (input) => {
    const project = await window.api.todoProjects.create(input)
    set((state) => ({
      todoProjects: [...state.todoProjects, project],
      selectedTodoProjectId: project.id,
      activeWorkspaceView: 'todo'
    }))
    return project
  },

  renameTodoProject: async (id, name) => {
    await get().updateTodoProject(id, { name })
  },

  updateTodoProject: async (id, patch) => {
    const updated = await window.api.todoProjects.update({ id, patch })
    if (!updated) return null
    set((state) => ({
      todoProjects: state.todoProjects.map((project) => project.id === id ? updated : project)
    }))
    return updated
  },

  removeTodoProject: async (id) => {
    await window.api.todoProjects.remove(id)
    set((state) => {
      const removedIndex = state.todoProjects.findIndex((project) => project.id === id)
      const todoProjects = state.todoProjects.filter((project) => project.id !== id)
      const selectedTodoProjectId = state.selectedTodoProjectId === id
        ? todoProjects[Math.min(removedIndex, todoProjects.length - 1)]?.id ?? null
        : state.selectedTodoProjectId
      return {
        todoProjects,
        todoTasks: state.todoTasks.filter((task) => task.todoProjectId !== id),
        selectedTodoProjectId,
      }
    })
  },

  addTodoTask: async (input) => {
    const task = await window.api.todoTasks.create(input)
    set((state) => ({
      todoTasks: [...state.todoTasks, task],
      todoProjects: state.todoProjects.map((project) =>
        project.id === task.todoProjectId && project.nextTaskNumber <= task.number
          ? { ...project, nextTaskNumber: task.number + 1 }
          : project
      )
    }))
    return task
  },

  updateTodoTask: async (id, patch) => {
    const updated = await window.api.todoTasks.update({ id, patch })
    if (!updated) return null
    set((state) => {
      const todoTasks = state.todoTasks.filter((task) => task.id !== id)
      const existingIndex = state.todoTasks.findIndex((task) => task.id === id)
      const existing = state.todoTasks[existingIndex]
      if (existing?.columnId === updated.columnId) todoTasks.splice(existingIndex, 0, updated)
      else todoTasks.push(updated)
      return { todoTasks }
    })
    return updated
  },

  moveTodoTask: async (id, columnId, beforeId) => {
    const todoTasks = await window.api.todoTasks.move({ id, columnId, beforeId })
    if (!todoTasks) return false
    set({ todoTasks })
    return true
  },

  removeTodoTask: async (id) => {
    await window.api.todoTasks.remove(id)
    set((state) => ({ todoTasks: state.todoTasks.filter((task) => task.id !== id) }))
  },

  addSession: async (input) => {
    const session = await window.api.sessions.create(input)
    set((state) => ({
      sessions: [...state.sessions, session],
      selectedSessionId: session.id,
      activeWorkspaceView: 'sessions'
    }))
    return session
  },

  duplicateSession: async (id) => {
    const session = await window.api.sessions.duplicate(id)
    if (!session) return null
    set((state) => ({
      sessions: [...state.sessions, session],
      selectedSessionId: session.id,
      activeWorkspaceView: 'sessions'
    }))
    return session
  },

  addTab: async (sessionId) => {
    const updated = await window.api.tabs.create({ sessionId })
    if (!updated) return null
    set((state) => ({ sessions: state.sessions.map((session) => session.id === updated.id ? updated : session) }))
    return updated
  },

  selectTab: async (sessionId, tabId) => {
    const updated = await window.api.tabs.select({ sessionId, tabId })
    if (!updated) return null
    set((state) => ({ sessions: state.sessions.map((session) => session.id === updated.id ? updated : session) }))
    return updated
  },

  renameTab: async (sessionId, tabId, name) => {
    const updated = await window.api.tabs.update({ sessionId, tabId, patch: { name } })
    if (!updated) return null
    set((state) => ({ sessions: state.sessions.map((session) => session.id === updated.id ? updated : session) }))
    return updated
  },

  updateTabLayout: async (sessionId, tabId, layout) => {
    const updated = await window.api.tabs.update({ sessionId, tabId, patch: { layout } })
    if (!updated) return null
    set((state) => ({ sessions: state.sessions.map((session) => session.id === updated.id ? updated : session) }))
    return updated
  },

  removeTab: async (sessionId, tabId) => {
    const updated = await window.api.tabs.remove({ sessionId, tabId })
    if (!updated) return null
    set((state) => ({ sessions: state.sessions.map((session) => session.id === updated.id ? updated : session) }))
    return updated
  },

  renameSession: async (id, name) => {
    const updated = await window.api.sessions.update({ id, patch: { name } })
    if (!updated) return
    set((state) => ({ sessions: state.sessions.map((session) => (session.id === id ? updated : session)) }))
  },

  setSessionColor: async (id, color) => {
    const updated = await window.api.sessions.update({ id, patch: { color } })
    if (!updated) return
    set((state) => ({ sessions: state.sessions.map((session) => (session.id === id ? updated : session)) }))
  },

  setSessionIcon: async (id, icon) => {
    const updated = await window.api.sessions.update({ id, patch: { icon } })
    if (!updated) return
    set((state) => ({ sessions: state.sessions.map((session) => (session.id === id ? updated : session)) }))
  },

  reorderSession: async (id, beforeId) => {
    const sessions = await window.api.sessions.reorder({ id, beforeId })
    if (!sessions) return
    set({ sessions })
  },

  removeSession: async (id) => {
    await window.api.sessions.remove(id)
    disposeSession(id)
    set((state) => {
      const statuses = { ...state.statuses }
      const terminalDirectories = { ...state.terminalDirectories }
      const exits = { ...state.exits }
      Object.keys(statuses).filter((runtimeId) => belongsToSession(runtimeId, id)).forEach((runtimeId) => delete statuses[runtimeId])
      Object.keys(terminalDirectories).filter((runtimeId) => belongsToSession(runtimeId, id)).forEach((runtimeId) => delete terminalDirectories[runtimeId])
      Object.keys(exits).filter((runtimeId) => belongsToSession(runtimeId, id)).forEach((runtimeId) => delete exits[runtimeId])
      const openFiles = { ...state.openFiles }
      const fileTabs = { ...state.fileTabs }
      Object.keys(openFiles)
        .filter((key) => belongsToSession(fileRootTerminalId(key) ?? key, id))
        .forEach((key) => {
          delete openFiles[key]
          delete fileTabs[key]
        })
      return {
        openFiles,
        fileTabs,
        sessions: state.sessions.filter((session) => session.id !== id),
        selectedSessionId: state.selectedSessionId === id ? null : state.selectedSessionId,
        statuses,
        terminalDirectories,
        exits,
      }
    })
  },

  setStatus: (id, status) =>
    set((state) => ({
      statuses: { ...state.statuses, [id]: status },
      fileTabs: status === 'none'
        ? Object.fromEntries(Object.entries(state.fileTabs).filter(([key]) => fileRootTerminalId(key) !== id))
        : state.fileTabs,
      openFiles: status === 'none'
        ? Object.fromEntries(Object.entries(state.openFiles).filter(([key]) => fileRootTerminalId(key) !== id))
        : state.openFiles,
    })),

  setTerminalDirectory: (update) =>
    set((state) => {
      const terminalDirectories = { ...state.terminalDirectories }
      if (update.directory === null) delete terminalDirectories[update.terminalId]
      else terminalDirectories[update.terminalId] = update.directory
      return { terminalDirectories }
    }),

  noteExit: (info) =>
    set((state) => ({
      statuses: { ...state.statuses, [info.terminalId]: 'exited' },
      exits: { ...state.exits, [info.terminalId]: info },
    })),

  clearExit: (id) =>
    set((state) => {
      const exits = { ...state.exits }
      delete exits[id]
      return { exits }
    }),

  openSettings: (section = 'appearance') => set({ settingsDialog: { open: true, section } }),

  closeSettings: () =>
    set((state) => ({ settingsDialog: { ...state.settingsDialog, open: false } })),

  openOpenCodeConfig: (returnTo) => set({ opencodeConfigDialog: returnTo ? { open: true, returnTo } : { open: true } }),

  closeOpenCodeConfig: () => set((state) => {
    const returnTo = state.opencodeConfigDialog.returnTo
    return returnTo
      ? { opencodeConfigDialog: { open: false }, settingsDialog: { open: true, section: returnTo } }
      : { opencodeConfigDialog: { open: false } }
  }),

  selectInboxThread: (id) => {
    set({ selectedInboxThreadId: id, ...(id ? { activeWorkspaceView: 'inbox' as const } : {}) })
    const thread = id ? get().inboxThreads.find((item) => item.id === id) : undefined
    if (thread && thread.lastActivityAt > thread.readAt) void get().setInboxThreadRead(thread.id, true)
  },

  setInboxThreadRead: async (id, read) => {
    const thread = await window.api.inbox.setRead({ id, read })
    if (thread) get().upsertInboxThread(thread)
  },

  markOpenInboxThreadSeen: () => {
    const { activeWorkspaceView, selectedInboxThreadId, inboxThreads } = get()
    if (activeWorkspaceView !== 'inbox' || !selectedInboxThreadId) return
    const thread = inboxThreads.find((item) => item.id === selectedInboxThreadId)
    if (thread && isInboxThreadUnread(thread)) void get().setInboxThreadRead(thread.id, true)
  },

  setInboxThreadArchived: async (id, archived) => {
    const thread = await window.api.inbox.setArchived({ id, archived })
    if (thread) get().upsertInboxThread(thread)
  },

  setInboxThreadCustomTitle: async (id, customTitle) => {
    const thread = await window.api.inbox.setCustomTitle({ id, customTitle })
    if (thread) get().upsertInboxThread(thread)
  },

  setInboxThreadPinned: async (id, pinned) => {
    const thread = await window.api.inbox.setPinned({ id, pinned })
    if (thread) get().upsertInboxThread(thread)
  },

  setInboxThreadSnoozed: async (id, until) => {
    const thread = await window.api.inbox.setSnoozed({ id, until })
    if (thread) get().upsertInboxThread(thread)
  },

  removeInboxThread: async (id, options) => {
    await window.api.inbox.remove({ id, ...(options?.removeWorktree ? { removeWorktree: true } : {}) })
    get().forgetInboxThreads([id])
  },

  forgetInboxThreads: (ids) => {
    const gone = new Set(ids)
    set((state) => ({
      inboxThreads: state.inboxThreads.filter((thread) => !gone.has(thread.id)),
      selectedInboxThreadId: state.selectedInboxThreadId && gone.has(state.selectedInboxThreadId) ? null : state.selectedInboxThreadId,
      inboxCues: Object.fromEntries(Object.entries(state.inboxCues).filter(([id]) => !gone.has(id))),
    }))
  },

  upsertInboxThread: (thread) => {
    const state = get()
    const previous = state.inboxThreads.find((item) => item.id === thread.id)
    set({ inboxThreads: withInboxThread(state.inboxThreads, thread) })
    // New activity on the thread being read stays unread until the person clicks or types in it (or opens it
    // again), so a reply that lands while they look elsewhere is not lost. It is also cued, for a moment.
    if (
      previous &&
      thread.lastActivityAt > previous.lastActivityAt &&
      state.activeWorkspaceView === 'inbox' &&
      state.selectedInboxThreadId === thread.id &&
      isInboxThreadUnread(thread) &&
      typeof document !== 'undefined' &&
      document.hasFocus()
    ) {
      set((current) => ({ inboxCues: { ...current.inboxCues, [thread.id]: Date.now() } }))
    }
  },

  refreshDistros: async () => {
    const distros = await window.api.wsl.distros()
    set({ distros })
  }
}))

useWorkspace.subscribe((state, previous) => {
  if (state.ready && (
    !previous.ready ||
    state.activeWorkspaceView !== previous.activeWorkspaceView ||
    state.selectedInboxThreadId !== previous.selectedInboxThreadId
  )) {
    saveWorkspaceNavigation({ view: state.activeWorkspaceView, selectedInboxThreadId: state.selectedInboxThreadId })
  }
})
