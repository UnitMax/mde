import { create } from 'zustand'
import type { PlatformInfo, UpdateTodoProjectRequest, UpdateTodoTaskRequest, WorkspaceData } from '@shared/ipc'
import { TODO_OPEN_COLUMN_ID, TODO_STARTED_COLUMN_ID } from '@shared/todo'
import type {
  Distro,
  InboxThread,
  NewTodoProject,
  NewTodoTask,
  TodoProject,
  TodoTask,
  PtyDirectoryUpdate,
  PtyExitInfo,
  PtyStatus,
} from '@shared/types'
import { isInboxThreadUnread } from '@/lib/inbox'
import { getWorkspaceNavigation, saveWorkspaceNavigation } from '@/lib/workspace-navigation'

let eventBridgeReady = false


export type SettingsSection =
  | 'appearance'
  | 'voice'
  | 'notifications'
  | 'shortcuts'
  | 'stored-data'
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
  /** The title of a setting to bring into view there. */
  setting?: string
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

interface WorkspaceState {
  todoProjects: TodoProject[]
  todoTasks: TodoTask[]
  selectedTodoProjectId: string | null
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
  fileTreeCollapsed: boolean
  /** File open in the viewer per Inbox thread or project, relative to its folder. */
  openFiles: Record<string, string>
  /** The replaceable preview belongs to the root, independently of which tab is active. */
  fileTabs: Record<string, { paths: string[]; preview: string | null }>
  /** The Inbox roots whose open file stands beside the conversation instead of over it. */
  besideFiles: Record<string, true>
  ready: boolean

  init: () => Promise<void>
  selectTodoProject: (id: string) => void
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
    patch: UpdateTodoProjectRequest['patch']
  ) => Promise<TodoProject | null>
  removeTodoProject: (id: string) => Promise<void>

  addTodoTask: (input: NewTodoTask) => Promise<TodoTask>
  updateTodoTask: (
    id: string,
    patch: UpdateTodoTaskRequest['patch']
  ) => Promise<TodoTask | null>
  /** The draft started from a to-do was sent: the to-do keeps the thread instead, and is in progress. */
  linkTodoThread: (draftId: string, threadId: string) => Promise<void>
  moveTodoTask: (id: string, columnId: string, beforeId: string | null) => Promise<boolean>
  removeTodoTask: (id: string) => Promise<void>

  setStatus: (id: string, status: PtyStatus) => void
  setTerminalDirectory: (update: PtyDirectoryUpdate) => void
  noteExit: (info: PtyExitInfo) => void
  clearExit: (id: string) => void
  /** `setting`: the title of a setting of that section, which is brought into view and marked for a moment. */
  openSettings: (section?: SettingsSection, setting?: string) => void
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
  /** Removes a thread from the Inbox, with its Git worktree and its OpenCode conversation when asked; it stays when one of them cannot go. */
  removeInboxThread: (id: string, options?: { removeWorktree?: boolean; deleteConversation?: boolean }) => Promise<void>
  /** Drops threads main already deleted (with their sandbox) from the list. */
  forgetInboxThreads: (ids: string[]) => void
  /** Applies a thread pushed by the main process. */
  upsertInboxThread: (thread: InboxThread) => void
  refreshDistros: () => Promise<void>
}

export const useWorkspace = create<WorkspaceState>((set, get) => ({
  todoProjects: [],
  todoTasks: [],
  selectedTodoProjectId: null,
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

    const { todoProjects, todoTasks } = workspace as WorkspaceData
    const navigation = getWorkspaceNavigation()
    // Pushes that arrived during startup are newer than the listed snapshot.
    const currentInboxThreads = get().inboxThreads.reduce(withInboxThread, sortInboxThreads(inboxThreads))
    set({
      platform,
      todoProjects,
      todoTasks,
      statuses,
      // The event bridge may receive a report while these startup requests
      // are in flight. Preserve that newer event over the initial snapshot.
      terminalDirectories: { ...directories, ...get().terminalDirectories },
      inboxThreads: currentInboxThreads,
      wslAvailable,
      selectedTodoProjectId: (todoProjects.find((project) => project.id === navigation.selectedTodoProjectId) ?? todoProjects[0])?.id ?? null,
      selectedInboxThreadId: currentInboxThreads.some((thread) => thread.id === navigation.selectedInboxThreadId)
        ? navigation.selectedInboxThreadId
        : null,
      ready: true
    })

    if (wslAvailable) void get().refreshDistros()
  },

  selectTodoProject: (id) =>
    set((state) =>
      state.todoProjects.some((project) => project.id === id)
        ? { selectedTodoProjectId: id }
        : {}
    ),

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
      selectedTodoProjectId: project.id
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
      todoTasks: [task, ...state.todoTasks],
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

  linkTodoThread: async (draftId, threadId) => {
    const task = get().todoTasks.find((item) => item.draftId === draftId)
    if (!task) return
    try {
      await get().updateTodoTask(task.id, { threadId, draftId: null })
      if (task.columnId === TODO_OPEN_COLUMN_ID) await get().moveTodoTask(task.id, TODO_STARTED_COLUMN_ID, null)
    } catch (error) {
      // The thread has started all the same; only the to-do does not say so.
      console.warn('[todo] could not keep the thread started from a to-do:', error)
    }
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

  setStatus: (id, status) => set((state) => ({ statuses: { ...state.statuses, [id]: status } })),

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

  openSettings: (section = 'appearance', setting) =>
    set({ settingsDialog: { open: true, section, ...(setting === undefined ? {} : { setting }) } }),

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
    set({ selectedInboxThreadId: id })
    const thread = id ? get().inboxThreads.find((item) => item.id === id) : undefined
    if (thread && thread.lastActivityAt > thread.readAt) void get().setInboxThreadRead(thread.id, true)
  },

  setInboxThreadRead: async (id, read) => {
    const thread = await window.api.inbox.setRead({ id, read })
    if (thread) get().upsertInboxThread(thread)
  },

  markOpenInboxThreadSeen: () => {
    const { selectedInboxThreadId, inboxThreads } = get()
    if (!selectedInboxThreadId) return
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
    await window.api.inbox.remove({
      id,
      ...(options?.removeWorktree ? { removeWorktree: true } : {}),
      ...(options?.deleteConversation ? { deleteConversation: true } : {}),
    })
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
    state.selectedInboxThreadId !== previous.selectedInboxThreadId ||
    state.selectedTodoProjectId !== previous.selectedTodoProjectId
  )) {
    saveWorkspaceNavigation({ selectedInboxThreadId: state.selectedInboxThreadId, selectedTodoProjectId: state.selectedTodoProjectId })
  }
})
