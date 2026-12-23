import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react'
import { ArrowLeft, Check, ChevronRight, ListTodo, Plus, Search, X } from 'lucide-react'
import { TODO_OPEN_COLUMN_ID, TODO_STARTED_COLUMN_ID } from '@shared/todo'
import type { TodoProject, TodoTask } from '@shared/types'
import { Button } from '@/components/ui/button'
import { SIDEBAR_TITLE_ROW } from '@/components/ui/sidebar-title'
import { todoAfter, todoDoneGroups, todoState } from '@/lib/todo'
import { buildTodoSearchItems, searchTodoTasks } from '@/lib/todo-search'
import { cn } from '@/lib/utils'
import { isShortcut, useShortcutLabel } from '@/store/shortcuts'
import { saveTodo, undoFinish, useTodoPanel } from '@/store/todo-panel'
import { useWorkspace } from '@/store/workspace'
import { moveTodoFocus, TodoItem, type TodoDrag } from './TodoItem'
import { TodoGlyph } from './TodoMark'
import { TodoProjectDialog, TodoProjectMenu } from './TodoProjects'

/** What a dragged to-do is announced as, so that nothing else in the window takes it for text or a file. */
const DRAG_TYPE = 'application/x-mde-todo'
/** Finished to-dos a search lists at most; more words narrow it. */
const DONE_RESULTS = 50

const KEYCAP = 'rounded border border-line-strong px-[5px] font-sans text-[10.5px] font-medium leading-[15px] text-fg-subtle'
const FIELD = 'flex h-9 items-center gap-2.5 rounded-[9px] border border-line bg-elevated px-2.5 text-fg-subtle transition-[border-color,box-shadow] focus-within:border-accent/60 focus-within:ring-2 focus-within:ring-accent/15'
const INPUT = 'min-w-0 flex-1 bg-transparent text-[13px] text-fg outline-none placeholder:text-fg-subtle'

function Heading({ children, count }: { children: ReactNode; count?: number }): JSX.Element {
  return (
    <h3 className="flex h-7 items-center gap-1.5 px-2.5 text-[12px] font-medium text-fg-muted">
      {children}
      {count !== undefined && <span className="font-normal tabular-nums text-fg-subtle">{count}</span>}
    </h3>
  )
}

/** The field a to-do is written in: Enter adds it at the top of the list, ready for the next. */
function AddField({ project }: { project: TodoProject }): JSX.Element {
  const [text, setText] = useState('')
  const field = useRef<HTMLInputElement>(null)
  const goTo = useShortcutLabel('view-todo')
  const newKey = useShortcutLabel('new-task')
  const focus = useTodoPanel((panel) => panel.focusField)
  useEffect(() => {
    if (!focus) return
    field.current?.focus()
    useTodoPanel.setState({ focusField: false })
  }, [focus])
  const add = async (): Promise<void> => {
    const title = text.trim()
    if (!title) return
    setText('')
    const added = await saveTodo(() => useWorkspace.getState().addTodoTask({ todoProjectId: project.id, columnId: TODO_OPEN_COLUMN_ID, title, description: '' }))
    // Not saved: the words are not lost, unless others were typed meanwhile.
    if (!added) setText((current) => current || title)
  }
  return (
    <form className={cn('group/field', FIELD)} onSubmit={(event) => { event.preventDefault(); void add() }}>
      <Plus aria-hidden className="h-4 w-4 shrink-0" />
      <input
        ref={field}
        data-todo-field
        data-testid="todo-add"
        aria-label="Add a to-do"
        placeholder="Add a to-do"
        maxLength={4096}
        value={text}
        onChange={(event) => setText(event.target.value)}
        className={INPUT}
      />
      {/* From elsewhere in the window To Do's own key comes here; in To Do, the one that starts a to-do. */}
      {text.trim() ? <kbd className={KEYCAP}>Enter</kbd> : (
        <>
          {goTo.text && <kbd className={cn(KEYCAP, 'group-focus-within/todo-panel:hidden')}>{goTo.text}</kbd>}
          {newKey.text && <kbd className={cn(KEYCAP, 'hidden group-focus-within/todo-panel:block group-focus-within/field:hidden!')}>{newKey.text}</kbd>}
        </>
      )}
    </form>
  )
}

function SearchField({ query }: { query: string }): JSX.Element {
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => { field.current?.focus() }, [])
  return (
    <div className={FIELD}>
      <Search aria-hidden className="h-[15px] w-[15px] shrink-0" />
      <input
        ref={field}
        data-todo-field
        data-testid="todo-search"
        aria-label="Search to-dos"
        placeholder="Search, finished ones too"
        value={query}
        onChange={(event) => useTodoPanel.setState({ query: event.target.value })}
        className={INPUT}
      />
      <button type="button" aria-label="Close the search" title="Close the search" onClick={() => useTodoPanel.setState({ query: null })} className="-mr-1 grid h-6 w-6 shrink-0 cursor-pointer place-items-center rounded hover:bg-hover hover:text-fg">
        <X aria-hidden className="h-3.5 w-3.5" />
      </button>
    </div>
  )
}

