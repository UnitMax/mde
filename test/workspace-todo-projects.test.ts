import { beforeEach, describe, expect, it } from 'vitest'
import {
  createTodoTask,
  createTodoProject,
  initWorkspaceStore,
  loadWorkspace,
  moveTodoTask,
  removeTodoProject,
  removeTodoTask,
  updateTodoProject,
  updateTodoTask
} from '../src/main/store/workspace'
import type { Database } from '../src/main/store/database'
import { fillList, listed, memoryDatabase, refuseWrites } from './helpers/database'

describe('To Do project persistence', () => {
  let db: Database

  beforeEach(() => {
    db = memoryDatabase()
    initWorkspaceStore(db)
  })

  it('creates, renames, and removes To Do projects independently', async () => {
    const todoProject = await createTodoProject({ name: '  Release plan  ' })

    expect(todoProject.name).toBe('Release plan')
    expect(await updateTodoProject({
      id: todoProject.id,
      patch: { name: 'Launch plan' }
    })).toMatchObject({ id: todoProject.id, name: 'Launch plan' })

    await removeTodoProject(todoProject.id)

    const workspace = await loadWorkspace()
    expect(workspace.todoProjects).toEqual([])
  })

  it('persists To Do projects across store reloads', async () => {
    const project = await createTodoProject({ name: 'Roadmap' })

    initWorkspaceStore(db)

    expect((await loadWorkspace()).todoProjects).toEqual([project])
  })

  it('says when a change could not be saved, and saves it with the next one', async () => {
    const project = await createTodoProject({ name: 'Roadmap' })
    const allow = refuseWrites(db)
    await expect(updateTodoProject({ id: project.id, patch: { name: 'Plan' } })).rejects.toThrow()
    allow()
    const task = await createTodoTask({ todoProjectId: project.id, columnId: 'todo', title: 'First', description: '' })
    initWorkspaceStore(db)
    expect(await loadWorkspace()).toMatchObject({ todoProjects: [{ name: 'Plan' }], todoTasks: [{ id: task.id }] })
  })

  it('retries both lists when removing a project fails after its row was deleted', async () => {
    const project = await createTodoProject({ name: 'Roadmap' })
    const task = await createTodoTask({ todoProjectId: project.id, columnId: 'todo', title: 'First', description: '' })
    db.exec(`CREATE TEMP TRIGGER fail_delete BEFORE DELETE ON todo_task
      BEGIN SELECT RAISE(ABORT, 'task deletion failed'); END`)
    await expect(removeTodoProject(project.id)).rejects.toThrow('task deletion failed')
    expect(listed(db, 'todo_project')).toMatchObject([{ id: project.id }])
    expect(listed(db, 'todo_task')).toEqual([task])

    db.exec('DROP TRIGGER fail_delete')
    await removeTodoProject(project.id)
    initWorkspaceStore(db)
    expect(await loadWorkspace()).toEqual({ todoProjects: [], todoTasks: [] })
  })

  it('keeps the rows it cannot read when it saves others', async () => {
    const project = await createTodoProject({ name: 'Roadmap' })
    const task = await createTodoTask({ todoProjectId: project.id, columnId: 'todo', title: 'First', description: '' })
    db.run("INSERT INTO todo_project VALUES ('later', 9, ?)", JSON.stringify({ id: 'later', name: 'Of a later version' }))
    db.run("INSERT INTO todo_task VALUES ('odd', 9, ?)", JSON.stringify({ ...task, id: 'odd', columnId: 'unknown' }))
    initWorkspaceStore(db)
    expect(await loadWorkspace()).toMatchObject({ todoProjects: [{ id: project.id }], todoTasks: [{ id: task.id }] })
    await removeTodoTask(task.id)
    expect(listed(db, 'todo_project').map((row) => row.id)).toEqual([project.id, 'later'])
    expect(listed(db, 'todo_task').map((row) => row.id)).toEqual(['odd'])
  })

  it('allocates monotonic task numbers and never reuses a deleted number', async () => {
    const project = await createTodoProject({ name: 'Engineering' })
    const first = await createTodoTask({
      todoProjectId: project.id,
      columnId: 'todo',
      title: 'First task',
      description: ''
    })
    await removeTodoTask(first.id)
    const second = await createTodoTask({
      todoProjectId: project.id,
      columnId: 'todo',
      title: 'Second task',
      description: 'Details'
    })

    expect(first.number).toBe(1)
    expect(second.number).toBe(2)
    expect((await loadWorkspace()).todoProjects[0]?.nextTaskNumber).toBe(3)
  })

  it('updates task content and persists movement within and across columns', async () => {
    const project = await createTodoProject({ name: 'Engineering' })
    const first = await createTodoTask({
      todoProjectId: project.id,
      columnId: 'todo',
      title: 'First',
      description: ''
    })
    const second = await createTodoTask({
      todoProjectId: project.id,
      columnId: 'todo',
      title: 'Second',
      description: ''
    })
    const inProgress = await createTodoTask({
      todoProjectId: project.id,
      columnId: 'in-progress',
      title: 'Started',
      description: ''
    })

    await moveTodoTask({ id: second.id, columnId: 'todo', beforeId: first.id })
    await moveTodoTask({ id: first.id, columnId: 'in-progress', beforeId: inProgress.id })
    const updated = await updateTodoTask({
      id: second.id,
      patch: { title: 'Renamed', description: 'More context' }
    })

    const tasks = (await loadWorkspace()).todoTasks
    expect(tasks.filter((task) => task.columnId === 'todo').map((task) => task.id)).toEqual([
      second.id
    ])
    expect(tasks.filter((task) => task.columnId === 'in-progress').map((task) => task.id)).toEqual([
      first.id,
      inProgress.id
    ])
    expect(updated).toMatchObject({ title: 'Renamed', description: 'More context' })
  })

  it('gives every project a shorthand of its own, which older versions read it by, and removes its tasks with it', async () => {
    const names = ['Engineering', 'Engineering', '2 Été', '日本']
    const projects = []
    for (const name of names) projects.push(await createTodoProject({ name }))
    expect(projects.map((project) => project.shorthand)).toEqual(['ENGINE', 'ENGINE2', 'ETE', 'XX'])
    await createTodoTask({ todoProjectId: projects[0]!.id, columnId: 'todo', title: 'Task', description: '' })
    await removeTodoProject(projects[0]!.id)
    initWorkspaceStore(db)
    expect((await loadWorkspace()).todoTasks).toEqual([])
    expect((await loadWorkspace()).todoProjects).toHaveLength(3)
  })

  it('adds a task at the top, and keeps when it was finished until it is taken back', async () => {
    const project = await createTodoProject({ name: 'App' })
    const input = { todoProjectId: project.id, columnId: 'todo', description: '' }
    const first = await createTodoTask({ ...input, title: 'First' })
    const second = await createTodoTask({ ...input, title: 'Second' })
    expect((await loadWorkspace()).todoTasks.map((task) => task.id)).toEqual([second.id, first.id])

    await moveTodoTask({ id: first.id, columnId: 'done', beforeId: null })
    initWorkspaceStore(db)
    const finished = (await loadWorkspace()).todoTasks.find((task) => task.id === first.id)!
    expect(finished.doneAt).toBe(finished.updatedAt)
    // Editing a finished task does not finish it again.
    expect((await updateTodoTask({ id: first.id, patch: { title: 'Renamed' } }))!.doneAt).toBe(finished.doneAt)
    await moveTodoTask({ id: first.id, columnId: 'todo', beforeId: second.id })
    expect((await loadWorkspace()).todoTasks[0]).not.toHaveProperty('doneAt')
  })

  it('takes the last change of a task finished before that was kept', async () => {
    const at = '2026-01-02T00:00:00.000Z'
    fillList(db, 'todo_project', [{ id: 'p', name: 'App', shorthand: 'APP', nextTaskNumber: 2, createdAt: at, columns: [{ id: 'todo', name: 'To Do' }, { id: 'done', name: 'Done' }] }])
    fillList(db, 'todo_task', [{ id: 't', todoProjectId: 'p', columnId: 'done', number: 1, title: 'Old', description: '', createdAt: at, updatedAt: at }])
    expect((await updateTodoTask({ id: 't', patch: { description: 'A note' } }))!.doneAt).toBe(at)
  })

  it('keeps the draft and then the thread started from a task', async () => {
    const project = await createTodoProject({ name: 'App' })
    const task = await createTodoTask({ todoProjectId: project.id, columnId: 'todo', title: 'Task', description: '' })
    await updateTodoTask({ id: task.id, patch: { draftId: 'drf_1' } })
    await updateTodoTask({ id: task.id, patch: { threadId: 'ses_1', draftId: null } })
    initWorkspaceStore(db)
    const kept = (await loadWorkspace()).todoTasks[0]
    expect(kept).toMatchObject({ threadId: 'ses_1' })
    expect(kept).not.toHaveProperty('draftId')
  })
})
