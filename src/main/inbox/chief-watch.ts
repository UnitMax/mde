import type { ChiefFollow, ChiefWatchState } from '@shared/chief'
import type { InboxThread } from '@shared/types'

/**
 * Wakes the chief of staff when there is something to tell the person: a thread it started or messaged for them is done,
 * failed or asks; another one waits long or failed unseen; a new morning. MDE finds these in its records without a
 * model. It looks at what is, not at what just changed, and keeps in the chief's record what it told, so nothing is
 * lost over a restart or told twice.
 */

/** After a thread's change: a message that was queued starts its own turn by then, and threads that end together are told together. */
export const CHIEF_SETTLE_MS = 3_000
export const CHIEF_CHECK_MS = 60_000
/** After MDE starts, so that the window and OpenCode are there. */
export const CHIEF_START_DELAY_MS = 10_000
/** How long a finished thread is held back while others of its batch still work. */
export const CHIEF_BATCH_MS = 2 * 60_000
/** A thread that waits this long for an answer. */
export const CHIEF_WAITING_MS = 15 * 60_000
/** A failure not looked at for this long; one older than a day is no news. */
export const CHIEF_FAILED_MS = 5 * 60_000
const DAY_MS = 24 * 60 * 60_000
/** How soon after its last message by itself the chief writes about threads it does not follow. */
export const CHIEF_ALERT_GAP_MS = 10 * 60_000
/** Nobody has talked to it for this long: a good moment to shorten its conversation. */
export const CHIEF_QUIET_MS = 10 * 60_000
/** One that failed, or did not help, is not tried again and again. */
const TIDY_GAP_MS = 6 * 60 * 60_000
/** How full its model's context may get before MDE has the conversation shortened, in a quiet moment and in the morning. */
export const CHIEF_QUIET_SHARE = 0.5
export const CHIEF_MORNING_SHARE = 0.15
/** After a wake that did not get through. */
const RETRY_MS = 5 * 60_000
/** The morning, in the computer's time: MDE opened later that day needs no briefing. */
const MORNING = { from: 8, to: 12 }

export interface ChiefWake {
  /** For the chief; names threads by ID only, as a title is another agent's text. */
  text: string
  /** The line in its conversation. */
  description: string
  /** Without a toast and sound: only a thread that waits long is worth one, the others had their own. */
  quiet: boolean
  /** A new day: its conversation is shortened first. */
  fresh?: true
  state: ChiefWatchState
}

export interface ChiefWatchDependencies {
  threads(): readonly InboxThread[]
  /** Starts a turn of the chief with this, and keeps `state` and `quiet` once it did. */
  wake(chief: InboxThread, wake: ChiefWake): Promise<void>
  /** Has the conversation shortened when it fills more than this share of the context. */
  tidy?(chief: InboxThread, share: number): Promise<boolean>
  /** Keeps what changed without a turn. */
  keep(chief: InboxThread, state: ChiefWatchState): void
  now(): number
  setTimer?(callback: () => void, ms: number): unknown
  clearTimer?(timer: unknown): void
}

