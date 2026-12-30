import { randomUUID } from 'node:crypto'
import type { ChatCreateRequest, ChatDraft, ChatDraftChoice, ChatDraftKey, ChatDraftSummary } from '@shared/types'
import { withPasteNames } from '@shared/pasted-text'
import type { StoredDraftSize } from '@shared/stored-data'
import { isSandboxId, isSandboxStack } from '@shared/sandbox'
import { isThreadPermissionMode } from '@shared/permission-modes'
import { databaseProblem, parsed, type Database } from '../store/database'
import { imageSize } from '../image-size'

export const ATTACHMENT_LIMIT = 20 * 1024 * 1024
export const DRAFT_STORAGE_LIMIT = 200 * 1024 * 1024
/** The longest prompt text a draft holds, the same as the longest one MDE sends. */
export const DRAFT_TEXT_LIMIT = 100_000
/** How much of a new-thread draft's text its sidebar row is sent; the row shows a line or two. */
export const DRAFT_PREVIEW_LIMIT = 300
/** How long the text of a draft is left alone before typing is written to disk, in milliseconds. */
export const DRAFT_IDLE_SAVE_MS = 5_000
const empty = (): StoredDraft => ({ revision: 0, text: '', attachments: [] })

/**
 * What is kept for a draft. A new-thread draft (`draft:` key) also knows the folder it was written
 * for, how it would start and when it last changed, which the Inbox sidebar lists it by; a thread's
 * draft has none of these.
 */
export interface StoredDraft extends ChatDraft {
  folderId?: string
  choice?: ChatDraftChoice
  updatedAt?: number
}

/** What a change to a new-thread draft says about it. */
export interface DraftMeta {
  folderId?: string
  choice?: ChatDraftChoice
}

const isNewThread = (key: string): boolean => key.startsWith('draft:')
const hasContent = (draft: ChatDraft): boolean => draft.text.trim().length > 0 || draft.attachments.length > 0
const plain = ({ folderId: _folder, choice: _choice, updatedAt: _time, ...draft }: StoredDraft): ChatDraft => draft
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)
const short = (value: unknown, max: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= max

/**
 * The remembered choice as it can be used: only what is well formed, so a damaged row
 * costs a draft its choices and nothing else.
 */
function cleanChoice(value: unknown): ChatDraftChoice | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const { agent, model, worktree, sandbox, permissionMode } = value as Record<string, unknown>
  const choice: ChatDraftChoice = {}
  if (isThreadPermissionMode(permissionMode) && permissionMode !== 'default') choice.permissionMode = permissionMode
  if (short(agent, 128)) choice.agent = agent
  if (model && typeof model === 'object') {
    const { id, providerId, variant } = model as Record<string, unknown>
    if (short(id, 512) && short(providerId, 512)) choice.model = { id, providerId, ...(short(variant, 512) ? { variant } : {}) }
  }
  if (sandbox !== undefined) {
    // Dropping a malformed destination would turn a sandbox draft into a host draft.
    choice.sandbox = { unresolved: true }
    if (sandbox && typeof sandbox === 'object' && !Array.isArray(sandbox) && worktree === undefined) {
      const { existing, base, stack } = sandbox as Record<string, unknown>
      if (isSandboxId(existing) && Object.keys(sandbox).length === 1) choice.sandbox = { existing }
      if (short(base, 256) && base.trim() && !/[\u0000-\u001f\u007f]/.test(base) && isSandboxStack(stack) && Object.keys(sandbox).length === 2) {
        choice.sandbox = { base, stack }
      }
    }
  } else if (worktree && typeof worktree === 'object') {
    const { base, branch } = worktree as Record<string, unknown>
    if (short(base, 256)) choice.worktree = { base, ...(short(branch, 256) ? { branch } : {}) }
  }
  return Object.keys(choice).length > 0 ? choice : undefined
}

function validDraft(draft: StoredDraft): boolean {
  if (!draft || typeof draft.text !== 'string' || draft.text.length > DRAFT_TEXT_LIMIT ||
    !Number.isSafeInteger(draft.revision) || draft.revision < 0 ||
    (draft.folderId !== undefined && !/^fld_[\w-]{1,64}$/.test(draft.folderId)) ||
    (draft.updatedAt !== undefined && !Number.isFinite(draft.updatedAt)) ||
    !Array.isArray(draft.attachments) || draft.attachments.length > 10) return false
  const ids = new Set<string>()
  let size = 0
  for (const file of draft.attachments) {
    if (!file || !/^[a-f0-9-]{36}$/.test(file.id) || ids.has(file.id) ||
      typeof file.name !== 'string' || file.name.length > 512 ||
      typeof file.mime !== 'string' || file.mime.length > 200 ||
      !Number.isSafeInteger(file.size) || file.size < 0 || file.size > ATTACHMENT_LIMIT) return false
    ids.add(file.id)
    size += file.size
  }
  return size <= ATTACHMENT_LIMIT
}

