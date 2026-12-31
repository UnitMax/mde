import { CHIEF_NOTES_LIMIT, CHIEF_OUTCOME_LIMIT, CHIEF_PROPOSAL_LIMIT, CHIEF_PROPOSAL_TEXT_LIMIT, CHIEF_TOPICS, type ChiefFollow, type ChiefOutcome, type ChiefProposal, type ChiefWatchState } from '@shared/chief'
import type {
  InboxSandbox,
  InboxComposerChoice,
  InboxComposerState,
  InboxFolder,
  InboxThread,
  InboxWorktree,
  OpenCodeModelRef,
  OpenCodeTarget,
  InboxThreadStatus
} from '@shared/types'
import { INBOX_PREVIEW_MAX_LENGTH } from '@shared/types'
import { normalizeInboxFolderIcon } from '@shared/inbox-folder-icons'
import { isThreadPermissionMode } from '@shared/permission-modes'
import { isAutomationId } from '@shared/automations'
import { isSandboxStack } from '@shared/sandbox'
import { parsed, type Database } from '../store/database'

/** Oldest threads (by last activity) are dropped beyond this many. */
export const INBOX_MAX_THREADS = 5000
export const INBOX_MAX_FOLDERS = 200
/** Worktree folders have a limit of their own, so a run of worktrees cannot push the folders out. */
export const INBOX_MAX_WORKTREE_FOLDERS = 100
export const INBOX_TITLE_MAX_LENGTH = 512
export const INBOX_DIRECTORY_MAX_LENGTH = 4096
const INBOX_SHORT_TEXT_MAX_LENGTH = 512

const SESSION_ID = /^ses_[A-Za-z0-9_-]{1,200}$/
const FOLDER_ID = /^fld_[A-Za-z0-9-]{1,64}$/
const AGENT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const DISTRO = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,127}$/
const CONTROLS = /[\u0000-\u001f\u007f-\u009f]/

export function isInboxThreadId(value: unknown): value is string {
  return typeof value === 'string' && SESSION_ID.test(value)
}

export function isInboxFolderId(value: unknown): value is string {
  return typeof value === 'string' && FOLDER_ID.test(value)
}

export function isChatAgentId(value: unknown): value is string {
  return typeof value === 'string' && AGENT_ID.test(value)
}

function text(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max && !CONTROLS.test(value)
}

function timestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function isStatus(value: unknown): value is InboxThreadStatus {
  return value === 'idle' || value === 'working' || value === 'attention' ||
    value === 'completed' || value === 'error'
}

function validateTarget(value: unknown): OpenCodeTarget | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  if (record.kind === 'native') return { kind: 'native' }
  if (record.kind === 'wsl' && typeof record.distro === 'string' && DISTRO.test(record.distro)) {
    return { kind: 'wsl', distro: record.distro }
  }
  return null
}

export function validateModel(value: unknown): OpenCodeModelRef | undefined | null {
  if (value === undefined) return undefined
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  if (!text(record.id, INBOX_SHORT_TEXT_MAX_LENGTH) || !text(record.providerId, INBOX_SHORT_TEXT_MAX_LENGTH)) return null
  if (record.variant !== undefined && !text(record.variant, INBOX_SHORT_TEXT_MAX_LENGTH)) return null
  return {
    id: record.id,
    providerId: record.providerId,
    ...(record.variant !== undefined ? { variant: record.variant as string } : {})
  }
}

const SANDBOX_ID = /^sbx[0-9a-f]{12}$/

/** A thread's target: a host, or the sandbox it runs in. Folders never run in a sandbox, so they use `validateTarget`. */
function validateThreadTarget(value: unknown): OpenCodeTarget | null {
  if (value && typeof value === 'object' && (value as Record<string, unknown>).kind === 'sandbox') {
    const sandbox = (value as Record<string, unknown>).sandbox
    return typeof sandbox === 'string' && SANDBOX_ID.test(sandbox) ? { kind: 'sandbox', sandbox } : null
  }
  return validateTarget(value)
}

function validateSandbox(value: unknown): InboxSandbox | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  if (!isSandboxStack(record.stack) || !text(record.branch, INBOX_SHORT_TEXT_MAX_LENGTH) || !text(record.base, INBOX_SHORT_TEXT_MAX_LENGTH)) return null
  return { stack: record.stack, branch: record.branch, base: record.base }
}

