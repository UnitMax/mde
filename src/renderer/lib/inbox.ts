import type { InboxFolder, InboxGitInfo, InboxThread, InboxWorktree, OpenCodeModelRef, OpenCodeTarget, DirectoryContext } from '@shared/types'
import { mcpTargetKey } from '@/lib/mcp'

export type InboxFilter = 'all' | 'unread' | 'archived'

export const INBOX_FILTERS: ReadonlyArray<{ id: InboxFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'unread', label: 'Unread' },
  { id: 'archived', label: 'Parked' }
]

/** Relative times in the list are refreshed this often. */
export const INBOX_CLOCK_MS = 30_000

export function isInboxThreadUnread(thread: InboxThread): boolean {
  return thread.lastActivityAt > thread.readAt
}

/** How long the cue for new activity on the open thread lasts; its animations take about this long. */
export const INBOX_CUE_MS = 2200

/** Whether a cue started at `at` (a time from `Date.now()`) is still showing. */
export function inboxCueActive(at: number | undefined, now = Date.now()): boolean {
  return at !== undefined && now - at < INBOX_CUE_MS
}

/** Whether a thread is snoozed: out of the list, in the Snoozed section, until its time comes. */
export function isInboxThreadSnoozed(thread: InboxThread): boolean {
  return thread.snoozedUntil !== undefined && !thread.archived
}

/** A thread the list shows: neither parked nor snoozed. */
export function inboxThreadListed(thread: InboxThread): boolean {
  return !thread.archived && !isInboxThreadSnoozed(thread)
}

/** Unread threads that are neither parked nor snoozed, for the tab badge. */
export function countUnreadInboxThreads(threads: readonly InboxThread[]): number {
  return threads.filter((thread) => inboxThreadListed(thread) && isInboxThreadUnread(thread)).length
}

export type InboxSnoozeChoice = 'hour' | 'hours' | 'morning'

export interface InboxSnoozeOption {
  id: InboxSnoozeChoice
  label: string
  /** When the thread comes back, as the menu shows it beside the label. */
  detail: string
  until: number
}

/** The hour "Tomorrow morning" wakes threads at, on this computer's clock. */
export const INBOX_SNOOZE_MORNING_HOUR = 8

/** The times a thread can be snoozed until, from `now`. Tomorrow morning is the next calendar day at 8:00, local time. */
export function inboxSnoozeOptions(now = Date.now()): InboxSnoozeOption[] {
  const today = new Date(now)
  const morning = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1, INBOX_SNOOZE_MORNING_HOUR).getTime()
  const options: Array<Omit<InboxSnoozeOption, 'detail'>> = [
    { id: 'hour', label: '1 hour', until: now + 60 * 60 * 1000 },
    { id: 'hours', label: '5 hours', until: now + 5 * 60 * 60 * 1000 },
    { id: 'morning', label: 'Tomorrow morning', until: morning },
  ]
  // Tomorrow morning says the day in its label, so beside it stands only the time.
  return options.map((option) => ({
    ...option,
    detail: option.id === 'morning' ? clockTime(new Date(option.until)) : inboxSnoozeTime(option.until, now),
  }))
}

function clockTime(date: Date): string {
  return date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
}

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}

/** When a snoozed thread comes back, short: "2:30 PM", "Tomorrow 8:00 AM", or "Fri 8:00 AM" further out. */
export function inboxSnoozeTime(until: number, now = Date.now()): string {
  const date = new Date(until)
  const time = clockTime(date)
  const today = new Date(now)
  if (sameDay(date, today)) return time
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1)
  if (sameDay(date, tomorrow)) return `Tomorrow ${time}`
  const sixDays = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 6)
  if (date < sixDays) return `${date.toLocaleDateString(undefined, { weekday: 'short' })} ${time}`
  return `${date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} ${time}`
}

export function inboxModelLabel(model: OpenCodeModelRef | undefined): string | null {
  if (!model) return null
  return model.variant ? `${model.id} (${model.variant})` : model.id
}

/** The last path segment, for both POSIX and Windows paths. */
export function inboxFolderLabel(directory: string): string {
  const trimmed = directory.replace(/[\\/]+$/, '')
  const segment = trimmed.split(/[\\/]/).pop()
  return segment || directory
}

