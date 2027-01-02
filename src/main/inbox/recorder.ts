import type {
  InboxFolder,
  InboxThread,
  InboxWorktree,
  OpenCodeModelRef,
  OpenCodeTarget,
  InboxAttentionReason,
  InboxThreadStatus,
  Session
} from '@shared/types'
import type { ThreadPermissionMode } from '@shared/permission-modes'
import type { ThreadLinks } from '@shared/thread-links'
import { targetSession } from '../opencode/service/discovery'
import type { ServiceEvent } from '../opencode/service/events'
import { serviceEventSessionId } from '../opencode/service/events'
import { parseModelRef } from '../opencode/service/parse'
import type { InboxStore } from './store'

export const UNTITLED_THREAD = 'Untitled session'
/** The furthest ahead a thread can be snoozed. */
export const INBOX_SNOOZE_MAX_MS = 366 * 24 * 60 * 60 * 1000
/**
 * The longest the wake timer waits before looking again. Timers do not count time the computer slept, and the
 * clock can be changed, so a long wait could wake a thread far too late; looking each minute bounds that.
 */
export const INBOX_SNOOZE_CHECK_MS = 60_000
/** Previews asked for by the list are read this many threads at a time. */
const PREVIEW_CONCURRENCY = 3

export interface InboxRecorderDependencies {
  now(): number
  /** Branch of `directory`, or null outside a repository or on a detached HEAD. Throws on failure. */
  readBranch(session: Session, directory: string): Promise<string | null>
  onChanged(thread: InboxThread): void
  /**
   * The start of the thread's last reply as plain text, read from its OpenCode service, or null when it has none.
   * Throws on failure. Without it threads keep no preview.
   */
  readPreview?(thread: InboxThread): Promise<string | null>
  /** Defaults to the global timers; tests pass fakes. */
  setTimer?(callback: () => void, ms: number): unknown
  clearTimer?(timer: unknown): void
}

/** Statuses that count as the agent doing something the user should look at. */
export function isInboxActivity(status: InboxThreadStatus): boolean {
  return status === 'completed' || status === 'attention' || status === 'error'
}

export function isInboxThreadUnread(thread: InboxThread): boolean {
  return thread.lastActivityAt > thread.readAt
}

function isBusy(status: InboxThreadStatus): boolean {
  return status === 'working' || status === 'attention'
}

function sameModel(a: InboxThread['model'], b: InboxThread['model']): boolean {
  return a?.id === b?.id && a?.providerId === b?.providerId && a?.variant === b?.variant
}

interface ThreadReport {
  status?: InboxThreadStatus
  attentionReason?: InboxAttentionReason
  title?: string
  model?: OpenCodeModelRef
}

function threadTitle(value: unknown): string | null {
  return typeof value === 'string' && value.trim() && value.length <= 512 && !/[\u0000-\u001f\u007f-\u009f]/.test(value)
    ? value.trim()
    : null
}

/** What a service event says about its thread, or null when it says nothing the inbox keeps. */
export function serviceEventReport(event: ServiceEvent): ThreadReport | null {
  switch (event.type) {
    case 'session.execution.started':
    case 'permission.replied':
    case 'form.replied':
    case 'form.cancelled':
      return { status: 'working' }
    case 'session.execution.succeeded':
      return { status: 'completed' }
    case 'session.execution.failed':
      return { status: 'error' }
    case 'session.execution.interrupted':
      return { status: 'idle' }
    case 'permission.asked':
      return { status: 'attention', attentionReason: 'permission' }
    case 'form.created':
      return { status: 'attention', attentionReason: 'question' }
    case 'session.renamed': {
      const title = threadTitle(event.data.title)
      return title ? { title } : null
    }
    case 'session.model.selected':
    case 'session.step.started': {
      const model = parseModelRef(event.data.model)
      return model ? { model } : null
    }
    default:
      return null
  }
}

function sameThread(a: InboxThread, b: InboxThread): boolean {
  return a.title === b.title &&
    a.customTitle === b.customTitle &&
    a.directory === b.directory &&
    JSON.stringify(a.target) === JSON.stringify(b.target) &&
    a.branch === b.branch &&
    sameModel(a.model, b.model) &&
    a.status === b.status &&
    a.attentionReason === b.attentionReason &&
    a.lastActivityAt === b.lastActivityAt &&
    a.workingSince === b.workingSince &&
    a.backgroundTasks === b.backgroundTasks &&
    a.readAt === b.readAt &&
    a.archived === b.archived &&
    Boolean(a.pinned) === Boolean(b.pinned) &&
    a.snoozedUntil === b.snoozedUntil &&
    Boolean(a.woke) === Boolean(b.woke) &&
    a.folderId === b.folderId &&
    a.worktreeRemovedAt === b.worktreeRemovedAt &&
    a.permissionMode === b.permissionMode &&
    a.links === b.links &&
    a.preview === b.preview
}

