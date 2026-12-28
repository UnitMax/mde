import type { WindowSettings } from '@shared/window-settings'
import { writeDraft } from '../../inbox/drafts'
import type { Database } from '../database'
import { StoredList } from '../stored-list'
import { readOldAttachment, type OldData } from './read'

/** What the window kept by itself: its settings, and the zoom factor Chromium had for it. */
export interface OldWindow {
  settings: WindowSettings
  zoom: number | null
}

/** Noted in the new database until the old files and Chromium's old `localStorage` are deleted. */
export const CLEANUP_SETTING = 'import.cleanup'
export interface Cleanup {
  files: string[]
}

/**
 * Puts the data of an earlier MDE into a new, empty database and counts it there. All of it is kept, or the caller
 * throws the database away.
 */
export async function writeOldData(db: Database, folder: string, data: OldData, window: OldWindow, cleanup: Cleanup): Promise<void> {
  const expected: Record<string, number> = {}
  const each = <Item>(table: string, items: Iterable<Item>, write: (item: Item) => void): void => {
    for (const item of items) {
      write(item)
      expected[table] = (expected[table] ?? 0) + 1
    }
  }
  db.transaction(() => {
    each('thread', data.threads, (thread) => db.run('INSERT INTO thread VALUES (?, ?)', thread.id, JSON.stringify(thread)))
    each('folder', data.folders, (folder) => db.run('INSERT INTO folder VALUES (?, ?)', folder.id, JSON.stringify(folder)))
    each('draft', Object.entries(data.drafts), ([key, draft]) => writeDraft(db, key, draft))
    for (const [threadId, list] of data.asides) {
      // Each side question of an earlier version is a side chat of its own.
      each('side_turn', list, ({ id, question, answer, askedAt }) => db.run(
        'INSERT INTO side_turn (id, chat_id, thread_id, question, answer, asked_at) VALUES (?, ?, ?, ?, ?, ?)', id, id, threadId, question, answer, askedAt,
      ))
    }
    for (const [threadId, list] of data.reviews) {
      each('review', list, (record) => db.run('INSERT INTO review (thread_id, data) VALUES (?, ?)', threadId, JSON.stringify(record)))
    }
    for (const [table, items] of [
      ['automation', data.automations], ['todo_project', data.todo.todoProjects], ['todo_task', data.todo.todoTasks], ['sandbox', data.sandboxes],
    ] as const) {
      new StoredList<{ id: string }>(db, table).save(items)
      expected[table] = new Set(items.map((item) => item.id)).size
    }
    each('terminal_directory', data.directories, (entry) => db.run('INSERT INTO terminal_directory VALUES (?, ?)', entry.terminalId, JSON.stringify(entry)))
    // Oldest first: of pages opened at the same moment the one written last counts as the newer.
    each('browser_page', [...data.browserPages].reverse(), (page) => db.run('INSERT INTO browser_page VALUES (?, ?, ?)', page.url, page.title, page.visitedAt))
    each('window_setting', Object.entries(window.settings), ([key, value]) => db.run('INSERT INTO window_setting VALUES (?, ?)', key, value))
    const settings = {
      ...data.settings,
      'inbox.composer': data.composer,
      ...(window.zoom !== null ? { zoom: window.zoom } : {}),
      [CLEANUP_SETTING]: cleanup,
    }
    each('setting', Object.entries(settings), ([key, value]) => db.saveSetting(key, value))
  })
  // One file at a time, so that not all of them are held in memory.
  const sizes = new Map<string, number>()
  for (const [key, draft] of Object.entries(data.drafts)) {
    for (const { id } of draft.attachments) {
      const bytes = await readOldAttachment(folder, id)
      if (db.run('INSERT INTO attachment VALUES (?, ?, ?) ON CONFLICT DO NOTHING', id, key, bytes) && bytes) sizes.set(id, bytes.length)
    }
  }
  for (const [table, count] of Object.entries(expected)) {
    const { found } = db.get<{ found: number }>(`SELECT count(*) AS found FROM ${table}`)!
    if (found !== count) throw new Error(`${table}: ${found} of ${count} were written.`)
  }
  for (const [id, size] of sizes) {
    if (db.get<{ size: number }>('SELECT length(bytes) AS size FROM attachment WHERE id = ?', id)?.size !== size) throw new Error('A file of a draft was not written whole.')
  }
}