/**
 * The folder a thread belongs to, for labels: the one it was started in, even when it runs in a
 * worktree whose own directory is only a random id.
 */
export function inboxThreadHome(thread: Pick<InboxThread, 'directory' | 'worktree'>): string {
  return thread.worktree?.repository ?? thread.directory
}

export function sameInboxTarget(a: OpenCodeTarget, b: OpenCodeTarget): boolean {
  return mcpTargetKey(a) === mcpTargetKey(b)
}

/**
 * The project a thread belongs to, for its name and icon. A thread in a worktree belongs to the project the
 * worktree was cut from, found by its directory; the worktree has an entry of its own that is not a project.
 * Undefined once the project has been removed from the Inbox.
 */
export function inboxThreadFolder(
  thread: Pick<InboxThread, 'folderId' | 'worktree' | 'target'>,
  folders: readonly InboxFolder[]
): InboxFolder | undefined {
  const worktree = thread.worktree
  if (!worktree) return folders.find((folder) => folder.id === thread.folderId)
  return folders.find((folder) =>
    !folder.worktree && folder.directory === worktree.repository && sameInboxTarget(folder.target, thread.target))
}

/** The projects the Inbox lists: every folder but the worktrees MDE made, which belong to the project they were cut from. */
export function inboxProjects(folders: readonly InboxFolder[]): InboxFolder[] {
  return folders.filter((folder) => !folder.worktree)
}

/**
 * The threads of one project, or all of them with no project. A thread in a worktree belongs to the project the
 * worktree was cut from; one whose project has been removed from the Inbox belongs to none, so it only shows
 * with no project picked.
 */
export function inboxThreadsInProject(
  threads: readonly InboxThread[],
  project: Pick<InboxFolder, 'id'> | null,
  folders: readonly InboxFolder[]
): InboxThread[] {
  if (!project) return [...threads]
  return threads.filter((thread) => inboxThreadFolder(thread, folders)?.id === project.id)
}

/** A project with how many of its threads are in the Inbox (not parked or snoozed) and how many of those are unread. */
export interface InboxProjectSummary {
  project: InboxFolder
  threads: number
  unread: number
}

/** Every project with its thread counts, by name, for the project filter's menu. */
export function inboxProjectSummaries(
  threads: readonly InboxThread[],
  folders: readonly InboxFolder[]
): InboxProjectSummary[] {
  const counts = new Map<string, { threads: number; unread: number }>()
  for (const thread of threads) {
    if (!inboxThreadListed(thread)) continue
    const id = inboxThreadFolder(thread, folders)?.id
    if (!id) continue
    const count = counts.get(id) ?? { threads: 0, unread: 0 }
    count.threads += 1
    if (isInboxThreadUnread(thread)) count.unread += 1
    counts.set(id, count)
  }
  return inboxProjects(folders)
    .map((project) => ({ project, threads: counts.get(project.id)?.threads ?? 0, unread: counts.get(project.id)?.unread ?? 0 }))
    .sort((a, b) => a.project.name.localeCompare(b.project.name) || (a.project.id < b.project.id ? -1 : 1))
}

/** Whether a thread's worktree is still used by another thread, such as a fork of it. */
export function inboxWorktreeShared(thread: InboxThread, threads: readonly InboxThread[]): boolean {
  const worktree = thread.worktree
  if (!worktree) return false
  return threads.some((other) =>
    other.id !== thread.id && other.worktreeRemovedAt === undefined && other.worktree?.root === worktree.root && sameInboxTarget(other.target, thread.target))
}

/**
 * The name of the Inbox folder a worktree was cut from, for labels. It is looked up by the
 * repository's directory, and falls back to that directory's last segment when the folder has since
 * been removed from the Inbox.
 */
export function inboxWorktreeSource(worktree: InboxWorktree, target: OpenCodeTarget, folders: readonly InboxFolder[]): string {
  const source = folders.find((folder) => !folder.worktree && folder.directory === worktree.repository && sameInboxTarget(folder.target, target))
  return source?.name ?? inboxFolderLabel(worktree.repository)
}