const threadOf = (key: string): string | null => key.startsWith('thread:') ? key.slice('thread:'.length) : null

/**
 * The drafts among stored values by key, with what is not a draft left out. `choice` is cleaned, and previews are made
 * again from the bytes: stored HTML or URLs are never trusted.
 */
export function draftsIn(entries: Iterable<readonly [string, unknown]>): Record<string, StoredDraft> {
  const drafts: Record<string, StoredDraft> = {}
  for (const [key, value] of entries) {
    const draft = value as StoredDraft
    if (!/^(thread:ses_[\w-]+|draft:drf_[\w-]+)$/.test(key) || !validDraft(draft)) continue
    const { choice: stored, ...rest } = draft
    const choice = cleanChoice(stored)
    drafts[key] = { ...rest, ...(choice ? { choice } : {}), attachments: draft.attachments.map(({ thumbnail: _preview, ...file }) => file) }
  }
  return drafts
}

/** Writes a draft's row, and lets go of the attachments it no longer has. */
export function writeDraft(db: Database, key: string, draft: StoredDraft): void {
  db.run(
    'INSERT INTO draft VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET data = excluded.data',
    key, threadOf(key), JSON.stringify(draft),
  )
  db.run(
    'DELETE FROM attachment WHERE draft_key = ? AND id NOT IN (SELECT value FROM json_each(?))',
    key, JSON.stringify(draft.attachments.map((file) => file.id)),
  )
}

/**
 * Unsent prompts with copies of their files. File names never become more than text.
 *
 * The drafts in memory are what counts, and the database has a copy of them that is written at a few moments only:
 * after a change that is not typing (a file added or removed, a draft sent, moved or deleted), when `save` is called
 * (a draft is opened, the window loses focus, MDE quits), and once typing has paused for `idleSaveMs`. A write that
 * fails when adding a file or explicitly deleting data is reported to the caller. Other changes stay marked as
 * unsaved, and the next of those moments writes them again.
 */
export class InboxDraftStore {
  private drafts: Record<string, StoredDraft> = {}
  private queue: Promise<unknown> = Promise.resolve()
  private loaded = false
  /** Drafts whose row is behind, or that are gone while their row is not. */
  private unsaved = new Set<string>()
  /** Drafts that got another key whose rows still have the one before, in order. */
  private moved: { from: string; to: string }[] = []
  private timer: ReturnType<typeof setTimeout> | undefined
  private readonly previews = new Map<string, { thumbnail?: string; width?: number; height?: number }>()
  constructor(
    private readonly db: Database,
    private readonly thumbnail: (bytes: Buffer) => string | undefined = () => undefined,
    private readonly now: () => number = Date.now,
    private readonly idleSaveMs: number = DRAFT_IDLE_SAVE_MS,
  ) {}

  private load(): void {
    if (this.loaded) return
    const rows = this.db.all<{ key: string; data: string }>('SELECT key, data FROM draft')
    this.drafts = draftsIn(rows.map((row) => [row.key, parsed(row.data)] as const))
    for (const [key, draft] of Object.entries(this.drafts)) {
      // A new-thread draft with nothing in it is not kept: the box was cleared, or the page never got a word.
      if (!isNewThread(key) || (hasContent(draft) && draft.folderId)) continue
      delete this.drafts[key]
      this.unsaved.add(key)
    }
    this.loaded = true
    if (this.unsaved.size > 0) this.persist()
  }

  /** Notes that a draft's row is behind, and has it written once nothing has changed for a while. */
  private touch(key?: string): void {
    if (key !== undefined) this.unsaved.add(key)
    clearTimeout(this.timer)
    if (this.idleSaveMs <= 0) return
    this.timer = setTimeout(() => { void this.save() }, this.idleSaveMs)
    this.timer.unref?.()
  }

  /** Writes what is behind now, with the given drafts. It does not fail: what could not be written stays unsaved for the next time. */
  private persist(...keys: string[]): void {
    for (const key of keys) this.unsaved.add(key)
    clearTimeout(this.timer)
    this.timer = undefined
    let written = (): void => {}
    if (this.db.attempt('drafts', () => { written = this.write() })) written()
    else this.touch()
  }