/**
 * MDE's record of the threads started in the Inbox, kept like mail: finishing,
 * failing, or asking for input moves a thread to the top, marks it unread, and
 * brings it back from the archive. Starting work only updates the status, so a
 * busy thread does not keep jumping.
 */
export class InboxRecorder {
  private wakeTimer: unknown = null
  /** The thread list's preview line is on, as the renderer last said; until it says so, no previews are read. */
  private previewsEnabled = false
  /** Threads whose preview is being read, so one read at a time each. */
  private readonly previewReads = new Set<string>()
  /** Threads whose preview was asked for without a turn ending, so a thread with no reply is not read again and again. */
  private readonly previewsAsked = new Set<string>()

  constructor(
    private readonly store: InboxStore,
    private readonly dependencies: InboxRecorderDependencies
  ) {}

  /**
   * Wakes the threads whose snooze ran out, including while MDE was closed or the computer slept, and waits
   * for the next one. Called once the store is loaded, and again whenever the clock may have jumped (resume).
   */
  wakeSnoozed(): void {
    this.clearWakeTimer()
    const now = this.dependencies.now()
    let next = Infinity
    for (const thread of this.store.list()) {
      if (thread.snoozedUntil === undefined) continue
      if (thread.snoozedUntil <= now) this.wake(thread, now)
      else next = Math.min(next, thread.snoozedUntil)
    }
    if (next === Infinity) return
    const delay = Math.max(0, Math.min(next - now, INBOX_SNOOZE_CHECK_MS))
    const setTimer = this.dependencies.setTimer ?? ((callback: () => void, ms: number) => {
      const timer = setTimeout(callback, ms)
      timer.unref?.()
      return timer
    })
    this.wakeTimer = setTimer(() => {
      this.wakeTimer = null
      this.wakeSnoozed()
    }, delay)
  }

  /** Stops the wake timer, on quit. */
  dispose(): void {
    this.clearWakeTimer()
  }

  /**
   * Snoozes a thread until `until`, or brings it back now with null. A snoozed thread leaves the list (and the
   * parked threads) and comes back unread, as "Woke up". Bringing it back by hand marks nothing.
   */
  setSnoozed(id: string, until: number | null): InboxThread | null {
    const thread = this.store.get(id)
    if (!thread) return null
    const now = this.dependencies.now()
    if (until !== null && (!Number.isFinite(until) || until <= now || until - now > INBOX_SNOOZE_MAX_MS)) {
      throw new Error('Choose a time in the future, within a year.')
    }
    const { snoozedUntil: _until, woke: _woke, ...rest } = thread
    const saved = this.save(thread, until === null ? rest : { ...rest, archived: false, snoozedUntil: until })
    this.wakeSnoozed()
    return saved
  }

  private wake(thread: InboxThread, now: number): void {
    const { snoozedUntil: _until, ...rest } = thread
    // Back at the top and unread, like new activity; `readAt` can be ahead of the clock after it was changed.
    this.save(thread, { ...rest, woke: true, lastActivityAt: Math.max(now, thread.readAt + 1) })
  }

  private clearWakeTimer(): void {
    if (this.wakeTimer === null) return
    const clearTimer = this.dependencies.clearTimer ?? ((timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>))
    clearTimer(this.wakeTimer)
    this.wakeTimer = null
  }

  list(): InboxThread[] {
    return this.store.list()
  }

  /** Reconciles service metadata without treating a rename as conversation activity. */
  updateTitle(id: string, value: string): void {
    const thread = this.store.get(id)
    const title = threadTitle(value)
    if (thread && title) this.transition(thread, { title })
  }

  setRead(id: string, read: boolean): InboxThread | null {
    const thread = this.store.get(id)
    if (!thread) return null
    const readAt = read ? Math.max(this.dependencies.now(), thread.lastActivityAt) : 0
    return this.save(thread, { ...thread, readAt })
  }

