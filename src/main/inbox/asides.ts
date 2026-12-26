import { randomUUID } from 'node:crypto'
import type { ChatAsideEntry } from '@shared/types'
import type { Database } from '../store/database'

/** How many answered side questions a thread keeps; the oldest go first. */
export const ASIDE_HISTORY_LIMIT = 20
/** An answer longer than this is kept cut short, so one runaway answer cannot bloat the database. */
export const ASIDE_ANSWER_LIMIT = 100_000

/**
 * The answered side questions (`/btw`) of each thread, so they can be looked at again after their card is closed and
 * after a restart. A write that fails never fails the question. They go with their thread.
 */
export class InboxAsideHistory {
  constructor(
    private readonly db: Database,
    private readonly now: () => number = Date.now,
  ) {}

  /** A thread's answered side questions, oldest first. */
  list(threadId: string): ChatAsideEntry[] {
    return this.db.all<{ id: string; question: string; answer: string; asked_at: number }>(
      'SELECT id, question, answer, asked_at FROM aside WHERE thread_id = ? ORDER BY number', threadId,
    ).map(({ id, question, answer, asked_at: askedAt }) => ({ id, question, answer, askedAt }))
  }

  /** Deletes the side questions of every thread. */
  clear(): void {
    this.db.run('DELETE FROM aside')
  }

  /** Keeps an answered question, and gives it back as it is kept. Nothing is kept for a thread that is gone. */
  add(threadId: string, question: string, answer: string): ChatAsideEntry {
    const added: ChatAsideEntry = { id: randomUUID(), question, answer: answer.slice(0, ASIDE_ANSWER_LIMIT), askedAt: this.now() }
    this.db.attempt('side questions', () => {
      this.db.run(
        'INSERT INTO aside (id, thread_id, question, answer, asked_at) SELECT ?, id, ?, ?, ? FROM thread WHERE id = ?',
        added.id, added.question, added.answer, added.askedAt, threadId,
      )
      this.db.run(
        'DELETE FROM aside WHERE thread_id = ? AND number NOT IN (SELECT number FROM aside WHERE thread_id = ? ORDER BY number DESC LIMIT ?)',
        threadId, threadId, ASIDE_HISTORY_LIMIT,
      )
    })
    return added
  }
}