/** Returns a clean copy of one stored thread, or null when any field is malformed. */
export function validateInboxThread(raw: unknown): InboxThread | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  if (!isInboxThreadId(record.id)) return null
  // A thread saved as a Terminal chat, a kind MDE no longer has, is not kept.
  if (record.mode !== undefined && record.mode !== 'gui') return null
  if (!text(record.title, INBOX_TITLE_MAX_LENGTH)) return null
  if (!text(record.directory, INBOX_DIRECTORY_MAX_LENGTH)) return null
  const target = validateThreadTarget(record.target)
  if (!target) return null
  const sandbox = validateSandbox(record.sandbox)
  // A sandbox thread is nothing without what names its sandbox.
  if ((target.kind === 'sandbox') !== Boolean(sandbox)) return null
  if (record.branch !== null && !text(record.branch, INBOX_SHORT_TEXT_MAX_LENGTH)) return null
  const model = validateModel(record.model)
  if (model === null) return null
  if (!isStatus(record.status)) return null
  const attentionReason = record.attentionReason
  if (record.status === 'attention'
    ? attentionReason !== 'permission' && attentionReason !== 'question'
    : attentionReason !== undefined) return null
  if (!timestamp(record.createdAt) || !timestamp(record.lastActivityAt) || !timestamp(record.readAt)) return null
  if (typeof record.archived !== 'boolean') return null
  if (!isInboxFolderId(record.folderId)) return null
  const worktree = validateWorktree(record.worktree)
  const spawnedBy = validateSpawnedBy(record.spawnedBy)
  return {
    id: record.id,
    title: record.title,
    ...(text(record.customTitle, INBOX_TITLE_MAX_LENGTH) ? { customTitle: record.customTitle.trim() } : {}),
    directory: record.directory,
    target,
    branch: record.branch as string | null,
    ...(model ? { model } : {}),
    status: record.status,
    ...(record.status === 'attention' ? { attentionReason: attentionReason as 'permission' | 'question' } : {}),
    createdAt: record.createdAt,
    lastActivityAt: record.lastActivityAt,
    readAt: record.readAt,
    archived: record.archived,
    ...(typeof record.pinned === 'boolean' ? { pinned: record.pinned } : {}),
    // A bad wake time is dropped, which brings the thread back to the list rather than losing it.
    ...(timestamp(record.snoozedUntil) && !record.archived ? { snoozedUntil: record.snoozedUntil } : {}),
    ...(record.woke === true ? { woke: true } : {}),
    folderId: record.folderId,
    // Only a pointer for the header, so a bad one is dropped instead of losing the thread.
    ...(isInboxThreadId(record.forkedFrom) ? { forkedFrom: record.forkedFrom } : {}),
    ...(spawnedBy ? { spawnedBy } : {}),
    ...(record.chief === true && target.kind !== 'sandbox' ? { chief: true as const, ...validateChief(record) } : {}),
    ...(isAutomationId(record.automationId) ? { automationId: record.automationId } : {}),
    // Without its record the thread still works; only removing its worktree from the Inbox is lost.
    ...(worktree ? { worktree } : {}),
    ...(sandbox ? { sandbox } : {}),
    ...(worktree && timestamp(record.worktreeRemovedAt) ? { worktreeRemovedAt: record.worktreeRemovedAt } : {}),
    // Only the mark the chip shows: OpenCode keeps the rules themselves, so a bad one is dropped and the chip says Default.
    ...(isThreadPermissionMode(record.permissionMode) && record.permissionMode !== 'default' ? { permissionMode: record.permissionMode } : {}),
    // Only shown in the list, and read again after the next turn, so a bad one is dropped.
    ...(text(record.preview, INBOX_PREVIEW_MAX_LENGTH) ? { preview: record.preview } : {})
  }
}

