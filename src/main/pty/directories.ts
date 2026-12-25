import { posix, win32 } from 'node:path'
import type { Session } from '@shared/types'
import { INBOX_TERMINAL_SESSION_ID } from '@shared/inbox-terminal'
import { parsed, type Database } from '../store/database'
import { isPlainAbsolutePath } from '../wsl/paths'

export interface SavedDirectory {
  terminalId: string
  sessionId: string
  kind: Session['kind']
  distro?: string
  directory: string
}

function text(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= limit &&
    !/[\u0000-\u001f\u007f-\u009f]/.test(value)
}

export function isSavedDirectory(value: unknown): value is SavedDirectory {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const entry = value as Record<string, unknown>
  if (!text(entry.terminalId, 2048) || !text(entry.sessionId, 512) || !text(entry.directory, 32768)) return false
  if (entry.kind === 'wsl') return text(entry.distro, 128) && isPlainAbsolutePath(entry.directory)
  if (entry.kind !== 'native') return false
  return process.platform === 'win32'
    ? win32.isAbsolute(entry.directory) && (/^[A-Za-z]:[\\/]/.test(entry.directory) || entry.directory.startsWith('\\\\'))
    : posix.isAbsolute(entry.directory)
}

/** Last known directories belong to terminal identities, independently of layout writes. */
export class TerminalDirectoryStore {
  private readonly entries = new Map<string, SavedDirectory>()
  /** Without one, as in tests, the directories are only remembered while MDE runs. */
  private db: Database | undefined

  configure(db: Database): void {
    this.db = db
    for (const row of db.all<{ data: string }>('SELECT data FROM terminal_directory')) {
      const entry = parsed(row.data)
      if (isSavedDirectory(entry) && entry.sessionId === INBOX_TERMINAL_SESSION_ID) this.entries.set(entry.terminalId, entry)
    }
  }

  get(terminalId: string, session: Session): string | undefined {
    const entry = this.entries.get(terminalId)
    return entry?.sessionId === session.id && entry.kind === session.kind &&
      (session.kind !== 'wsl' || entry.distro === session.distro) ? entry.directory : undefined
  }

  remember(terminalId: string, session: Session, directory: string): void {
    const entry: SavedDirectory = {
      terminalId, sessionId: session.id, kind: session.kind,
      ...(session.kind === 'wsl' ? { distro: session.distro } : {}), directory,
    }
    if (!isSavedDirectory(entry) || this.get(terminalId, session) === directory) return
    this.entries.set(terminalId, entry)
    this.save((db) => db.run(
      'INSERT INTO terminal_directory VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET data = excluded.data', terminalId, JSON.stringify(entry),
    ))
  }

  forget(terminalId: string): void {
    if (this.entries.delete(terminalId)) this.save((db) => db.run('DELETE FROM terminal_directory WHERE id = ?', terminalId))
  }

  forgetSession(sessionId: string): void {
    for (const [terminalId, entry] of this.entries) {
      if (entry.sessionId === sessionId) this.forget(terminalId)
    }
  }

  private save(change: (db: Database) => void): void {
    const { db } = this
    db?.attempt('terminal directories', () => change(db))
  }
}
