import { randomUUID } from 'node:crypto'
import type { InboxThread, OpenCodeModelRef } from '@shared/types'
import {
  AUTOMATION_HISTORY_LIMIT,
  AUTOMATION_LIMIT,
  AUTOMATION_NAME_LIMIT,
  followingAutomationRun,
  isAutomationId,
  isAutomationSchedule,
  nextAutomationRun,
  normalizeAutomationSchedule,
  sameAutomationSchedule,
  withAutomationRun,
  type AutomationRun,
  type AutomationSaveRequest,
  type InboxAutomation,
} from '@shared/automations'
import { isThreadPermissionMode } from '@shared/permission-modes'
import { PROMPT_CONTROL_CHARACTERS, PROMPT_TEXT_LIMIT } from '@shared/prompt-text'
import type { Database } from '../store/database'
import { StoredList } from '../store/stored-list'
import { isChatAgentId, isInboxFolderId, isInboxThreadId } from './store'

/**
 * The longest the timer waits before looking again. Timers do not count time the computer slept, and the clock
 * can be changed, so a long wait could run an automation far too late; looking each minute bounds that.
 */
export const AUTOMATION_CHECK_MS = 60_000
/** How long after MDE starts the first look is taken, so that the window and OpenCode are there for what is due. */
export const AUTOMATION_START_DELAY_MS = 5_000
const ERROR_LIMIT = 500
const TEXT_LIMIT = 512

export interface InboxAutomationsDependencies {
  now(): number
  /** Starts the thread of one run. Rejects when nothing was started. */
  run(automation: InboxAutomation): Promise<InboxThread>
  folderExists(folderId: string): boolean
  /** Whether a thread is still at work (working, or waiting for an answer). */
  busy(threadId: string): boolean
  /** Whether a thread is still in the Inbox. */
  threadExists(threadId: string): boolean
  onChanged(automations: InboxAutomation[]): void
  /** Defaults to the global timers; tests pass fakes. */
  setTimer?(callback: () => void, ms: number): unknown
  clearTimer?(timer: unknown): void
}

function shortText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= TEXT_LIMIT && !/[\u0000-\u001f\u007f-\u009f]/.test(value)
}

function promptText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= PROMPT_TEXT_LIMIT && !PROMPT_CONTROL_CHARACTERS.test(value)
}

function modelRef(value: unknown): OpenCodeModelRef | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const { id, providerId, variant } = value as Record<string, unknown>
  if (!shortText(id) || !shortText(providerId)) return null
  if (variant !== undefined && !shortText(variant)) return null
  return { id, providerId, ...(variant !== undefined ? { variant } : {}) }
}

function moment(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

/** What is run, checked the same whether it comes from the window or from the database. Null when it cannot be run. */
function runnable(record: Record<string, unknown>): Pick<InboxAutomation, 'name' | 'folderId' | 'text' | 'agent' | 'model' | 'permissionMode' | 'worktree' | 'sameThread' | 'schedule'> | null {
  const model = modelRef(record.model)
  if (!isInboxFolderId(record.folderId) || !promptText(record.text) || !isChatAgentId(record.agent) || !model) return null
  if (!isAutomationSchedule(record.schedule)) return null
  const worktree = record.worktree as { base?: unknown } | undefined
  if (worktree !== undefined && (!worktree || typeof worktree !== 'object' || !shortText(worktree.base))) return null
  const permissionMode = isThreadPermissionMode(record.permissionMode) && record.permissionMode !== 'default' ? record.permissionMode : undefined
  const name = typeof record.name === 'string' ? record.name.trim() : ''
  return {
    ...(shortText(name) && name.length <= AUTOMATION_NAME_LIMIT ? { name } : {}),
    folderId: record.folderId,
    text: record.text,
    agent: record.agent,
    model,
    ...(permissionMode ? { permissionMode } : {}),
    ...(worktree ? { worktree: { base: worktree.base as string } } : {}),
    ...(record.sameThread === true ? { sameThread: true } : {}),
    schedule: normalizeAutomationSchedule(record.schedule),
  }
}

type Setup = Pick<InboxAutomation, 'folderId' | 'permissionMode' | 'worktree'>

/** Whether a thread started for one of them can be gone on with for the other. */
function sameSetup(a: Setup, b: Setup): boolean {
  return a.folderId === b.folderId && a.permissionMode === b.permissionMode && a.worktree?.base === b.worktree?.base
}

/** One remembered run, or null for what is not one. */
function storedRun(value: unknown): AutomationRun | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const { at, threadId, error, skipped } = value as Record<string, unknown>
  if (!moment(at)) return null
  if (typeof skipped === 'number' && Number.isInteger(skipped) && skipped > 0) return { at, skipped }
  return {
    at,
    ...(isInboxThreadId(threadId) ? { threadId } : {}),
    ...(typeof error === 'string' && error ? { error: error.slice(0, ERROR_LIMIT) } : {}),
  }
}

