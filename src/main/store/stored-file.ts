import { existsSync, promises as fs } from 'node:fs'
import { basename } from 'node:path'
import type { MessageBoxOptions } from 'electron'
import { BUSY_RETRY_DELAYS, renameOver, whileBusy } from './atomic-json'

/**
 * A file of MDE's data is there, but what it holds could not be had: MDE could not read it (`unreadable`), it is not
 * what MDE writes (`damaged`), a later version of MDE wrote it (`newer`), or an earlier one did and it could not be
 * brought up to date (`outdated`). Only a missing file means that nothing was saved yet. A store that took any other
 * failure for an empty one would write that over the data with its next save.
 */
export class StoredFileError extends Error {
  constructor(readonly file: string, readonly reason: 'unreadable' | 'damaged' | 'newer' | 'outdated', readonly code = 'error') {
    // The name only: the path holds the user's profile folder.
    super(reason === 'damaged' ? `${basename(file)} is damaged.`
      : reason === 'newer' ? `${basename(file)} was saved by a newer version of MDE.`
      : reason === 'outdated' ? `MDE could not update ${basename(file)} for this version (${code}).`
      : `MDE could not read ${basename(file)} (${code}). Another program may be using it, or MDE is not allowed to open it.`)
    this.name = 'StoredFileError'
  }
}

/** The text of a store's file, or null when there is none yet. A file that is busy for a moment is tried again. */
export async function readStoredText(
  file: string,
  read: (path: string) => Promise<string> = (path) => fs.readFile(path, 'utf8'),
  delays: readonly number[] = BUSY_RETRY_DELAYS,
): Promise<string | null> {
  try {
    return await whileBusy(() => read(file), delays)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return null
    throw new StoredFileError(file, 'unreadable', code)
  }
}

/** The JSON object a store's file holds. `lists` are the entries that must be arrays when they are there. */
export function parseStoredObject(file: string, text: string, lists: readonly string[] = []): Record<string, unknown> {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    throw new StoredFileError(file, 'damaged')
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new StoredFileError(file, 'damaged')
  const record = value as Record<string, unknown>
  if (lists.some((key) => record[key] !== undefined && !Array.isArray(record[key]))) throw new StoredFileError(file, 'damaged')
  return record
}

/** Gives a damaged file another name, first the changes SQLite had not put into it yet, which must not meet a new one. */
async function setAside(file: string, kept: string): Promise<void> {
  if (existsSync(`${file}-wal`)) await renameOver(`${file}-wal`, `${kept}-wal`)
  await renameOver(file, kept)
}

export interface OpenStoreOptions {
  /** What the store holds, as the question calls it: "your Inbox". */
  name: string
  /** What starting over means for it, in a sentence. */
  startingOver: string
  /** Reads the store. Throws a `StoredFileError` when its file is there but cannot be used. */
  load(): unknown
  ask(options: MessageBoxOptions): Promise<{ response: number }>
  now?(): number
}

/**
 * Loads a store whose data nothing else can bring back. While its file cannot be used the person is asked, and
 * nothing is written: trying again, quitting, or, for a damaged file only, starting over, which keeps the damaged file
 * under another name. False when they chose to quit.
 */
export async function openStore({ name, startingOver, load, ask, now = Date.now }: OpenStoreOptions): Promise<boolean> {
  for (;;) {
    try {
      await load()
      return true
    } catch (error) {
      if (!(error instanceof StoredFileError)) throw error
      const damaged = error.reason === 'damaged'
      const buttons = damaged ? ['Try Again', 'Start Over', 'Quit'] : error.reason === 'newer' ? ['Quit'] : ['Try Again', 'Quit']
      const { response } = await ask({
        type: 'warning',
        message: `MDE can’t open ${name}`,
        detail: damaged
          ? `${error.message} Nothing was changed. You can quit and put back a copy of the file, or start over. ${startingOver} MDE keeps the damaged file under another name.`
          : `${error.message} Nothing was changed.${
            error.reason === 'newer' ? ' Install that version again to go on with it.'
            : error.reason === 'outdated' ? ' Make sure there is free space on the disk and try again. The version of MDE you had before can still open it.' : ''}`,
        buttons,
        defaultId: 0,
        cancelId: buttons.length - 1,
      })
      if (response === buttons.length - 1) return false
      if (damaged && response === 1) {
        const kept = `${error.file}.damaged-${now()}`
        await setAside(error.file, kept)
          // It stays where it is, and the question comes again.
          .catch(() => console.warn(`[app] Could not rename ${basename(error.file)}.`))
      }
    }
  }
}
