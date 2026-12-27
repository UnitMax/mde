import { promises as fs } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { EarlierData, EarlierPlace } from '@shared/stored-data'
import { dataFolderInUse } from './dev-data'
import { DATABASE_FILE } from './store/database'
import { filesBelow, isOldFile, oldFiles } from './store/import/old-files'

export interface EarlierFolders {
  /** MDE's data folder, where an earlier MDE keeps its files too, except on Windows. */
  folder: string
  /** The folder in the roaming profile, where MDE up to 0.2.1 has its data on Windows; absent where that is `folder`. */
  roaming?: string
}

async function bytesBelow(folder: string, name: string): Promise<number> {
  const files = await filesBelow(folder, name).catch(() => [])
  const sizes = await Promise.all(files.map((file) => fs.lstat(join(folder, file)).then((stat) => stat.size, () => 0)))
  return sizes.reduce((sum, size) => sum + size, 0)
}

/** Whether an MDE left data in the roaming folder. One that is a link, or has only other things in it, is left alone. */
async function roamingHasData(roaming: string | undefined): Promise<boolean> {
  if (!roaming || !(await fs.lstat(roaming).catch(() => null))?.isDirectory()) return false
  return (await fs.readdir(roaming).catch(() => [])).some((name) => name === DATABASE_FILE || isOldFile(name))
}

/**
 * What an earlier MDE left that this one never reads: files it wrote when it was used again after the move into the
 * database, and those left out of that move.
 */
export async function earlierData({ folder, roaming }: EarlierFolders): Promise<EarlierData[]> {
  const found: EarlierData[] = []
  const names = await oldFiles(folder).catch(() => [])
  if (names.length > 0) {
    const sizes = await Promise.all(names.map((name) => bytesBelow(folder, name)))
    found.push({ place: 'data', bytes: sizes.reduce((sum, size) => sum + size, 0) })
  }
  if (await roamingHasData(roaming)) found.push({ place: 'roaming', bytes: await bytesBelow(dirname(roaming!), basename(roaming!)) })
  return found
}

/** Deletes it: the old files by name beside the database, and the roaming folder, which is all the earlier MDE's, whole. */
export async function removeEarlierData({ folder, roaming }: EarlierFolders, place: EarlierPlace, platform: NodeJS.Platform = process.platform): Promise<void> {
  if (place === 'data') {
    for (const name of await oldFiles(folder)) await fs.rm(join(folder, name), { recursive: true, force: true, maxRetries: 3 })
    return
  }
  if (!await roamingHasData(roaming)) throw new Error('This data is no longer there.')
  if (dataFolderInUse(roaming!, platform)) throw new Error('An earlier version of MDE is open. Close it and try again.')
  await fs.rm(roaming!, { recursive: true, force: true, maxRetries: 3 })
}
