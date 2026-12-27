import { constants, existsSync, promises as fs } from 'node:fs'
import { basename, dirname, join, relative, sep } from 'node:path'
import type { MessageBoxOptions, SaveDialogOptions } from 'electron'
import { renameOver, whileBusy } from '../atomic-json'
import { databaseProblem, DATABASE_FILE, openDatabase, type Database } from '../database'
import { StoredFileError } from '../stored-file'
import { filesBelow, hasOldSettings, isOldFile, LOCAL_STORAGE, oldFiles, PREFERENCES } from './old-files'
import { readOldData, type OldData } from './read'
import { CLEANUP_SETTING, writeOldData, type Cleanup, type OldWindow } from './write'
import { writeZip, type ZipEntry } from './zip'

export interface ImportOptions {
  /** MDE's data folder. */
  folder: string
  ask(options: MessageBoxOptions): Promise<{ response: number }>
  /** Asks where to save the backup; undefined when the person changes their mind. */
  saveAs(options: SaveDialogOptions): Promise<string | undefined>
  /** Reads what the window of an earlier MDE kept by itself. */
  readWindow(): Promise<OldWindow>
  now?(): Date
}

/** The new database while it is being made. */
const UNFINISHED = `${DATABASE_FILE}.new`

const README = `This is a backup of MDE's data, made when MDE moved it into one file (mde.db).

To go back to an earlier version of MDE (0.2.1 or before):
1. Quit MDE.
2. In MDE's data folder, move mde.db somewhere else.
3. Put the files and folders of this backup into the data folder of the earlier version.
4. Start the earlier version.

The data folder is
  macOS    ~/Library/Application Support/mde
  Windows  %LOCALAPPDATA%\\mde, and %APPDATA%\\mde for the earlier versions: make that one if it is not there
  Linux    ~/.config/mde

Unsent messages, their attachments and your settings are in here as plain text. API keys are encrypted for your account
on this computer and cannot be used anywhere else.
`

const number = (value: number): string => String(value).padStart(2, '0')

/** Why something failed, without a path: it names the user's profile folder. */
function problem(error: unknown): string {
  if (error instanceof StoredFileError) return error.message
  const { code } = error as NodeJS.ErrnoException
  if (code === 'ENOSPC') return 'There is not enough space on the disk.'
  if (code === 'ERR_SQLITE_ERROR') return `${databaseProblem(error)}.`
  return code ? `${code}.` : error instanceof Error ? error.message : String(error)
}

/** The ZIP must survive both the import and the following start, when Local Storage is removed. */
function removedByImport(folder: string, path: string): boolean {
  const first = relative(folder, path).split(sep)[0]!
  const name = first.toLowerCase()
  return isOldFile(name) || name === LOCAL_STORAGE.toLowerCase() ||
    [DATABASE_FILE, UNFINISHED, `${DATABASE_FILE}-wal`, `${UNFINISHED}-wal`].includes(name)
}

/** Saves a ZIP file with everything an earlier MDE needs to go on from here. */
async function backUp(folder: string, path: string, now: Date): Promise<void> {
  const root = await fs.realpath(folder)
  // The ZIP need not exist yet. Resolve its parent to catch a link into a folder that goes away.
  const destination = join(await fs.realpath(dirname(path)), basename(path))
  if (removedByImport(folder, path) || removedByImport(root, destination)) {
    throw new Error('Choose another folder. MDE needs this location to move your data.')
  }
  // Without the marks of a running Chromium. The folder is read before a window opens it.
  const names = [...await oldFiles(root), LOCAL_STORAGE, PREFERENCES]
  const files = (await Promise.all(names.map((name) => filesBelow(root, name)))).flat().filter((name) => !name.endsWith('/LOCK'))
  const entries: ZipEntry[] = await Promise.all(files.map(async (name) => {
    const file = join(root, ...name.split('/'))
    const original = await fs.lstat(file)
    const changed = new Error('A file changed while preparing the backup. Try again.')
    if (!original.isFile()) throw changed
    // The ZIP reads each entry later. Check the opened file before copying any bytes.
    const read = async (): Promise<Buffer> => {
      const flags = process.platform === 'win32' ? constants.O_RDONLY : constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
      const handle = await fs.open(file, flags)
      try {
        const current = await handle.stat()
        if (!current.isFile() || current.dev !== original.dev || current.ino !== original.ino ||
          relative(file, await fs.realpath(file)) !== '') throw changed
        return await handle.readFile()
      } finally {
        await handle.close()
      }
    }
    return { name, modified: original.mtime, read: () => whileBusy(read) }
  }))
  await writeZip(destination, [{ name: 'READ ME.txt', modified: now, read: async () => Buffer.from(README) }, ...entries])
}

/** Offers the backup until there is one, or the person goes on without. False when they quit. */
async function offerBackup({ folder, ask, saveAs, now = () => new Date() }: ImportOptions): Promise<boolean> {
  let failure = ''
  for (;;) {
    const { response } = await ask({
      type: failure ? 'warning' : 'info',
      message: failure ? 'The backup could not be saved' : 'MDE now keeps its data in one file',
      detail: `${failure ? `${failure}\n\n` : ''}Your threads, drafts, To Do and settings are moved into it now, and the files they were in are deleted. ` +
        'You can save a copy of those files first, as a ZIP file. You need it only to go back to an earlier version of MDE.\n\n' +
        'The copy is not encrypted. It holds your unsent messages and their attachments, so keep it somewhere private.',
      buttons: ['Save Backup…', 'Continue Without Backup', 'Quit'],
      defaultId: 0,
      cancelId: 2,
    })
    if (response === 1) return true
    if (response !== 0) return false
    failure = ''
    const date = now()
    const path = await saveAs({
      title: 'Save a backup of MDE’s data',
      defaultPath: `mde-backup-${date.getFullYear()}-${number(date.getMonth() + 1)}-${number(date.getDate())}.zip`,
      filters: [{ name: 'ZIP file', extensions: ['zip'] }],
    })
    if (path === undefined) continue
    try {
      await backUp(folder, path, date)
      return true
    } catch (error) {
      failure = problem(error)
    }
  }
}