/**
 * The branch a new worktree starts from until one is picked: the folder's current branch, else
 * `main` or `master`, else the first local branch, else whatever branch there is.
 */
export function defaultWorktreeBase(info: InboxGitInfo): string | null {
  const local = info.branches.filter((branch) => !branch.remote).map((branch) => branch.name)
  const names = info.branches.map((branch) => branch.name)
  if (info.branch && local.includes(info.branch)) return info.branch
  return ['main', 'master'].find((name) => local.includes(name)) ?? local[0] ?? names[0] ?? null
}

/** Whether the thread's agent asked to read another thread or send it a message, and waits for the person's answer. */
export function inboxThreadAsks(thread: InboxThread): boolean {
  return Boolean(thread.links?.asks?.length)
}

export interface InboxStatusChip {
  label: string
  tone: 'accent' | 'ok' | 'danger' | 'muted'
}

export function inboxStatusChip(thread: InboxThread): InboxStatusChip | null {
  // Its agent may go on meanwhile, but this waits for the person.
  if (inboxThreadAsks(thread) && thread.status !== 'attention') return { label: 'Needs permission', tone: 'accent' }
  // Back from a snooze: what it is waiting for is the person, not the agent, until something happens in it.
  if (thread.woke && thread.status !== 'working' && thread.status !== 'attention') {
    return { label: 'Woke up', tone: 'accent' }
  }
  switch (thread.status) {
    case 'attention':
      return {
        label: thread.attentionReason === 'permission' ? 'Needs permission' : 'Needs input',
        tone: 'accent'
      }
    case 'working':
      return { label: 'Working', tone: 'muted' }
    case 'completed':
      return { label: 'Done', tone: 'ok' }
    case 'error':
      return { label: 'Failed', tone: 'danger' }
    default:
      return null
  }
}

/**
 * Whether a thread is working and not parked. A thread that is
 * done, failed, waiting for an answer or a permission, or not started is not working.
 */
export function inboxThreadWorking(thread: InboxThread): boolean {
  return thread.status === 'working' && !thread.archived
}

function matchesFilter(thread: InboxThread, filter: InboxFilter | 'any'): boolean {
  if (filter === 'any') return true
  if (filter === 'archived') return thread.archived
  if (!inboxThreadListed(thread)) return false
  if (filter === 'unread') return isInboxThreadUnread(thread) || thread.status === 'attention' || inboxThreadAsks(thread)
  return true
}

/**
 * When something last happened in a thread, which is what the list goes by: the agent finished, failed or asked, or a
 * run began. It does not change while a run goes on or when the thread is read, so neither moves its row.
 */
export function inboxLastAction(thread: InboxThread): number {
  return Math.max(thread.lastActivityAt, thread.workingSince ?? 0)
}

/**
 * The threads the filter lets through ('any' filters nothing: parked and snoozed threads too); pinned threads first, then by the last action, the newest first. Nothing else about a thread moves it.
 */
export function visibleInboxThreads(
  threads: readonly InboxThread[],
  filter: InboxFilter | 'any'
): InboxThread[] {
  return threads
    .filter((thread) => matchesFilter(thread, filter))
    .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) ||
      inboxLastAction(b) - inboxLastAction(a) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
}

/**
 * Whether a thread waits for the person: for an answer or a permission until it gets one, and after a failure until
 * the failure has been seen.
 */
export function inboxThreadNeedsYou(thread: InboxThread): boolean {
  if (thread.archived) return false
  return thread.status === 'attention' || inboxThreadAsks(thread) || (thread.status === 'error' && isInboxThreadUnread(thread))
}

export type InboxThreadGroupId = 'pinned' | 'working' | 'recent' | 'older'

export interface InboxThreadGroup {
  id: InboxThreadGroupId
  label: string
  threads: InboxThread[]
}

const GROUP_LABELS: Record<InboxThreadGroupId, string> = {
  pinned: 'Pinned',
  working: 'Working',
  recent: 'Recent',
  older: 'Older',
}

/**
 * Whether a thread belongs under Working: from when its run begins until it ends. A run that stops to ask goes on once
 * it has its answer, so its thread stays there meanwhile rather than going back and forth with each question.
 */
