import { closeSync, existsSync, openSync, rmSync } from 'node:fs'
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite'
import { StoredFileError } from './stored-file'

export const DATABASE_FILE = 'mde.db'

/**
 * The steps from each version of the database to the next: the first makes version 1 of an empty one. A step that was
 * in a release is never changed; what is stored changes by adding one.
 */
const STEPS: readonly ((db: Database) => void)[] = [
  (db) => db.exec(`
    CREATE TABLE setting (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT, WITHOUT ROWID;
    CREATE TABLE window_setting (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT, WITHOUT ROWID;

    CREATE TABLE thread (id TEXT PRIMARY KEY, data TEXT NOT NULL) STRICT;
    CREATE TABLE folder (id TEXT PRIMARY KEY, data TEXT NOT NULL) STRICT;
    -- What is kept for a thread goes with it. A new thread's draft belongs to none.
    CREATE TABLE draft (
      key TEXT PRIMARY KEY,
      thread_id TEXT REFERENCES thread (id) ON DELETE CASCADE,
      data TEXT NOT NULL
    ) STRICT;
    CREATE INDEX draft_thread ON draft (thread_id);
    -- Without bytes when the copy was already missing from the files of an older version.
    CREATE TABLE attachment (
      id TEXT PRIMARY KEY,
      draft_key TEXT NOT NULL REFERENCES draft (key) ON DELETE CASCADE ON UPDATE CASCADE,
      bytes BLOB
    ) STRICT;
    CREATE INDEX attachment_draft ON attachment (draft_key);
    CREATE TABLE aside (
      number INTEGER PRIMARY KEY,
      id TEXT NOT NULL,
      thread_id TEXT NOT NULL REFERENCES thread (id) ON DELETE CASCADE,
      question TEXT NOT NULL,
      answer TEXT NOT NULL,
      asked_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX aside_thread ON aside (thread_id);
    CREATE TABLE review (
      number INTEGER PRIMARY KEY,
      thread_id TEXT NOT NULL REFERENCES thread (id) ON DELETE CASCADE,
      data TEXT NOT NULL
    ) STRICT;
    CREATE INDEX review_thread ON review (thread_id);

    CREATE TABLE automation (id TEXT PRIMARY KEY, position INTEGER NOT NULL, data TEXT NOT NULL) STRICT;
    CREATE TABLE todo_project (id TEXT PRIMARY KEY, position INTEGER NOT NULL, data TEXT NOT NULL) STRICT;
    CREATE TABLE todo_task (id TEXT PRIMARY KEY, position INTEGER NOT NULL, data TEXT NOT NULL) STRICT;
    CREATE TABLE sandbox (id TEXT PRIMARY KEY, position INTEGER NOT NULL, data TEXT NOT NULL) STRICT;
    CREATE TABLE terminal_directory (id TEXT PRIMARY KEY, data TEXT NOT NULL) STRICT;
    CREATE TABLE browser_page (url TEXT PRIMARY KEY, title TEXT NOT NULL, visited_at INTEGER NOT NULL) STRICT;
    CREATE INDEX browser_page_visited ON browser_page (visited_at);
  `),
]

/** How long after a deletion the file beside the database is emptied: once for many deletions, and soon after the last look. */
export const TIDY_MS = 1_000

/** SQLite's result codes for a file that is not a database, or no longer a whole one. */
const DAMAGED = new Set([11, 26])

function code(error: unknown): number {
  // The low byte is the kind of failure; the rest says more about it.
  return ((error as { errcode?: number }).errcode ?? 0) & 0xff
}

/** A failure of the database at `file` as the question at startup needs it. */
export function databaseError(file: string, error: unknown): StoredFileError {
  if (error instanceof StoredFileError) return error
  return new StoredFileError(file, DAMAGED.has(code(error)) ? 'damaged' : 'unreadable', databaseProblem(error))
}

/** What went wrong in a word for a log line, never with a path or with anything stored. */
export function databaseProblem(error: unknown): string {
  const { errcode, errstr, code: name } = error as { errcode?: number; errstr?: string; code?: string }
  return errstr ? `${errstr}, ${errcode}` : name ?? 'error'
}

/**
 * MDE's own data, in one SQLite file that only this process has open. Every call is synchronous, which takes far less
 * than a millisecond for what MDE stores; only the bytes of an attachment take longer.
 */
