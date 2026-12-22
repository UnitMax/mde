import { useEffect, useRef, useState } from 'react'
import type { TodoTask } from '@shared/types'
import { NewTodoProjectDialog } from '@/components/NewTodoProjectDialog'
import { TodoProjectList } from '@/components/TodoProjectList'
import { TodoProjectSettingsDialog } from '@/components/TodoProjectSettingsDialog'
import { TodoProjectView } from '@/components/TodoProjectView'
import { TodoSearch } from '@/components/TodoSearch'
import { TodoTaskDialog } from '@/components/TodoTaskDialog'
import { WindowOverlay, WindowOverlayButtons } from '@/components/WindowOverlay'
import { isShortcut, useShortcutLabel } from '@/store/shortcuts'
import { useWorkspace } from '@/store/workspace'

/** Drops To Do down over the window, or puts it away. */
export function toggleTodo(): void {
  const { todoPlace, setTodoPlace } = useWorkspace.getState()
  setTodoPlace(todoPlace === 'hidden' ? 'drop-down' : 'hidden')
}

const hide = (): void => useWorkspace.getState().setTodoPlace('hidden')

/**
 * To Do over the window, below the title bar: its projects and the open one's board, dropped down from the top (a click
 * beside it or Escape puts it away) or filling the window. Its dialogs are not part of what drops down, so a task being
 * written stays when To Do is put away.
 */
export function TodoOverlay(): JSX.Element {
  const place = useWorkspace((state) => state.todoPlace)
  const projects = useWorkspace((state) => state.todoProjects)
  const allTasks = useWorkspace((state) => state.todoTasks)
  const selectedId = useWorkspace((state) => state.selectedTodoProjectId)
  const key = useShortcutLabel('view-todo')
  const [newProjectOpen, setNewProjectOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [taskDialogOpen, setTaskDialogOpen] = useState(false)
  const [taskId, setTaskId] = useState<string | null>(null)
  const [columnId, setColumnId] = useState<string | null>(null)

  const shown = place !== 'hidden'
  const full = place === 'full'
  const project = projects.find((item) => item.id === selectedId) ?? null
  const tasks = project ? allTasks.filter((task) => task.todoProjectId === project.id) : []
  const task = allTasks.find((item) => item.id === taskId) ?? null

  const newTask = (column = project?.columns[0]?.id): void => {
    if (!column) return
    setTaskId(null)
    setColumnId(column)
    setTaskDialogOpen(true)
  }
  const editTask = (item: TodoTask): void => {
    setTaskId(item.id)
    setColumnId(item.columnId)
    setTaskDialogOpen(true)
  }

  useEffect(() => {
    setSearchOpen(false)
    setTaskDialogOpen(false)
    setTaskId(null)
    setColumnId(null)
  }, [selectedId])

  // Ctrl+F searches the open project's tasks, Ctrl+N starts a task in its first column (like that column's +), and
  // Escape puts To Do away. The Inbox beneath leaves these keys alone meanwhile.
  const keys = useRef<(event: KeyboardEvent) => boolean>(() => false)
  keys.current = (event) => {
    if (project && isShortcut(event, 'find')) setSearchOpen(true)
    else if (project && !event.repeat && isShortcut(event, 'new-task')) newTask()
    else if (event.key === 'Escape' && !(event.target instanceof Element && event.target.closest('input, textarea, [contenteditable="true"]'))) hide()
    else return false
    return true
  }
  useEffect(() => {
    if (!shown) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]') || !keys.current(event)) return
      event.preventDefault()
      event.stopPropagation()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [shown])

  return (
    <>
      {shown && (
        <WindowOverlay id="todo" label={full ? 'To Do, filling the window' : 'Drop-down To Do'} full={full} onHide={hide} focusOnOpen>
          <div className="flex min-h-0 flex-1">
            <TodoProjectList onNewProject={() => setNewProjectOpen(true)} onNewTask={() => newTask()} />
            <div className="min-w-0 flex-1">
              <TodoProjectView
                project={project}
                tasks={tasks}
                onNewTask={newTask}
                onEditTask={editTask}
                onOpenSettings={() => setSettingsOpen(true)}
                actions={
                  <WindowOverlayButtons
                    id="todo"
                    name="To Do"
                    full={full}
                    onToggleFull={() => useWorkspace.getState().setTodoPlace(full ? 'drop-down' : 'full')}
                    onHide={hide}
                    hideHint={key.hint}
                  />
                }
              />
            </div>
          </div>
        </WindowOverlay>
      )}
      <NewTodoProjectDialog open={newProjectOpen} onOpenChange={setNewProjectOpen} />
      {project && (
        <>
          <TodoProjectSettingsDialog project={project} open={settingsOpen} onOpenChange={setSettingsOpen} />
          <TodoTaskDialog
            project={project}
            task={task}
            defaultColumnId={columnId ?? project.columns[0]?.id ?? 'todo'}
            open={taskDialogOpen}
            onOpenChange={setTaskDialogOpen}
          />
          <TodoSearch open={searchOpen && shown} onOpenChange={setSearchOpen} project={project} tasks={tasks} onSelectTask={editTask} />
        </>
      )}
    </>
  )
}