  setArchived(id: string, archived: boolean): InboxThread | null {
    const thread = this.store.get(id)
    if (!thread) return null
    // Parking a snoozed thread ends the snooze: a parked thread stays parked until it is moved back.
    const { snoozedUntil: _until, ...rest } = thread
    return this.save(thread, archived ? { ...rest, archived } : { ...thread, archived })
  }

  /**
   * Keeps a thread whose worktree was deleted to be read only: parked with the other old threads, no longer
   * pinned or snoozed, and marked so that nothing is started in its folder again.
   */
  markWorktreeRemoved(id: string, at: number): InboxThread | null {
    const thread = this.store.get(id)
    if (!thread) return null
    const { snoozedUntil: _until, pinned: _pinned, woke: _woke, ...rest } = thread
    return this.save(thread, { ...rest, archived: true, worktreeRemovedAt: at })
  }

  setCustomTitle(id: string, value: string | null): InboxThread | null {
    const customTitle = value === null ? null : threadTitle(value)
    if (value !== null && !customTitle) throw new Error('Enter a name of up to 512 characters without control characters.')
    const thread = this.store.get(id)
    if (!thread) return null
    const { customTitle: _previous, ...rest } = thread
    return this.save(thread, { ...rest, ...(customTitle ? { customTitle } : {}) })
  }

  setPinned(id: string, pinned: boolean): InboxThread | null {
    const thread = this.store.get(id)
    if (!thread) return null
    return this.save(thread, { ...thread, pinned })
  }

  /** Records the permission mode a thread was given; `default` takes the mark away. */
  setPermissionMode(id: string, mode: ThreadPermissionMode): InboxThread | null {
    const thread = this.store.get(id)
    if (!thread) return null
    const { permissionMode: _previous, ...rest } = thread
    return this.save(thread, { ...rest, ...(mode !== 'default' ? { permissionMode: mode } : {}) })
  }

  /**
   * Changes what a thread keeps about its dealings with other threads; an empty part goes. With `news` the person has
   * something to answer there, so the thread comes to the top, unread, as with a question of its agent.
   */
  updateLinks(id: string, change: Partial<ThreadLinks>, news = false): void {
    const thread = this.store.get(id)
    if (!thread) return
    const links = Object.fromEntries(Object.entries({ ...thread.links, ...change })
      .filter(([, value]) => (Array.isArray(value) ? value.length > 0 : Boolean(value)))) as ThreadLinks
    // Without mail there is nothing to hold.
    if (!links.mail) delete links.held
    const { links: _links, snoozedUntil, ...rest } = thread
    this.save(thread, {
      ...rest,
      ...(snoozedUntil !== undefined && !news ? { snoozedUntil } : {}),
      ...(news ? { lastActivityAt: this.dependencies.now(), archived: false } : {}),
      ...(Object.keys(links).length > 0 ? { links } : {}),
    })
    if (snoozedUntil !== undefined && news) this.wakeSnoozed()
  }

  /** The person wrote to the thread: messages between agents are counted anew, and what was held may go in. */
  personWrote(id: string): void {
    const links = this.store.get(id)?.links
    if (links?.hops || links?.held) this.updateLinks(id, { hops: undefined, held: undefined })
  }

  /** The person stopped the thread's agent: no other thread starts it again before they have written. */
  personStopped(id: string): void {
    const links = this.store.get(id)?.links
    if (links?.watches || links?.mail) this.updateLinks(id, { watches: undefined, ...(links.mail ? { held: true } : {}) })
  }

  /** Forgets MDE's record only; later events for the removed thread are ignored. */
  remove(id: string): void {
    this.store.remove(id)
  }

  /**
   * Records a thread the Inbox just started; it is working and already read. It runs in the
   * folder's directory unless it was given a worktree of its own, whose directory is then used.
   */
  recordChatThread(input: {
    id: string
    title?: string | null
    folder: InboxFolder
    model: OpenCodeModelRef
    directory?: string
    worktree?: InboxWorktree
    /** A sandbox thread runs in its sandbox, not in the folder's own target. */
    sandbox?: { target: OpenCodeTarget; info: NonNullable<InboxThread['sandbox']> }
    spawnedBy?: InboxThread['spawnedBy']
    automationId?: string
    permissionMode?: InboxThread['permissionMode']
  }): InboxThread {
    const now = this.dependencies.now()
    const existing = this.store.get(input.id)
    if (existing) return existing
    const created: InboxThread = {
      id: input.id,
      title: input.title?.trim() || UNTITLED_THREAD,
      directory: input.directory ?? input.folder.directory,
      target: input.sandbox?.target ?? input.folder.target,
      branch: null,
      model: input.model,
      status: 'working',
      workingSince: now,
      createdAt: now,
      lastActivityAt: now,
      readAt: now,
      archived: false,
      folderId: input.folder.id,
      ...(input.spawnedBy ? { spawnedBy: input.spawnedBy } : {}),
      ...(input.automationId ? { automationId: input.automationId } : {}),
      ...(input.worktree ? { worktree: input.worktree } : {}),
      ...(input.sandbox ? { sandbox: input.sandbox.info, branch: input.sandbox.info.branch } : {}),
      ...(input.permissionMode ? { permissionMode: input.permissionMode } : {})
    }
    this.insert(created)
    return created
  }

