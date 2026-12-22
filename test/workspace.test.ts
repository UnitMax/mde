import { describe, expect, it } from 'vitest'
import {
  validateTodoProject,
  validateTodoProjectList,
  validateTodoTask,
  validateTodoTaskList,
  validateWorkspace
} from '../src/main/store/workspace'

const todoProject = {
  id: 'todo-project-1',
  name: 'Release plan',
  shorthand: 'ENG',
  nextTaskNumber: 1,
  columns: [
    { id: 'todo', name: 'To Do' },
    { id: 'in-progress', name: 'In Progress' },
    { id: 'done', name: 'Done' },
    { id: 'review', name: 'Review' }
  ],
  createdAt: '2026-01-02T00:00:00.000Z'
}

describe('workspace validation', () => {
  it('validates independent To Do projects', () => {
    expect(validateTodoProject({ ...todoProject, name: '  Release plan  ' })).toEqual(todoProject)
    expect(validateTodoProject({ ...todoProject, name: '' })).toBeNull()
    expect(validateTodoProjectList([todoProject, todoProject, { nope: true }])).toEqual([
      todoProject
    ])
  })

  it('accepts only complete current To Do projects', () => {
    expect(validateTodoProject({
      id: 'legacy',
      name: 'Legacy',
      createdAt: '2026-01-01T00:00:00.000Z'
    })).toBeNull()
    expect(validateTodoProject({ ...todoProject, shorthand: 'eng' })).toBeNull()
    expect(validateTodoProject({ ...todoProject, columns: undefined })).toBeNull()
    expect(validateTodoProject({ ...todoProject, nextTaskNumber: undefined })).toBeNull()

    expect(validateTodoProjectList([
      todoProject,
      { ...todoProject, id: 'duplicate-key' },
      { id: 'legacy', name: 'Legacy' }
    ])).toEqual([todoProject])
  })

  it('validates tasks against arbitrary current columns', () => {

    const projects = new Map([[todoProject.id, todoProject]])
    const task = {
      id: 'task-1',
      todoProjectId: todoProject.id,
      columnId: 'review',
      number: 4,
      title: 'Review release',
      description: 'Check all changes',
      createdAt: '2026-01-03T00:00:00.000Z',
      updatedAt: '2026-01-03T00:00:00.000Z'
    }
    expect(validateTodoTask(task, projects)).toEqual(task)
    expect(validateTodoTask({ ...task, columnId: 'missing' }, projects)).toBeNull()
    expect(validateTodoTaskList([task, task], projects)).toEqual([task])
    expect(validateTodoTask({ ...task, createdAt: undefined }, projects)).toBeNull()
    expect(validateTodoTask({ ...task, updatedAt: undefined }, projects)).toBeNull()
  })

  it('drops the terminal sessions MDE used to keep beside the To Do boards', () => {
    expect(validateWorkspace({ todoProjects: [todoProject], sessions: [{ id: 's', name: 'App', kind: 'native' }] })).toEqual({
      todoProjects: [todoProject],
      todoTasks: [],
    })
  })

  it('starts empty for an invalid workspace', () => {
    expect(validateWorkspace([todoProject])).toEqual({
      todoProjects: [],
      todoTasks: []
    })
  })
})
