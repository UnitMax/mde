import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { writeDraft } from '../src/main/inbox/drafts'
import { openDatabase, TIDY_MS, type Database } from '../src/main/store/database'
import { StoredList } from '../src/main/store/stored-list'
import { listed, memoryDatabase, refuseWrites } from './helpers/database'

let directory = ''
let file = ''
const opened: Database[] = []
const open = (...args: Parameters<typeof openDatabase> extends [string, ...infer Rest] ? Rest : never): Database => {
  const db = openDatabase(file, ...args)
  opened.push(db)
  return db
}
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'mde-database-'))
  file = join(directory, 'mde.db')
})
afterEach(() => {
  vi.restoreAllMocks()
  for (const db of opened.splice(0)) db.close()
  rmSync(directory, { recursive: true, force: true })
})

const version = (db: Database): number => db.get<{ user_version: number }>('PRAGMA user_version')!.user_version

describe('opening the database', () => {
  it('makes one that only this account can read, and leaves a single file when it is closed', () => {
    const db = open()
    db.saveSetting('quit', { openCode: 'keep' })
    if (process.platform !== 'win32') {
      expect(statSync(file).mode & 0o777).toBe(0o600)
      expect(statSync(`${file}-wal`).mode & 0o777).toBe(0o600)
    }
    db.close()
    expect(readdirSync(directory)).toEqual(['mde.db'])
    expect(open().setting('quit')).toEqual({ openCode: 'keep' })
  })

  it('lets no second process have it, and says so instead of starting empty', () => {
    open()
    expect(() => openDatabase(file)).toThrow(expect.objectContaining({ reason: 'unreadable', code: 'database is locked, 5' }))
  })

  it('refuses a damaged file and one from a newer MDE, and leaves both as they are', () => {
    const text = 'not a database, but long enough to be taken for one'.repeat(20)
    writeFileSync(file, text)
    expect(() => openDatabase(file)).toThrow(expect.objectContaining({ reason: 'damaged', message: 'mde.db is damaged.' }))
    expect(readFileSync(file, 'utf8')).toBe(text)
    rmSync(file)
    const newer = new DatabaseSync(file)
    newer.exec('PRAGMA user_version = 99')
    newer.close()
    expect(() => openDatabase(file)).toThrow(expect.objectContaining({ reason: 'newer' }))
    const same = new DatabaseSync(file)
    expect(same.prepare('PRAGMA user_version').get()).toEqual({ user_version: 99 })
    same.close()
  })

  it.each(['draft upsert', 'page title update'])('clears replaced text from both files after a %s', (change) => {
    vi.useFakeTimers()
    try {
      const db = open()
      const write = (text: string): void => {
        if (change === 'draft upsert') writeDraft(db, 'draft:drf_one', { text, revision: 1, attachments: [] })
        else db.run('UPDATE browser_page SET title = ?', text)
      }
      if (change === 'page title update') db.run('INSERT INTO browser_page VALUES (?, ?, ?)', 'https://example.com/', '', 1)
      write('original-private-text')
      vi.advanceTimersByTime(TIDY_MS)
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      expect(readFileSync(file).includes('original-private-text')).toBe(true)

      write('intermediate-private-text')
      vi.advanceTimersByTime(TIDY_MS / 2)
      write('current-text')
      expect(readFileSync(`${file}-wal`).includes('intermediate-private-text')).toBe(true)
      // The second edit shares the first edit's deadline.
      vi.advanceTimersByTime(TIDY_MS / 2)
      expect(statSync(`${file}-wal`).size).toBe(0)
      const saved = readFileSync(file)
      expect(saved.includes('private-text')).toBe(false)
      expect(saved.includes('current-text')).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('leaves nothing of a deleted thread on the disk while MDE stays open', () => {
    vi.useFakeTimers()
    try {
      const db = open()
      const onDisk = (): boolean => [file, `${file}-wal`].some((path) => existsSync(path) && readFileSync(path).includes('SECRET'))
      db.run('INSERT INTO thread VALUES (?, ?)', 'ses_a', '{}')
      db.run('INSERT INTO side_turn (id, chat_id, thread_id, question, answer, asked_at) VALUES (?, ?, ?, ?, ?, ?)', 'a', 'c', 'ses_a', 'SECRET?', 'SECRET '.repeat(2000), 1)
      db.run('INSERT INTO draft VALUES (?, ?, ?)', 'thread:ses_a', 'ses_a', '{"text":"SECRET"}')
      db.run('INSERT INTO attachment VALUES (?, ?, ?)', 'f', 'thread:ses_a', Buffer.from('SECRET '.repeat(50_000)))
      expect(onDisk()).toBe(true)
      db.run('DELETE FROM thread WHERE id = ?', 'ses_a')
      expect(db.get('SELECT (SELECT count(*) FROM side_turn) + (SELECT count(*) FROM attachment) AS n')).toEqual({ n: 0 })
      vi.advanceTimersByTime(TIDY_MS)
      expect(onDisk()).toBe(false)
      // It goes on working, and closing it while another is due is no trouble.
      db.saveSetting('quit', 1)
      db.saveSetting('quit', undefined)
      db.close()
      vi.advanceTimersByTime(TIDY_MS)
    } finally {
      vi.useRealTimers()
    }
  })

  it('leaves nothing of what was deleted in the file', () => {
    const db = open()
    const size = (): number => statSync(file).size
    for (let index = 0; index < 200; index += 1) db.saveSetting(`key-${index}`, `SECRET-${'x'.repeat(2000)}`)
    db.close()
    const full = size()
    const again = open()
    for (let index = 0; index < 200; index += 1) again.saveSetting(`key-${index}`, undefined)
    again.close()
    expect(readFileSync(file).includes('SECRET')).toBe(false)
    expect(size()).toBeLessThan(full / 2)
  })
})

describe('bringing an older database up to date', () => {
  const first = (db: Database): void => db.exec('CREATE TABLE note (text TEXT) STRICT')
  const second = (db: Database): void => db.exec("ALTER TABLE note ADD COLUMN color TEXT NOT NULL DEFAULT 'red'")
  const third = (db: Database): void => db.exec('UPDATE note SET color = upper(color)')

  it('runs only the steps that are missing, and keeps the file as it was until the start after', () => {
    const old = open([first])
    old.run('INSERT INTO note VALUES (?)', 'kept')
    old.close()
    const db = open([first, second, third])
    expect(version(db)).toBe(3)
    expect(db.all('SELECT * FROM note')).toEqual([{ text: 'kept', color: 'RED' }])
    db.close()
    expect(readdirSync(directory).sort()).toEqual(['mde.db', 'mde.db.before-3'])
    if (process.platform !== 'win32') expect(statSync(`${file}.before-3`).mode & 0o777).toBe(0o600)
    const before = new DatabaseSync(`${file}.before-3`)
    expect(before.prepare('SELECT * FROM note').all()).toEqual([{ text: 'kept' }])
    before.close()
    open([first, second, third])
    expect(existsSync(`${file}.before-3`)).toBe(false)
  })

  it('changes nothing when a step fails', () => {
    const old = open([first])
    old.run('INSERT INTO note VALUES (?)', 'kept')
    old.close()
    expect(() => openDatabase(file, [first, second, () => { throw new Error('a bug') }])).toThrow(expect.objectContaining({ reason: 'outdated' }))
    // Also one SQLite refuses, which is not a file that could not be read.
    expect(() => openDatabase(file, [first, second, (db) => db.exec('INSERT INTO gone VALUES (1)')])).toThrow(expect.objectContaining({
      reason: 'outdated', message: 'MDE could not update mde.db for this version (SQL logic error, 1).',
    }))
    expect(readdirSync(directory)).toEqual(['mde.db'])
    const again = open([first])
    expect(version(again)).toBe(1)
    expect(again.all('SELECT * FROM note')).toEqual([{ text: 'kept' }])
  })
})

describe('changing the database', () => {
  it('keeps all of a transaction or nothing, also of one inside another', () => {
    const db = memoryDatabase()
    expect(() => db.transaction(() => {
      db.saveSetting('one', 1)
      db.transaction(() => db.saveSetting('two', 2))
      throw new Error('stop')
    })).toThrow('stop')
    expect([db.setting('one'), db.setting('two')]).toEqual([undefined, undefined])
    db.transaction(() => db.saveSetting('one', 1))
    expect(db.setting('one')).toBe(1)
  })

  it('restores the original list after multiple saves when commit itself fails', () => {
    const db = memoryDatabase()
    const list = new StoredList(db, 'automation')
    list.save([{ id: 'original' }])
    expect(() => db.transaction(() => {
      list.save([{ id: 'intermediate' }])
      list.save([{ id: 'final' }])
      expect(listed(db, 'automation')).toEqual([{ id: 'final' }])
      db.exec('PRAGMA defer_foreign_keys = ON')
      db.run('INSERT INTO draft VALUES (?, ?, ?)', 'thread:missing', 'missing', '{}')
    })).toThrow(/FOREIGN KEY/)
    expect(listed(db, 'automation')).toEqual([{ id: 'original' }])
    list.save([{ id: 'final' }])
    expect(listed(db, 'automation')).toEqual([{ id: 'final' }])
  })

  it('goes on without a change nobody waits for, and says so once until one works again', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const db = memoryDatabase()
    const save = (): boolean => db.attempt('the notes', () => db.saveSetting('note', 'private'))
    const allow = refuseWrites(db)
    expect([save(), save()]).toEqual([false, false])
    expect(warn).toHaveBeenCalledOnce()
    expect(String(warn.mock.calls[0]![0])).toContain('the notes')
    expect(String(warn.mock.calls[0]![0])).not.toContain('private')
    allow()
    expect(save()).toBe(true)
    refuseWrites(db)
    save()
    expect(warn).toHaveBeenCalledTimes(2)
  })

  it('forgets everything kept for a thread with the thread', () => {
    const db = memoryDatabase(['ses_one', 'ses_two'])
    for (const id of ['ses_one', 'ses_two']) {
      db.run('INSERT INTO draft VALUES (?, ?, ?)', `thread:${id}`, id, '{}')
      db.run('INSERT INTO attachment VALUES (?, ?, ?)', `file-${id}`, `thread:${id}`, new Uint8Array([1]))
      db.run('INSERT INTO side_turn (id, chat_id, thread_id, question, answer, asked_at) VALUES (?, ?, ?, ?, ?, ?)', 'a', 'c', id, 'Q', 'A', 1)
      db.run('INSERT INTO review (thread_id, data) VALUES (?, ?)', id, '{}')
    }
    db.run('DELETE FROM thread WHERE id = ?', 'ses_one')
    for (const table of ['draft', 'attachment', 'side_turn', 'review']) {
      expect(db.get(`SELECT count(*) AS count FROM ${table}`), table).toEqual({ count: 1 })
    }
  })

  it('takes a value that is not JSON for one that was never saved', () => {
    const db = memoryDatabase()
    db.run('INSERT INTO setting VALUES (?, ?)', 'quit', '{broken')
    expect(db.setting('quit')).toBeUndefined()
  })
})
