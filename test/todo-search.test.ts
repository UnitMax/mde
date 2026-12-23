import { describe, expect, it } from 'vitest'
import type { TodoTask } from '../src/shared/types'
import {
  buildTodoSearchItems,
  searchTodoTasks,
  todoDescriptionSnippet
} from '../src/renderer/lib/todo-search'

function task(overrides: Partial<TodoTask> = {}): TodoTask {
  return {
    id: 'task-1',
    todoProjectId: 'todo-project-1',
    columnId: 'todo',
    number: 1,
    title: 'Task',
    description: '',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  }
}

function search(tasks: TodoTask[], query: string): string[] {
  return searchTodoTasks(buildTodoSearchItems(tasks), query).map((result) => result.item.task.id)
}

describe('To Do search', () => {
  it('lists every task in its own order for an empty query, finished ones too', () => {
    expect(search([task({ id: 'b' }), task({ id: 'a', columnId: 'done' })], '  ')).toEqual(['b', 'a'])
  })

  it('matches titles as case-insensitive subsequences', () => {
    const tasks = [task({ id: 'search', title: 'Add search palette' }), task({ id: 'other', title: 'Fix tabs' })]
    const results = searchTodoTasks(buildTodoSearchItems(tasks), 'srch')

    expect(results.map((result) => result.item.task.id)).toEqual(['search'])
    expect(results[0]?.matches.title).toEqual([4, 7, 8, 9])
  })

  it('matches descriptions by substring within one line', () => {
    const tasks = [
      task({ id: 'described', title: 'Alpha', description: 'First line\nMention the renderer here' }),
      task({ id: 'scattered', title: 'Beta', description: 'r e n d e r e r' })
    ]
    const results = searchTodoTasks(buildTodoSearchItems(tasks), 'render')

    expect(results.map((result) => result.item.task.id)).toEqual(['described'])
    expect(results[0]?.matches.description).toEqual({
      lineIndex: 1,
      line: 'Mention the renderer here',
      positions: [12, 13, 14, 15, 16, 17]
    })
  })

  it('requires every token to match and ranks title matches above description matches', () => {
    const tasks = [
      task({ id: 'in-description', title: 'Alpha', description: 'Keyboard shortcut' }),
      task({ id: 'in-title', title: 'Keyboard shortcut' }),
      task({ id: 'partial', title: 'Keyboard layout' })
    ]

    expect(search(tasks, 'keyboard shortcut')).toEqual(['in-title', 'in-description'])
  })

  it('keeps description highlights on one line across tokens', () => {
    const tasks = [task({ title: 'Alpha', description: 'zeta line\nfoo and bar' })]
    const results = searchTodoTasks(buildTodoSearchItems(tasks), 'bar foo')

    expect(results[0]?.matches.description).toEqual({
      lineIndex: 1,
      line: 'foo and bar',
      positions: [8, 9, 10, 0, 1, 2]
    })
  })

  it('trims long description lines to start near the first match', () => {
    const line = `${'x'.repeat(40)} needle`
    const snippet = todoDescriptionSnippet({ lineIndex: 0, line, positions: [41, 42] })

    expect(snippet.text.startsWith('…')).toBe(true)
    expect(snippet.positions.map((position) => snippet.text[position])).toEqual(['n', 'e'])
    expect(todoDescriptionSnippet({ lineIndex: 0, line: 'short needle', positions: [6] })).toEqual({
      text: 'short needle',
      positions: [6]
    })
  })
})
