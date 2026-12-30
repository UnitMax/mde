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
  // Side questions became side chats: the questions with the same `chat_id` are one. Each of 0.3.0's becomes its own.
  (db) => db.exec(`
    CREATE TABLE side_turn (
      number INTEGER PRIMARY KEY,
      id TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      thread_id TEXT NOT NULL REFERENCES thread (id) ON DELETE CASCADE,
      question TEXT NOT NULL,
      answer TEXT NOT NULL,
      asked_at INTEGER NOT NULL,
      -- The thread's newest message when it was asked, and the one a quoted passage is from. None when not known.
      message_id TEXT,
      source_id TEXT
    ) STRICT;
    CREATE INDEX side_turn_thread ON side_turn (thread_id);
    INSERT INTO side_turn (number, id, chat_id, thread_id, question, answer, asked_at)
      SELECT number, id, id, thread_id, question, answer, asked_at FROM aside;
    DROP TABLE aside;
    -- Fancy mode is gone, and its choices with it.
    DELETE FROM window_setting WHERE key = 'mde.fancy-mode';
    -- Two light themes were all but copies of others; whoever used one gets the theme closest to it.
    UPDATE window_setting SET value = json_set(value, '$.theme',
        CASE json_extract(value, '$.theme') WHEN 'one-light' THEN 'github-light' ELSE 'vscode-light' END)
      WHERE key = 'mde.terminal-settings' AND json_valid(value)
        AND json_extract(CASE WHEN json_valid(value) THEN value END, '$.theme') IN ('one-light', 'vitesse-light');
  `),
]

/** Time from the first write in a batch to checkpointing and emptying the WAL. */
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
  private rollbackActions?: (() => void)[]
  private tidying: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly db: DatabaseSync) {}

  /** Runs statements that take no values. */
  exec(sql: string): void {
    this.db.exec(sql)
  }

  /** Runs a statement and says how many rows it changed. */
  run(sql: string, ...values: SQLInputValue[]): number {
    const changes = Number(this.statement(sql).run(...values).changes)
    // Even an INSERT can replace private text through ON CONFLICT DO UPDATE.
    if (changes > 0) this.tidySoon()
    return changes
  }

  /**
   * Deleted or replaced text can remain in the database or older WAL frames until a checkpoint truncates the WAL.
   * Later writes share the first write's timer so continuous edits cannot postpone cleanup.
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
      // The next write or closing the database tries again.
    }
  }

  get<Row>(sql: string, ...values: SQLInputValue[]): Row | undefined {
    return this.statement(sql).get(...values) as Row | undefined
  }

  all<Row>(sql: string, ...values: SQLInputValue[]): Row[] {
    return this.statement(sql).all(...values) as Row[]
  }

  /** Undo an in-memory change if the enclosing transaction fails. Outside a transaction the change is final. */
  onRollback(undo: () => void): void {
    this.rollbackActions?.push(undo)
  }

  /** Runs `work` so that all of its changes are kept, or none when it throws. Inside another one it is a part of that. */
  transaction<Result>(work: () => Result): Result {
    if (this.rollbackActions) return work()
    this.db.exec('BEGIN IMMEDIATE')
    this.rollbackActions = []
    try {
      const result = work()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      try {
        // SQLite rolls back by itself after some failures, such as a full disk.
        if (this.db.isTransaction) this.db.exec('ROLLBACK')
      } finally {
        // The same list may have changed several times before the failure.
        for (const undo of this.rollbackActions.reverse()) undo()
      }
      throw error
    } finally {
      this.rollbackActions = undefined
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

/** Checks an existing Windows migration destination without creating or upgrading a database there. */
export function validDatabase(file: string): boolean {
  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(file, { readOnly: true })
    const version = db.prepare('PRAGMA user_version').get()?.user_version
    if (typeof version !== 'number' || version < 1 || version > STEPS.length) return false
    db.prepare('SELECT id, data FROM thread LIMIT 0').all()
    db.prepare('SELECT key, value FROM setting LIMIT 0').all()
    return db.prepare('PRAGMA quick_check(1)').get()?.quick_check === 'ok'
  } catch {
    return false
  } finally {
    db?.close()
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
    try {
      if (version > 0 && !memory) {
        // Made first here too: SQLite would let other accounts read it.
        closeSync(openSync(before, 'wx', 0o600))
        db.run('VACUUM INTO ?', before)
      }
      db.transaction(() => {
        for (const step of steps.slice(version)) step(db)
        db.exec(`PRAGMA user_version = ${steps.length}`)
      })
    } catch (error) {
      // The file is as it was, so nobody needs the copy, and an earlier MDE would not know to delete it.
      if (!memory) rmSync(before, { force: true })
      if (version === 0 || DAMAGED.has(code(error))) throw error
      throw new StoredFileError(file, 'outdated', databaseProblem(error))
    }
    return db
  } catch (error) {
    if (connection?.isOpen) connection.close()
    throw databaseError(file, error)
  }
}