export class Database {
  private readonly statements = new Map<string, StatementSync>()
  private readonly failing = new Set<string>()
  private depth = 0
  private tidying: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly db: DatabaseSync) {}

  /** Runs statements that take no values. */
  exec(sql: string): void {
    this.db.exec(sql)
  }

  /** Runs a statement and says how many rows it changed. */
  run(sql: string, ...values: SQLInputValue[]): number {
    const changes = Number(this.statement(sql).run(...values).changes)
    if (changes > 0 && sql.trimStart().startsWith('DELETE')) this.tidySoon()
    return changes
  }

  /**
   * SQLite writes changes to a file beside the database first, where a deleted text can still be read until the changes
   * have moved on. So after a deletion they are moved and that file is emptied.
   */
  private tidySoon(): void {
    if (this.tidying) return
    this.tidying = setTimeout(() => {
      this.tidying = undefined
      if (this.db.isOpen) this.tidy()
    }, TIDY_MS)
    this.tidying.unref()
  }

  private tidy(): void {
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    } catch {
      // The next deletion, or closing the database, does it.
    }
  }

  get<Row>(sql: string, ...values: SQLInputValue[]): Row | undefined {
    return this.statement(sql).get(...values) as Row | undefined
  }

  all<Row>(sql: string, ...values: SQLInputValue[]): Row[] {
    return this.statement(sql).all(...values) as Row[]
  }

  /** Runs `work` so that all of its changes are kept, or none when it throws. Inside another one it is a part of that. */
  transaction<Result>(work: () => Result): Result {
    if (this.depth > 0) return work()
    this.db.exec('BEGIN IMMEDIATE')
    this.depth += 1
    try {
      const result = work()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      // SQLite rolls back by itself after some failures, such as a full disk.
      if (this.db.isTransaction) this.db.exec('ROLLBACK')
      throw error
    } finally {
      this.depth -= 1
    }
  }

  /**
   * A change nobody waits for. When it fails MDE goes on without it: false, and one line in the log until one of the
   * same kind works again.
   */
  attempt(what: string, work: () => void): boolean {
    try {
      this.transaction(work)
      this.failing.delete(what)
      return true
    } catch (error) {
      if (!this.failing.has(what)) console.warn(`[store] Could not save ${what} (${databaseProblem(error)}).`)
      this.failing.add(what)
      return false
    }
  }

  /** A setting's value, or undefined when it was never saved. */
  setting(key: string): unknown {
    const row = this.get<{ value: string }>('SELECT value FROM setting WHERE key = ?', key)
    return row && parsed(row.value)
  }

  /** Saves a setting; undefined takes it back to never saved. */
  saveSetting(key: string, value: unknown): void {
    if (value === undefined) this.run('DELETE FROM setting WHERE key = ?', key)
    else this.run('INSERT INTO setting VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value))
  }

  /** Gives the room of deleted rows back and closes the file, which is then the only one. */
  close(): void {
    clearTimeout(this.tidying)
    if (!this.db.isOpen) return
    this.statements.clear()
    try {
      this.db.exec('PRAGMA incremental_vacuum')
    } catch {
      // Only the file's size is at stake.
    }
    this.db.close()
  }

  private statement(sql: string): StatementSync {
    let statement = this.statements.get(sql)
    if (!statement) {
      statement = this.db.prepare(sql)
      this.statements.set(sql, statement)
    }
    return statement
  }
}

/** The value of a JSON text MDE stored; undefined for one that is not JSON, so a single bad row never stops MDE. */
export function parsed(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/**
 * Opens the database, making an empty one when there is none. Throws a `StoredFileError` when the file is there but
 * cannot be used, and never writes over it then.
 *
 * A database from an older MDE is brought up to date in one step that is kept whole or not at all. The file as it was
 * stays beside it as `<file>.before-<version>` until MDE has started once more, in case the new form is no good.
 */
export function openDatabase(file: string, steps: readonly ((db: Database) => void)[] = STEPS): Database {
  const memory = file === ':memory:'
  let connection: DatabaseSync | undefined
  try {
    // Made first, so that no other account can read it. The files SQLite makes beside it take over its rights.
    if (!memory && !existsSync(file)) closeSync(openSync(file, 'a', 0o600))
    connection = new DatabaseSync(file)
    connection.exec(`
      -- One process has the file, so it needs no memory shared with others, which a network drive cannot give.
      PRAGMA locking_mode = EXCLUSIVE;
      -- Only counts for a file that is still empty.
      PRAGMA auto_vacuum = INCREMENTAL;
      PRAGMA journal_mode = WAL;
      -- A power cut can take the last moments with it, but never damages the file.
      PRAGMA synchronous = NORMAL;
      -- What is deleted is overwritten, not only marked as free.
      PRAGMA secure_delete = ON;
      PRAGMA foreign_keys = ON;
    `)
    const db = new Database(connection)
    const { user_version: version } = db.get<{ user_version: number }>('PRAGMA user_version')!
    if (version > steps.length) throw new StoredFileError(file, 'newer')
    // Reads the whole file, a few milliseconds for each hundred megabytes, so damage shows now and not in the middle of
    // something.
    if (db.get<{ quick_check: string }>('PRAGMA quick_check(1)')?.quick_check !== 'ok') throw new StoredFileError(file, 'damaged')
    const before = `${file}.before-${steps.length}`
    if (!memory) rmSync(before, { force: true })
    if (version === steps.length) return db
    if (version > 0 && !memory) db.run('VACUUM INTO ?', before)
    db.transaction(() => {
      for (const step of steps.slice(version)) step(db)
      db.exec(`PRAGMA user_version = ${steps.length}`)
    })
    return db
  } catch (error) {
    if (connection?.isOpen) connection.close()
    throw databaseError(file, error)
  }
}