function Results({ tasks, query }: { tasks: readonly TodoTask[]; query: string }): JSX.Element {
  const matches = useMemo(() => searchTodoTasks(buildTodoSearchItems(tasks), query), [tasks, query])
  const open = matches.filter((match) => todoState(match.item.task) !== 'done')
  const done = matches.filter((match) => todoState(match.item.task) === 'done')
  if (matches.length === 0) return <p role="status" className="px-2.5 py-6 text-center text-[12.5px] text-fg-muted">Nothing matches “{query.trim()}”.</p>
  return (
    <div role="list" aria-label="Search results">
      {open.length > 0 && <Heading count={open.length}>To do</Heading>}
      {open.map((match) => <TodoItem key={match.item.task.id} task={match.item.task} match={match.matches} />)}
      {done.length > 0 && <Heading count={done.length}>Done</Heading>}
      {done.slice(0, DONE_RESULTS).map((match) => <TodoItem key={match.item.task.id} task={match.item.task} match={match.matches} />)}
      {done.length > DONE_RESULTS && <p className="px-2.5 py-2 text-[12px] text-fg-subtle">{done.length - DONE_RESULTS} more. Type another word to narrow it down.</p>}
    </div>
  )
}

/** Dragging a to-do up and down its list, and between To do and In progress. */
function useTodoDrag(tasks: readonly TodoTask[]): { dragged: string | null; of: (task: TodoTask) => TodoDrag; ontoStarted: { onDragOver: (event: DragEvent) => void; onDrop: (event: DragEvent) => void } } {
  const [dragged, setDragged] = useState<string | null>(null)
  const [over, setOver] = useState<{ id: string; edge: 'above' | 'below' } | null>(null)
  const end = (): void => { setDragged(null); setOver(null) }
  const accept = (event: DragEvent): boolean => {
    if (!dragged || !event.dataTransfer.types.includes(DRAG_TYPE)) return false
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    return true
  }
  const drop = (columnId: string, beforeId: string | null): void => {
    const task = tasks.find((item) => item.id === dragged)
    end()
    // Let go where it was: nothing to do.
    if (!task || beforeId === task.id || (task.columnId === columnId && todoAfter(task, tasks) === beforeId)) return
    void saveTodo(() => useWorkspace.getState().moveTodoTask(task.id, columnId, beforeId))
  }
  return {
    dragged,
    of: (task) => ({
      dragging: dragged === task.id,
      edge: over?.id === task.id && dragged !== task.id ? over.edge : null,
      onStart: (event) => {
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData(DRAG_TYPE, task.id)
        // After the browser took its picture of the row, which must not be the faded one.
        requestAnimationFrame(() => setDragged(task.id))
      },
      onOver: (event) => {
        if (!accept(event)) return
        const box = event.currentTarget.getBoundingClientRect()
        const edge = event.clientY < box.top + box.height / 2 ? 'above' : 'below'
        setOver((current) => (current?.id === task.id && current.edge === edge ? current : { id: task.id, edge }))
      },
      onDrop: (event) => {
        if (accept(event) && over) drop(task.columnId, over.edge === 'above' ? task.id : todoAfter(task, tasks))
      },
      onEnd: end,
    }),
    ontoStarted: {
      onDragOver: (event) => { if (accept(event)) setOver(null) },
      onDrop: (event) => { if (accept(event)) drop(TODO_STARTED_COLUMN_ID, null) },
    },
  }
}

function TodoLists({ tasks }: { tasks: readonly TodoTask[] }): JSX.Element {
  const drag = useTodoDrag(tasks)
  const started = tasks.filter((task) => todoState(task) === 'started')
  const open = tasks.filter((task) => todoState(task) === 'open')
  const draggedOpen = open.some((task) => task.id === drag.dragged)
  return (
    <>
      {(started.length > 0 || draggedOpen) && (
        <section aria-label="In progress" className="mb-2" data-testid="todo-started">
          <Heading>In progress</Heading>
          <div role="list">
            {started.map((task) => <TodoItem key={task.id} task={task} drag={drag.of(task)} />)}
          </div>
          {started.length === 0 && (
            <div {...drag.ontoStarted} className="my-1 rounded-xl border border-dashed border-accent/60 py-2.5 text-center text-[12.5px] text-fg-muted">Drop here to start</div>
          )}
        </section>
      )}
      <section aria-label="To do" data-testid="todo-open">
        <Heading count={open.length}>To do</Heading>
        {open.length === 0
          ? <p className="px-2.5 py-1 text-[13px] text-fg-muted">{started.length ? 'Nothing else is waiting.' : 'Nothing to do. Add the next thing above.'}</p>
          : <div role="list">{open.map((task) => <TodoItem key={task.id} task={task} drag={drag.of(task)} />)}</div>}
      </section>
    </>
  )
}

