import { useEffect, useState } from 'react'
import { ListTodo, Pencil, Plus, Trash2 } from 'lucide-react'
import type { TodoProject } from '@shared/types'
import { Button } from '@/components/ui/button'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle
} from '@/components/ui/alert-dialog'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { cn } from '@/lib/utils'
import { useWorkspace } from '@/store/workspace'

function TodoProjectRow({
  project,
  selected,
  onSelect
}: {
  project: TodoProject
  selected: boolean
  onSelect: () => void
}): JSX.Element {
  const renameTodoProject = useWorkspace((state) => state.renameTodoProject)
  const removeTodoProject = useWorkspace((state) => state.removeTodoProject)
  const [renaming, setRenaming] = useState(false)
  const [draftName, setDraftName] = useState(project.name)
  const [confirmingRemove, setConfirmingRemove] = useState(false)

  useEffect(() => setDraftName(project.name), [project.name])

  const commitRename = (): void => {
    setRenaming(false)
    const name = draftName.trim()
    if (name && name !== project.name) void renameTodoProject(project.id, name)
    else setDraftName(project.name)
  }

  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            className={cn(
              'flex w-full items-center rounded px-2 py-1 text-[13px]',
              selected
                ? 'bg-active text-fg'
                : 'text-fg-muted hover:bg-hover hover:text-fg'
            )}
          >
            {renaming ? (
              <input
                autoFocus
                value={draftName}
                onChange={(event) => setDraftName(event.target.value)}
                onBlur={commitRename}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') commitRename()
                  if (event.key === 'Escape') {
                    setDraftName(project.name)
                    setRenaming(false)
                  }
                  event.stopPropagation()
                }}
                className="h-6 min-w-0 flex-1 rounded-sm border border-accent bg-bg px-1 text-[13px] text-fg outline-none"
              />
            ) : (
              <button
                type="button"
                className="flex min-w-0 flex-1 items-center gap-2 text-left"
                onClick={onSelect}
              >
                <ListTodo className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{project.name}</span>
              </button>
            )}
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent onCloseAutoFocus={(event) => event.preventDefault()}>
          <ContextMenuItem
            onSelect={() => {
              setDraftName(project.name)
              setRenaming(true)
            }}
          >
            <Pencil />
            Rename
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem destructive onSelect={() => setConfirmingRemove(true)}>
            <Trash2 />
            Remove…
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>

      <AlertDialog open={confirmingRemove} onOpenChange={setConfirmingRemove}>
        <AlertDialogContent>
          <AlertDialogTitle>Remove “{project.name}”?</AlertDialogTitle>
          <AlertDialogDescription>
            This removes the To Do project and all of its tasks. Terminals and files are unaffected.
          </AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => void removeTodoProject(project.id)}>
              Remove project
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

function NewTaskButton({ available, onClick }: { available: boolean; onClick: () => void }): JSX.Element {
  return (
    <div className="min-w-0 flex-1" title={available ? 'New task' : 'Select a To Do project first'}>
      <Button variant="secondary" size="sm" className="w-full" disabled={!available} onClick={onClick} title="New task" aria-label="New task">
        <Plus className="h-3.5 w-3.5" />
        <span>New task</span>
      </Button>
    </div>
  )
}

/** The To Do projects, down the left of To Do, with New task at the foot. */
export function TodoProjectList({ onNewProject, onNewTask }: { onNewProject: () => void; onNewTask: () => void }): JSX.Element {
  const todoProjects = useWorkspace((state) => state.todoProjects)
  const selectedTodoProjectId = useWorkspace((state) => state.selectedTodoProjectId)
  const selectTodoProject = useWorkspace((state) => state.selectTodoProject)
  return (
    <div data-testid="todo-project-list" className="flex w-52 shrink-0 flex-col border-r border-line">
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2 pt-[calc(0.625rem+min(var(--lights-inset),2rem))]">
        <div className="flex items-center px-2 py-1">
          <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-fg-muted">
            To Do projects
          </span>
          <span className="mr-1 text-[11px] text-fg-subtle">{todoProjects.length}</span>
          <Button
            variant="ghost"
            size="icon-sm"
            className="shrink-0"
            onClick={onNewProject}
            title="New To Do project"
            aria-label="New To Do project"
          >
            <Plus className="h-3.5 w-3.5" />
          </Button>
        </div>
        {todoProjects.length === 0 ? (
          <p className="px-2 py-1 text-xs text-fg-subtle">No To Do projects yet.</p>
        ) : (
          todoProjects.map((project) => (
            <TodoProjectRow
              key={project.id}
              project={project}
              selected={project.id === selectedTodoProjectId}
              onSelect={() => selectTodoProject(project.id)}
            />
          ))
        )}
      </div>
      <div className="flex shrink-0 border-t border-line p-2">
        <NewTaskButton available={selectedTodoProjectId !== null} onClick={onNewTask} />
      </div>
    </div>
  )
}