  /**
   * Records a thread forked from another: idle until it is given something to do, already read, and
   * in the source's folder, target and directory, which stay valid if the folder has been removed.
   */
  recordForkedThread(input: {
    id: string
    title?: string | null
    source: InboxThread
    model?: OpenCodeModelRef
    permissionMode?: InboxThread['permissionMode']
  }): InboxThread {
    const now = this.dependencies.now()
    const existing = this.store.get(input.id)
    if (existing) return existing
    const { source } = input
    const model = input.model ?? source.model
    const created: InboxThread = {
      id: input.id,
      title: input.title?.trim() || source.title,
      directory: source.directory,
      target: source.target,
      branch: source.branch,
      ...(model ? { model } : {}),
      status: 'idle',
      createdAt: now,
      lastActivityAt: now,
      readAt: now,
      archived: false,
      folderId: source.folderId,
      forkedFrom: source.id,
      // Until it says something of its own, a fork's last reply is the source's.
      ...(source.preview ? { preview: source.preview } : {}),
      // A fork shares the source's directory, so it shares the worktree too.
      ...(source.worktree ? { worktree: source.worktree } : {}),
      // So does a sandbox: a fork runs in the same container.
      ...(source.sandbox ? { sandbox: source.sandbox } : {}),
      ...(input.permissionMode ? { permissionMode: input.permissionMode } : {})
    }
    this.insert(created)
    return created
  }

  /** Sets a known thread's status, e.g. working after the user sent it a message. */
  markStatus(id: string, status: 'working' | 'idle'): void {
    const thread = this.store.get(id)
    if (thread) this.transition(thread, { status })
  }

  /** MDE stopped this computer's OpenCode, so none of its threads work or wait any more; no event will say so. */
  markNativeStopped(): void {
    for (const thread of this.store.list()) {
      if (thread.target.kind === 'native' && isBusy(thread.status)) this.markStatus(thread.id, 'idle')
    }
  }

  /** Shows how many background tasks a working thread waits for, its turn over; 0 clears it. */
  markBackground(id: string, count: number): void {
    const thread = this.store.get(id)
    if (!thread) return
    const { backgroundTasks: _previous, ...rest } = thread
    this.save(thread, count > 0 && thread.status === 'working' ? { ...rest, backgroundTasks: count } : rest)
  }

  /**
   * Applies an OpenCode service event to a thread the inbox already knows.
   * Events never add threads: only starting one in the Inbox does.
   */
  applyServiceEvent(event: ServiceEvent): void {
    const id = serviceEventSessionId(event)
    if (!id) return
    const thread = this.store.get(id)
    if (!thread) return
    const report = serviceEventReport(event)
    if (!report) return
    // A reply only resumes a thread that was waiting for one.
    if ((event.type === 'permission.replied' || event.type.startsWith('form.')) &&
      report.status === 'working' && thread.status !== 'attention') return
    this.transition(thread, report)
  }

  private insert(created: InboxThread): void {
    this.store.put(created)
    this.dependencies.onChanged(created)
    this.refreshBranch(created)
  }

