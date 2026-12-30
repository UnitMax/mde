// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { InboxThread, TodoProject, TodoTask } from '../src/shared/types'

// The description editor needs a real browser.
vi.mock('../src/renderer/components/MarkdownEditor', () => ({
  MarkdownEditor: ({ defaultValue, onChange }: { defaultValue: string; onChange: (value: string) => void }) =>
    createElement('textarea', { 'data-testid': 'description', defaultValue, onInput: (event: { target: HTMLTextAreaElement }) => onChange(event.target.value) }),
}))

import { TodoPanel } from '../src/renderer/components/todo/TodoPanel'
import { useInboxChanges } from '../src/renderer/store/inbox-changes'
import { useInboxChat } from '../src/renderer/store/inbox-chat'
import { useInboxDrafts } from '../src/renderer/store/inbox-drafts'
import { TODO_LEAVE_MS, TODO_UNDO_MS, toggleTodo, useTodoPanel } from '../src/renderer/store/todo-panel'
import { useWorkspace } from '../src/renderer/store/workspace'

const at = '2026-01-01T00:00:00.000Z'
const project = (id: string, name: string): TodoProject => ({
  id, name, shorthand: 'APP', nextTaskNumber: 9, createdAt: at,
  columns: [{ id: 'todo', name: 'To Do' }, { id: 'in-progress', name: 'In Progress' }, { id: 'done', name: 'Done' }],
})
const task = (id: string, columnId = 'todo', overrides: Partial<TodoTask> = {}): TodoTask => ({
  id, todoProjectId: 'p1', columnId, number: 1, title: `Title ${id}`, description: '', createdAt: at, updatedAt: at, ...overrides,
})

// The main process, in short: it changes the list it was given and answers as the real one does.
const api = {
  todoTasks: {
    create: vi.fn(async (input: object) => ({ ...task('new'), ...input })),
    update: vi.fn(async ({ id, patch }: { id: string; patch: Record<string, unknown> }) => {
      const next = { ...useWorkspace.getState().todoTasks.find((item) => item.id === id)!, ...patch } as Record<string, unknown>
      for (const key of ['threadId', 'draftId']) if (next[key] === null) delete next[key]
      return next
    }),
    move: vi.fn(async ({ id, columnId, beforeId }: { id: string; columnId: string; beforeId: string | null }) => {
      const tasks = useWorkspace.getState().todoTasks.filter((item) => item.id !== id)
      const moved = { ...useWorkspace.getState().todoTasks.find((item) => item.id === id)!, columnId }
      tasks.splice(beforeId ? tasks.findIndex((item) => item.id === beforeId) : tasks.length, 0, moved)
      return tasks
    }),
    remove: vi.fn(async () => undefined),
  },
  todoProjects: { create: vi.fn(async ({ name }: { name: string }) => project('p9', name)) },
  chat: { draft: vi.fn(async () => ({})), drafts: vi.fn(async (): Promise<unknown> => ({ drafts: [], threads: [] })) },
  inbox: { setRead: vi.fn(async () => null) },
}

