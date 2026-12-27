import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import type { Session } from 'electron'

/** Chromium's folders for what pages keep, each of which also has files of its own that say nothing. */
const SITE_FOLDERS = ['Local Storage', 'Session Storage', 'IndexedDB', 'Service Worker', 'File System', 'WebStorage', 'blob_storage', 'Code Cache']
/** A file or folder named after a site or a bucket, or an entry of a cache: there only when a page left something. */
const OF_A_SITE = /(?:^|\/)(?:https?_|\d+\/|[0-9a-f]{16}_)/
/** Larger files are never empty databases, so they count without being read. */
const READ_LIMIT = 4 * 1024 * 1024

async function filesBelow(folder: string, below = ''): Promise<{ name: string; bytes: number }[]> {
  const entries = await fs.readdir(join(folder, below), { withFileTypes: true }).catch(() => [])
  return (await Promise.all(entries.map(async (entry) => {
    const name = below ? `${below}/${entry.name}` : entry.name
    if (entry.isDirectory()) return filesBelow(folder, name)
    return entry.isFile() ? [{ name, bytes: await fs.stat(join(folder, name)).then((stat) => stat.size, () => 0) }] : []
  }))).flat()
}

/** Whether a page left something among these files; the databases Chromium makes for every profile name no address. */
async function used(folder: string, files: readonly { name: string; bytes: number }[]): Promise<boolean> {
  if (files.some((file) => OF_A_SITE.test(file.name) || file.bytes > READ_LIMIT)) return true
  for (const file of files) {
    const text = await fs.readFile(join(folder, file.name), 'latin1').catch(() => '')
    if (/https?:\/\//.test(text)) return true
  }
  return false
}

/**
 * Chromium's protection against tracking redirects writes down which sites were visited, and no way of clearing a
 * session's data removes that. It has nothing to do for local pages and hosts the person allowed, so it is off
 * (`SITE_LOG_FEATURES`), and what it wrote before that is deleted.
 */
export const SITE_LOG_FEATURES = 'DIPS,Btm'

/** Deletes the lists of visited sites in the data folder and the MDE browser's. Before Chromium opens either. */
export async function removeSiteLogs(dataFolder: string, partition: string): Promise<void> {
  const folders = [dataFolder, join(dataFolder, 'Partitions', partition.replace(/^persist:/, ''))]
  await Promise.all(folders.flatMap((folder) => ['DIPS', 'DIPS-wal', 'DIPS-shm', 'DIPS-journal'].map((name) =>
    // One that is in use is tried again at the next start.
    fs.rm(join(folder, name), { force: true }).catch(() => undefined))))
}

/** What Chromium remembers of servers it reached over HTTPS, by their names or a hash of them; the files are always there. */
async function serverRecordBytes(root: string): Promise<number> {
  const read = async (name: string): Promise<{ text: string; json: any }> => {
    const text = await fs.readFile(join(root, name), 'utf8').catch(() => '')
    try { return { text, json: JSON.parse(text) } } catch { return { text: '', json: null } }
  }
  const [network, transport] = await Promise.all([read('Network Persistent State'), read('TransportSecurity')])
  const known = Object.values(network.json?.net?.http_server_properties ?? {}).some((list) => Array.isArray(list) && list.length > 0)
  const strict = Array.isArray(transport.json?.sts) && transport.json.sts.length > 0
  return (known ? Buffer.byteLength(network.text) : 0) + (strict ? Buffer.byteLength(transport.text) : 0)
}

/**
 * How much of the MDE browser's storage is what pages left there: cookies, the cache and what they stored. What Chromium
 * keeps for itself, from empty databases to compiled graphics programs, is not counted, so cleared data is none.
 */
export async function browserDataBytes(session: Pick<Session, 'cookies' | 'getCacheSize' | 'storagePath'>): Promise<number> {
  const cookies = (await session.cookies.get({})).reduce((sum, cookie) =>
    sum + Buffer.byteLength(`${cookie.name}${cookie.value}${cookie.domain ?? ''}${cookie.path ?? ''}`), 0)
  const root = session.storagePath
  const stored = !root ? [] : await Promise.all(SITE_FOLDERS.map(async (name) => {
    const folder = join(root, name)
    const files = await filesBelow(folder)
    return await used(folder, files) ? files.reduce((sum, file) => sum + file.bytes, 0) : 0
  }))
  return stored.reduce((sum, bytes) => sum + bytes, cookies + await session.getCacheSize() + (root ? await serverRecordBytes(root) : 0))
}
