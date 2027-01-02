import type { InboxThread } from '@shared/types'
import type { ServiceEvent } from '../opencode/service/events'
import { serviceEventSessionId } from '../opencode/service/events'

/** How often a held thread's background work is looked at again, besides the service's job events. */
export const BACKGROUND_HOLD_POLL_MS = 5000
/**
 * How long a thread whose background work just ended waits for OpenCode to start a turn with its results, before it
 * finishes. A subagent's report starts that turn at once; a background shell may start none.
 */
export const BACKGROUND_HOLD_GRACE_MS = 3000
/**
 * How long a finish waits for one shell. A test run ends and wakes the agent; a server never does, and an agent often
 * does not mark it as persistent. The agent's turn is over either way, so after this the person is told.
 */
export const BACKGROUND_HOLD_SHELL_MS = 30_000

export interface BackgroundJob {
  id: string
  /** A shell, which may never end, unlike a subagent. */
  shell: boolean
}

export interface BackgroundHoldDependencies {
  thread(id: string): InboxThread | undefined
  /** The background tasks of the thread that run, its subagents' included. Throws when that cannot be read. */
  jobs(thread: InboxThread): Promise<BackgroundJob[]>
  now(): number
  /** Applies an event to the thread record, as if nothing were held. */
  apply(event: ServiceEvent): void
  /** Shows how many background tasks a held thread waits for; 0 clears it. */
  setBackground(id: string, count: number): void
  /** Defaults to the global timers; tests pass fakes. */
  setTimer?(callback: () => void, ms: number): unknown
  clearTimer?(timer: unknown): void
}

interface Hold {
  /** The finish that is held back, applied once the thread's background work is over. */
  finish: ServiceEvent
  phase: 'checking' | 'held' | 'grace'
  /** The jobs it waited for at the last look. */
  waiting: string[]
  timer: unknown
  checking: boolean
  again: boolean
}

/**
 * OpenCode ends a turn while work it started in the background (subagents, shells) still runs, and starts another turn
 * when that work reports back. Taken as they come, the thread would be marked done and unread, then working again, then
 * done again. This holds a thread's finish back while it has background tasks running, so it stays working: the
 * finish is applied once they are over and no new turn followed. A thread without background work finishes as soon as
 * one look at its job list says so, and a shell is waited for only so long; when that list cannot be read, the finish is applied as it came.
 */
export class BackgroundHold {
  private readonly holds = new Map<string, Hold>()
  /** Per thread, since when each shell that still runs was waited for: one given up on holds no later turn either. */
  private readonly shells = new Map<string, Map<string, number>>()

  constructor(private readonly dependencies: BackgroundHoldDependencies) {}

  apply(event: ServiceEvent): void {
    const id = serviceEventSessionId(event)
    const thread = id ? this.dependencies.thread(id) : undefined
    if (!id || !thread) {
      this.dependencies.apply(event)
      return
    }
    if (event.type === 'session.execution.succeeded' && thread.status === 'working') {
      this.release(id)
      const hold: Hold = { finish: event, phase: 'checking', waiting: [], timer: null, checking: false, again: false }
      this.holds.set(id, hold)
      void this.check(id, hold)
      return
    }
    // A new turn, a failure or a stop takes over from whatever was held.
    if (event.type.startsWith('session.execution.')) this.release(id)
    else if (event.type === 'experimental.job.updated') {
      const hold = this.holds.get(id)
      if (hold && hold.phase !== 'checking') void this.check(id, hold)
    }
    this.dependencies.apply(event)
  }

  /** Whether a thread's finish is being held back. */
  holding(id: string): boolean {
    return this.holds.has(id)
  }

  stop(): void {
    for (const id of [...this.holds.keys()]) this.release(id)
  }

  private release(id: string): void {
    const hold = this.holds.get(id)
    if (!hold) return
    this.holds.delete(id)
    this.clear(hold)
    if (hold.phase !== 'checking') this.dependencies.setBackground(id, 0)
  }

  private finish(id: string, hold: Hold): void {
    this.release(id)
    this.dependencies.apply(hold.finish)
  }

  private async check(id: string, hold: Hold): Promise<void> {
    if (hold.checking) {
      hold.again = true
      return
    }
    hold.checking = true
    try {
      do {
        hold.again = false
        const thread = this.dependencies.thread(id)
        if (!thread) {
          this.shells.delete(id)
          this.release(id)
          return
        }
        let jobs: BackgroundJob[]
        try {
          jobs = await this.dependencies.jobs(thread)
        } catch {
          if (this.holds.get(id) === hold) this.finish(id, hold)
          return
        }
        if (this.holds.get(id) !== hold) return
        this.clear(hold)
        const before = hold.waiting
        hold.waiting = this.worthWaiting(id, jobs)
        if (hold.waiting.length > 0) {
          hold.phase = 'held'
          this.dependencies.setBackground(id, hold.waiting.length)
          hold.timer = this.setTimer(() => { void this.check(id, hold) }, BACKGROUND_HOLD_POLL_MS)
        } else if (hold.phase === 'checking' || (hold.phase === 'held' && before.every((job) => jobs.some((item) => item.id === job)))) {
          // Nothing to wait for, or no longer: no job ended that could start a turn.
          this.finish(id, hold)
          return
        } else {
          if (hold.phase === 'held') this.dependencies.setBackground(id, 0)
          hold.phase = 'grace'
          hold.timer = this.setTimer(() => {
            if (this.holds.get(id) === hold) this.finish(id, hold)
          }, BACKGROUND_HOLD_GRACE_MS)
        }
      } while (hold.again)
    } finally {
      hold.checking = false
    }
  }

  private worthWaiting(id: string, jobs: readonly BackgroundJob[]): string[] {
    const now = this.dependencies.now()
    const known = this.shells.get(id)
    const shells = new Map(jobs.filter((job) => job.shell).map((job) => [job.id, known?.get(job.id) ?? now]))
    if (shells.size > 0) this.shells.set(id, shells)
    else this.shells.delete(id)
    return jobs.filter((job) => now - (shells.get(job.id) ?? now) < BACKGROUND_HOLD_SHELL_MS).map((job) => job.id)
  }

  private clear(hold: Hold): void {
    if (hold.timer !== null) (this.dependencies.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>)))(hold.timer)
    hold.timer = null
  }

  private setTimer(callback: () => void, ms: number): unknown {
    return (this.dependencies.setTimer ?? ((run, wait) => setTimeout(run, wait)))(callback, ms)
  }
}
