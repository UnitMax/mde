import { createHash } from 'node:crypto'
import { constants, promises as fs, type Stats } from 'node:fs'
import { join, relative } from 'node:path'

/** Where MDE up to 0.2.1 kept its data in the user-data folder: a file, or a folder of files, for each store. */
export const OLD_DATA = {
  inbox: 'inbox.json',
  drafts: 'inbox-drafts',
  asides: 'inbox-asides.json',
  reviews: 'inbox-reviews',
  automations: 'inbox-automations.json',
  todo: 'workspace.json',
  directories: 'terminal-directories.json',
  browser: 'browser.json',
  browserHistory: 'browser-history.json',
  sandboxes: 'sandboxes.json',
  sandboxSettings: 'sandbox.json',
  toolReviewer: 'tool-reviewer.json',
  quit: 'quit.json',
  mdeMcp: 'mde-mcp.json',
  standby: 'mde-mcp-standby.json',
  voiceModel: 'voice-model.json',
} as const

/** What versions before that wrote and nothing reads any more. It goes with the rest. */
export const OBSOLETE_FILES = ['terminal-references.json', 'opencode-tui.json', 'opencode-notifications.json', 'codex-status.json'] as const

/** Chromium's folder with the window's `localStorage`, where its settings were. */
export const LOCAL_STORAGE = 'Local Storage'
/** Chromium's file with the window's zoom level. It stays Chromium's; the backup has it for an earlier MDE. */
export const PREFERENCES = 'Preferences'

const NAMES: readonly string[] = [...Object.values(OLD_DATA), ...OBSOLETE_FILES]
/** The temporary copy of a file that an abrupt end left behind while it was saved. */
const LEFTOVER = /^(.+?)(?:\.\d+)?\.\d+\.tmp$/

export function isOldFile(name: string): boolean {
  return NAMES.includes(name) || NAMES.includes(LEFTOVER.exec(name)?.[1] ?? '')
}

/** The names in the data folder that an earlier MDE left there. */
export async function oldFiles(folder: string): Promise<string[]> {
  const names = await fs.readdir(folder).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  return names.filter(isOldFile).sort()
}

/**
 * Whether the window of an earlier MDE left settings in Chromium's folder. The folder alone says nothing, since Chromium
 * makes one for everyone; what counts is an entry with one of MDE's names, which are in its files as plain text.
 */
export async function hasOldSettings(folder: string): Promise<boolean> {
  // A name follows the mark of a text of one byte per character.
  const entry = Buffer.from('\u0001mde.', 'latin1')
  for (const name of await filesBelow(folder, LOCAL_STORAGE)) {
    if (/\.(log|ldb)$/.test(name) && (await fs.readFile(join(folder, ...name.split('/')))).includes(entry)) return true
  }
  return false
}

/** Regular files only. Never descend through a symbolic link or Windows junction. */
export async function filesBelow(folder: string, name: string): Promise<string[]> {
  const stat = await fs.lstat(join(folder, name)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!stat?.isDirectory()) return stat?.isFile() && stat.nlink === 1 ? [name] : []
  const entries = (await fs.readdir(join(folder, name))).sort()
  return (await Promise.all(entries.map((entry) => filesBelow(folder, `${name}/${entry}`)))).flat()
}

/** The caller starts at the real data folder. Refuse a changed file or a redirected path before reading bytes. */
export async function readRegularFile(file: string, original: Stats): Promise<Buffer> {
  const changed = new Error('A file changed while moving your data. Try again.')
  if (!original.isFile() || relative(file, await fs.realpath(file)) !== '') throw changed
  const flags = process.platform === 'win32' ? constants.O_RDONLY : constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  const handle = await fs.open(file, flags)
  try {
    const current = await handle.stat()
    if (!current.isFile() || current.nlink > 1 || current.dev !== original.dev || current.ino !== original.ino ||
      relative(file, await fs.realpath(file)) !== '') throw changed
    return await handle.readFile()
  } finally {
    await handle.close()
  }
}

/** A temporary comparison for deferred deletion. Do not follow links or store a list of private file names. */
export async function cleanupFingerprint(folder: string, name: string): Promise<string | undefined> {
  const hash = createHash('sha256')
  const visit = async (path: string): Promise<void> => {
    const file = join(folder, path)
    const stat = await fs.lstat(file, { bigint: true })
    hash.update(JSON.stringify([path, String(stat.ino), String(stat.mode)]))
    if (stat.isDirectory()) {
      for (const child of (await fs.readdir(file)).sort()) {
        // LevelDB's lock and diagnostic logs can change on shutdown without a settings change.
        if (name === LOCAL_STORAGE && ['LOCK', 'LOG', 'LOG.old'].includes(child)) continue
        await visit(join(path, child))
      }
    } else {
      hash.update(JSON.stringify([String(stat.size), String(stat.mtimeNs), String(stat.ctimeNs)]))
    }
  }
  try {
    await visit(name)
    return hash.digest('hex')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}
