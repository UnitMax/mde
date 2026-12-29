import { AUTOMATION_HISTORY_LIMIT, type AutomationRun, type InboxAutomation } from '@shared/automations'
import type { InboxThread } from '@shared/types'
import { inboxStatusChip, isInboxThreadUnread } from '@/lib/inbox'
import { threadDisplayTitle } from '@/lib/toasts'

/** How a run is getting on. `gone`: it worked, and its thread has left the Inbox since. */
export type AutomationRunState = 'working' | 'attention' | 'done' | 'failed' | 'skipped' | 'gone'

export interface AutomationRunView {
  key: string
  at: number
  state: AutomationRunState
  /** What the run is known by: its thread's title, or what went wrong. */
  title: string
  /** The state in a word or two, where it says more than the title does. */
  word?: string
  /** The thread to open, while it is in the Inbox. */
  threadId?: string
  unread: boolean
}

function threadRun(thread: InboxThread, at: number): AutomationRunView {
  const state = thread.status === 'attention' ? 'attention' : thread.status === 'working' ? 'working' : thread.status === 'error' ? 'failed' : 'done'
  const word = state === 'done' ? undefined : inboxStatusChip(thread)?.label
  return { key: thread.id, at, state, title: threadDisplayTitle(thread), ...(word ? { word } : {}), threadId: thread.id, unread: isInboxThreadUnread(thread) }
}

function historyRun(run: AutomationRun, threads: ReadonlyMap<string, InboxThread>): AutomationRunView {
  const base = { key: `run-${run.at}`, at: run.at, unread: false }
  if (run.skipped) {
    return { ...base, state: 'skipped', title: run.skipped === 1 ? 'Skipped: the run before it was still going' : `Skipped ${run.skipped} times: the run before was still going` }
  }
  const thread = run.threadId ? threads.get(run.threadId) : undefined
  // A thread that was started but whose message was not sent has both; the thread is the place to put it right.
  // Once something happens there, how the thread is counts.
  if (run.error && (!thread || thread.status === 'idle' || thread.status === 'error')) {
    return { ...base, state: 'failed', title: run.error, word: 'Failed', ...(thread ? { threadId: thread.id, unread: isInboxThreadUnread(thread) } : {}) }
  }
  return thread ? threadRun(thread, run.at) : { ...base, state: 'gone', title: 'Its thread is no longer in the Inbox' }
}

/**
 * The runs of an automation, newest first: what MDE remembers of them, with how their threads are now. Threads from
 * before it kept a history still say which automation started them, and are runs too.
 */
export function automationRunViews(automation: InboxAutomation, threads: readonly InboxThread[]): AutomationRunView[] {
  const byId = new Map(threads.map((thread) => [thread.id, thread]))
  const history = automation.history ?? []
  const known = new Set(history.flatMap((run) => run.threadId ?? []))
  const views = [
    ...history.map((run) => historyRun(run, byId)),
    ...threads.filter((thread) => thread.automationId === automation.id && !known.has(thread.id)).map((thread) => threadRun(thread, thread.createdAt)),
  ]
  // A last run that failed before there was a history.
  if (!automation.history && automation.lastError && automation.lastRunAt !== undefined) {
    views.push(historyRun({ at: automation.lastRunAt, error: automation.lastError }, byId))
  }
  return views.sort((a, b) => b.at - a.at).slice(0, AUTOMATION_HISTORY_LIMIT)
}

/** The latest run that was not left out: a skipped one only says that the run before it is still going. */
export function latestRun(views: readonly AutomationRunView[]): AutomationRunView | undefined {
  return views.find((view) => view.state !== 'skipped')
}

/** The run a person should look at, if there is one: it waits for them, or failed and they have not seen it yet. */
export function runToLookAt(views: readonly AutomationRunView[]): AutomationRunView | undefined {
  const latest = latestRun(views)
  if (latest?.state === 'attention') return latest
  return latest?.state === 'failed' && (!latest.threadId || latest.unread) ? latest : undefined
}
