import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import type {
  MoveTodoTaskRequest,
  UpdateTodoProjectRequest,
  UpdateTodoTaskRequest,
  WorkspaceData
} from '@shared/ipc'
import type {
  NewTodoProject,
  NewTodoTask,
  TodoProject,
  TodoColumn,
  TodoTask
} from '@shared/types'
import { TODO_DONE_COLUMN_ID, TODO_OPEN_COLUMN_ID, TODO_STARTED_COLUMN_ID } from '@shared/todo'
import { writeJsonAtomic } from './atomic-json'

const FILE_NAME = 'workspace.json'

export const DEFAULT_TODO_COLUMNS: readonly TodoColumn[] = [
  { id: TODO_OPEN_COLUMN_ID, name: 'To Do' },
  { id: TODO_STARTED_COLUMN_ID, name: 'In Progress' },
  { id: TODO_DONE_COLUMN_ID, name: 'Done' }
]

const TODO_SHORTHAND_PATTERN = /^[A-Z][A-Z0-9]{1,9}$/

let storeDir: string | null = null
let cache: WorkspaceData | null = null

/** Called once from main/index.ts with app.getPath('userData'). */
export function initWorkspaceStore(dir: string): void {
  storeDir = dir
  cache = null
}

function storeFile(): string {
  if (!storeDir) throw new Error('Workspace store used before initWorkspaceStore()')
  return join(storeDir, FILE_NAME)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

export function isTodoShorthand(value: string): boolean {
  return TODO_SHORTHAND_PATTERN.test(value)
}

/** A shorthand for a new project that no other has. Nothing shows it, but older versions need one to read the project. */
function freeShorthand(name: string, projects: readonly TodoProject[]): string {
  const letters = name.normalize('NFD').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^[0-9]+/, '')
  const base = letters.slice(0, 6).padEnd(2, 'X')
  const taken = new Set(projects.map((project) => project.shorthand))
  for (let suffix = 1; ; suffix += 1) {
    const shorthand = suffix === 1 ? base : `${base}${suffix}`
    if (!taken.has(shorthand)) return shorthand
  }
}

function defaultTodoColumns(): TodoColumn[] {
  return DEFAULT_TODO_COLUMNS.map((column) => ({ ...column }))
}

function uniqueEntries<T extends { id: string }>(entries: T[], kind: string): T[] {
  const seen = new Set<string>()
  return entries.filter((entry) => {
    if (seen.has(entry.id)) {
      console.warn(`[workspace] dropping duplicate ${kind} id ${entry.id}`)
      return false
    }
    seen.add(entry.id)
    return true
  })
}

export function validateTodoProject(raw: unknown): TodoProject | null {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Record<string, unknown>
  if (
    !isNonEmptyString(r.id) ||
    !isNonEmptyString(r.name) ||
    typeof r.shorthand !== 'string' ||
    !isTodoShorthand(r.shorthand) ||
    typeof r.nextTaskNumber !== 'number' ||
    !Number.isInteger(r.nextTaskNumber) ||
    r.nextTaskNumber <= 0 ||
    !Array.isArray(r.columns) ||
    !isNonEmptyString(r.createdAt)
  ) return null

  const columns = r.columns
    .filter((column): column is Record<string, unknown> =>
      typeof column === 'object' && column !== null
    )
    .filter((column) => isNonEmptyString(column.id) && isNonEmptyString(column.name))
    .map((column) => ({ id: column.id as string, name: (column.name as string).trim() }))
  if (
    columns.length !== r.columns.length ||
    columns.length === 0 ||
    new Set(columns.map((column) => column.id)).size !== columns.length
  ) return null

  return {
    id: r.id,
    name: r.name.trim(),
    shorthand: r.shorthand,
    nextTaskNumber: r.nextTaskNumber,
    columns,
    createdAt: r.createdAt
  }
}

export function validateTodoProjectList(raw: unknown): TodoProject[] {
  if (!Array.isArray(raw)) return []
  const projects = uniqueEntries(
    raw
      .map(validateTodoProject)
      .filter((project): project is TodoProject => project !== null),
    'to-do project'
  )
  const shorthands = new Set<string>()
  return projects.filter((project) => {
    if (shorthands.has(project.shorthand)) {
      console.warn(`[workspace] dropping duplicate to-do shorthand ${project.shorthand}`)
      return false
    }
    shorthands.add(project.shorthand)
    return true
  })
}

