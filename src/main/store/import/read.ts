import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import type { InboxAutomation } from '@shared/automations'
import { BROWSER_HISTORY_LIMIT, browserUrl, type BrowserHistoryEntry } from '@shared/browser'
import { INBOX_TERMINAL_SESSION_ID } from '@shared/inbox-terminal'
import type { InboxComposerState, InboxFolder, InboxThread } from '@shared/types'
import type { WorkspaceData } from '@shared/ipc'
import { SIDE_CHAT_LIMIT } from '../../inbox/side-chats'
import { automationsIn } from '../../inbox/automations'
import { draftsIn, type StoredDraft } from '../../inbox/drafts'
import { REVIEW_HISTORY_LIMIT, reviewRecord, type ReviewRecord } from '../../inbox/review-history'
import { normalizeInboxFile, normalizeInboxFolders, validateComposer } from '../../inbox/store'
import { isSavedDirectory, type SavedDirectory } from '../../pty/directories'
import { isSandboxRecord, type SandboxRecord } from '../../sandbox/manager'
import { parseStoredObject, readStoredText, StoredFileError } from '../stored-file'
import { validateWorkspace } from '../workspace'
import { OLD_DATA, readRegularFile } from './old-files'

/** An answered side question (`/btw`), as MDE kept them before there were side chats. */
interface OldAside {
  id: string
  question: string
  answer: string
  askedAt: number
}

/** All that the files of an earlier MDE hold, checked the way that MDE checked it. */
export interface OldData {
  threads: InboxThread[]
  folders: InboxFolder[]
  composer: InboxComposerState
  drafts: Record<string, StoredDraft>
  /** By thread, like the review decisions, and oldest first. Only of threads that are there. */
  asides: Map<string, OldAside[]>
  reviews: Map<string, ReviewRecord[]>
  automations: InboxAutomation[]
  todo: WorkspaceData
  directories: SavedDirectory[]
  /** Newest first. */
  browserPages: BrowserHistoryEntry[]
  sandboxes: SandboxRecord[]
  /** What each settings file held, by the name of the setting it becomes. */
  settings: Record<string, unknown>
  /** Names in the data folder that stay there, since not all they hold was taken over. */
  kept: Set<string>
}

const SETTINGS = {
  browser: OLD_DATA.browser,
  sandbox: OLD_DATA.sandboxSettings,
  'tool-reviewer': OLD_DATA.toolReviewer,
  quit: OLD_DATA.quit,
  'mde-mcp': OLD_DATA.mdeMcp,
  'mcp-standby': OLD_DATA.standby,
} as const

/** A time as the database takes it: whole milliseconds. */
const moment = (value: unknown): number => typeof value === 'number' && Number.isSafeInteger(Math.trunc(value)) ? Math.trunc(value) : 0

function isAside(value: unknown): value is OldAside {
  if (!value || typeof value !== 'object') return false
  const { id, question, answer, askedAt } = value as Record<string, unknown>
  return typeof id === 'string' && id !== '' && typeof question === 'string' && typeof answer === 'string' &&
    typeof askedAt === 'number' && Number.isFinite(askedAt)
}

function browserPages(values: readonly unknown[]): BrowserHistoryEntry[] {
  const pages = new Map<string, BrowserHistoryEntry>()
  for (const value of values) {
    if (!value || typeof value !== 'object') continue
    const { url, title, visitedAt } = value as Record<string, unknown>
    if (typeof url !== 'string' || browserUrl(url) !== url || pages.has(url)) continue
    pages.set(url, { url, title: typeof title === 'string' ? title : '', visitedAt: moment(visitedAt) })
  }
  return [...pages.values()].slice(0, BROWSER_HISTORY_LIMIT)
}

/**
 * Reads the files of an earlier MDE. Throws a `StoredFileError` for one that is there but cannot be used, unless its
 * path in the data folder is in `leftOut`: that one is passed over and stays. Entries that MDE would have dropped on
 * loading are dropped here too.
 */
