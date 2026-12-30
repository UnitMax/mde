import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react'
import { AlignLeft, ArrowUpToLine, ChevronDown, ChevronUp, CircleDashed, Ellipsis, MessageSquarePlus, Play, Trash2, Undo2 } from 'lucide-react'
import type { InboxThread, TodoTask } from '@shared/types'
import { HighlightedText } from '@/components/HighlightedText'
import { MarkdownEditor } from '@/components/MarkdownEditor'
import { StatusMark, statusGlyph } from '@/components/inbox/StatusMark'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from '@/components/ui/context-menu'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { inboxStatusChip } from '@/lib/inbox'
import { threadDisplayTitle } from '@/lib/toasts'
import { todoState } from '@/lib/todo'
import { todoDescriptionSnippet, type TodoSearchMatch } from '@/lib/todo-search'
import { cn } from '@/lib/utils'
import { useInboxDrafts } from '@/store/inbox-drafts'
import { isShortcut } from '@/store/shortcuts'
import { finishTodo, putTodoOnTop, saveTodo, startTodo, startTodoThread, useTodoPanel } from '@/store/todo-panel'
import { useWorkspace } from '@/store/workspace'
import { TodoMark } from './TodoMark'
import { useTodoEdit } from './use-todo-edit'

export interface TodoDrag {
  dragging: boolean
  /** Where a dragged to-do would land beside this one. */
  edge: 'above' | 'below' | null
  onStart: (event: DragEvent<HTMLElement>) => void
  onOver: (event: DragEvent<HTMLElement>) => void
  onDrop: (event: DragEvent<HTMLElement>) => void
  onEnd: () => void
}

function useTodoThread(task: TodoTask): InboxThread | undefined {
  return useWorkspace((state) => (task.threadId ? state.inboxThreads.find((thread) => thread.id === task.threadId) : undefined))
}

/** The thread started from the to-do and how it is getting on; a click opens it. */
function ThreadLine({ thread }: { thread: InboxThread }): JSX.Element {
  const chip = inboxStatusChip(thread)
  const title = threadDisplayTitle(thread)
  return (
    <button
      type="button"
      data-testid="todo-thread"
      title={`Open the thread “${title}”`}
      onClick={() => useWorkspace.getState().selectInboxThread(thread.id)}
      className="group/thread mt-1.5 flex w-full min-w-0 cursor-pointer items-center gap-2 rounded text-left text-[12.5px] text-fg-muted hover:text-fg"
    >
      <span className="min-w-0 truncate underline-offset-2 group-hover/thread:underline">{title}</span>
      {chip && <StatusMark tone={chip.tone} glyph={statusGlyph(thread)} className="shrink-0">{chip.label}</StatusMark>}
    </button>
  )
}

/** Whether a thread started from the to-do still waits to be sent. A draft that was deleted since does not count. */
function useTodoDraft(task: TodoTask): boolean {
  return useInboxDrafts((state) => Boolean(task.draftId) && (state.page.id === task.draftId || state.drafts.some((draft) => draft.id === task.draftId)))
}

/** `button`: the open to-do has a button of its own for it, so its menu leaves it out. */
interface MenuEntry { label: string; icon: JSX.Element; run: () => void; destructive?: boolean; button?: boolean }

/** What can be done with a to-do, for its right-click menu and the button on the open card. */
function useTodoMenu(task: TodoTask, askDelete: () => void): MenuEntry[] {
  const state = todoState(task)
  const thread = useTodoThread(task)
  const draft = useTodoDraft(task)
  return [
    ...(state === 'done' ? [] : [{ label: draft ? 'Open the draft' : thread ? 'Start another thread' : 'Start a thread', button: !thread, icon: <MessageSquarePlus />, run: () => void startTodoThread(task.id) }]),
    ...(state === 'open' ? [
      { label: 'Set in progress', button: true, icon: <Play />, run: () => void startTodo(task.id) },
      { label: 'Move to the top', icon: <ArrowUpToLine />, run: () => void putTodoOnTop(task.id) },
    ] : [{ label: 'Put back in To do', button: true, icon: state === 'done' ? <Undo2 /> : <CircleDashed />, run: () => void putTodoOnTop(task.id) }]),
    { label: 'Delete…', icon: <Trash2 />, run: askDelete, destructive: true },
  ]
}

