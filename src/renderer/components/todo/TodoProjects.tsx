import { useEffect, useMemo, useState } from 'react'
import { Check, ChevronDown, ListTodo, Pencil, Plus, Trash2 } from 'lucide-react'
import type { TodoProject } from '@shared/types'
import { ProjectIcon } from '@/components/inbox/ProjectIcon'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuHint, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { todoFolder, todoState } from '@/lib/todo'
import { useInboxChat } from '@/store/inbox-chat'
import { saveTodo } from '@/store/todo-panel'
import { useWorkspace } from '@/store/workspace'

/** A To Do project looks like the Inbox project of the same name, when there is one. */
function TodoProjectIcon({ project }: { project: TodoProject }): JSX.Element {
  const folder = useInboxChat((state) => todoFolder(project, state.folders))
  return folder?.icon
    ? <ProjectIcon icon={folder.icon} name={folder.name} size="md" className="text-fg-muted" />
    : <ListTodo aria-hidden className="h-4 w-4 shrink-0 text-fg-muted" />
}

/** Names a new project, or an existing one anew. */
export function TodoProjectDialog({ project, open, onOpenChange }: { project: TodoProject | null; open: boolean; onOpenChange: (open: boolean) => void }): JSX.Element {
  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!open) return
    setName(project?.name ?? '')
    setSaving(false)
    setError(null)
  }, [open, project])
  const save = async (): Promise<void> => {
    if (!name.trim() || saving) return
    setSaving(true)
    setError(null)
    try {
      const workspace = useWorkspace.getState()
      if (project) await workspace.renameTodoProject(project.id, name.trim())
      else await workspace.addTodoProject({ name: name.trim() })
      onOpenChange(false)
    } catch (caught) {
      setError(ipcErrorMessage(caught, 'Could not save the project.'))
    } finally {
      setSaving(false)
    }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={(event) => { event.preventDefault(); void save() }}>
          <DialogHeader>
            <DialogTitle>{project ? 'Rename project' : 'New To Do project'}</DialogTitle>
            <DialogDescription>Named like a project in the Inbox, it takes on that project’s icon, and threads you start from its to-dos run there.</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="todo-project-name">Name</Label>
            <Input id="todo-project-name" autoFocus maxLength={200} value={name} onChange={(event) => setName(event.target.value)} />
          </div>
          {error && <p role="alert" className="mt-3 text-xs text-danger">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="secondary" size="sm" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" size="sm" disabled={!name.trim() || saving}>{project ? 'Rename' : 'Create project'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** The open project's name at the top of To Do; its menu switches to another, with how much is left to do in each. */
export function TodoProjectMenu({ project }: { project: TodoProject }): JSX.Element {
  const projects = useWorkspace((state) => state.todoProjects)
  const tasks = useWorkspace((state) => state.todoTasks)
  const left = useMemo(() => {
    const counts = new Map<string, number>()
    for (const task of tasks) if (todoState(task) !== 'done') counts.set(task.todoProjectId, (counts.get(task.todoProjectId) ?? 0) + 1)
    return counts
  }, [tasks])
  const [naming, setNaming] = useState<'new' | 'rename' | null>(null)
  const [named, setNamed] = useState<TodoProject | null>(null)
  const [removing, setRemoving] = useState(false)
  const count = tasks.filter((task) => task.todoProjectId === project.id).length
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            data-testid="todo-project-menu"
            title={`${project.name}: switch project`}
            className="flex h-[30px] min-w-0 cursor-pointer items-center gap-2 rounded-lg px-1.5 text-[13px] font-semibold text-fg hover:bg-hover data-[state=open]:bg-hover"
          >
            <TodoProjectIcon project={project} />
            <span className="min-w-0 truncate">{project.name}</span>
            <ChevronDown aria-hidden className="h-3.5 w-3.5 shrink-0 text-fg-subtle" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-60">
          <div className="max-h-[min(24rem,60vh)] overflow-y-auto">
            {projects.map((item) => (
              <DropdownMenuItem key={item.id} data-testid="todo-project-item" onSelect={() => useWorkspace.getState().selectTodoProject(item.id)}>
                <TodoProjectIcon project={item} />
                <span className="min-w-0 flex-1 truncate">{item.name}</span>
                <DropdownMenuHint>{left.get(item.id) ?? 0}</DropdownMenuHint>
                {item.id === project.id ? <Check aria-label="Shown" /> : <span className="w-[15px] shrink-0" />}
              </DropdownMenuItem>
            ))}
          </div>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => { setNamed(null); setNaming('new') }}><Plus />New project…</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => { setNamed(project); setNaming('rename') }}><Pencil />Rename “{project.name}”…</DropdownMenuItem>
          <DropdownMenuItem destructive onSelect={() => setRemoving(true)}><Trash2 />Delete “{project.name}”…</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <TodoProjectDialog project={named} open={naming !== null} onOpenChange={(open) => { if (!open) setNaming(null) }} />
      <AlertDialog open={removing} onOpenChange={setRemoving}>
        <AlertDialogContent>
          <AlertDialogTitle>Delete “{project.name}”?</AlertDialogTitle>
          <AlertDialogDescription>
            {count === 0 ? 'The project is empty.' : `Its ${count === 1 ? 'one to-do goes' : `${count} to-dos go`} with it, finished ones too. This cannot be undone.`} Threads and files stay as they are.
          </AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => void saveTodo(() => useWorkspace.getState().removeTodoProject(project.id))}>Delete project</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