function stored(value: unknown): InboxAutomation | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const base = runnable(record)
  if (!base || !isAutomationId(record.id) || !moment(record.createdAt) || !moment(record.nextRunAt)) return null
  return {
    id: record.id,
    ...base,
    enabled: record.enabled !== false,
    createdAt: record.createdAt,
    nextRunAt: record.nextRunAt,
    ...(moment(record.lastRunAt) ? { lastRunAt: record.lastRunAt } : {}),
    ...(isInboxThreadId(record.lastThreadId) ? { lastThreadId: record.lastThreadId } : {}),
    ...(base.sameThread && isInboxThreadId(record.continues) ? { continues: record.continues } : {}),
    ...(typeof record.lastError === 'string' && record.lastError ? { lastError: record.lastError.slice(0, ERROR_LIMIT) } : {}),
    ...(moment(record.skippedAt) ? { skippedAt: record.skippedAt } : {}),
    runs: typeof record.runs === 'number' && Number.isInteger(record.runs) && record.runs >= 0 ? record.runs : 0,
    ...(Array.isArray(record.history) ? { history: record.history.flatMap((run) => storedRun(run) ?? []).slice(0, AUTOMATION_HISTORY_LIMIT) } : {}),
  }
}

/** The automations among stored values, with anything malformed left out. */
export function automationsIn(list: readonly unknown[]): InboxAutomation[] {
  const seen = new Set<string>()
  const result: InboxAutomation[] = []
  for (const item of list) {
    const automation = stored(item)
    if (!automation || seen.has(automation.id)) continue
    seen.add(automation.id)
    result.push(automation)
  }
  return result.slice(0, AUTOMATION_LIMIT)
}

/**
 * The automations of the Inbox: prompts that start a new thread on a schedule, or go on with the same one each time. They are kept in the database, and a
 * timer in the main process runs what is due, so they run when the window is behind others too.
 *
 * A run that was due while MDE was closed, or while the computer slept, is made up once when MDE is back: the
 * time of the next run is moved past now BEFORE the thread is started and saved with it, so however many runs
 * were missed there is one, and a crash in the middle of a run does not repeat it at the next start either.
 */
export class InboxAutomations {
  private automations: InboxAutomation[] = []
  private timer: unknown = null
  private started = false
  private readonly running = new Set<string>()
  private readonly stored: StoredList<InboxAutomation>

  constructor(
    private readonly db: Database,
    private readonly dependencies: InboxAutomationsDependencies,
  ) {
    this.stored = new StoredList(db, 'automation')
  }

  load(): void {
    this.automations = this.stored.load(automationsIn)
  }

  list(): InboxAutomation[] {
    // The pointers to threads are only good while those threads are in the Inbox.
    const gone = (id: string | undefined): boolean => id !== undefined && !this.dependencies.threadExists(id)
    return this.automations.map(({ lastThreadId, history, ...rest }) => ({
      ...rest,
      ...(lastThreadId && !gone(lastThreadId) ? { lastThreadId } : {}),
      ...(history ? { history: history.map(({ threadId, ...run }) => (threadId && !gone(threadId) ? { ...run, threadId } : run)) } : {}),
    }))
  }