/** What waits for the person's approval is carried out from this record, so anything that is not whole is dropped. */
function validateChief(record: Record<string, unknown>): Pick<InboxThread, 'proposals' | 'outcomes' | 'chiefNotes' | 'chiefReviewer' | 'chiefWatch' | 'chiefQuiet'> {
  const list = (value: unknown): Record<string, unknown>[] =>
    Array.isArray(value) ? value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && !Array.isArray(item)) : []
  const proposals = list(record.proposals).flatMap((item): ChiefProposal[] => {
    if (!text(item.id, 64) || !timestamp(item.at) || typeof item.text !== 'string' || !item.text.trim() || item.text.length > CHIEF_PROPOSAL_TEXT_LIMIT) return []
    const head = { id: item.id, text: item.text, at: item.at }
    if (item.kind === 'message') return isInboxThreadId(item.threadId) ? [{ ...head, kind: 'message', threadId: item.threadId }] : []
    const model = validateModel(item.model)
    if (item.kind === 'review') return isInboxThreadId(item.threadId) ? [{ ...head, kind: 'review', threadId: item.threadId, ...(model ? { model } : {}) }] : []
    if (item.kind !== 'start' || !model || !isInboxFolderId(item.folderId) || !isChatAgentId(item.agent)) return []
    if (item.permissionMode !== undefined && !isThreadPermissionMode(item.permissionMode)) return []
    // Without its branch it would start in the folder itself, which is not what was proposed.
    if (item.base !== undefined && !text(item.base, INBOX_SHORT_TEXT_MAX_LENGTH)) return []
    return [{ ...head, kind: 'start', folderId: item.folderId, agent: item.agent, model, ...(item.base !== undefined ? { base: item.base } : {}), ...(item.permissionMode !== undefined ? { permissionMode: item.permissionMode } : {}) }]
  }).slice(0, CHIEF_PROPOSAL_LIMIT)
  const outcomes = list(record.outcomes).flatMap((item): ChiefOutcome[] => {
    const { id, kind, decision, at } = item
    if (!text(id, 64) || !timestamp(at) || (kind !== 'start' && kind !== 'message' && kind !== 'review') || (decision !== 'approved' && decision !== 'rejected')) return []
    return [{
      id, kind, decision, at,
      ...(isInboxFolderId(item.folderId) ? { folderId: item.folderId } : {}),
      ...(isInboxThreadId(item.threadId) ? { threadId: item.threadId } : {}),
      ...(isInboxThreadId(item.reviewOf) ? { reviewOf: item.reviewOf } : {}),
      ...(item.edited === true ? { edited: true as const } : {}),
    }]
  }).slice(-CHIEF_OUTCOME_LIMIT)
  const reviewer = validateModel(record.chiefReviewer)
  const watch = list([record.chiefWatch])[0]
  const follows = (value: unknown): ChiefFollow[] =>
    list(value).flatMap(({ threadId, at }) => (isInboxThreadId(threadId) && timestamp(at) ? [{ threadId, at }] : [])).slice(-200)
  const chiefWatch: ChiefWatchState | undefined = watch && {
    follows: follows(watch.follows),
    told: follows(watch.told),
    ...(typeof watch.briefedOn === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(watch.briefedOn) ? { briefedOn: watch.briefedOn } : {}),
    muted: CHIEF_TOPICS.filter((topic) => Array.isArray(watch.muted) && watch.muted.includes(topic)),
  }
  return {
    ...(chiefWatch ? { chiefWatch } : {}),
    ...(record.chiefQuiet === true ? { chiefQuiet: true as const } : {}),
    ...(proposals.length ? { proposals } : {}),
    ...(outcomes.length ? { outcomes } : {}),
    ...(typeof record.chiefNotes === 'string' && record.chiefNotes && record.chiefNotes.length <= CHIEF_NOTES_LIMIT ? { chiefNotes: record.chiefNotes } : {}),
    ...(reviewer ? { chiefReviewer: reviewer } : {}),
  }
}

/** Only a pointer for the header too; a parent id that is not one is dropped and the thread stays marked. */
function validateSpawnedBy(raw: unknown): InboxThread['spawnedBy'] | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const threadId = (raw as Record<string, unknown>).threadId
  return isInboxThreadId(threadId) ? { threadId } : {}
}

function validateWorktree(raw: unknown): InboxWorktree | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  if (!text(record.repository, INBOX_DIRECTORY_MAX_LENGTH) || !text(record.root, INBOX_DIRECTORY_MAX_LENGTH)) return null
  if (!text(record.branch, INBOX_SHORT_TEXT_MAX_LENGTH) || !text(record.base, INBOX_SHORT_TEXT_MAX_LENGTH)) return null
  return { repository: record.repository, root: record.root, branch: record.branch, base: record.base }
}

