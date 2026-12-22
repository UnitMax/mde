import { useCallback, useEffect, useRef, useState } from 'react'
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
import { InboxPanel } from '@/components/InboxPanel'
import { InboxSidebarTools } from '@/components/inbox/InboxSidebarTools'
import { SettingsButton } from '@/components/SettingsButton'
import { useThreadListPeek } from '@/components/inbox/thread-list-peek'
import { useThreadListResize } from '@/components/inbox/ThreadListResize'
import { useInboxView } from '@/store/inbox-view'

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

interface SidebarProps {
  onNewTodoProject: () => void
  onNewTodoTask: () => void
}

export function Sidebar({
  onNewTodoProject,
  onNewTodoTask,
}: SidebarProps): JSX.Element {
  const todoProjects = useWorkspace((state) => state.todoProjects)
  const selectedTodoProjectId = useWorkspace((state) => state.selectedTodoProjectId)
  const selectTodoProject = useWorkspace((state) => state.selectTodoProject)
  const activeSection = useWorkspace((state) => state.activeWorkspaceView)
  // Hidden, not unmounted: the Inbox panel also listens for Ctrl+N and keeps the drafts read.
  const threadListHidden = useInboxView((state) => state.threadListHidden) && activeSection === 'inbox'
  const peek = useThreadListPeek(threadListHidden)
  // Only the Inbox's thread list is resizable; To Do keeps the plain width.
  const resize = useThreadListResize(activeSection === 'inbox', !threadListHidden)
  // The peek's ref is a new function each render, so the latest one is called through a ref to keep this one stable.
  const peekRef = useRef(peek.list.ref)
  peekRef.current = peek.list.ref
  const resizeRef = resize.ref
  const asideRef = useCallback((element: HTMLElement | null) => {
    peekRef.current(element)
    resizeRef(element)
  }, [resizeRef])

  return (
    <>
    {threadListHidden && (
      <div aria-hidden data-testid="inbox-thread-list-edge" className="absolute inset-y-0 left-0 z-40 w-1.5" {...peek.edge} />
    )}
    <aside
      data-testid="sidebar"
      data-peek={peek.shown || undefined}
      ref={asideRef}
      style={resize.style}
      onPointerEnter={threadListHidden ? peek.list.onPointerEnter : undefined}
      onPointerLeave={threadListHidden ? peek.list.onPointerLeave : undefined}
      onBlur={threadListHidden ? peek.list.onBlur : undefined}
      className={cn(
        'fancy-glass flex w-[260px] shrink-0 flex-col border-r border-line bg-panel',
        // Its resize handle reaches a little over the conversation's edge.
        resize.handle && 'relative z-10',
        // Hidden, it slides in over the conversation from the left edge and out again, and takes no room.
        threadListHidden && 'absolute inset-y-0 left-0 z-40 transition-[transform,visibility] duration-150 ease-out',
        threadListHidden && (peek.shown ? 'translate-x-0 shadow-2xl' : 'invisible -translate-x-full'),
      )}
    >
      <div className="min-h-0 flex-1 px-2 pb-2 pt-3">
        <div
          id="sidebar-section-todo"
          className="h-full min-h-0 overflow-y-auto"
          hidden={activeSection !== 'todo'}
        >
          <div className="flex items-center px-2 py-1">
            <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-fg-muted">
              To Do projects
            </span>
            <span className="mr-1 text-[11px] text-fg-subtle">{todoProjects.length}</span>
            <Button
              variant="ghost"
              size="icon-sm"
              className="shrink-0"
              onClick={onNewTodoProject}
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

        <div
          id="sidebar-section-inbox"
          className="h-full min-h-0"
          hidden={activeSection !== 'inbox'}
        >
          {activeSection === 'inbox' && <InboxPanel />}
        </div>
      </div>

      {activeSection === 'todo' && <div className="flex shrink-0 items-center gap-1 border-t border-line p-2">
        <NewTaskButton available={selectedTodoProjectId !== null} onClick={onNewTodoTask} />
        <SettingsButton />
      </div>}
      {/* The Inbox's tools on the left, MDE's settings on the right, as T3 Code has them. */}
      {activeSection === 'inbox' && (
        <div data-testid="inbox-sidebar-footer" className="flex shrink-0 items-center gap-0.5 border-t border-line px-2 py-1.5">
          <InboxSidebarTools />
          <SettingsButton className="ml-auto" />
        </div>
      )}
      {resize.handle}
    </aside>
    </>
  )
}