let root: Root
let container: HTMLDivElement
const all = (testId: string): HTMLElement[] => Array.from(container.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`))
const q = (testId: string): HTMLElement | null => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
const item = (id: string): HTMLElement => container.querySelector<HTMLElement>(`[data-todo-id="${id}"]`)!
const ids = (section: string): string[] => Array.from(q(section)?.querySelectorAll<HTMLElement>('[data-todo-id]') ?? []).map((element) => element.dataset.todoId!)
const click = (element: Element | null): Promise<void> => act(async () => (element as HTMLElement).click())
const wait = (ms: number): Promise<void> => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const type = (field: HTMLElement, value: string): Promise<void> => act(async () => {
  const proto = field instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, value)
  field.dispatchEvent(new Event('input', { bubbles: true }))
})
const key = async (target: Element, init: KeyboardEventInit): Promise<KeyboardEvent> => {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  await act(async () => { target.dispatchEvent(event) })
  return event
}

beforeEach(async () => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe(): void {} disconnect(): void {} unobserve(): void {} })
  vi.clearAllMocks()
  Object.assign(window, { api })
  useWorkspace.setState({
    platform: { platform: 'win32', isWindows: true }, fileTreeCollapsed: false, inboxThreads: [], selectedInboxThreadId: 'ses_open',
    todoProjects: [project('p1', 'App'), project('p2', 'Site')], selectedTodoProjectId: 'p1',
    todoTasks: [task('a'), task('b', 'todo', { description: 'About b' }), task('c'), task('s', 'in-progress'), task('d', 'done'), task('other', 'todo', { todoProjectId: 'p2' })],
  })
  useInboxChat.setState({ folders: [{ id: 'fld_site', name: 'Site' }, { id: 'fld_app', name: 'app' }] as never, composer: {} })
  useInboxChanges.setState({ tab: 'todo' })
  useTodoPanel.setState({ view: 'list', query: null, openId: null, leaving: {}, undo: null, focusField: false })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root.render(createElement(TodoPanel)))
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.replaceChildren()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('To Do in the sidebar', () => {
  it('lists the open project: in progress first, then to do, with the finished ones behind a line', async () => {
    expect(ids('todo-started')).toEqual(['s'])
    expect(ids('todo-open')).toEqual(['a', 'b', 'c'])
    expect(q('todo-show-done')!.textContent).toContain('1')
    expect(container.textContent).not.toContain('Title d')
    expect(container.textContent).not.toContain('APP')
    await click(q('todo-show-done'))
    expect(container.textContent).toContain('Title d')
    expect(q('todo-add')).toBeNull()
  })

  it('adds what is typed to the top with Enter and keeps the field for the next', async () => {
    await type(q('todo-add')!, '  Ship it ')
    await act(async () => (q('todo-add')!.closest('form') as HTMLFormElement).requestSubmit())
    expect(api.todoTasks.create).toHaveBeenCalledWith({ todoProjectId: 'p1', columnId: 'todo', title: 'Ship it', description: '' })
    expect(ids('todo-open')[0]).toBe('new')
    expect((q('todo-add') as HTMLInputElement).value).toBe('')
  })

  it('gives the words back when they could not be saved', async () => {
    api.todoTasks.create.mockRejectedValueOnce(new Error('Disk full'))
    await type(q('todo-add')!, 'Ship it')
    await act(async () => (q('todo-add')!.closest('form') as HTMLFormElement).requestSubmit())
    expect((q('todo-add') as HTMLInputElement).value).toBe('Ship it')
  })

  it('finishes a to-do with its circle and takes it back to its place with Undo', async () => {
    await click(item('b').querySelector('[data-testid="todo-mark"]'))
    expect(item('b').className).toContain('todo-leaving')
    expect(api.todoTasks.move).not.toHaveBeenCalled()
    await wait(TODO_LEAVE_MS)
    expect(ids('todo-open')).toEqual(['a', 'c'])
    await click(q('todo-undo')!.querySelector('button'))
    expect(ids('todo-open')).toEqual(['a', 'b', 'c'])
    expect(q('todo-undo')).toBeNull()

    await click(item('a').querySelector('[data-testid="todo-mark"]'))
    await wait(TODO_LEAVE_MS)
    await wait(TODO_UNDO_MS)
    expect(q('todo-undo')).toBeNull()
  })

  it('opens in place, saves what is typed by itself, and at once when it is closed', async () => {
    await click(item('b').querySelector('[data-todo-row]'))
    expect((q('description') as HTMLTextAreaElement).value).toBe('About b')
    await type(q('todo-title-field')!, 'New title')
    await type(q('description')!, 'More')
    expect(api.todoTasks.update).not.toHaveBeenCalled()
    await wait(500)
    expect(api.todoTasks.update).toHaveBeenCalledExactlyOnceWith({ id: 'b', patch: { title: 'New title', description: 'More' } })
    // An empty title is never saved.
    await type(q('todo-title-field')!, ' ')
    await wait(500)
    expect(api.todoTasks.update).toHaveBeenCalledTimes(1)
    await type(q('description')!, 'Even more')
    expect((await key(q('description')!, { key: 'Enter', code: 'Enter', ctrlKey: true })).defaultPrevented).toBe(true)
    expect(api.todoTasks.update).toHaveBeenLastCalledWith({ id: 'b', patch: { description: 'Even more' } })
    expect(q('description')).toBeNull()
  })

  it('keeps the room at the end of every row, with or without a description, so the title never wraps on hover', async () => {
    for (const id of ['a', 'b', 'c']) {
      const slot = item(id).querySelector('[data-testid="todo-slot"]')!
      expect(slot.classList).toContain('todo-slot')
      // The button lies over the slot and takes no room of its own.
      expect(slot.querySelector('[data-testid="todo-start"]')!.classList).toContain('absolute')
    }
  })

  it('starts one, and puts it back at the top', async () => {
    await click(item('c').querySelector('[data-testid="todo-start"]'))
    expect(ids('todo-started')).toEqual(['s', 'c'])
    await click(item('c').querySelector('[data-todo-row]'))
    await click(q('todo-change-state'))
    expect(ids('todo-open')).toEqual(['c', 'a', 'b'])
  })

  it('searches everything, finished ones too, and Escape goes back a step at a time', async () => {
    await key(q('todo-add')!, { key: 'f', code: 'KeyF', ctrlKey: true })
    await type(q('todo-search')!, 'about')
    expect(all('todo-item').map((element) => element.dataset.todoId)).toEqual(['b'])
    await type(q('todo-search')!, 'title d')
    expect(all('todo-item').map((element) => element.dataset.todoId)).toEqual(['d'])
    await click(item('d').querySelector('[data-todo-row]'))
    await key(q('description')!, { key: 'Escape' })
    expect(q('description')).toBeNull()
    expect(q('todo-search')).not.toBeNull()
    await key(q('todo-search')!, { key: 'Escape' })
    expect(q('todo-search')).toBeNull()
    expect(document.activeElement).toBe(q('todo-add'))
  })

  it('goes through the list with the arrow keys', async () => {
    q('todo-add')!.focus()
    await key(document.activeElement!, { key: 'ArrowDown' })
    expect(item('s').contains(document.activeElement)).toBe(true)
    await key(document.activeElement!, { key: 'ArrowDown' })
    expect(item('a').contains(document.activeElement)).toBe(true)
    await key(document.activeElement!, { key: 'ArrowUp' })
    await key(document.activeElement!, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(q('todo-add'))
  })

  it('offers a first project where there is none', async () => {
    await act(async () => useWorkspace.setState({ todoProjects: [], selectedTodoProjectId: null }))
    await click(Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Create a project')!)
    const name = document.querySelector<HTMLInputElement>('#todo-project-name')!
    await type(name, 'Plans')
    await act(async () => (name.closest('form') as HTMLFormElement).requestSubmit())
    expect(api.todoProjects.create).toHaveBeenCalledWith({ name: 'Plans' })
    expect(q('todo-project-menu')!.textContent).toBe('Plans')
  })
})

describe('the key of To Do', () => {
  it('shows it with the keyboard in the field, comes back to it, and hides it from there', async () => {
    const composer = document.createElement('textarea')
    document.body.append(composer)
    composer.focus()
    useWorkspace.setState({ fileTreeCollapsed: true })
    useInboxChanges.setState({ tab: 'files' })
    await act(async () => toggleTodo())
    expect(useInboxChanges.getState().tab).toBe('todo')
    expect(useWorkspace.getState().fileTreeCollapsed).toBe(false)
    expect(document.activeElement).toBe(q('todo-add'))
    composer.focus()
    await act(async () => toggleTodo())
    expect(useWorkspace.getState().fileTreeCollapsed).toBe(false)
    expect(document.activeElement).toBe(q('todo-add'))
    await act(async () => toggleTodo())
    expect(useWorkspace.getState().fileTreeCollapsed).toBe(true)
    expect(document.activeElement).toBe(composer)
  })
})

describe('a thread started from a to-do', () => {
  const start = async (): Promise<string> => {
    await click(item('b').querySelector('[data-todo-row]'))
    await click(q('todo-start-thread'))
    return useInboxDrafts.getState().page.id
  }

  it('opens a new thread with the to-do in its box, in the project of the same name', async () => {
    const draftId = await start()
    expect(api.chat.draft).toHaveBeenCalledWith({ key: `draft:${draftId}`, action: 'text', text: 'Title b\n\nAbout b', folderId: 'fld_app' })
    expect(useInboxChat.getState().composer.folderId).toBe('fld_app')
    expect(useWorkspace.getState().selectedInboxThreadId).toBeNull()
    expect(useWorkspace.getState().todoTasks.find((entry) => entry.id === 'b')!.draftId).toBe(draftId)
  })

  it('goes back to a draft that was not sent instead of making another', async () => {
    const draftId = await start()
    await act(async () => useInboxDrafts.getState().leave())
    api.chat.draft.mockClear()
    api.chat.drafts.mockResolvedValue({ drafts: [{ id: draftId, folderId: 'fld_app', preview: '', attachments: 0, updatedAt: 1 }], threads: [] })
    await click(q('todo-start-thread'))
    expect(useInboxDrafts.getState().page).toMatchObject({ id: draftId, opened: true })
    expect(api.chat.draft).not.toHaveBeenCalled()
    api.chat.drafts.mockResolvedValue({ drafts: [], threads: [] })
  })

  it('says the same in the right-click menu as on the button, and starts anew once the draft is deleted', async () => {
    const menu = async (): Promise<string[]> => {
      await act(async () => { item('b').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })) })
      const labels = Array.from(document.querySelectorAll('[role="menuitem"]')).map((entry) => entry.textContent!)
      await key(document.querySelector('[role="menu"]')!, { key: 'Escape' })
      return labels
    }
    await start()
    expect(q('todo-start-thread')!.textContent).toBe('Open the draft')
    await key(q('description')!, { key: 'Escape' })
    expect(await menu()).toContain('Open the draft')
    // The page moved on and the draft is not among those kept.
    await act(async () => useInboxDrafts.getState().leave())
    expect(await menu()).toContain('Start a thread')
  })

  it('puts the to-do in progress once it is sent, and says how the thread is getting on', async () => {
    const draftId = await start()
    const thread = { id: 'ses_new', title: 'Fix b', status: 'attention', attentionReason: 'permission', lastActivityAt: 1, readAt: 1 } as InboxThread
    await act(async () => {
      useWorkspace.setState({ inboxThreads: [thread] })
      await useWorkspace.getState().linkTodoThread(draftId, 'ses_new')
    })
    expect(ids('todo-started')).toEqual(['s', 'b'])
    expect(useWorkspace.getState().todoTasks.find((entry) => entry.id === 'b')).toMatchObject({ threadId: 'ses_new' })
    expect(q('todo-thread')!.textContent).toBe('Fix bNeeds permission')
    await click(q('todo-thread'))
    expect(useWorkspace.getState().selectedInboxThreadId).toBe('ses_new')
  })
})