/** Returns a clean copy of one stored folder, or null when any field is malformed. */
export function validateInboxFolder(raw: unknown): InboxFolder | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  if (!isInboxFolderId(record.id)) return null
  if (!text(record.name, INBOX_TITLE_MAX_LENGTH)) return null
  if (!text(record.directory, INBOX_DIRECTORY_MAX_LENGTH)) return null
  const target = validateTarget(record.target)
  if (!target) return null
  if (!timestamp(record.createdAt) || !timestamp(record.lastUsedAt)) return null
  // Without its record the folder is still a folder; only what says it is a worktree is lost.
  const worktree = validateWorktree(record.worktree)
  // Only decoration, so a bad one is dropped and the project shows the plain folder picture.
  const icon = normalizeInboxFolderIcon(record.icon)
  return {
    id: record.id,
    name: record.name,
    directory: record.directory,
    target,
    createdAt: record.createdAt,
    lastUsedAt: record.lastUsedAt,
    ...(icon ? { icon } : {}),
    ...(worktree ? { worktree } : {})
  }
}

export function validateComposer(raw: unknown): InboxComposerState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const record = raw as Record<string, unknown>
  const sandbox = validateChoice(record.sandbox)
  return {
    ...(isInboxFolderId(record.folderId) ? { folderId: record.folderId } : {}),
    ...validateChoice(record),
    ...(sandbox.agent || sandbox.model ? { sandbox } : {}),
  }
}

function validateChoice(raw: unknown): InboxComposerChoice {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const record = raw as Record<string, unknown>
  const model = validateModel(record.model)
  return {
    ...(isChatAgentId(record.agent) ? { agent: record.agent } : {}),
    ...(model ? { model } : {}),
  }
}

function byRecentUse(a: InboxFolder, b: InboxFolder): number {
  return b.lastUsedAt - a.lastUsedAt || a.name.localeCompare(b.name)
}

/** Keeps the most recently used folders of each kind, within that kind's limit. `sorted` is most recent first. */
function limitFolders(sorted: InboxFolder[]): InboxFolder[] {
  let plain = 0
  let worktrees = 0
  return sorted.filter((folder) => (folder.worktree ? ++worktrees <= INBOX_MAX_WORKTREE_FOLDERS : ++plain <= INBOX_MAX_FOLDERS))
}

/** The valid ones of the stored folders, most recently used first. */
export function normalizeInboxFolders(raw: unknown): InboxFolder[] {
  const list = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>).folders
    : undefined
  if (!Array.isArray(list)) return []
  const folders = new Map<string, InboxFolder>()
  for (const item of list) {
    const folder = validateInboxFolder(item)
    if (folder && !folders.has(folder.id)) folders.set(folder.id, folder)
  }
  return limitFolders([...folders.values()].sort(byRecentUse))
}

function byRecentActivity(a: InboxThread, b: InboxThread): number {
  return b.lastActivityAt - a.lastActivityAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)
}

/**
 * The valid ones of the stored threads, most recent activity first. Nothing is live right after a start, so a thread
 * that was still working when MDE closed is shown as idle. Its last activity is then the start of that run, all that is
 * known of it, and is news to nobody who had read the thread.
 */
export function normalizeInboxFile(raw: unknown): InboxThread[] {
  const list = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>).threads
    : undefined
  if (!Array.isArray(list)) return []
  const threads = new Map<string, InboxThread>()
  for (const item of list) {
    const thread = validateInboxThread(item)
    if (!thread || threads.has(thread.id)) continue
    if (thread.status !== 'working') {
      threads.set(thread.id, thread)
      continue
    }
    const { workingSince } = item as Record<string, unknown>
    const began = timestamp(workingSince) ? Math.max(workingSince, thread.lastActivityAt) : thread.lastActivityAt
    const read = thread.lastActivityAt <= thread.readAt
    threads.set(thread.id, { ...thread, status: 'idle', lastActivityAt: began, readAt: read ? Math.max(thread.readAt, began) : thread.readAt })
  }
  return [...threads.values()].sort(byRecentActivity).slice(0, INBOX_MAX_THREADS)
}

/** Something the Inbox keeps a row for: a thread, a folder, or the composer's last choices. */
type InboxRow = { table: 'thread' | 'folder'; id: string } | { table: 'composer' }

const COMPOSER_SETTING = 'inbox.composer'

/** MDE's own record of OpenCode threads and the Inbox's folders, held in memory and written to the database as it changes. */
export class InboxStore {
  private readonly threads = new Map<string, InboxThread>()
  private readonly folderMap = new Map<string, InboxFolder>()
  private composerState: InboxComposerState = {}
  /** What changed since it was last written: after a failed write, or within `batch`. */
  private readonly unsaved = new Map<string, InboxRow>()
  private batching = false
  private evicted: (id: string) => void = () => {}