  /** Starts running what is due: a first look shortly after the start, then on time. */
  start(): void {
    this.started = true
    this.wait(AUTOMATION_START_DELAY_MS)
  }

  /** Stops the timer, on quit. Runs that are under way finish on their own. */
  dispose(): void {
    this.started = false
    this.clearTimer()
  }

  /** Writes the list, with whatever an earlier failed write left out of it. */
  flush(): void {
    this.db.attempt('the automations', () => this.stored.save(this.automations))
  }

  /** Makes an automation, or changes one. A changed schedule is counted from now; a paused one stays paused. */
  save(request: AutomationSaveRequest): InboxAutomation {
    const base = runnable(request as unknown as Record<string, unknown>)
    if (!base) throw new Error('The automation needs a project, a message, an agent, a model and a schedule.')
    if (!this.dependencies.folderExists(base.folderId)) throw new Error('That project is no longer in the Inbox.')
    const now = this.dependencies.now()
    let saved: InboxAutomation
    if (request.id !== undefined) {
      const existing = this.automations.find((item) => item.id === request.id)
      if (!existing) throw new Error('That automation no longer exists.')
      const rescheduled = !sameAutomationSchedule(existing.schedule, base.schedule)
      const { name: _name, permissionMode: _permission, worktree: _worktree, sameThread: _same, continues, ...kept } = existing
      // A thread stays where it was started, so a change of that begins a new one.
      const goesOn = continues && base.sameThread && sameSetup(existing, base)
      saved = { ...kept, ...base, ...(goesOn ? { continues } : {}), ...(rescheduled ? { nextRunAt: nextAutomationRun(base.schedule, now) } : {}) }
      this.automations = this.automations.map((item) => (item.id === saved.id ? saved : item))
    } else {
      if (this.automations.length >= AUTOMATION_LIMIT) throw new Error(`MDE keeps at most ${AUTOMATION_LIMIT} automations. Delete one first.`)
      saved = { id: `aut_${randomUUID()}`, ...base, enabled: true, createdAt: now, nextRunAt: nextAutomationRun(base.schedule, now), runs: 0 }
      this.automations = [...this.automations, saved]
    }
    this.changed()
    return saved
  }

  remove(id: string): void {
    if (!this.automations.some((item) => item.id === id)) return
    this.automations = this.automations.filter((item) => item.id !== id)
    this.changed()
  }

  /** Pauses an automation, or turns it back on. Turned on, it waits for its next time: what it missed while paused is not made up. */
  setEnabled(id: string, enabled: boolean): InboxAutomation | null {
    const existing = this.automations.find((item) => item.id === id)
    if (!existing) return null
    if (existing.enabled === enabled) return existing
    if (enabled && !this.dependencies.folderExists(existing.folderId)) throw new Error('Its project is no longer in the Inbox.')
    const { lastError: _error, ...rest } = existing
    const saved: InboxAutomation = enabled
      ? { ...rest, enabled, nextRunAt: nextAutomationRun(existing.schedule, this.dependencies.now()) }
      : { ...existing, enabled }
    this.automations = this.automations.map((item) => (item.id === id ? saved : item))
    this.changed()
    return saved
  }

  /** Runs an automation now, whether or not it is paused, and leaves its schedule as it is. */
  async runNow(id: string): Promise<InboxAutomation | null> {
    const existing = this.automations.find((item) => item.id === id)
    if (!existing) return null
    if (this.running.has(id)) throw new Error('This automation is starting a thread right now.')
    if (existing.continues && this.dependencies.busy(existing.continues)) throw new Error('Its thread is still at work. Run it again when it is done.')
    await this.execute(existing)
    return this.automations.find((item) => item.id === id) ?? null
  }

