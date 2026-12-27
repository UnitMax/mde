import { parsed, type Database } from '../store/database'

/** How many decisions a thread keeps, newest kept. */
export const REVIEW_HISTORY_LIMIT = 500
/** The longest reason kept; the reviewer's model may say more, the rules never do. */
export const REVIEW_REASON_LIMIT = 300
const NAME_LIMIT = 200

/**
 * One decision on a tool call of an "Auto (reviewed)" thread: the reviewer let it through (`rules` or `model`,
 * always once), or the person answered it (`you`). Only who decided, what and why is kept; the call itself (its
 * command, its files) stays in OpenCode's conversation, which the record names by the call's ID.
 */
export interface ReviewRecord {
  callId: string
  by: 'rules' | 'model' | 'you'
  decision: 'once' | 'always' | 'reject'
  /** The reviewer's reason; the person's answers have none. */
  reason?: string
  /** The reviewer's model, when it was the model that decided. */
  model?: string
  /** When it was decided (epoch ms). */
  at: number
  /** How long the review took. */
  ms?: number
}

const BY = new Set(['rules', 'model', 'you'])
const DECISIONS = new Set(['once', 'always', 'reject'])

function name(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= limit
}

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

/** A record as it is stored, or null when anything in it is not what MDE writes. */
export function reviewRecord(value: unknown): ReviewRecord | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const { callId, by, decision, reason, model, at, ms } = value as Record<string, unknown>
  if (!name(callId, NAME_LIMIT) || !BY.has(by as string) || !DECISIONS.has(decision as string) || !count(at)) return null
  // The reviewer only ever approves once; anything else from it was not written by MDE.
  if (by !== 'you' && decision !== 'once') return null
  if (reason !== undefined && !name(reason, REVIEW_REASON_LIMIT)) return null
  if (model !== undefined && !name(model, NAME_LIMIT)) return null
  if (ms !== undefined && !count(ms)) return null
  return {
    callId,
    by: by as ReviewRecord['by'],
    decision: decision as ReviewRecord['decision'],
    ...(reason !== undefined ? { reason } : {}),
    ...(model !== undefined ? { model } : {}),
    at,
    ...(ms !== undefined ? { ms } : {}),
  }
}

/** A reason cut to what is kept. */
export function keptReason(reason: string): string {
  return reason.length > REVIEW_REASON_LIMIT ? `${reason.slice(0, REVIEW_REASON_LIMIT - 1)}…` : reason
}

/**
 * The decisions on the tool calls of "Auto (reviewed)" threads, so a call's row still says who let it through after a
 * restart. They go with their thread. Without a database they are kept in memory only.
 *
 * These records are history for the conversation's marks, never permissions: nothing reads them to answer a
 * request, so a changed row can only change what a mark says.
 */
export class ReviewHistory {
  private readonly memory = new Map<string, ReviewRecord[]>()

  constructor(private readonly db: Database | null) {}

  /** A thread's decisions, oldest first. */
  list(threadId: string): ReviewRecord[] {
    if (!this.db) return [...this.memory.get(threadId) ?? []]
    return this.db.all<{ data: string }>('SELECT data FROM review WHERE thread_id = ? ORDER BY number', threadId)
      .map((row) => reviewRecord(parsed(row.data)))
      .filter((item): item is ReviewRecord => item !== null)
  }

  /** Keeps a decision; a write that fails never fails the caller. One that comes late, for a thread that is gone, is not kept. */
  add(threadId: string, decision: ReviewRecord): void {
    const kept: ReviewRecord = { ...decision, ...(decision.reason !== undefined ? { reason: keptReason(decision.reason) } : {}) }
    const { db } = this
    if (!db) {
      this.memory.set(threadId, [...this.memory.get(threadId) ?? [], kept].slice(-REVIEW_HISTORY_LIMIT))
      return
    }
    db.attempt('review decisions', () => {
      db.run('INSERT INTO review (thread_id, data) SELECT id, ? FROM thread WHERE id = ?', JSON.stringify(kept), threadId)
      db.run(
        'DELETE FROM review WHERE thread_id = ? AND number NOT IN (SELECT number FROM review WHERE thread_id = ? ORDER BY number DESC LIMIT ?)',
        threadId, threadId, REVIEW_HISTORY_LIMIT,
      )
    })
  }

  /** Forgets what is held in memory for a thread that is gone. */
  forget(threadId: string): void {
    this.memory.delete(threadId)
  }
}