function inWorkingGroup(thread: InboxThread): boolean {
  return !thread.archived && (thread.status === 'working' || thread.status === 'attention')
}

/** When a thread's run began, which orders the Working group: nothing that happens during a run changes it. */
const runStart = (thread: InboxThread): number => thread.workingSince ?? inboxLastAction(thread)

/**
 * The thread list in groups, leaving out the empty ones: what is pinned, which keeps its place whatever it does; with
 * `workingGroup` the threads at work, the run that began last first; the rest of the last week; and older. The others
 * keep the order of `threads`. Working is right above Recent, so a thread whose run ended comes out at the top of the
 * list below it. The week begins at midnight seven days ago in local time, so nothing younger than a week is ever under
 * Older.
 */
export function inboxThreadGroups(threads: readonly InboxThread[], workingGroup: boolean, now = Date.now()): InboxThreadGroup[] {
  const week = new Date(now)
  week.setHours(0, 0, 0, 0)
  week.setDate(week.getDate() - 7)
  const groups: Record<InboxThreadGroupId, InboxThread[]> = { pinned: [], working: [], recent: [], older: [] }
  for (const thread of threads) {
    const id = thread.pinned ? 'pinned'
      : workingGroup && inWorkingGroup(thread) ? 'working'
        : inboxLastAction(thread) >= week.getTime() ? 'recent' : 'older'
    groups[id].push(thread)
  }
  groups.working.sort((a, b) => runStart(b) - runStart(a))
  return (Object.keys(groups) as InboxThreadGroupId[])
    .filter((id) => groups[id].length > 0)
    .map((id) => ({ id, label: GROUP_LABELS[id], threads: groups[id] }))
}

/**
 * Snoozed threads, for the Snoozed section: the first to come back first. It ignores the filter. A snoozed thread is here even when it is pinned or working.
 */
export function snoozedInboxThreads(threads: readonly InboxThread[]): InboxThread[] {
  return threads
    .filter(isInboxThreadSnoozed)
    .sort((a, b) => (a.snoozedUntil ?? 0) - (b.snoozedUntil ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

/**
 * The Inbox talks to OpenCode's background service, which MDE reaches on macOS and, on Windows,
 * inside WSL. Everywhere else it is locked.
 */
export function inboxLocked(
  platform: { platform: string; isWindows: boolean } | null,
  wslAvailable: boolean
): boolean {
  return !(platform?.platform === 'darwin' || (platform?.isWindows === true && wslAvailable))
}

/**
 * The folder of an Inbox thread or new-thread folder, shaped like a session so the file tree and
 * viewer can show it. The ID is the thread's or folder's own; the main process resolves it.
 */
export function inboxFileRoot(
  source: { id: string; directory: string; target: OpenCodeTarget; worktree?: { repository: string } } & { name?: string }
): DirectoryContext {
  return {
    id: source.id,
    name: source.name ?? inboxFolderLabel(source.worktree?.repository ?? source.directory),
    // A sandbox thread's files are in its container; the main process refuses its ID, so the kind only fills the shape.
    kind: source.target.kind === 'sandbox' ? 'native' : source.target.kind,
    ...(source.target.kind === 'wsl' ? { distro: source.target.distro } : {}),
    path: source.directory,
    createdAt: ''
  }
}

export function sessionAge(value: number, now = Date.now()): string {
  if (!Number.isFinite(new Date(value).getTime())) return 'Unknown'
  const minutes = Math.max(0, Math.floor((now - value) / 60_000))
  if (minutes < 1) return 'Just now'
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days < 365) return `${days}d ago`
  return `${Math.floor(days / 365)}y ago`
}

/** The same age in the fewest characters, as a list of threads shows it: `now`, `4m`, `3h`, `7d`, `1y`. */
export function shortAge(value: number, now = Date.now()): string {
  if (!Number.isFinite(new Date(value).getTime())) return '?'
  const minutes = Math.max(0, Math.floor((now - value) / 60_000))
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 365) return `${days}d`
  return `${Math.floor(days / 365)}y`
}

export function sessionDate(value: number): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? 'Unknown date' : date.toLocaleString(undefined, {
    year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
  })
}