function DoneList({ tasks }: { tasks: readonly TodoTask[] }): JSX.Element {
  const groups = todoDoneGroups(tasks, Date.now())
  const [opened, setOpened] = useState<Record<string, boolean>>({})
  if (groups.length === 0) return <p className="px-2.5 py-6 text-center text-[13px] text-fg-muted">What you finish is kept here.</p>
  return (
    <>
      {groups.map((group) => {
        const folded = !(opened[group.label] ?? !group.folded)
        const toggles = group.folded || opened[group.label] !== undefined
        return (
          <section key={group.label} aria-label={group.label} data-testid="todo-done-group">
            {toggles ? (
              <button
                type="button"
                aria-expanded={!folded}
                onClick={() => setOpened((current) => ({ ...current, [group.label]: folded }))}
                className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 text-left text-[12px] font-medium text-fg-muted hover:bg-hover hover:text-fg"
              >
                <span className="flex-1">{group.label}</span>
                <span className="font-normal tabular-nums text-fg-subtle">{group.tasks.length}</span>
                <ChevronRight aria-hidden className={cn('h-3.5 w-3.5 text-fg-subtle transition-transform', !folded && 'rotate-90')} />
              </button>
            ) : <Heading count={group.tasks.length}>{group.label}</Heading>}
            {!folded && <div role="list" className="mb-2">{group.tasks.map((task) => <TodoItem key={task.id} task={task} />)}</div>}
          </section>
        )
      })}
    </>
  )
}

/** The line at the foot that all the finished to-dos are behind. */
function DoneFoot({ tasks }: { tasks: readonly TodoTask[] }): JSX.Element {
  const today = todoDoneGroups(tasks, Date.now()).find((group) => group.label === 'Today')?.tasks.length ?? 0
  return (
    <button
      type="button"
      data-testid="todo-show-done"
      onClick={() => useTodoPanel.setState({ view: 'done', openId: null })}
      className="flex h-11 shrink-0 cursor-pointer items-center gap-2.5 border-t border-line pl-[18px] pr-3 text-left text-[13px] text-fg-muted -outline-offset-2 hover:bg-hover hover:text-fg"
    >
      <TodoGlyph state="done" quiet />
      <span>Done</span>
      <span className="flex-1 text-fg-subtle">{today > 0 && `${today} today`}</span>
      <span className="tabular-nums text-fg-subtle">{tasks.length}</span>
      <ChevronRight aria-hidden className="h-[15px] w-[15px] text-fg-subtle" />
    </button>
  )
}

function UndoBar(): JSX.Element | null {
  const undo = useTodoPanel((panel) => panel.undo)
  return (
    <div role="status" className="relative z-20 h-0">
      {undo && (
        <div key={undo.id} data-testid="todo-undo" className="todo-undo absolute inset-x-2.5 bottom-2.5 flex h-[38px] items-center gap-2.5 rounded-[10px] bg-fg pl-3 pr-1.5 text-[13px] text-bg shadow-lg shadow-shade/25">
          <Check aria-hidden className="h-[15px] w-[15px] shrink-0" strokeWidth={2.5} />
          <span className="min-w-0 flex-1 truncate">{undo.title}</span>
          <button type="button" onClick={undoFinish} className="shrink-0 cursor-pointer rounded-md px-2 py-1 font-semibold hover:bg-bg/15">Undo</button>
        </div>
      )}
    </div>
  )
}

function NoProjects(): JSX.Element {
  const [naming, setNaming] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const focus = useTodoPanel((panel) => panel.focusField)
  useEffect(() => {
    if (!focus) return
    button.current?.focus()
    useTodoPanel.setState({ focusField: false })
  }, [focus])
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 pb-16 text-center">
      <ListTodo aria-hidden className="h-6 w-6 text-fg-subtle" />
      <p className="text-[13px] text-fg-muted">Keep what you want to do next to the work itself, in one list per project.</p>
      <Button ref={button} size="sm" className="cursor-pointer" onClick={() => setNaming(true)}>Create a project</Button>
      <TodoProjectDialog project={null} open={naming} onOpenChange={setNaming} />
    </div>
  )
}

/**
 * To Do, a view of the right-hand sidebar: the open project's to-dos as one list, what is in progress in cards at the top
 * and what is finished behind one line at the foot. A to-do opens where it is, to be read and edited.
 */