  constructor(private readonly db: Database) {}

  load(): void {
    const rows = (table: 'thread' | 'folder'): unknown[] =>
      this.db.all<{ data: string }>(`SELECT data FROM ${table}`).map((row) => parsed(row.data))
    this.threads.clear()
    this.folderMap.clear()
    for (const thread of normalizeInboxFile({ threads: rows('thread') })) this.threads.set(thread.id, thread)
    for (const folder of normalizeInboxFolders({ folders: rows('folder') })) this.folderMap.set(folder.id, folder)
    const composer = validateComposer(this.db.setting(COMPOSER_SETTING))
    if (composer.folderId && !this.folderMap.has(composer.folderId)) delete composer.folderId
    this.composerState = composer
  }

  /** Most recently used first. */
  folders(): InboxFolder[] {
    return [...this.folderMap.values()].sort(byRecentUse)
  }

  folder(id: string): InboxFolder | undefined {
    return this.folderMap.get(id)
  }

  putFolder(folder: InboxFolder): void {
    this.folderMap.set(folder.id, folder)
    const kept = new Set(limitFolders(this.folders()).map((item) => item.id))
    const dropped = [...this.folderMap.keys()].filter((id) => !kept.has(id))
    for (const id of dropped) this.folderMap.delete(id)
    this.save(...[folder.id, ...dropped].map((id) => ({ table: 'folder' as const, id })))
  }

  removeFolder(id: string): boolean {
    const removed = this.folderMap.delete(id)
    if (removed) {
      if (this.composerState.folderId === id) {
        const { folderId: _removed, ...rest } = this.composerState
        this.composerState = rest
      }
      this.save({ table: 'folder', id }, { table: 'composer' })
    }
    return removed
  }

  composer(): InboxComposerState {
    return { ...this.composerState }
  }

  setComposer(composer: InboxComposerState): void {
    this.composerState = { ...composer }
    this.save({ table: 'composer' })
  }

  /** Most recent activity first. */
  list(): InboxThread[] {
    return [...this.threads.values()].sort(byRecentActivity)
  }

  get(id: string): InboxThread | undefined {
    return this.threads.get(id)
  }

  /**
   * Tells `listener` of each thread `put` drops for the limit, once it is gone. What the database keeps for the thread
   * goes with its row; this is for what others hold in memory.
   */
  onEvicted(listener: (id: string) => void): void {
    this.evicted = listener
  }

  put(thread: InboxThread): void {
    this.threads.set(thread.id, thread)
    const dropped = this.threads.size > INBOX_MAX_THREADS ? this.list().slice(INBOX_MAX_THREADS).map((stale) => stale.id) : []
    for (const id of dropped) this.threads.delete(id)
    this.save(...[thread.id, ...dropped].map((id) => ({ table: 'thread' as const, id })))
    for (const id of dropped) this.evicted(id)
  }

  /** Forgets a thread; its draft, side chats and review decisions go with it. */
  remove(id: string): boolean {
    const thread = this.threads.get(id)
    if (!thread) return false
    this.db.run('DELETE FROM thread WHERE id = ?', id)
    this.db.onRollback(() => { this.threads.set(id, thread) })
    return this.threads.delete(id)
  }

  /** Writes the changes `work` makes to many threads at once, after it. */
  batch(work: () => void): void {
    this.batching = true
    try {
      work()
    } finally {
      this.batching = false
      this.flush()
    }
  }

  /** Writes what a failed write left behind; used on quit. */
  flush(): void {
    this.save()
  }

  private save(...rows: InboxRow[]): void {
    for (const row of rows) this.unsaved.set('id' in row ? `${row.table}:${row.id}` : row.table, row)
    if (this.batching || this.unsaved.size === 0) return
    if (this.db.attempt('the Inbox', () => { for (const row of this.unsaved.values()) this.write(row) })) this.unsaved.clear()
  }

  private write(row: InboxRow): void {
    if (row.table === 'composer') {
      this.db.saveSetting(COMPOSER_SETTING, this.composerState)
      return
    }
    const item = row.table === 'thread' ? this.threads.get(row.id) : this.folderMap.get(row.id)
    if (!item) this.db.run(`DELETE FROM ${row.table} WHERE id = ?`, row.id)
    // An update and never REPLACE, which deletes the old row first and what is kept for the thread with it.
    else this.db.run(`INSERT INTO ${row.table} VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET data = excluded.data`, row.id, JSON.stringify(item))
  }
}
