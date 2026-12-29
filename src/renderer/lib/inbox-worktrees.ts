import type { InboxFolder, InboxThread, InboxWorktreeEntry } from '@shared/types'
import { sameInboxTarget } from '@/lib/inbox'
import { ipcErrorMessage } from '@/lib/ipc-error'

/** The worktrees of one project, for the Projects dialog. */
export interface WorktreeGroup {
  /** The project's folder entry; absent when the project has since been removed from the Inbox. */
  project?: InboxFolder
  /** The project's name, or the last segment of the repository's directory. */
  name: string
  worktrees: InboxWorktreeEntry[]
}

/** The threads that run in a worktree, newest first. Threads kept after an earlier worktree at the same place was deleted are not among them. */
export function worktreeThreads(entry: InboxWorktreeEntry, threads: readonly InboxThread[]): InboxThread[] {
  return threads
    .filter((thread) => thread.worktreeRemovedAt === undefined && thread.worktree?.root === entry.root && sameInboxTarget(thread.target, entry.target))
    .sort((a, b) => b.createdAt - a.createdAt)
}

/** When a worktree was made, as far as MDE knows: what it recorded, or its oldest thread. */
export function worktreeCreatedAt(entry: InboxWorktreeEntry, threads: readonly InboxThread[]): number | undefined {
  const times = threads.map((thread) => thread.createdAt)
  if (entry.createdAt !== undefined) times.push(entry.createdAt)
  return times.length > 0 ? Math.min(...times) : undefined
}

/** One key per worktree: its root, and where it is (two WSL distros can have the same path). */
export function worktreeKey(entry: Pick<InboxWorktreeEntry, 'target' | 'root'>): string {
  return `${entry.target.kind === 'wsl' ? `wsl:${entry.target.distro}` : 'native'}\0${entry.root}`
}

/**
 * The worktrees by the project they were cut from, projects by name; within one, the newest first. A project is
 * found by its directory and target, as the sidebar does for threads.
 */
export function groupWorktrees(
  entries: readonly InboxWorktreeEntry[],
  folders: readonly InboxFolder[],
  threads: readonly InboxThread[],
): WorktreeGroup[] {
  const groups = new Map<string, WorktreeGroup>()
  for (const entry of entries) {
    const project = folders.find((folder) => !folder.worktree && folder.directory === entry.repository && sameInboxTarget(folder.target, entry.target))
    const key = project?.id ?? `${entry.target.kind === 'wsl' ? entry.target.distro : ''}\0${entry.repository}`
    const group = groups.get(key) ?? {
      ...(project ? { project } : {}),
      name: project?.name ?? (entry.repository.split(/[\\/]/).filter(Boolean).at(-1) || entry.repository),
      worktrees: [],
    }
    group.worktrees.push(entry)
    groups.set(key, group)
  }
  const age = (entry: InboxWorktreeEntry): number => worktreeCreatedAt(entry, worktreeThreads(entry, threads)) ?? 0
  return [...groups.values()]
    .map((group) => ({ ...group, worktrees: [...group.worktrees].sort((a, b) => age(b) - age(a)) }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** The threads that run in a project's own folder, the newest activity first and parked ones last: not in a worktree of it, nor in a sandbox. */
export function folderThreads(project: InboxFolder, threads: readonly InboxThread[]): InboxThread[] {
  return threads
    .filter((thread) => thread.folderId === project.id && !thread.worktree && thread.target.kind !== 'sandbox')
    .sort((a, b) => Number(a.archived) - Number(b.archived) || b.lastActivityAt - a.lastActivityAt)
}

export function threadBusy(thread: InboxThread): boolean {
  return thread.status === 'working' || thread.status === 'attention'
}

/**
 * Whether a worktree can go: `busy` while an agent works in it or waits for the person, `free` when nothing in it
 * would be lost, and `look` when it has something that is nowhere else, or Git could not tell.
 */
export type WorktreeStanding = 'busy' | 'free' | 'look'

export function worktreeStanding(entry: InboxWorktreeEntry, threads: readonly InboxThread[]): WorktreeStanding {
  if (worktreeThreads(entry, threads).some(threadBusy)) return 'busy'
  return entry.missing || (entry.changes === 0 && entry.unmerged === 0) ? 'free' : 'look'
}

export interface WorktreeFact {
  tone: 'ok' | 'warn' | 'danger' | 'muted'
  text: string
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`
}

/** What is in a worktree now, in a few words: what to know before deleting it. */
export function worktreeFacts(entry: InboxWorktreeEntry): WorktreeFact[] {
  if (entry.missing) return [{ tone: 'danger', text: 'Folder is gone' }]
  const facts: WorktreeFact[] = []
  if (entry.changes === null) facts.push({ tone: 'muted', text: 'Changes unknown' })
  else if (entry.changes > 0) facts.push({ tone: 'warn', text: plural(entry.changes, 'changed file') })
  if (entry.unmerged === null) facts.push({ tone: 'muted', text: entry.branch ? 'Commits unknown' : 'Not on a branch' })
  else if (entry.unmerged > 0) facts.push({ tone: 'muted', text: `${plural(entry.unmerged, 'commit')} only here` })
  return facts.length > 0 ? facts : [{ tone: 'ok', text: 'Nothing to lose' }]
}

/** Something that went wrong while deleting; `gone` when the worktree itself was deleted and only its branch is left. */
export interface WorktreeDeleteFailure {
  message: string
  gone: boolean
}

/** Deletes worktrees one after another, their branches too when asked, and says what went wrong with any of them. */
export async function deleteWorktrees(entries: readonly InboxWorktreeEntry[], branches: boolean): Promise<WorktreeDeleteFailure[]> {
  const failed: WorktreeDeleteFailure[] = []
  for (const entry of entries) {
    try {
      const result = await window.api.inbox.removeWorktree({
        target: entry.target,
        root: entry.root,
        // Only what the person was warned about is thrown away; Git refuses anything it finds besides.
        ...(entry.changes ? { force: true } : {}),
        ...(branches && entry.branch ? { deleteBranch: true } : {}),
      })
      if (result.branchError) failed.push({ message: result.branchError, gone: true })
    } catch (reason) {
      failed.push({ message: `${entry.branch ?? entry.root}: ${ipcErrorMessage(reason, 'Could not delete the worktree.')}`, gone: false })
    }
  }
  return failed
}

/** What deleting some worktrees would do: the threads kept read-only, those still running, and what would be lost. */
export interface WorktreeDeletion {
  threads: InboxThread[]
  running: InboxThread[]
  /** Uncommitted files thrown away, over all of them. */
  changes: number
  /** Commits only their branches have, over all of them; lost only when the branches are deleted too. */
  unmerged: number
  /** Whether Git could count the unmerged commits of every one of them. */
  unmergedKnown: boolean
  /** The branches that would be deleted when asked. */
  branches: string[]
}

export function worktreeDeletion(entries: readonly InboxWorktreeEntry[], threads: readonly InboxThread[]): WorktreeDeletion {
  const kept = entries.flatMap((entry) => worktreeThreads(entry, threads))
  return {
    threads: kept,
    running: kept.filter(threadBusy),
    changes: entries.reduce((sum, entry) => sum + (entry.missing ? 0 : entry.changes ?? 0), 0),
    unmerged: entries.reduce((sum, entry) => sum + (entry.unmerged ?? 0), 0),
    unmergedKnown: entries.every((entry) => !entry.branch || entry.unmerged !== null),
    branches: entries.flatMap((entry) => (entry.branch ? [entry.branch] : [])),
  }
}
