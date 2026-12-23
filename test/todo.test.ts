import { describe, expect, it } from 'vitest'
import type { InboxFolder, TodoTask } from '../src/shared/types'
import { todoAfter, todoDoneGroups, todoFolder, todoPrompt } from '../src/renderer/lib/todo'

const task = (id: string, overrides: Partial<TodoTask> = {}): TodoTask => ({
  id, todoProjectId: 'p', columnId: 'todo', number: 1, title: id, description: '',
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', ...overrides,
})
const done = (id: string, at: Date): TodoTask => task(id, { columnId: 'done', doneAt: at.toISOString() })

describe('To Do', () => {
  it('groups what is finished by day this week and by month before, the months folded', () => {
    // A Thursday.
    const now = new Date(2026, 11, 24, 12).getTime()
    const groups = todoDoneGroups([
      done('last year', new Date(2025, 10, 3)),
      done('monday', new Date(2026, 11, 21, 9)),
      done('sunday', new Date(2026, 11, 20, 9)),
      done('november', new Date(2026, 10, 30, 9)),
      done('early', new Date(2026, 11, 24, 1)),
      done('late', new Date(2026, 11, 24, 11)),
      done('yesterday', new Date(2026, 11, 23, 23, 59)),
    ], now)
    expect(groups.map((group) => [group.label, group.tasks.map((item) => item.id), group.folded])).toEqual([
      ['Today', ['late', 'early'], false],
      ['Yesterday', ['yesterday'], false],
      ['Earlier this week', ['monday'], false],
      ['Earlier in December', ['sunday'], true],
      ['November', ['november'], true],
      ['November 2025', ['last year'], true],
    ])
    expect(todoDoneGroups([done('old', new Date(2026, 5, 1))], now)).toMatchObject([{ label: 'June', folded: false }])
  })

  it('asks a thread for the title with the description below', () => {
    expect(todoPrompt({ title: 'Fix login', description: '' })).toBe('Fix login')
    expect(todoPrompt({ title: 'Fix login', description: '- [ ] Test it\n' })).toBe('Fix login\n\n- [ ] Test it')
  })

  it('goes with the Inbox project of the same name, never with a worktree', () => {
    const folders = [{ id: 'w', name: 'app', worktree: {} }, { id: 'a', name: 'App' }] as unknown as InboxFolder[]
    expect(todoFolder({ name: ' app ' }, folders)?.id).toBe('a')
    expect(todoFolder({ name: 'Site' }, folders)).toBeUndefined()
  })

  it('knows which to-do comes after another in its own list', () => {
    const tasks = [task('a'), task('x', { columnId: 'done' }), task('y', { todoProjectId: 'q' }), task('b')]
    expect(todoAfter(tasks[0]!, tasks)).toBe('b')
    expect(todoAfter(tasks[3]!, tasks)).toBeNull()
  })
})
