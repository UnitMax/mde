import { create } from 'zustand'
import { TODO_DONE_COLUMN_ID, TODO_OPEN_COLUMN_ID, TODO_STARTED_COLUMN_ID } from '@shared/todo'
import type { TodoTask } from '@shared/types'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { inTodo, todoAfter, todoFolder, todoPrompt } from '@/lib/todo'
import { notifyActionError } from '@/lib/toasts'
import { useInboxChanges } from '@/store/inbox-changes'
import { useInboxChat } from '@/store/inbox-chat'
import { useInboxDrafts } from '@/store/inbox-drafts'
import { panelSqueezedOut, useInboxRoom } from '@/store/inbox-room'
import { useTerminalPlace } from '@/store/terminal-place'
import { useWorkspace } from '@/store/workspace'

/** How long a finished to-do stays, crossed out, before it leaves the list. */
export const TODO_LEAVE_MS = 420
/** How long Undo is offered after that. */
export const TODO_UNDO_MS = 6000

interface TodoPanelStore {
  view: 'list' | 'done'
  /** The search's text; null while it is closed. */
  query: string | null
  /** The to-do that is open in place. */
  openId: string | null
  /** Just finished, and on their way out of the list. */
  leaving: Record<string, true>
  /** The to-do finished last, with where it was. */
  undo: { id: string; title: string; columnId: string; beforeId: string | null } | null
  /** The field for a new to-do is to have the keyboard as soon as it is on screen. */
  focusField: boolean
}

export const useTodoPanel = create<TodoPanelStore>(() => ({
  view: 'list', query: null, openId: null, leaving: {}, undo: null, focusField: false,
}))

// Another project starts at its list.
useWorkspace.subscribe((state, previous) => {
  if (state.selectedTodoProjectId !== previous.selectedTodoProjectId) useTodoPanel.setState({ view: 'list', query: null, openId: null })
})

/** Whether the sidebar shows To Do. */
export function useTodoShown(): boolean {
  const open = useWorkspace((state) => !state.fileTreeCollapsed)
  const squeezed = useInboxRoom(panelSqueezedOut)
  return useInboxChanges((state) => state.tab === 'todo') && open && !squeezed
}

let before: Element | null = null

/**
 * To Do's key: shows it in the sidebar with the keyboard in the field for a new to-do, brings the keyboard there when it
 * is on screen already, and from there hides the sidebar and gives the keyboard back.
 */
export function toggleTodo(): void {
  const shown = useInboxChanges.getState().tab === 'todo' && !useWorkspace.getState().fileTreeCollapsed && !panelSqueezedOut(useInboxRoom.getState())
  const { dropped, full } = useTerminalPlace.getState()
  const covered = dropped || full
  const active = document.activeElement
  if (shown && !covered && inTodo(active)) {
    useWorkspace.setState({ fileTreeCollapsed: true })
    if (before instanceof HTMLElement && before.isConnected) before.focus()
    before = null
    return
  }
  before = active
  useTerminalPlace.getState().uncover()
  showTodo()
  useTodoPanel.setState({ view: 'list', query: null, focusField: true })
}

/** Shows To Do in the sidebar, leaving the keyboard where it is. */
export function showTodo(): void {
  useWorkspace.setState({ fileTreeCollapsed: false })
  useInboxChanges.getState().setTab('todo')
}

/** Does something to a to-do and says so when it could not be saved. */
export async function saveTodo(action: () => Promise<unknown>): Promise<boolean> {
  try {
    await action()
    return true
  } catch (error) {
    notifyActionError({ label: 'To Do', title: ipcErrorMessage(error, 'Could not save the change.') })
    return false
  }
}

const taskOf = (id: string): TodoTask | undefined => useWorkspace.getState().todoTasks.find((task) => task.id === id)
const move = (id: string, columnId: string, beforeId: string | null): Promise<boolean> =>
  saveTodo(() => useWorkspace.getState().moveTodoTask(id, columnId, beforeId))

let undoTimer: ReturnType<typeof setTimeout> | undefined

/** Crosses a to-do out, moves it to Done a moment later, and offers to undo that. */
export function finishTodo(id: string): void {
  if (!taskOf(id) || useTodoPanel.getState().leaving[id]) return
  useTodoPanel.setState((state) => ({ leaving: { ...state.leaving, [id]: true } }))
  setTimeout(() => {
    // Its place is taken now: what was above or below it may have moved meanwhile.
    const task = taskOf(id)
    const undo = task ? { id, title: task.title, columnId: task.columnId, beforeId: todoAfter(task, useWorkspace.getState().todoTasks) } : null
    void (task ? move(id, TODO_DONE_COLUMN_ID, null) : Promise.resolve(false)).then((done) => {
      useTodoPanel.setState((state) => {
        const { [id]: _left, ...leaving } = state.leaving
        return { leaving, ...(done ? { undo } : {}), ...(done && state.openId === id ? { openId: null } : {}) }
      })
      if (!done) return
      clearTimeout(undoTimer)
      undoTimer = setTimeout(() => useTodoPanel.setState({ undo: null }), TODO_UNDO_MS)
    })
  }, TODO_LEAVE_MS)
}

/** Takes the to-do finished last back to where it was. */
export function undoFinish(): void {
  const { undo } = useTodoPanel.getState()
  if (!undo) return
  clearTimeout(undoTimer)
  useTodoPanel.setState({ undo: null })
  const place = undo.beforeId ? taskOf(undo.beforeId) : undefined
  void move(undo.id, undo.columnId, place?.columnId === undo.columnId ? place.id : null)
}

export const startTodo = (id: string): Promise<boolean> => move(id, TODO_STARTED_COLUMN_ID, null)

/** Back to the top of To do, from In progress or Done; from further down in To do, it moves up there. */
export function putTodoOnTop(id: string): Promise<boolean> {
  const task = taskOf(id)
  if (useTodoPanel.getState().undo?.id === id) useTodoPanel.setState({ undo: null })
  const top = useWorkspace.getState().todoTasks.find((item) => item.id !== id && item.todoProjectId === task?.todoProjectId && item.columnId === TODO_OPEN_COLUMN_ID)
  return move(id, TODO_OPEN_COLUMN_ID, top?.id ?? null)
}

/**
 * Opens the new-thread page with the to-do in its message box, for the person to read over, choose how it runs and send.
 * It starts in the Inbox project with the To Do project's name, or else the one a new thread would start in anyway. A
 * draft made from it earlier and not sent is opened again instead.
 */
export async function startTodoThread(id: string): Promise<void> {
  const task = taskOf(id)
  const project = useWorkspace.getState().todoProjects.find((item) => item.id === task?.todoProjectId)
  if (!task || !project) return
  useTerminalPlace.getState().uncover()
  const drafts = useInboxDrafts.getState()
  if (task.draftId) {
    if (drafts.page.id === task.draftId) {
      useWorkspace.getState().selectInboxThread(null)
      return
    }
    const waiting = (await drafts.load())?.find((draft) => draft.id === task.draftId)
    if (waiting) return drafts.open(waiting)
  }
  const { folders, composer } = useInboxChat.getState()
  const folder = todoFolder(project, folders) ?? folders.find((item) => item.id === composer.folderId) ?? folders.find((item) => !item.worktree) ?? folders[0]
  if (!folder) {
    // The new-thread page asks for a project first.
    useWorkspace.getState().selectInboxThread(null)
    return
  }
  await saveTodo(async () => {
    const draftId = await drafts.openWithText(folder.id, todoPrompt(task))
    await useWorkspace.getState().updateTodoTask(id, { draftId })
  })
}