export function validateTodoTask(
  raw: unknown,
  projects: ReadonlyMap<string, TodoProject>
): TodoTask | null {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Record<string, unknown>
  if (
    !isNonEmptyString(r.id) ||
    !isNonEmptyString(r.todoProjectId) ||
    !isNonEmptyString(r.columnId) ||
    typeof r.number !== 'number' ||
    !Number.isInteger(r.number) ||
    r.number <= 0 ||
    !isNonEmptyString(r.title) ||
    typeof r.description !== 'string'
  ) {
    return null
  }
  const project = projects.get(r.todoProjectId)
  if (!project?.columns.some((column) => column.id === r.columnId)) return null
  if (!isNonEmptyString(r.createdAt) || !isNonEmptyString(r.updatedAt)) return null
  return {
    id: r.id,
    todoProjectId: r.todoProjectId,
    columnId: r.columnId,
    number: r.number,
    title: r.title.trim(),
    description: r.description.trim(),
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    ...(isNonEmptyString(r.doneAt) ? { doneAt: r.doneAt } : {}),
    ...(isNonEmptyString(r.threadId) ? { threadId: r.threadId } : {}),
    ...(isNonEmptyString(r.draftId) ? { draftId: r.draftId } : {})
  }
}

export function validateTodoTaskList(
  raw: unknown,
  projects: ReadonlyMap<string, TodoProject>
): TodoTask[] {
  if (!Array.isArray(raw)) return []
  const seenNumbers = new Set<string>()
  return uniqueEntries(
    raw
      .map((entry) => validateTodoTask(entry, projects))
      .filter((task): task is TodoTask => task !== null)
      .filter((task) => {
        const key = `${task.todoProjectId}:${task.number}`
        if (seenNumbers.has(key)) return false
        seenNumbers.add(key)
        return true
      }),
    'to-do task'
  )
}

export function validateWorkspace(raw: unknown): WorkspaceData {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { todoProjects: [], todoTasks: [] }
  }
  const record = raw as Record<string, unknown>
  const todoProjects = validateTodoProjectList(record.todoProjects)
  const todoProjectMap = new Map(todoProjects.map((project) => [project.id, project]))
  const todoTasks = validateTodoTaskList(record.todoTasks, todoProjectMap)
  return { todoProjects, todoTasks }
}

export async function loadWorkspace(): Promise<WorkspaceData> {
  if (cache) return cache

  let text: string
  try {
    text = await fs.readFile(storeFile(), 'utf8')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'ENOENT') {
      console.warn('[workspace] could not read workspace.json, starting empty:', error)
    }
    cache = { todoProjects: [], todoTasks: [] }
    return cache
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    console.warn('[workspace] workspace.json is not valid JSON, starting empty:', error)
    cache = { todoProjects: [], todoTasks: [] }
    return cache
  }

  cache = validateWorkspace(parsed)
  return cache
}

/** Serialises writes so rapid mutations cannot interleave their renames. */
let writeQueue: Promise<void> = Promise.resolve()

function enqueueWrite(workspace: WorkspaceData): Promise<void> {
  const run = writeQueue.then(() => persist(workspace))
  writeQueue = run.catch(() => undefined)
  return run
}

function persist(workspace: WorkspaceData): Promise<void> {
  return writeJsonAtomic(storeFile(), workspace)
}

export async function createTodoProject(input: NewTodoProject): Promise<TodoProject> {
  const workspace = await loadWorkspace()
  const name = input.name.trim()
  if (!name) throw new Error('To Do project name cannot be empty')
  const project: TodoProject = {
    id: randomUUID(),
    name,
    shorthand: freeShorthand(name, workspace.todoProjects),
    nextTaskNumber: 1,
    columns: defaultTodoColumns(),
    createdAt: new Date().toISOString()
  }
  cache = { ...workspace, todoProjects: [...workspace.todoProjects, project] }
  await enqueueWrite(cache)
  return project
}

export async function updateTodoProject(
  req: UpdateTodoProjectRequest
): Promise<TodoProject | null> {
  const workspace = await loadWorkspace()
  const index = workspace.todoProjects.findIndex((project) => project.id === req.id)
  const existing = workspace.todoProjects[index]
  if (!existing) return null

  const updated = { ...existing }
  if (req.patch.name !== undefined) {
    const name = req.patch.name.trim()
    if (!name) throw new Error('To Do project name cannot be empty')
    updated.name = name
  }
  const todoProjects = [...workspace.todoProjects]
  todoProjects[index] = updated
  cache = { ...workspace, todoProjects }
  await enqueueWrite(cache)
  return updated
}

export async function removeTodoProject(id: string): Promise<void> {
  const workspace = await loadWorkspace()
  cache = {
    ...workspace,
    todoProjects: workspace.todoProjects.filter((project) => project.id !== id),
    todoTasks: workspace.todoTasks.filter((task) => task.todoProjectId !== id)
  }
  await enqueueWrite(cache)
}