function DeleteDialog({ task, open, onOpenChange }: { task: TodoTask; open: boolean; onOpenChange: (open: boolean) => void }): JSX.Element {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogTitle>Delete this to-do?</AlertDialogTitle>
        <AlertDialogDescription>
          “{task.title}”{task.description ? ' and its description are' : ' is'} deleted for good. To keep it out of the way instead, mark it as done.
        </AlertDialogDescription>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={() => void saveTodo(() => useWorkspace.getState().removeTodoTask(task.id))}>Delete</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** The title and description of an open to-do, both edited where they stand. */
function OpenTodo({ task, menu, onFold }: { task: TodoTask; menu: MenuEntry[]; onFold: () => void }): JSX.Element {
  const state = todoState(task)
  const leaving = useTodoPanel((panel) => Boolean(panel.leaving[task.id]))
  const thread = useTodoThread(task)
  const draft = useTodoDraft(task)
  const edit = useTodoEdit(task.id)
  const [title, setTitle] = useState(task.title)
  const fold = useRef<HTMLButtonElement>(null)
  const card = useRef<HTMLDivElement>(null)
  useEffect(() => {
    // The row that was clicked is gone, so the keyboard goes on in the card: Escape closes it.
    fold.current?.focus({ preventScroll: true })
    card.current?.scrollIntoView?.({ block: 'nearest' })
  }, [])
  return (
    <div
      ref={card}
      onKeyDownCapture={(event) => {
        // Before the editor, whose own Mod+Enter adds a line break.
        if (!isShortcut(event.nativeEvent, 'save-task')) return
        event.preventDefault()
        event.stopPropagation()
        onFold()
      }}
    >
      <div className="flex items-start gap-2.5">
        <TodoMark state={state} title={task.title} leaving={leaving} onClick={() => (state === 'done' ? void putTodoOnTop(task.id) : finishTodo(task.id))} />
        <textarea
          data-todo-title
          data-testid="todo-title-field"
          aria-label="Title"
          rows={1}
          maxLength={4096}
          spellCheck={false}
          value={title}
          onChange={(event) => {
            const next = event.target.value.replace(/[\r\n]+/g, ' ')
            setTitle(next)
            if (next.trim()) edit.change({ title: next.trim() })
          }}
          onBlur={() => { if (!title.trim()) setTitle(task.title) }}
          onKeyDown={(event) => {
            // Enter goes on to the description, as from one line to the next.
            if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.ctrlKey || event.metaKey) return
            event.preventDefault()
            card.current?.querySelector<HTMLElement>('.ProseMirror')?.focus()
          }}
          className="min-w-0 flex-1 resize-none bg-transparent text-[14px] font-medium leading-5 text-fg outline-none [field-sizing:content]"
        />
        <button
          ref={fold}
          type="button"
          aria-label="Close this to-do"
          aria-expanded
          title="Close"
          onClick={onFold}
          className="-mr-1 grid h-5 w-5 shrink-0 cursor-pointer place-items-center rounded text-fg-subtle hover:bg-hover hover:text-fg"
        >
          <ChevronUp aria-hidden className="h-[15px] w-[15px]" />
        </button>
      </div>
      <div className="mt-1.5 pl-7">
        <MarkdownEditor key={task.id} defaultValue={task.description} onChange={(description) => edit.change({ description })} />
        {thread && <ThreadLine thread={thread} />}
        <div className="mt-2.5 flex items-end gap-1.5">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-1">
          {state !== 'done' && !thread && (
            <Button
              variant="secondary" size="sm" className="cursor-pointer rounded-lg" data-testid="todo-start-thread"
              title="Opens a new thread with this to-do in its message box"
              onClick={() => { edit.flush(); void startTodoThread(task.id) }}
            >
              <MessageSquarePlus className="h-3.5 w-3.5" />
              {draft ? 'Open the draft' : 'Start a thread'}
            </Button>
          )}
          <Button
            variant="ghost" size="sm" className={cn('cursor-pointer rounded-lg px-2', (state === 'done' || thread) && '-ml-2')} data-testid="todo-change-state"
            onClick={() => void (state === 'open' ? startTodo(task.id) : putTodoOnTop(task.id))}
          >
            {state === 'open' ? 'Set in progress' : 'Put back in To do'}
          </Button>
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="-mr-1.5 shrink-0 cursor-pointer rounded-lg text-fg-subtle" aria-label="More" title="More">
                <Ellipsis className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {menu.filter((entry) => !entry.button).map((entry, index) => (
                <div key={entry.label} role="none">
                  {entry.destructive && index > 0 && <DropdownMenuSeparator />}
                  <DropdownMenuItem destructive={entry.destructive} onSelect={() => { edit.flush(); entry.run() }}>{entry.icon}{entry.label}</DropdownMenuItem>
                </div>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </div>
  )
}

/**
 * One to-do. Closed it is a row, or a card while it is in progress, so that what is being worked on stands out; open, it
 * is a card in the same place, with its description under its title.
 */
export function TodoItem({ task, drag, match }: { task: TodoTask; drag?: TodoDrag; match?: TodoSearchMatch['matches'] }): JSX.Element {
  const open = useTodoPanel((panel) => panel.openId === task.id)
  const leaving = useTodoPanel((panel) => Boolean(panel.leaving[task.id]))
  const thread = useTodoThread(task)
  const state = todoState(task)
  const [deleting, setDeleting] = useState(false)
  const menu = useTodoMenu(task, () => setDeleting(true))
  const item = useRef<HTMLDivElement>(null)
  const title = useRef<HTMLButtonElement>(null)
  const wasOpen = useRef(open)
  useEffect(() => {
    // Closed again: the keyboard, which was in the card, stays with the to-do.
    const active = document.activeElement
    if (wasOpen.current && !open && (!active || active === document.body)) title.current?.focus({ preventScroll: true })
    wasOpen.current = open
  }, [open])
  const card = open || state === 'started'
  const snippet = match?.description ? todoDescriptionSnippet(match.description) : null
  const setOpen = (next: boolean): void => useTodoPanel.setState({ openId: next ? task.id : null })
  const draggable = Boolean(drag) && !open && !leaving

  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger asChild disabled={open}>
          <div
            ref={item}
            role="listitem"
            data-testid="todo-item"
            data-todo-id={task.id}
            data-state={state}
            data-open={open || undefined}
            draggable={draggable}
            onDragStart={drag?.onStart}
            onDragOver={drag?.onOver}
            onDrop={drag?.onDrop}
            onDragEnd={drag?.onEnd}
            className={cn(
              'group/todo relative',
              card
                ? 'soft-card my-1 rounded-xl border bg-elevated px-[9px] py-2.5'
                : 'rounded-lg border border-transparent px-[9px] py-[5px] hover:bg-hover',
              leaving && 'todo-leaving pointer-events-none',
              drag?.dragging && 'opacity-40',
              drag?.edge && "before:absolute before:inset-x-2 before:z-10 before:h-0.5 before:rounded-full before:bg-accent before:content-['']",
              drag?.edge === 'above' && 'before:-top-px',
              drag?.edge === 'below' && 'before:-bottom-px',
            )}
          >
            {open ? <OpenTodo task={task} menu={menu} onFold={() => setOpen(false)} /> : (
              <>
                <div className="flex items-start gap-2.5">
                  <TodoMark state={state} title={task.title} leaving={leaving} onClick={() => (state === 'done' ? void putTodoOnTop(task.id) : finishTodo(task.id))} />
                  <button
                    ref={title}
                    type="button"
                    data-todo-title
                    data-todo-row
                    aria-expanded={false}
                    onClick={() => setOpen(true)}
                    // The whole row opens the to-do; its other buttons lie above this one.
                    className="min-w-0 flex-1 cursor-pointer rounded text-left outline-offset-2 before:absolute before:inset-0 before:content-['']"
                  >
                    <span className={cn('line-clamp-2 leading-5', state === 'started' ? 'text-[14px] font-medium text-fg' : 'text-[13.5px]', state === 'open' && 'text-fg', state === 'done' && 'text-fg-muted')}>
                      {match?.title ? <HighlightedText value={task.title} positions={match.title} /> : task.title}
                    </span>
                    {snippet && <span className="block truncate text-[12px] text-fg-muted"><HighlightedText value={snippet.text} positions={snippet.positions} /></span>}
                  </button>
                  {state === 'started' ? (
                    <ChevronDown aria-hidden className="mt-0.5 h-[15px] w-[15px] shrink-0 text-fg-subtle" />
                  ) : (
                    // Always as wide as its one icon, whatever it shows: a title that lost room to the button would wrap
                    // under the pointer, and the rows below would move.
                    <span data-testid="todo-slot" className="todo-slot">
                      {task.description && (
                        <AlignLeft role="img" aria-label="Has a description" className={cn('text-fg-subtle', state === 'open' && 'group-focus-within/todo:invisible group-hover/todo:invisible')} />
                      )}
                      {state === 'open' && (
                        <button
                          type="button"
                          data-testid="todo-start"
                          title="Set in progress"
                          aria-label={`Set in progress: ${task.title}`}
                          onClick={() => void startTodo(task.id)}
                          // The target reaches past the button, to the row's edges.
                          className="absolute inset-0 hidden cursor-pointer items-center justify-center rounded-md text-fg-muted before:absolute before:-inset-y-1 before:-left-1 before:-right-1.5 before:content-[''] hover:bg-active hover:text-fg group-focus-within/todo:flex group-hover/todo:flex"
                        >
                          <Play aria-hidden className="fill-current" />
                        </button>
                      )}
                    </span>
                  )}
                </div>
                {state === 'started' && thread && <div className="relative pl-7"><ThreadLine thread={thread} /></div>}
              </>
            )}
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent onCloseAutoFocus={(event) => event.preventDefault()}>
          {menu.map((entry) => (
            <div key={entry.label} role="none">
              {entry.destructive && <ContextMenuSeparator />}
              <ContextMenuItem destructive={entry.destructive} onSelect={entry.run}>{entry.icon}{entry.label}</ContextMenuItem>
            </div>
          ))}
        </ContextMenuContent>
      </ContextMenu>
      <DeleteDialog task={task} open={deleting} onOpenChange={setDeleting} />
    </>
  )
}

/** Up and Down go from one to-do to the next. */
export function moveTodoFocus(event: KeyboardEvent<HTMLElement>): void {
  if ((event.key !== 'ArrowDown' && event.key !== 'ArrowUp') || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  const target = event.target as HTMLElement
  const field = target.closest('[data-todo-field]')
  if (!field && !target.closest('[data-todo-row]')) return
  const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[data-todo-row]'))
  const at = rows.indexOf(target.closest<HTMLElement>('[data-todo-row]')!)
  const next = field ? (event.key === 'ArrowDown' ? rows[0] : undefined) : rows[at + (event.key === 'ArrowDown' ? 1 : -1)]
  if (next) next.focus()
  else if (!field && event.key === 'ArrowUp') event.currentTarget.querySelector<HTMLElement>('[data-todo-field]')?.focus()
  else return
  event.preventDefault()
}