  /**
   * Writes what is behind, and gives back what notes it as written, for when the transaction is through. The draft of a
   * thread that has no row stays unsaved: the thread was deleted meanwhile, or could not be written yet either.
   */
  private write(): () => void {
    const homeless = (key: string): boolean => {
      const thread = threadOf(key)
      return thread !== null && !this.db.get('SELECT 1 FROM thread WHERE id = ?', thread)
    }
    const waiting = this.moved.filter(({ to }) => homeless(to))
    const left = new Set(waiting.flatMap(({ from, to }) => [from, to]))
    for (const move of this.moved) {
      if (waiting.includes(move)) continue
      this.db.run('DELETE FROM draft WHERE key = ?', move.to)
      this.db.run('UPDATE draft SET key = ?, thread_id = ? WHERE key = ?', move.to, threadOf(move.to), move.from)
    }
    for (const key of this.unsaved) {
      if (left.has(key)) continue
      const draft = this.drafts[key]
      if (!draft) this.db.run('DELETE FROM draft WHERE key = ?', key)
      else if (homeless(key)) left.add(key)
      else writeDraft(this.db, key, draft)
    }
    return () => {
      this.unsaved = left
      this.moved = waiting
    }
  }

  /** Writes the drafts that changed since they were last written. Never rejects. */
  save(): Promise<void> {
    const result = this.queue.then(() => { if (this.unsaved.size > 0 || this.moved.length > 0) this.persist() })
    this.queue = result
    return result
  }