/** Adds a task at the top of its column. */
export async function createTodoTask(input: NewTodoTask): Promise<TodoTask> {
  const workspace = await loadWorkspace()
  const projectIndex = workspace.todoProjects.findIndex(
    (project) => project.id === input.todoProjectId
  )
  const project = workspace.todoProjects[projectIndex]
  if (!project) throw new Error('Cannot create a task without a valid To Do project')
  if (!project.columns.some((column) => column.id === input.columnId)) {
    throw new Error('Cannot create a task in an invalid column')
  }
  const title = input.title.trim()
  if (!title) throw new Error('Task title cannot be empty')

  const now = new Date().toISOString()
  const task: TodoTask = {
    id: randomUUID(),
    todoProjectId: project.id,
    columnId: input.columnId,
    number: project.nextTaskNumber,
    title,
    description: input.description.trim(),
    createdAt: now,
    updatedAt: now
  }
  const todoProjects = [...workspace.todoProjects]
  todoProjects[projectIndex] = { ...project, nextTaskNumber: project.nextTaskNumber + 1 }
  cache = { ...workspace, todoProjects, todoTasks: [task, ...workspace.todoTasks] }
  await enqueueWrite(cache)
  return task
}

/** Keeps when a task was finished. One from before that was kept takes the last change it had, not this one. */
function stampDone(before: TodoTask, after: TodoTask): void {
  if (after.columnId !== TODO_DONE_COLUMN_ID) delete after.doneAt
  else if (before.columnId !== TODO_DONE_COLUMN_ID) after.doneAt = after.updatedAt
  else after.doneAt = before.doneAt ?? before.updatedAt
}

export async function updateTodoTask(req: UpdateTodoTaskRequest): Promise<TodoTask | null> {
  const workspace = await loadWorkspace()
  const index = workspace.todoTasks.findIndex((task) => task.id === req.id)
  const existing = workspace.todoTasks[index]
  if (!existing) return null
  const project = workspace.todoProjects.find((candidate) => candidate.id === existing.todoProjectId)
  if (!project) return null

  const updated = { ...existing, updatedAt: new Date().toISOString() }
  if (req.patch.title !== undefined) {
    const title = req.patch.title.trim()
    if (!title) throw new Error('Task title cannot be empty')
    updated.title = title
  }
  if (req.patch.description !== undefined) updated.description = req.patch.description.trim()
  if (req.patch.columnId !== undefined) {
    if (!project.columns.some((column) => column.id === req.patch.columnId)) {
      throw new Error('Cannot move a task to an invalid column')
    }
    updated.columnId = req.patch.columnId
  }
  if (req.patch.threadId === null) delete updated.threadId
  else if (req.patch.threadId !== undefined) updated.threadId = req.patch.threadId
  if (req.patch.draftId === null) delete updated.draftId
  else if (req.patch.draftId !== undefined) updated.draftId = req.patch.draftId
  stampDone(existing, updated)

  const todoTasks = workspace.todoTasks.filter((task) => task.id !== existing.id)
  if (updated.columnId === existing.columnId) todoTasks.splice(index, 0, updated)
  else todoTasks.push(updated)
  cache = { ...workspace, todoTasks }
  await enqueueWrite(cache)
  return updated
}

export async function moveTodoTask(req: MoveTodoTaskRequest): Promise<TodoTask[] | null> {
  const workspace = await loadWorkspace()
  const existing = workspace.todoTasks.find((task) => task.id === req.id)
  if (!existing) return null
  const project = workspace.todoProjects.find((candidate) => candidate.id === existing.todoProjectId)
  if (!project?.columns.some((column) => column.id === req.columnId)) return null
  const before = req.beforeId === null
    ? null
    : workspace.todoTasks.find((task) => task.id === req.beforeId)
  if (
    req.beforeId === existing.id ||
    (req.beforeId !== null && (
      !before || before.todoProjectId !== existing.todoProjectId || before.columnId !== req.columnId
    ))
  ) {
    return null
  }

  const moved = { ...existing, columnId: req.columnId, updatedAt: new Date().toISOString() }
  stampDone(existing, moved)
  const todoTasks = workspace.todoTasks.filter((task) => task.id !== existing.id)
  if (before) todoTasks.splice(todoTasks.findIndex((task) => task.id === before.id), 0, moved)
  else todoTasks.push(moved)
  cache = { ...workspace, todoTasks }
  await enqueueWrite(cache)
  return todoTasks
}

export async function removeTodoTask(id: string): Promise<void> {
  const workspace = await loadWorkspace()
  cache = { ...workspace, todoTasks: workspace.todoTasks.filter((task) => task.id !== id) }
  await enqueueWrite(cache)
}