export function TodoPanel(): JSX.Element {
  const projects = useWorkspace((state) => state.todoProjects)
  const allTasks = useWorkspace((state) => state.todoTasks)
  const selectedId = useWorkspace((state) => state.selectedTodoProjectId)
  const { view, query } = useTodoPanel()
  const findKey = useShortcutLabel('find')
  const project = projects.find((item) => item.id === selectedId) ?? null
  const tasks = useMemo(() => allTasks.filter((task) => task.todoProjectId === project?.id), [allTasks, project?.id])
  const finished = useMemo(() => tasks.filter((task) => todoState(task) === 'done'), [tasks])
  const panel = useRef<HTMLElement>(null)
  // It goes through everything, so from Done it leaves Done.
  const search = (): void => useTodoPanel.setState({ view: 'list', query: '', openId: null })

  // What had the keyboard may go with the view (the search, the line that opens Done): it stays in To Do then.
  const shownAs = `${view}:${query === null}`
  const before = useRef(shownAs)
  useEffect(() => {
    if (before.current === shownAs) return
    before.current = shownAs
    if (!document.activeElement || document.activeElement === document.body) panel.current?.focus({ preventScroll: true })
  }, [shownAs])

  // The keys that are the Inbox's elsewhere are To Do's while the keyboard is in it.
  const onKeyDownCapture = useCallback((event: KeyboardEvent<HTMLElement>): void => {
    // Dialogs and menus opened from here are drawn elsewhere, though React hands their keys on.
    if (!panel.current?.contains(event.target as Node)) return
    // The description editor keeps Escape for itself, so an open to-do is closed before it gets there.
    if (event.key === 'Escape' && !event.nativeEvent.isComposing && useTodoPanel.getState().openId) useTodoPanel.setState({ openId: null })
    else if (isShortcut(event.nativeEvent, 'find')) search()
    else if (!event.repeat && isShortcut(event.nativeEvent, 'new-task')) useTodoPanel.setState({ view: 'list', query: null, focusField: true })
    else return
    event.preventDefault()
    event.stopPropagation()
  }, [])
  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.defaultPrevented || !panel.current?.contains(event.target as Node)) return
    if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
      // One step back: out of the search, or out of Done.
      const state = useTodoPanel.getState()
      if (state.query !== null) useTodoPanel.setState({ query: null, focusField: true })
      else if (state.view === 'done') useTodoPanel.setState({ view: 'list', focusField: true })
      else return
      event.preventDefault()
      event.stopPropagation()
    } else moveTodoFocus(event)
  }

  return (
    <aside
      ref={panel}
      role="tabpanel"
      tabIndex={-1}
      id="inbox-todo-panel"
      aria-label="To Do"
      data-todo-panel
      data-testid="todo-panel"
      onKeyDownCapture={onKeyDownCapture}
      onKeyDown={onKeyDown}
      className="group/todo-panel flex h-full min-h-0 w-full min-w-0 flex-col border-l border-line bg-panel outline-none"
    >
      <div className={cn(SIDEBAR_TITLE_ROW, 'pl-2')}>
        {view === 'done' && project ? (
          <>
            <Button variant="ghost" size="icon" className="cursor-pointer" aria-label="Back to the list" title="Back to the list" onClick={() => useTodoPanel.setState({ view: 'list', query: null, openId: null })}>
              <ArrowLeft className="h-4 w-4" />
            </Button>
            <h2 className="ml-1 min-w-0 flex-1 truncate text-[13px] font-semibold text-fg">Done <span className="ml-1 font-normal tabular-nums text-fg-subtle">{finished.length}</span></h2>
          </>
        ) : project ? <div className="flex min-w-0 flex-1"><TodoProjectMenu project={project} /></div> : <h2 className="flex-1 pl-1 text-[13px] font-semibold text-fg">To Do</h2>}
        {project && query === null && (
          <Button variant="ghost" size="icon" className="shrink-0 cursor-pointer text-fg-subtle" aria-label="Search to-dos" title={`Search to-dos${findKey.hint}`} onClick={search}>
            <Search className="h-[15px] w-[15px]" />
          </Button>
        )}
      </div>
      {!project ? <NoProjects /> : (
        <Fragment key={project.id}>
          {(view === 'list' || query !== null) && (
            <div className="shrink-0 px-2 pb-1 pt-2.5">{query !== null ? <SearchField query={query} /> : <AddField project={project} />}</div>
          )}
          <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4 pt-1.5" data-testid="todo-scroll">
            {query?.trim() ? <Results tasks={tasks} query={query} /> : view === 'done' ? <DoneList tasks={finished} /> : <TodoLists tasks={tasks} />}
          </div>
          <UndoBar />
          {view === 'list' && query === null && <DoneFoot tasks={finished} />}
        </Fragment>
      )}
    </aside>
  )
}