  /**
   * Runs what is due and waits for the next. Called by the timer, and whenever the clock may have jumped
   * (the computer woke up).
   */
  check(): void {
    if (!this.started) return
    this.clearTimer()
    const now = this.dependencies.now()
    let dirty = false
    const due: InboxAutomation[] = []
    this.automations = this.automations.map((automation) => {
      if (!automation.enabled) return automation
      if (automation.nextRunAt > now) {
        // A clock that was set back would leave the run further away than the schedule ever puts it.
        const latest = nextAutomationRun(automation.schedule, now)
        if (automation.nextRunAt <= latest) return automation
        dirty = true
        return { ...automation, nextRunAt: latest }
      }
      dirty = true
      const moved = { ...automation, nextRunAt: followingAutomationRun(automation.schedule, automation.nextRunAt, now) }
      if (this.running.has(automation.id)) return moved
      // The run before it is still at work: starting another would pile them up, so this one is left out.
      if (automation.lastThreadId && this.dependencies.busy(automation.lastThreadId)) return { ...moved, skippedAt: now, history: withAutomationRun(moved.history, { at: now, skipped: 1 }) }
      due.push(moved)
      return moved
    })
    // Saved before anything starts, so that a run is never made twice.
    if (dirty) this.changed()
    for (const automation of due) void this.execute(automation)
    this.wait()
  }

  private async execute(automation: InboxAutomation): Promise<void> {
    const { id } = automation
    this.running.add(id)
    let patch: Partial<InboxAutomation>
    let pause = false
    try {
      if (!this.dependencies.folderExists(automation.folderId)) {
        pause = true
        throw new Error('Its project is no longer in the Inbox, so it was paused.')
      }
      const thread = await this.dependencies.run(automation)
      patch = { lastThreadId: thread.id, lastError: thread.sendError }
    } catch (error) {
      patch = { lastError: (error instanceof Error ? error.message : String(error)).slice(0, ERROR_LIMIT) || 'The thread could not be started.' }
    } finally {
      this.running.delete(id)
    }
    const current = this.automations.find((item) => item.id === id)
    // Deleted while its thread was starting.
    if (!current) return
    const { lastError: _error, skippedAt: _skipped, ...rest } = current
    const now = this.dependencies.now()
    const saved: InboxAutomation = {
      ...rest,
      ...(pause ? { enabled: false } : {}),
      history: withAutomationRun(current.history, {
        at: now,
        ...(patch.lastThreadId ? { threadId: patch.lastThreadId } : {}),
        ...(patch.lastError ? { error: patch.lastError } : {}),
      }),
      lastRunAt: now,
      runs: current.runs + (patch.lastThreadId ? 1 : 0),
      ...(patch.lastThreadId ? { lastThreadId: patch.lastThreadId } : {}),
      // Unless it was changed meanwhile to run somewhere else.
      ...(patch.lastThreadId && current.sameThread && current.continues === automation.continues && sameSetup(current, automation) ? { continues: patch.lastThreadId } : {}),
      ...(patch.lastError ? { lastError: patch.lastError } : {}),
    }
    this.automations = this.automations.map((item) => (item.id === id ? saved : item))
    this.changed()
  }

  private changed(): void {
    this.flush()
    this.dependencies.onChanged(this.list())
    if (this.started) this.wait()
  }

  private wait(delay?: number): void {
    this.clearTimer()
    if (!this.started) return
    let ms = delay
    if (ms === undefined) {
      const now = this.dependencies.now()
      const next = Math.min(...this.automations.filter((item) => item.enabled).map((item) => item.nextRunAt))
      // With nothing to run there is nothing to wait for; saving or turning one on starts the wait again.
      if (next === Infinity) return
      ms = Math.max(0, Math.min(next - now, AUTOMATION_CHECK_MS))
    }
    const setTimer = this.dependencies.setTimer ?? ((callback: () => void, wait: number) => {
      const timer = setTimeout(callback, wait)
      timer.unref?.()
      return timer
    })
    this.timer = setTimer(() => {
      this.timer = null
      this.check()
    }, ms)
  }

  private clearTimer(): void {
    if (this.timer === null) return
    const clearTimer = this.dependencies.clearTimer ?? ((timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>))
    clearTimer(this.timer)
    this.timer = null
  }
}
