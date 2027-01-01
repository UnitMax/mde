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
import { PROMPT_CONTROL_CHARACTERS } from '@shared/prompt-text'
import { isSandboxStack } from '@shared/sandbox'
import {
  isThreadAskId, THREAD_ASKS_LIMIT, THREAD_MAIL_LIMIT, THREAD_MESSAGE_LIMIT, THREAD_READS_LIMIT, THREAD_WATCH_LIMIT,
  type ThreadAsk, type ThreadLinks, type ThreadMail, type ThreadStop, type ThreadWatch,
} from '@shared/thread-links'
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
  // A sandbox's agent has nothing to do with other threads.
  const links = target.kind === 'sandbox' ? null : validateThreadLinks(record.links)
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
    ...(isAutomationId(record.automationId) ? { automationId: record.automationId } : {}),
    // Without its record the thread still works; only removing its worktree from the Inbox is lost.
    ...(worktree ? { worktree } : {}),
    ...(sandbox ? { sandbox } : {}),
    ...(worktree && timestamp(record.worktreeRemovedAt) ? { worktreeRemovedAt: record.worktreeRemovedAt } : {}),
    // Only the mark the chip shows: OpenCode keeps the rules themselves, so a bad one is dropped and the chip says Default.
    ...(isThreadPermissionMode(record.permissionMode) && record.permissionMode !== 'default' ? { permissionMode: record.permissionMode } : {}),
    // Only shown in the list, and read again after the next turn, so a bad one is dropped.
    ...(text(record.preview, INBOX_PREVIEW_MAX_LENGTH) ? { preview: record.preview } : {}),
    ...(links ? { links } : {})
  }
}

const THREAD_STOPS: readonly ThreadStop[] = ['finished', 'failed', 'asks', 'stopped', 'deleted']

/** What agents asked of other threads, and what waits for this one. Anything malformed is left out, never approved. */
function validateThreadLinks(raw: unknown): ThreadLinks | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  const each = <T>(value: unknown, limit: number, read: (item: Record<string, unknown>) => T | null): T[] =>
    (Array.isArray(value) ? value : []).slice(0, limit).flatMap((item) => {
      const result = item && typeof item === 'object' && !Array.isArray(item) ? read(item as Record<string, unknown>) : null
      return result === null ? [] : [result]
    })
  const head = (item: Record<string, unknown>): { id: string; at: number; threadId: string } | null =>
    isThreadAskId(item.id) && timestamp(item.at) && isInboxThreadId(item.threadId) ? { id: item.id, at: item.at, threadId: item.threadId } : null
  const said = (value: unknown): value is string =>
    typeof value === 'string' && value.trim().length > 0 && value.length <= THREAD_MESSAGE_LIMIT && !PROMPT_CONTROL_CHARACTERS.test(value)
  const count = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0
  const asks = each(record.asks, THREAD_ASKS_LIMIT, (item): ThreadAsk | null => {
    const base = head(item)
    if (!base) return null
    if (item.kind === 'read') return { kind: 'read', ...base }
    if (item.kind !== 'message' || !said(item.text)) return null
    return {
      kind: 'message', ...base, text: item.text, ...(item.notify === true ? { notify: true } : {}),
      // Any reason keeps it from being approved for an hour.
      ...(item.always !== undefined ? { always: item.always === 'chain' ? 'chain' : 'permissions' } : {}),
    }
  })
  const mail = each(record.mail, THREAD_MAIL_LIMIT * 2, (item): ThreadMail | null => {
    const base = head(item)
    if (!base || !text(item.title, INBOX_TITLE_MAX_LENGTH)) return null
    const titled = { ...base, title: item.title }
    if (item.kind === 'answer') {
      return (item.about === 'read' || item.about === 'message') && typeof item.allowed === 'boolean' ? { kind: 'answer', ...titled, about: item.about, allowed: item.allowed } : null
    }
    if (!count(item.hops)) return null
    if (item.kind === 'stop') return THREAD_STOPS.includes(item.state as ThreadStop) ? { kind: 'stop', ...titled, state: item.state as ThreadStop, hops: item.hops } : null
    return item.kind === 'message' && said(item.text)
      ? { kind: 'message', ...titled, text: item.text, hops: item.hops, ...(item.notify === true ? { notify: true } : {}) } : null
  })
  const watches = each(record.watches, THREAD_WATCH_LIMIT, (item): ThreadWatch | null =>
    isInboxThreadId(item.threadId) && timestamp(item.at) ? { threadId: item.threadId, at: item.at } : null)
  const reads = record.reads === 'all' ? 'all' as const : Array.isArray(record.reads) ? record.reads.filter(isInboxThreadId).slice(-THREAD_READS_LIMIT) : []
  const links: ThreadLinks = {
    ...(asks.length ? { asks } : {}),
    ...(reads.length ? { reads } : {}),
    ...(watches.length ? { watches } : {}),
    ...(mail.length ? { mail } : {}),
    ...(count(record.hops) && record.hops > 0 ? { hops: record.hops } : {}),
    ...(record.held === true && mail.length ? { held: true } : {}),
  }
  return Object.keys(links).length ? links : null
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
