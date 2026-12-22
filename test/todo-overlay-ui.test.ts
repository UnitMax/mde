// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TodoProject, TodoTask } from '../src/shared/types'

// The description editor needs a real browser.
vi.mock('../src/renderer/components/MarkdownEditor', () => ({ MarkdownEditor: () => createElement('textarea') }))

import { TodoOverlay, toggleTodo } from '../src/renderer/components/TodoOverlay'
import { useWorkspace } from '../src/renderer/store/workspace'

const project = (id: string, name: string): TodoProject => ({
  id, name, shorthand: 'APP', nextTaskNumber: 2, createdAt: '2026-01-01T00:00:00.000Z',
  columns: [{ id: 'todo', name: 'To Do' }, { id: 'done', name: 'Done' }],
})
const task: TodoTask = {
  id: 't1', todoProjectId: 'p1', columnId: 'todo', number: 1, title: 'Ship it', description: '',
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
}
let root: Root
let container: HTMLDivElement
let composer: HTMLTextAreaElement
const q = (testId: string): HTMLElement | null => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
const place = (): string => useWorkspace.getState().todoPlace
const click = (element: Element): Promise<void> => act(async () => (element as HTMLElement).click())
const key = async (init: KeyboardEventInit, target: Element = q('todo-overlay')!): Promise<KeyboardEvent> => {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  await act(async () => { target.dispatchEvent(event) })
  return event
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe(): void {} disconnect(): void {} unobserve(): void {} })
  useWorkspace.setState({
    todoPlace: 'hidden', platform: { platform: 'win32', isWindows: true },
    todoProjects: [project('p1', 'App'), project('p2', 'Site')], todoTasks: [task], selectedTodoProjectId: 'p1',
  })
  composer = document.createElement('textarea')
  container = document.createElement('div')
  document.body.append(composer, container)
  root = createRoot(container)
  await act(async () => root.render(createElement(TodoOverlay)))
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

describe('To Do over the window', () => {
  it('drops down with its projects and board, takes the keyboard, and gives it back', async () => {
    expect(q('todo-overlay')).toBeNull()
    composer.focus()
    await act(async () => toggleTodo())
    expect(q('todo-overlay')!.dataset.full).toBeUndefined()
    expect(q('todo-overlay')!.textContent).toContain('Ship it')
    expect(q('todo-overlay')!.contains(document.activeElement)).toBe(true)
    await act(async () => toggleTodo())
    expect(q('todo-overlay')).toBeNull()
    expect(document.activeElement).toBe(composer)
  })

  it('fills the window only with its button, and drops down again the next time', async () => {
    await act(async () => toggleTodo())
    await click(q('todo-fill')!)
    expect(q('todo-overlay')!.dataset.full).toBe('true')
    expect(q('todo-backdrop')).toBeNull()
    await click(q('todo-fill')!)
    expect(place()).toBe('drop-down')
    await click(q('todo-fill')!)
    await click(q('todo-hide')!)
    await act(async () => toggleTodo())
    expect(place()).toBe('drop-down')
  })

  it('goes with a click beside it or Escape, but not with Escape in a field', async () => {
    await act(async () => toggleTodo())
    await act(async () => { q('todo-backdrop')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true })) })
    expect(place()).toBe('hidden')
    await act(async () => toggleTodo())
    const field = document.createElement('input')
    q('todo-overlay')!.append(field)
    await key({ key: 'Escape' }, field)
    expect(place()).toBe('drop-down')
    await key({ key: 'Escape' })
    expect(place()).toBe('hidden')
  })

  it('switches projects', async () => {
    await act(async () => toggleTodo())
    await click(Array.from(q('todo-project-list')!.querySelectorAll('button')).find((button) => button.textContent === 'Site')!)
    expect(q('todo-overlay')!.querySelector('h1')!.textContent).toBe('Site')
  })

  it('starts a task with Ctrl+N and keeps it open when To Do goes; the key is the Inbox\'s while To Do is away', async () => {
    expect((await key({ key: 'n', code: 'KeyN', ctrlKey: true }, document.body)).defaultPrevented).toBe(false)
    await act(async () => toggleTodo())
    expect((await key({ key: 'n', code: 'KeyN', ctrlKey: true })).defaultPrevented).toBe(true)
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
    await act(async () => useWorkspace.getState().setTodoPlace('hidden'))
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  })

  it('offers a first project where there is none, and can still be put away', async () => {
    await act(async () => useWorkspace.setState({ todoProjects: [], selectedTodoProjectId: null }))
    await act(async () => toggleTodo())
    expect(q('todo-overlay')!.textContent).toContain('No To Do project selected')
    await click(q('todo-hide')!)
    expect(place()).toBe('hidden')
  })
})