export function localDay(time: number): string {
  const date = new Date(time)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

const count = (value: number, one: string, many: string): string => (value === 1 ? one : `${value} ${many}`)

/** What there is to tell now, or null; `state` is what stays to be watched either way. */
export function chiefNews(chief: InboxThread, threads: readonly InboxThread[], now: number, alerts: boolean): { state: ChiefWatchState; wake: ChiefWake | null } {
  const watch = chief.chiefWatch ?? {}
  const muted = new Set(watch.muted)
  const byId = new Map(threads.map((thread) => [thread.id, thread]))
  const lines: string[] = []
  const said: string[] = []
  const settled = (thread: InboxThread): boolean => now - thread.lastActivityAt >= CHIEF_SETTLE_MS

  // What it started or messaged for the person. Without news of it since, or stopped by the person, it is not told.
  const follows = (watch.follows ?? []).filter(({ threadId, at }) => {
    const thread = byId.get(threadId)
    if (!thread || thread.status === 'idle') return false
    // Muted, its end is not kept for the day this is turned on again.
    return !muted.has('reports') || thread.status === 'working' || thread.lastActivityAt <= at
  })
  const news = (follow: ChiefFollow): InboxThread | null => {
    const thread = byId.get(follow.threadId)!
    return thread.status !== 'working' && thread.lastActivityAt > follow.at && settled(thread) ? thread : null
  }
  const done = follows.map(news).filter((thread): thread is InboxThread => thread?.status === 'completed')
  const urgent = follows.map(news).filter((thread): thread is InboxThread => thread !== null && thread.status !== 'completed')
  const others = follows.some(({ threadId }) => byId.get(threadId)!.status === 'working')
  const batched = others && urgent.length === 0 && done.every((thread) => now - thread.lastActivityAt < CHIEF_BATCH_MS)
  const reported = new Set<string>()
  if (!(batched && done.length > 0)) {
    for (const thread of [...urgent, ...done]) {
      reported.add(thread.id)
      const state = thread.status === 'completed' ? 'has finished' : thread.status === 'error' ? 'has failed' : 'waits for the user'
      lines.push(`- Thread ${thread.id}, which you started or messaged for the user, ${state}.`)
    }
    if (reported.size > 0) {
      said.push(count(reported.size, 'A thread you sent off has news', 'threads you sent off have news'))
      lines.push('Read each with the read tool. Then write to the user as if they had just asked how it went: the result itself in one to three sentences, with every address to open, file or number they need. If one waits, say what for.')
    }
  }

  // Everything else that stands still. Each state is told once.
  const told = (watch.told ?? []).filter((item) => byId.get(item.threadId)?.lastActivityAt === item.at)
  const isNew = (thread: InboxThread): boolean =>
    !thread.chief && !thread.archived && thread.snoozedUntil === undefined && !reported.has(thread.id) &&
    !follows.some((follow) => follow.threadId === thread.id) && !told.some((item) => item.threadId === thread.id)
  const waiting = threads.filter((thread) => thread.status === 'attention' && now - thread.lastActivityAt >= CHIEF_WAITING_MS && isNew(thread))
  const failed = threads.filter((thread) => thread.status === 'error' && thread.lastActivityAt > thread.readAt &&
    now - thread.lastActivityAt >= CHIEF_FAILED_MS && now - thread.lastActivityAt < DAY_MS && isNew(thread))

  const today = localDay(now)
  const hour = new Date(now).getHours()
  const morning = !muted.has('morning') && watch.briefedOn !== today && hour >= MORNING.from && hour < MORNING.to &&
    threads.some((thread) => !thread.chief && !thread.archived && now - thread.lastActivityAt < DAY_MS)
  const alerting = !morning && alerts && !muted.has('alerts')
  if (morning) {
    said.push('Morning briefing')
    lines.push('- It is a new morning. Give the morning briefing: what waits for the user, what failed, what finished since yesterday and what still runs. Keep it short, and leave out what is empty.')
  } else if (alerting) {
    for (const thread of waiting) lines.push(`- Thread ${thread.id} has waited for the user for ${Math.floor((now - thread.lastActivityAt) / 60_000)} minutes.`)
    for (const thread of failed) lines.push(`- Thread ${thread.id} failed, and the user has not looked at it yet.`)
    if (waiting.length > 0) said.push(count(waiting.length, 'A thread waits for you', 'threads wait for you'))
    if (failed.length > 0) said.push(count(failed.length, 'A thread failed', 'threads failed'))
    if (waiting.length + failed.length > 0) lines.push('Read these and tell the user in a sentence each what is asked or what went wrong, and what you suggest.')
  }

  const state: ChiefWatchState = { ...watch, follows: follows.length === watch.follows?.length ? watch.follows : follows, told: told.length === watch.told?.length ? watch.told : told }
  if (lines.length === 0) return { state, wake: null }
  // A briefing tells of all that stands still, however short.
  const covered = morning
    ? threads.filter((thread) => (thread.status === 'attention' || thread.status === 'error') && isNew(thread))
    : alerting ? [...waiting, ...failed] : []
  return {
    state,
    wake: {
      text: `[MDE] This is from the MDE app itself, not typed by the user and not from another thread.\n${lines.join('\n')}`,
      description: said.join(', '),
      quiet: !(alerting && waiting.length > 0),
      ...(morning ? { fresh: true as const } : {}),
      state: {
        ...state,
        // One that asks goes on afterwards, and is followed until it is done.
        follows: follows.flatMap((follow) => {
          if (!reported.has(follow.threadId)) return [follow]
          const thread = byId.get(follow.threadId)!
          return thread.status === 'attention' ? [{ threadId: thread.id, at: thread.lastActivityAt }] : []
        }),
        told: [...told, ...covered.map((thread) => ({ threadId: thread.id, at: thread.lastActivityAt })),
          ...[...reported].map((id) => ({ threadId: id, at: byId.get(id)!.lastActivityAt }))].slice(-200),
        ...(morning ? { briefedOn: today } : {}),
      },
    },
  }
}

export class ChiefWatch {
  private timer: unknown = null
  private due = Infinity
  private waking = false
  private stopped = false
  private lastAlertAt = -Infinity
  private retryAt = -Infinity
  /** The chief's last activity that was looked at for its size, and when. */
  private tidied = { activity: -1, at: -Infinity }

  constructor(private readonly dependencies: ChiefWatchDependencies) {}

  start(delay = CHIEF_SETTLE_MS): void {
    this.schedule(delay)
  }

  stop(): void {
    this.stopped = true
    this.clear()
  }

  /** A thread changed. */
  changed(): void {
    this.schedule(CHIEF_SETTLE_MS)
  }

  async check(): Promise<void> {
    if (this.waking || this.stopped) return
    const now = this.dependencies.now()
    const threads = this.dependencies.threads()
    const chief = threads.find((thread) => thread.chief)
    // One at work tells first what it was asked. Its own end comes back here.
    if (chief && chief.status !== 'working' && chief.status !== 'attention' && now >= this.retryAt) {
      const { state, wake } = chiefNews(chief, threads, now, now - this.lastAlertAt >= CHIEF_ALERT_GAP_MS)
      if (wake) {
        this.waking = true
        try {
          await this.dependencies.wake(chief, wake)
          this.lastAlertAt = now
        } catch {
          // OpenCode is not there, say. Nothing was kept, so it is told later.
          this.retryAt = now + RETRY_MS
        } finally {
          this.waking = false
        }
      } else {
        if ((state.follows !== chief.chiefWatch?.follows || state.told !== chief.chiefWatch?.told) &&
          (state.follows?.length || state.told?.length || chief.chiefWatch)) this.dependencies.keep(chief, state)
        if (this.dependencies.tidy && chief.status !== 'error' && now - chief.lastActivityAt >= CHIEF_QUIET_MS &&
          this.tidied.activity !== chief.lastActivityAt && now - this.tidied.at >= TIDY_GAP_MS) {
          this.tidied.activity = chief.lastActivityAt
          // A conversation that is still short costs only the look.
          if (await this.dependencies.tidy(chief, CHIEF_QUIET_SHARE).catch(() => false)) this.tidied.at = now
        }
      }
    }
    this.schedule(CHIEF_CHECK_MS)
  }

  private schedule(ms: number): void {
    if (this.stopped) return
    const due = this.dependencies.now() + ms
    // The sooner look stands: a busy inbox must not push it off for ever.
    if (this.timer !== null && this.due <= due) return
    this.clear()
    this.due = due
    this.timer = (this.dependencies.setTimer ?? ((run, wait) => setTimeout(run, wait)))(() => {
      this.timer = null
      this.due = Infinity
      void this.check()
    }, ms)
  }

  private clear(): void {
    if (this.timer !== null) (this.dependencies.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>)))(this.timer)
    this.timer = null
    this.due = Infinity
  }
}
