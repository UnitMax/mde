import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { writeJsonAtomic } from '../store/atomic-json'
import { readStoredText } from '../store/stored-file'
import { isInboxThreadId } from './store'

/** How many decisions a thread keeps, newest kept. */
export const REVIEW_HISTORY_LIMIT = 500
/** The longest reason kept; the reviewer's model may say more, the rules never do. */
export const REVIEW_REASON_LIMIT = 300
/** A file larger than this was not written by MDE and is not read. */
const FILE_BYTES_LIMIT = 2 * 1024 * 1024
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

interface Stored {
  version: 1
  records: ReviewRecord[]
}

const BY = new Set(['rules', 'model', 'you'])
const DECISIONS = new Set(['once', 'always', 'reject'])

function name(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= limit
}

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

/** A record as read from disk, or null when anything in it is not what MDE writes. */
function record(value: unknown): ReviewRecord | null {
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

/** What a thread's file holds, with anything malformed left out. */
export function parseReviewHistory(raw: string): ReviewRecord[] {
  if (raw.length > FILE_BYTES_LIMIT) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  const records = (parsed as Partial<Stored> | null)?.records
  if (!Array.isArray(records)) return []
  return records.map(record).filter((item): item is ReviewRecord => item !== null).slice(-REVIEW_HISTORY_LIMIT)
}

/** A reason cut to what is kept. */
export function keptReason(reason: string): string {
  return reason.length > REVIEW_REASON_LIMIT ? `${reason.slice(0, REVIEW_REASON_LIMIT - 1)}…` : reason
}

/**
 * The decisions on the tool calls of "Auto (reviewed)" threads, so a call's row still says who let it through
 * after a restart. One file per thread in `directory`, written whole and atomically after each change (changes
 * that come while a write runs are written together next), and deleted with the thread. Without a directory they
 * are kept in memory only.
 *
 * These records are history for the conversation's marks, never permissions: nothing reads them to answer a
 * request, so a changed file can only change what a row says.
 */
export class ReviewHistory {
  private readonly threads = new Map<string, Promise<ReviewRecord[]>>()
  /** Per thread: the write running now, and whether another is needed after it. */
  private readonly writes = new Map<string, { running: Promise<void>; again: boolean }>()
  /** Threads removed while MDE runs: a decision that comes late for one is not kept, so it cannot bring its file back. */
  private readonly removed = new Set<string>()
  /** Removals still under way, so quitting waits for them. */
  private readonly removals = new Set<Promise<void>>()
  private failing = false
  /** Threads whose file is there but could not be read: it is left as it is, and new decisions are kept in memory only. */
  private readonly unread = new Set<string>()

  constructor(private readonly directory: string | null) {}

  private file(threadId: string): string {
    // Thread IDs are checked before they name a file, so none can point outside the directory.
    if (!isInboxThreadId(threadId)) throw new Error('Not a thread ID.')
    return join(this.directory!, `${threadId}.json`)
  }

  private load(threadId: string): Promise<ReviewRecord[]> {
    let loading = this.threads.get(threadId)
    if (!loading) {
      loading = (async () => {
        if (!this.directory || !isInboxThreadId(threadId)) return []
        try {
          return parseReviewHistory(await readStoredText(this.file(threadId)) ?? '')
        } catch (error) {
          this.unread.add(threadId)
          console.warn(`[inbox] ${(error as Error).message} The thread's new review decisions are kept in memory only until MDE restarts.`)
          return []
        }
      })()
      this.threads.set(threadId, loading)
    }
    return loading
  }

  /** A thread's decisions, oldest first. */
  async list(threadId: string): Promise<ReviewRecord[]> {
    if (this.removed.has(threadId)) return []
    return [...await this.load(threadId)]
  }

  /** Keeps a decision. The write happens in the background and never fails the caller. */
  async add(threadId: string, decision: ReviewRecord): Promise<void> {
    if (this.removed.has(threadId)) return
    const records = await this.load(threadId)
    if (this.removed.has(threadId)) return
    records.push({ ...decision, ...(decision.reason !== undefined ? { reason: keptReason(decision.reason) } : {}) })
    if (records.length > REVIEW_HISTORY_LIMIT) records.splice(0, records.length - REVIEW_HISTORY_LIMIT)
    this.save(threadId)
  }

  /** Forgets a thread's decisions and deletes its file; they go with the thread. */
  remove(threadId: string): Promise<void> {
    const removal = this.delete(threadId)
    this.removals.add(removal)
    const done = (): void => { this.removals.delete(removal) }
    removal.then(done, done)
    return removal
  }

  private async delete(threadId: string): Promise<void> {
    this.removed.add(threadId)
    this.threads.delete(threadId)
    // A write still running finishes first, so it cannot bring the file back.
    const write = this.writes.get(threadId)
    if (write) {
      write.again = false
      await write.running
    }
    if (!this.directory || !isInboxThreadId(threadId)) return
    await fs.rm(this.file(threadId), { force: true })
  }

  private save(threadId: string): void {
    if (!this.directory || !isInboxThreadId(threadId) || this.unread.has(threadId)) return
    const pending = this.writes.get(threadId)
    if (pending) {
      pending.again = true
      return
    }
    const write = { running: Promise.resolve(), again: false }
    // Listed before it starts, so a write that ends at once still takes itself off the list.
    this.writes.set(threadId, write)
    write.running = (async () => {
      do {
        write.again = false
        const records = this.threads.get(threadId)
        // The thread was removed meanwhile: nothing is written for it.
        if (!records) break
        try {
          await writeJsonAtomic(this.file(threadId), { version: 1, records: await records } satisfies Stored)
          this.failing = false
        } catch (error) {
          // Once, and without the path: it names the user's profile folder.
          if (!this.failing) console.warn(`[inbox] Could not save review decisions (${(error as NodeJS.ErrnoException).code ?? 'error'}); they are kept in memory.`)
          this.failing = true
        }
      } while (write.again)
      this.writes.delete(threadId)
    })()
  }

  /** Resolves once every write and removal under way has finished (or failed). */
  async flush(): Promise<void> {
    while (this.writes.size > 0 || this.removals.size > 0) {
      await Promise.allSettled([...[...this.writes.values()].map((write) => write.running), ...this.removals])
    }
  }
}