export async function readOldData(folder: string, leftOut: ReadonlySet<string> = new Set()): Promise<OldData> {
  const kept = new Set([...leftOut].map((path) => path.split('/')[0]!))
  const text = async (name: string): Promise<string | null> => leftOut.has(name) ? null : readStoredText(join(folder, name))
  const object = async (name: string, lists: readonly string[] = []): Promise<Record<string, unknown>> => {
    const source = await text(name)
    return source === null ? {} : parseStoredObject(join(folder, name), source, lists)
  }
  const json = async (name: string): Promise<unknown> => {
    const source = await text(name)
    if (source === null) return undefined
    try {
      return JSON.parse(source)
    } catch {
      throw new StoredFileError(join(folder, name), 'damaged')
    }
  }

  const inbox = await object(OLD_DATA.inbox, ['threads', 'folders'])
  const threads = normalizeInboxFile(inbox)
  const threadIds = new Set(threads.map((thread) => thread.id))
  // Without its threads the rest of the Inbox has nowhere to go, so it waits beside the file that was left out.
  if (leftOut.has(OLD_DATA.inbox)) for (const name of [OLD_DATA.drafts, OLD_DATA.asides, OLD_DATA.reviews]) kept.add(name)

  const index = await object(`${OLD_DATA.drafts}/index.json`)
  const entries = Object.entries((index.drafts ?? {}) as Record<string, StoredDraft>).map(([key, draft]) =>
    // The one draft a folder had in still older versions is a new-thread draft of its own.
    key.startsWith('folder:') ? [`draft:drf_${randomUUID()}`, { ...draft, folderId: key.slice('folder:'.length), updatedAt: Date.now() }] as const : [key, draft] as const)
  const understood = draftsIn(entries)
  if (Object.keys(understood).length < entries.length) kept.add(OLD_DATA.drafts)
  const drafts = Object.fromEntries(Object.entries(understood).filter(([key]) =>
    !key.startsWith('thread:') || threadIds.has(key.slice('thread:'.length))))

  const asides = new Map<string, OldAside[]>()
  for (const [threadId, list] of Object.entries((await object(OLD_DATA.asides)).threads ?? {})) {
    if (threadIds.has(threadId) && Array.isArray(list)) {
      asides.set(threadId, list.filter(isAside).slice(-SIDE_CHAT_LIMIT).map((aside) => ({ ...aside, askedAt: moment(aside.askedAt) })))
    }
  }

  const reviews = new Map<string, ReviewRecord[]>()
  for (const threadId of threadIds) {
    const { records = [] } = await object(`${OLD_DATA.reviews}/${threadId}.json`, ['records'])
    const valid = (records as unknown[]).map(reviewRecord).filter((record): record is ReviewRecord => record !== null)
    if (valid.length > 0) reviews.set(threadId, valid.slice(-REVIEW_HISTORY_LIMIT))
  }

  // Containers are found by these records, so one that cannot be understood is not passed over.
  const sandboxes = await json(OLD_DATA.sandboxes) ?? []
  if (!Array.isArray(sandboxes) || !sandboxes.every(isSandboxRecord)) throw new StoredFileError(join(folder, OLD_DATA.sandboxes), 'damaged')

  const settings: Record<string, unknown> = {}
  for (const [setting, name] of Object.entries(SETTINGS)) {
    const { version: _version, ...value } = await object(name)
    if (Object.keys(value).length > 0) settings[setting] = value
  }
  const voiceModel = await json(OLD_DATA.voiceModel)
  if (typeof voiceModel === 'string' && voiceModel) settings['voice-model'] = voiceModel

  return {
    threads,
    folders: normalizeInboxFolders(inbox),
    composer: validateComposer(inbox.composer),
    drafts,
    asides,
    reviews,
    automations: automationsIn((await object(OLD_DATA.automations, ['automations'])).automations as unknown[] ?? []),
    todo: validateWorkspace(await object(OLD_DATA.todo, ['todoProjects', 'todoTasks'])),
    // One for each terminal: the last, as it was when they were loaded.
    directories: [...new Map(((await object(OLD_DATA.directories, ['terminals'])).terminals as unknown[] ?? [])
      .filter((entry): entry is SavedDirectory => isSavedDirectory(entry) && entry.sessionId === INBOX_TERMINAL_SESSION_ID)
      .map((entry) => [entry.terminalId, entry])).values()],
    browserPages: browserPages((await object(OLD_DATA.browserHistory, ['entries'])).entries as unknown[] ?? []),
    sandboxes,
    settings,
    kept,
  }
}

/** The bytes of a draft's file, or null when its copy was missing already. */
export async function readOldAttachment(folder: string, id: string): Promise<Buffer | null> {
  const drafts = join(await fs.realpath(folder), OLD_DATA.drafts)
  const attachments = join(drafts, 'attachments')
  const file = join(attachments, id)
  try {
    // MDE saved its own copies. A link or junction cannot be one of them.
    if (!(await fs.lstat(drafts)).isDirectory() || !(await fs.lstat(attachments)).isDirectory()) return null
    const original = await fs.lstat(file)
    if (!original.isFile() || original.nlink > 1) return null
    return await readRegularFile(file, original)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return null
    throw new StoredFileError(file, 'unreadable', code)
  }
}
