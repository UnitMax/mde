import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import type { DamagedCopy, StoredData } from '@shared/stored-data'
import type { Database } from './store/database'

/** A file MDE set aside as damaged, `mde.db` or one of the files of 0.2.1, with the changes SQLite had beside it. */
const DAMAGED = /^([\w.-]+\.damaged-\d+)(?:-wal)?$/

/** The bytes in a folder and all it holds. What cannot be read, such as a file that is just being deleted, counts as nothing. */
export async function folderBytes(folder: string): Promise<number> {
  const entries = await fs.readdir(folder, { withFileTypes: true }).catch(() => [])
  const sizes = await Promise.all(entries.map((entry) => {
    const path = join(folder, entry.name)
    if (entry.isDirectory()) return folderBytes(path)
    return entry.isFile() ? fs.stat(path).then((stat) => stat.size, () => 0) : 0
  }))
  return sizes.reduce((sum, size) => sum + size, 0)
}

async function damagedCopies(folder: string): Promise<DamagedCopy[]> {
  const copies = new Map<string, number>()
  for (const entry of await fs.readdir(folder, { withFileTypes: true }).catch(() => [])) {
    const name = entry.isFile() ? DAMAGED.exec(entry.name)?.[1] : undefined
    if (!name) continue
    const bytes = await fs.stat(join(folder, entry.name)).then((stat) => stat.size, () => 0)
    copies.set(name, (copies.get(name) ?? 0) + bytes)
  }
  return [...copies].map(([name, bytes]) => ({ name, bytes })).sort((a, b) => a.name.localeCompare(b.name))
}

/** Deletes one of the damaged copies in the data folder, and nothing else whatever `name` says. */
export async function removeDamagedCopy(folder: string, name: string): Promise<void> {
  if (!(await damagedCopies(folder)).some((copy) => copy.name === name)) throw new Error('This copy is no longer there.')
  for (const file of [name, `${name}-wal`]) await fs.rm(join(folder, file), { force: true })
}

export interface StoredDataSources {
  db: Database
  /** MDE's data folder. */
  folder: string
  /** The folder of the MDE browser's storage. */
  browserFolder: string | null
  keys(): Promise<StoredData['keys']>
}

/** Counts and measures what MDE keeps. The texts themselves stay in the database. */
export async function storedData({ db, folder, browserFolder, keys }: StoredDataSources): Promise<StoredData> {
  const sum = (sql: string): Record<string, number> => db.get<Record<string, number>>(sql)!
  const drafts = sum(`SELECT count(*) AS count, coalesce(sum(octet_length(data)), 0) AS bytes FROM draft
    WHERE json_array_length(data, '$.attachments') > 0 OR trim(json_extract(data, '$.text'), char(9, 10, 13, 32)) <> ''`)
  const files = sum('SELECT count(*) AS count, coalesce(sum(octet_length(bytes)), 0) AS bytes FROM attachment')
  const asides = sum(`SELECT count(*) AS count, count(DISTINCT thread_id) AS threads,
    coalesce(sum(octet_length(question) + octet_length(answer)), 0) AS bytes FROM aside`)
  const threads = sum('SELECT count(*) AS count, coalesce(sum(octet_length(data)), 0) AS bytes FROM thread')
  const reviews = sum('SELECT coalesce(sum(octet_length(data)), 0) AS bytes FROM review')
  const tasks = sum('SELECT count(*) AS count, coalesce(sum(octet_length(data)), 0) AS bytes FROM todo_task')
  const projects = sum('SELECT coalesce(sum(octet_length(data)), 0) AS bytes FROM todo_project')
  const automations = sum('SELECT count(*) AS count, coalesce(sum(octet_length(data)), 0) AS bytes FROM automation')
  const pages = sum('SELECT count(*) AS count, coalesce(sum(octet_length(url) + octet_length(title)), 0) AS bytes FROM browser_page')
  return {
    drafts: { count: drafts.count!, files: files.count!, bytes: drafts.bytes! + files.bytes! },
    sideChats: { count: asides.count!, threads: asides.threads!, bytes: asides.bytes! },
    threads: { count: threads.count!, bytes: threads.bytes! + reviews.bytes! },
    todo: { tasks: tasks.count!, automations: automations.count!, bytes: tasks.bytes! + projects.bytes! + automations.bytes! },
    browser: { pages: pages.count!, bytes: pages.bytes! + (browserFolder ? await folderBytes(browserFolder) : 0) },
    keys: await keys(),
    damaged: await damagedCopies(folder),
    sandboxes: sum('SELECT count(*) AS count FROM sandbox').count!,
  }
}
