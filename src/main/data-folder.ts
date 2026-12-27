import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, win32 } from 'node:path'
import { dataFolderInUse } from './dev-data'
import { DATABASE_FILE, validDatabase } from './store/database'
import { isOldFile } from './store/import/old-files'

export const DATA_FOLDER = 'mde'

/** Left in a folder whose data was copied away, in case it could not be deleted then. */
const MOVED = 'moved-to-local'
/** What Chromium makes again by itself, and is not worth copying. */
const CACHES = new Set(['Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache'])

/**
 * The folder MDE's data folder is in. Electron's is the roaming part of the Windows profile, which companies can have
 * copied to a server; MDE's data belongs to one computer, so there it is the local part.
 */
export function dataHome(appData: string, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string {
  const local = env.LOCALAPPDATA
  return platform === 'win32' && local && win32.isAbsolute(local) ? local : appData
}

const names = (folder: string): string[] => existsSync(folder) ? readdirSync(folder) : []
const holdsData = (folder: string): boolean => names(folder).some((name) => name === DATABASE_FILE || isOldFile(name))

/** Whether the data is still where MDE up to 0.2.1 had it, and the new place has none. */
function stillAt(from: string, to: string): boolean {
  if (from === to || !existsSync(from) || holdsData(to)) return false
  return holdsData(from) || names(to).length === 0
}

/** The data folder in use, for a process that must not move it. */
export function currentDataFolder(appData: string, home: string): string {
  const [from, to] = [join(appData, DATA_FOLDER), join(home, DATA_FOLDER)]
  return stillAt(from, to) ? from : to
}

function sameCopy(from: string, to: string): boolean {
  const source = lstatSync(from)
  const copy = lstatSync(to)
  if (source.isDirectory() && copy.isDirectory()) {
    return names(from).every((name) => CACHES.has(name) || sameCopy(join(from, name), join(to, name)))
  }
  return source.isFile() && copy.isFile() && source.size === copy.size && readFileSync(from).equals(readFileSync(to))
}

/** A marker alone can survive a lost destination. A ZIP or a partial copy is not enough to delete the source. */
function copiedData(from: string, to: string): boolean {
  try {
    if (!lstatSync(to).isDirectory()) return false
    const db = join(to, DATABASE_FILE)
    if (existsSync(db)) return lstatSync(db).isFile() && validDatabase(db)
    if (existsSync(join(from, DATABASE_FILE))) return false
    const files = names(from).filter((name) => name !== MOVED && !CACHES.has(name))
    return files.some(isOldFile) && files.every((name) => sameCopy(join(from, name), join(to, name)))
  } catch {
    return false
  }
}

/**
 * The installed app's data folder, moved out of the roaming profile when it is still there. It is moved whole, before
 * Electron opens it. When that is not possible now, such as while an earlier MDE is open, the old one is used as it
 * is and the next start tries again; nothing is ever deleted that is not in the new place.
 */
export function moveDataFolder(appData: string, home: string, platform: NodeJS.Platform = process.platform, rename: typeof renameSync = renameSync): string {
  const [from, to] = [join(appData, DATA_FOLDER), join(home, DATA_FOLDER)]
  if (from === to) return to
  const marker = join(from, MOVED)
  if (existsSync(marker) && !dataFolderInUse(from, platform)) {
    if (copiedData(from, to)) discard(from)
    // A later start may find a newly created empty database. Never use that to justify deletion.
    else {
      rmSync(marker, { force: true })
      if (stillAt(from, to)) return from
    }
  }
  if (!stillAt(from, to)) {
    mkdirSync(to, { recursive: true })
    return to
  }
  if (dataFolderInUse(from, platform) || names(to).length > 0) return from
  try {
    if (existsSync(to)) rmdirSync(to)
    rename(from, to)
    return to
  } catch (error) {
    // Only another drive or a network share needs a copy; any other failure means that a file is in use.
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') return from
  }
  const partial = `${to}.partial`
  try {
    rmSync(partial, { recursive: true, force: true })
    cpSync(from, partial, { recursive: true, filter: (path) => !CACHES.has(win32.basename(path)) })
    renameSync(partial, to)
  } catch {
    rmSync(partial, { recursive: true, force: true })
    return from
  }
  discard(from)
  return to
}

/** Deletes the old folder once its data is in the new one. The mark has the next start finish it when a file is in use. */
function discard(folder: string): void {
  try {
    writeFileSync(join(folder, MOVED), '')
    rmSync(folder, { recursive: true, force: true, maxRetries: 3 })
  } catch {
    console.warn('[app] Could not delete the old data folder; the next start tries again.')
  }
}