  private transition(existing: InboxThread, report: ThreadReport): void {
    const now = this.dependencies.now()
    const status = report.status ?? existing.status
    const attentionReason = report.status ? report.attentionReason : existing.attentionReason
    const changedStatus = existing.status !== status || existing.attentionReason !== attentionReason
    const activity = changedStatus && isInboxActivity(status)
    // A run goes on while the agent waits for an answer, so only a thread that was idle starts the clock.
    const busy = isBusy(status)
    const workingSince = busy ? (isBusy(existing.status) ? existing.workingSince ?? now : now) : undefined
    // A run that was stopped is the last thing that happened, but no news: a read thread stays read.
    const stopped = isBusy(existing.status) && status === 'idle'
    // New activity brings a snoozed thread back early, like a reply to a snoozed mail, and anything that happens
    // in a thread that woke up replaces "Woke up".
    const { attentionReason: _previousReason, workingSince: _previousSince, backgroundTasks, snoozedUntil, woke, ...rest } = existing
    const next: InboxThread = {
      ...rest,
      status,
      ...(status === 'attention' && attentionReason ? { attentionReason } : {}),
      ...(workingSince !== undefined ? { workingSince } : {}),
      ...(backgroundTasks !== undefined && status === 'working' ? { backgroundTasks } : {}),
      title: report.title ?? existing.title,
      ...(report.model ?? existing.model ? { model: report.model ?? existing.model } : {}),
      ...(snoozedUntil !== undefined && !activity ? { snoozedUntil } : {}),
      ...(woke && !changedStatus ? { woke } : {}),
      ...(activity ? { lastActivityAt: now, archived: false } : {}),
      ...(stopped ? { lastActivityAt: now, ...(isInboxThreadUnread(existing) ? {} : { readAt: Math.max(existing.readAt, now) }) } : {})
    }
    const saved = this.save(existing, next)
    if (saved !== existing && activity) this.refreshBranch(saved)
    // A turn that ended, or stopped to ask, has said something new.
    if (changedStatus && status !== 'working' && this.previewsEnabled) this.refreshPreview(saved)
    if (snoozedUntil !== undefined && next.snoozedUntil === undefined) this.wakeSnoozed()
  }

  private save(previous: InboxThread, next: InboxThread): InboxThread {
    if (sameThread(previous, next)) return previous
    this.store.put(next)
    this.dependencies.onChanged(next)
    return next
  }

  /**
   * Whether the thread list's preview line is on. On, the previews of the given threads that have none yet are read
   * (see `loadPreviews`), and each turn that ends reads its thread's again. Off, no preview is read and every stored
   * one is deleted, so the start of a reply is kept only while it is shown.
   */
  setPreviews(enabled: boolean, ids: readonly string[]): void {
    this.previewsEnabled = enabled
    if (enabled) {
      this.loadPreviews(ids)
      return
    }
    this.previewsAsked.clear()
    this.store.batch(() => {
      for (const thread of this.store.list()) {
        if (thread.preview === undefined) continue
        const { preview: _preview, ...rest } = thread
        this.save(thread, rest)
      }
    })
  }

  /**
   * Reads the previews of the threads that have none yet, for the list's preview line: a few at a time, each thread
   * once per run of MDE. Threads MDE does not know are left out.
   */
  private loadPreviews(ids: readonly string[]): void {
    const wanted = ids.filter((id) => !this.previewsAsked.has(id) && this.store.get(id)?.preview === undefined)
    for (const id of wanted) this.previewsAsked.add(id)
    void (async () => {
      for (let index = 0; index < wanted.length; index += PREVIEW_CONCURRENCY) {
        await Promise.all(wanted.slice(index, index + PREVIEW_CONCURRENCY).map((id) => {
          const thread = this.store.get(id)
          return thread ? this.readPreviewOf(thread) : undefined
        }))
      }
    })()
  }

  private refreshPreview(thread: InboxThread): void {
    void this.readPreviewOf(thread)
  }

  private async readPreviewOf(thread: InboxThread): Promise<void> {
    const read = this.dependencies.readPreview
    if (!read || this.previewReads.has(thread.id)) return
    this.previewReads.add(thread.id)
    try {
      const preview = await read(thread)
      const current = this.store.get(thread.id)
      // The thread may have been deleted, or the line turned off, while the service answered; a thread with nothing
      // said keeps what it had.
      if (current && preview && this.previewsEnabled) this.save(current, { ...current, preview })
    } catch {
      // The service may be down, or the thread's sandbox stopped; asking again (the list does once it is running), the
      // next turn or the next run of MDE tries again.
      this.previewsAsked.delete(thread.id)
    } finally {
      this.previewReads.delete(thread.id)
    }
  }

  private refreshBranch(thread: InboxThread): void {
    const { id, directory, target } = thread
    // A sandbox's checkout is inside its container; its branch is the one MDE named for it.
    if (target.kind === 'sandbox') return
    void (async () => {
      const branch = await this.dependencies.readBranch(targetSession(target), directory)
      const current = this.store.get(id)
      // The thread may have moved or been deleted while Git was running.
      if (!current || current.directory !== directory) return
      this.save(current, { ...current, branch })
    })().catch(() => {})
  }
}