  /** The bytes of an attachment, or undefined when there is no copy. */
  private copy(id: string): Buffer | undefined {
    const bytes = this.db.get<{ bytes: Uint8Array | null }>('SELECT bytes FROM attachment WHERE id = ?', id)?.bytes
    return bytes ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) : undefined
  }

  private run<T>(action: () => T | Promise<T>): Promise<T> {
    const result = this.queue.then(async () => {
      this.load()
      const previous = structuredClone(this.drafts)
      try { return await action() } catch (error) { this.drafts = previous; throw error }
    })
    this.queue = result.catch(() => {})
    return result
  }

  get(key: ChatDraftKey): Promise<ChatDraft> {
    return this.run(async () => {
      const draft = structuredClone(plain(this.drafts[key] ?? empty()))
      for (const file of draft.attachments) {
        try {
          if (!this.previews.has(file.id)) {
            const bytes = this.copy(file.id)
            if (!bytes) continue
            const size = imageSize(bytes)
            const thumbnail = this.thumbnail(bytes)
            this.previews.set(file.id, { ...(thumbnail ? { thumbnail } : {}), ...(size && thumbnail ? { width: size.width, height: size.height } : {}) })
          }
          Object.assign(file, this.previews.get(file.id))
        } catch { /* A picture that cannot be shown small is still sent; keep the draft. */ }
      }
      return draft
    })
  }

  /** The draft after a change to it; a new-thread one also notes its folder, how it would start and the time. */
  private changed(key: ChatDraftKey, draft: StoredDraft, meta?: DraftMeta): StoredDraft {
    if (!isNewThread(key)) return draft
    return {
      ...draft,
      ...(meta?.folderId ? { folderId: meta.folderId } : {}),
      ...(meta?.choice ? { choice: meta.choice } : {}),
      updatedAt: this.now(),
    }
  }

  /** Keeps a new-thread draft only while it holds something. */
  private settle(key: ChatDraftKey): void {
    const draft = this.drafts[key]
    if (draft && isNewThread(key) && !hasContent(draft)) delete this.drafts[key]
  }

  text(key: ChatDraftKey, text: string, meta?: DraftMeta): Promise<void> {
    return this.run(async () => {
      const draft = this.drafts[key] ?? empty()
      const kept = key in this.drafts
      this.drafts[key] = this.changed(key, { ...draft, text, revision: draft.revision + 1 }, meta)
      this.settle(key)
      // A new-thread draft that is still empty was never kept, so there is nothing to write.
      if (!kept && !(key in this.drafts)) return
      // Typing is not written at once: see the class comment.
      this.touch(key)
    })
  }

  /**
   * Puts text above what the draft already holds, with a blank line between. It is one step, so a
   * keystroke saved at the same moment is not lost. A draft that would grow past the limit is left
   * as it was.
   */
  prepend(key: ChatDraftKey, text: string, meta?: DraftMeta): Promise<void> {
    return this.run(async () => {
      if (!text.trim()) return
      const draft = this.drafts[key] ?? empty()
      const merged = draft.text.trim() ? `${text}\n\n${draft.text}` : text
      if (merged.length > DRAFT_TEXT_LIMIT) throw new Error('The text is too long to add to this draft.')
      this.drafts[key] = this.changed(key, { ...draft, text: merged, revision: draft.revision + 1 }, meta)
      this.persist(key)
    })
  }

  add(key: ChatDraftKey, name: string, mime: string, bytes: Uint8Array, meta?: DraftMeta): Promise<void> {
    return this.run(async () => {
      const draft = this.drafts[key] ?? empty()
      const total = draft.attachments.reduce((sum, file) => sum + file.size, 0)
      if (draft.attachments.length >= 10 || bytes.byteLength + total > ATTACHMENT_LIMIT) throw new Error('A draft can contain up to 10 files and 20 MiB in total.')
      const stored = Object.values(this.drafts).flatMap((item) => item.attachments).reduce((sum, file) => sum + file.size, 0)
      if (stored + bytes.byteLength > DRAFT_STORAGE_LIMIT) throw new Error('Saved attachments exceed 200 MiB. Remove files from other drafts and try again.')
      const id = randomUUID()
      const changed = this.drafts[key] = this.changed(key, { ...draft, revision: draft.revision + 1, attachments: [...draft.attachments, { id, name, mime, size: bytes.byteLength }] }, meta)
      // The bytes are only held here, so a file that cannot be written is not added.
      try {
        this.db.transaction(() => {
          const written = this.write()
          writeDraft(this.db, key, changed)
          this.db.run('INSERT INTO attachment VALUES (?, ?, ?)', id, key, bytes)
          return written
        })()
      } catch (error) {
        throw new Error(`Could not save a copy of ${name} (${databaseProblem(error)}).`)
      }
    })
  }

  /** Serialize the thread deletion with edits and let SQLite cascade it to the draft and files. */
  removeThread(threadId: string, remove: () => void): Promise<void> {
    return this.run(() => {
      const key = `thread:${threadId}`
      const draft = this.drafts[key]
      this.db.transaction(() => {
        const written = this.write()
        remove()
        return written
      })()
      delete this.drafts[key]
      for (const file of draft?.attachments ?? []) this.previews.delete(file.id)
    })
  }

  /** Only automatic cleanup after a send or eviction can be retried in the background. */
  remove(key: ChatDraftKey, id?: string, revision?: number, mode: 'explicit' | 'automatic' = 'explicit'): Promise<void> {
    return this.run(async () => {
      const draft = this.drafts[key]
      if (!draft || (revision !== undefined && draft.revision !== revision)) return
      const removed = draft.attachments.filter((file) => !id || file.id === id)
      if (id) {
        this.drafts[key] = this.changed(key, { ...draft, revision: draft.revision + 1, attachments: draft.attachments.filter((file) => file.id !== id) })
        this.settle(key)
      } else delete this.drafts[key]
      if (mode === 'explicit') {
        this.db.transaction(() => {
          if (!this.unsaved.has(key)) this.db.onRollback(() => { this.unsaved.delete(key) })
          this.unsaved.add(key)
          return this.write()
        })()
      } else this.persist(key)
      for (const file of removed) this.previews.delete(file.id)
    })
  }

  /** Puts the draft's files in the order `ids` gives, which must name each of them once. */
  order(key: ChatDraftKey, ids: string[]): Promise<void> {
    return this.run(async () => {
      const draft = this.drafts[key]
      if (!draft) return
      const current = draft.attachments
      if (ids.length !== current.length || new Set(ids).size !== ids.length || !ids.every((id) => current.some((file) => file.id === id))) {
        throw new Error('The draft changed. Try again.')
      }
      if (ids.every((id, index) => current[index]!.id === id)) return
      const attachments = ids.map((id) => current.find((file) => file.id === id)!)
      this.drafts[key] = this.changed(key, { ...draft, revision: draft.revision + 1, attachments })
      this.persist(key)
    })
  }

  /** The saved bytes of one of a draft's files. */
  bytes(key: ChatDraftKey, id: string): Promise<Buffer> {
    return this.run(async () => {
      const file = this.drafts[key]?.attachments.find((entry) => entry.id === id)
      if (!file) throw new Error('The file is no longer in the draft.')
      const bytes = this.copy(id)
      if (!bytes) throw new Error(`Saved copy of ${file.name} is missing.`)
      if (bytes.length !== file.size) throw new Error('The saved file changed.')
      return bytes
    })
  }

  move(from: ChatDraftKey, to: ChatDraftKey): Promise<void> {
    return this.run(async () => {
      const draft = this.drafts[from]
      if (!draft || from === to) return
      this.drafts[to] = isNewThread(to) ? draft : plain(draft)
      delete this.drafts[from]
      // The row takes the new key along with the files' bytes, instead of being written anew without them.
      this.moved.push({ from, to })
      this.persist(from, to)
    })
  }

  /** The new-thread drafts that hold something, most recently changed first. */
  list(): Promise<ChatDraftSummary[]> {
    return this.run(async () => Object.entries(this.drafts)
      .flatMap(([key, draft]) => {
        if (!isNewThread(key) || !draft.folderId || !hasContent(draft)) return []
        const first = draft.attachments[0]
        return [{
          id: key.slice('draft:'.length),
          folderId: draft.folderId,
          preview: withPasteNames(draft.text).trimStart().slice(0, DRAFT_PREVIEW_LIMIT),
          attachments: draft.attachments.length,
          ...(first ? { attachmentName: first.name } : {}),
          updatedAt: draft.updatedAt ?? 0,
          ...(draft.choice ? { choice: draft.choice } : {}),
        }]
      })
      .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id)))
  }

  /** Every draft that holds something, a thread's own too, with the room it takes: the largest first. */
  sizes(): Promise<StoredDraftSize[]> {
    return this.run(async () => Object.entries(this.drafts)
      .filter(([, draft]) => hasContent(draft))
      .map(([key, draft]) => ({
        key: key as ChatDraftKey,
        preview: withPasteNames(draft.text).trimStart().slice(0, DRAFT_PREVIEW_LIMIT),
        files: draft.attachments.length,
        ...(draft.attachments[0] ? { attachmentName: draft.attachments[0].name } : {}),
        bytes: Buffer.byteLength(draft.text) + draft.attachments.reduce((sum, file) => sum + file.size, 0),
        ...(draft.folderId ? { folderId: draft.folderId } : {}),
        ...(draft.updatedAt ? { updatedAt: draft.updatedAt } : {}),
      }))
      .sort((a, b) => b.bytes - a.bytes || a.key.localeCompare(b.key)))
  }

  /**
   * The threads whose box holds an unsent message, as the Inbox marks them. A thread's draft with
   * nothing in it, which is what a sent message leaves behind, does not count.
   */
  threadIds(): Promise<string[]> {
    return this.run(async () => Object.entries(this.drafts)
      .filter(([key, draft]) => key.startsWith('thread:') && hasContent(draft))
      .map(([key]) => key.slice('thread:'.length))
      .sort())
  }

  /**
   * Says that a new-thread draft is now shown for another folder, or with other choices, as when the
   * page's folder is changed. A draft that is not there, or already so, is left alone.
   */
  setMeta(key: ChatDraftKey, meta: DraftMeta): Promise<void> {
    return this.run(async () => {
      const draft = this.drafts[key]
      if (!draft || !isNewThread(key)) return
      const folderChanged = Boolean(meta.folderId) && draft.folderId !== meta.folderId
      const choiceChanged = Boolean(meta.choice) && !same(draft.choice, meta.choice)
      if (!folderChanged && !choiceChanged) return
      this.drafts[key] = this.changed(key, draft, meta)
      this.persist(key)
    })
  }

  /** Reject stale dispatches before creating a worktree, sandbox or host session. */
  checkSandbox(key: ChatDraftKey, folderId: string, target: ChatCreateRequest['sandbox']): Promise<void> {
    return this.run(async () => {
      const draft = this.drafts[key]
      const saved = draft?.choice?.sandbox
      if (!saved) return
      if (draft.folderId === folderId && target) {
        if ('existing' in saved && 'existing' in target && saved.existing === target.existing) return
        if ('base' in saved && 'base' in target && saved.base === target.base && saved.stack === target.stack) return
      }
      throw new Error('The sandbox selection changed. Check where this draft should run before sending.')
    })
  }

  files(key: ChatDraftKey, ids: string[], revision?: number): Promise<{ uri: string; name: string }[]> {
    return this.run(async () => {
      const draft = this.drafts[key]
      if (!draft || draft.revision !== revision || ids.length !== new Set(ids).size) throw new Error('The draft changed. Try sending again.')
      return ids.map((id) => {
        const file = draft.attachments.find((entry) => entry.id === id)
        if (!file) throw new Error('Attachment does not belong to this draft.')
        const bytes = this.copy(id)
        if (!bytes) throw new Error(`Saved copy of ${file.name} is missing. Remove it and add it again.`)
        if (bytes.length !== file.size || bytes.length > ATTACHMENT_LIMIT) throw new Error('The saved attachment changed. Add it again.')
        return { name: file.name, uri: `data:application/octet-stream;base64,${bytes.toString('base64')}` }
      })
    })
  }

  /** Saves what is unsaved and waits for everything under way, as before MDE quits. */
  flush(): Promise<void> { return this.save() }
}