/** Reads the old files, asking about each that cannot be used. Null when the person quits. */
async function read({ folder, ask }: ImportOptions, leftOut: Set<string>): Promise<OldData | null> {
  for (;;) {
    try {
      return await readOldData(folder, leftOut)
    } catch (error) {
      if (!(error instanceof StoredFileError)) throw error
      const damaged = error.reason === 'damaged'
      const name = relative(folder, error.file).split(sep).join('/')
      const buttons = damaged ? ['Try Again', 'Leave It Out', 'Quit'] : ['Try Again', 'Quit']
      const { response } = await ask({
        type: 'warning',
        message: 'MDE can’t move all of your data',
        detail: `${error.message} Nothing was changed.${damaged ? ` You can quit and put back a copy of ${name}, or go on without what it holds. The file then stays where it is.` : ''}`,
        buttons,
        defaultId: 0,
        cancelId: buttons.length - 1,
      })
      if (response === buttons.length - 1) return null
      if (damaged && response === 1) leftOut.add(name)
    }
  }
}

/** Makes sure the renamed file is on the disk before anything it replaces is deleted. */
async function syncFolder(folder: string): Promise<void> {
  const handle = await fs.open(folder, 'r').catch(() => null)
  // Windows cannot do this for a folder, and does not need it.
  await handle?.sync().catch(() => undefined)
  await handle?.close()
}

/** Makes the database beside the old files and gives it its name once it is whole. */
async function build(folder: string, data: OldData, window: OldWindow): Promise<void> {
  const unfinished = join(folder, UNFINISHED)
  const discard = async (): Promise<void> => { for (const end of ['', '-wal']) await fs.rm(unfinished + end, { force: true }) }
  await discard()
  let db: Database | undefined
  try {
    db = openDatabase(unfinished)
    // Written through to the disk, since the old files are deleted on the strength of it.
    db.exec('PRAGMA synchronous = FULL; PRAGMA fullfsync = ON; PRAGMA checkpoint_fullfsync = ON')
    const cleanup: Cleanup = { files: (await oldFiles(folder)).filter((name) => !data.kept.has(name)) }
    await writeOldData(db, folder, data, window, cleanup)
    db.close()
    // Opening checks the whole file.
    openDatabase(unfinished).close()
    await renameOver(unfinished, join(folder, DATABASE_FILE))
    await syncFolder(folder)
  } catch (error) {
    db?.close()
    await discard().catch(() => undefined)
    throw error
  }
}

/**
 * Moves the data of an earlier MDE into the database, once: when there is no database yet and there are files of an
 * earlier version. All of it is moved or nothing is changed. False when the person quits instead.
 *
 * The old files are not deleted here but by `finishImport`, once the database is open and in use.
 */
export async function importOldData(options: ImportOptions): Promise<boolean> {
  const { folder, ask, readWindow } = options
  if (existsSync(join(folder, DATABASE_FILE))) return true
  const leftOut = new Set<string>()
  let offered = false
  for (;;) {
    try {
      if (!offered) {
        if ((await oldFiles(folder)).length === 0 && !await hasOldSettings(folder)) return true
        if (!await offerBackup(options)) return false
        offered = true
      }
      const data = await read(options, leftOut)
      if (!data) return false
      await build(folder, data, await readWindow())
      return true
    } catch (error) {
      const { response } = await ask({
        type: 'warning',
        message: 'MDE couldn’t move your data',
        detail: `${problem(error)} Nothing was changed.`,
        buttons: ['Try Again', 'Quit'],
        defaultId: 0,
        cancelId: 1,
      })
      if (response !== 0) return false
    }
  }
}

/**
 * Deletes what the import took over, now or at the start after one that was interrupted. Only what the database itself
 * notes as taken over goes, so files an earlier MDE wrote since are left alone. What cannot be deleted is tried again
 * at the next start.
 *
 * Chromium's folder with the old `localStorage` goes as a whole, since MDE has no use for it any more and Chromium keeps
 * the text of single entries long after they were deleted. It must not have the folder open (`storageOpen`), as it does
 * once the import has read it, so that is left to the next start.
 */
export async function finishImport(db: Database, folder: string, storageOpen: boolean): Promise<void> {
  const cleanup = db.setting(CLEANUP_SETTING) as Partial<Cleanup> | undefined
  if (!cleanup) return
  const remove = (name: string): Promise<void> => whileBusy(() => fs.rm(join(folder, name), { recursive: true, force: true }))
  try {
    for (const name of Array.isArray(cleanup.files) ? cleanup.files : []) {
      if (typeof name === 'string' && isOldFile(name)) await remove(name)
    }
    if (!storageOpen) await remove(LOCAL_STORAGE)
    db.saveSetting(CLEANUP_SETTING, storageOpen ? { files: [] } satisfies Cleanup : undefined)
  } catch (error) {
    console.warn(`[import] Could not delete all of the old files (${problem(error)}); the next start tries again.`)
  }
}
