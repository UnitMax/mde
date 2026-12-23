import { TODO_DONE_COLUMN_ID, TODO_STARTED_COLUMN_ID } from '@shared/todo'
import type { InboxFolder, TodoProject, TodoTask } from '@shared/types'

export type TodoState = 'open' | 'started' | 'done'

export function todoState(task: Pick<TodoTask, 'columnId'>): TodoState {
  if (task.columnId === TODO_DONE_COLUMN_ID) return 'done'
  return task.columnId === TODO_STARTED_COLUMN_ID ? 'started' : 'open'
}

/** When a to-do was finished. One finished before MDE kept that has the time of its last change. */
export function todoDoneAt(task: Pick<TodoTask, 'doneAt' | 'updatedAt'>): number {
  const time = Date.parse(task.doneAt ?? task.updatedAt)
  return Number.isNaN(time) ? 0 : time
}

export interface TodoDoneGroup {
  label: string
  tasks: TodoTask[]
  /** A whole month: only its name and count until it is opened. */
  folded: boolean
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

function dayStart(time: number, daysBack = 0): number {
  const date = new Date(time)
  date.setHours(0, 0, 0, 0)
  date.setDate(date.getDate() - daysBack)
  return date.getTime()
}

/**
 * Finished to-dos, the last one first: today, yesterday and the rest of this week, and everything before by month. The
 * months are folded, so that hundreds of them stay a few lines; with nothing finished this week, the newest is open.
 */
export function todoDoneGroups(tasks: readonly TodoTask[], now: number): TodoDoneGroup[] {
  const today = dayStart(now)
  const yesterday = dayStart(now, 1)
  // Weeks start on Monday.
  const week = dayStart(now, (new Date(now).getDay() + 6) % 7)
  const thisMonth = new Date(now)
  const groups: TodoDoneGroup[] = []
  for (const { task, at } of tasks.map((task) => ({ task, at: todoDoneAt(task) })).sort((a, b) => b.at - a.at)) {
    const date = new Date(at)
    const month = MONTHS[date.getMonth()]!
    const recent = at >= today ? 'Today' : at >= yesterday ? 'Yesterday' : at >= week ? 'Earlier this week' : null
    const label = recent ?? (date.getFullYear() !== thisMonth.getFullYear() ? `${month} ${date.getFullYear()}`
      : date.getMonth() === thisMonth.getMonth() ? `Earlier in ${month}` : month)
    const last = groups[groups.length - 1]
    if (last?.label === label) last.tasks.push(task)
    else groups.push({ label, tasks: [task], folded: recent === null })
  }
  if (groups[0]?.folded) groups[0].folded = false
  return groups
}

/** What a thread started from a to-do is asked: its title, and its description below. */
export function todoPrompt(task: Pick<TodoTask, 'title' | 'description'>): string {
  const description = task.description.trim()
  return description ? `${task.title}\n\n${description}` : task.title
}

/** The Inbox project with a To Do project's name, which lends it its icon and is where its threads start. */
export function todoFolder(project: Pick<TodoProject, 'name'>, folders: readonly InboxFolder[]): InboxFolder | undefined {
  const name = project.name.trim().toLocaleLowerCase()
  return folders.find((folder) => !folder.worktree && folder.name.trim().toLocaleLowerCase() === name)
}

/** The to-do below this one in its list, which marks its place there; null at the end. */
export function todoAfter(task: TodoTask, tasks: readonly TodoTask[]): string | null {
  const siblings = tasks.filter((item) => item.todoProjectId === task.todoProjectId && item.columnId === task.columnId)
  return siblings[siblings.findIndex((item) => item.id === task.id) + 1]?.id ?? null
}

/** Whether the keyboard is in the To Do view, which then has the keys it shares with the Inbox (Ctrl+N, Ctrl+F). */
export function inTodo(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('[data-todo-panel]') !== null
}
