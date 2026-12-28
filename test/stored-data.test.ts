import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SideChats } from '../src/main/inbox/side-chats'
import { InboxDraftStore } from '../src/main/inbox/drafts'
import { dataFolderLaunch, parseDataFolder } from '../src/main/opencode/data-folder'
import { browserDataBytes, removeSiteLogs } from '../src/main/browser-data'
import { removeEarlierData } from '../src/main/earlier-data'
import { removeDamagedCopy, storedData } from '../src/main/stored-data'
import { memoryDatabase } from './helpers/database'

let folder = ''
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'mde-stored-data-')) })
afterEach(() => rmSync(folder, { recursive: true, force: true }))

const none = async () => 0
const keys = async () => ({ reviewer: 1, sandboxes: 0 })

describe('what is stored', () => {
  it('is nothing in a new database', async () => {
    expect(await storedData({ db: memoryDatabase(), folder, browserBytes: none, keys })).toEqual({
      drafts: { count: 0, files: 0, bytes: 0 }, sideChats: { count: 0, threads: 0, bytes: 0 }, threads: { count: 0, bytes: 0 },
      todo: { tasks: 0, automations: 0, bytes: 0 }, browser: { pages: 0, bytes: 0 }, keys: { reviewer: 1, sandboxes: 0 }, damaged: [], earlier: [], sandboxes: 0,
    })
  })

  it('counts and measures each kind, in bytes and not in characters', async () => {
    const db = memoryDatabase(['ses_a', 'ses_b'])
    const drafts = new InboxDraftStore(db)
    await drafts.text('thread:ses_a', 'Unsent ä')
    await drafts.add('draft:drf_1', 'log.txt', 'text/plain', new Uint8Array(5000), { folderId: 'fld_app' })
    // A sent message leaves an empty draft behind, which is not one.
    await drafts.text('thread:ses_b', ' \n')
    await drafts.save()
    const sideChats = new SideChats(db)
    sideChats.add('ses_a', { chatId: 'c1', question: 'Wh\u00fc?', answer: 'Yes' })
    sideChats.add('ses_a', { chatId: 'c2', question: 'And?', answer: 'No' })
    db.run('INSERT INTO browser_page VALUES (?, ?, ?)', 'http://localhost/', 'App', 1)
    db.run('INSERT INTO sandbox VALUES (?, ?, ?)', 'sbx', 0, '{}')
    const data = await storedData({ db, folder, browserBytes: async () => 120, keys })
    expect(data.drafts).toMatchObject({ count: 2, files: 1 })
    expect(data.drafts.bytes).toBeGreaterThan(5000)
    expect(data.sideChats).toEqual({ count: 2, threads: 1, bytes: 5 + 3 + 4 + 2 })
    expect(data.threads).toEqual({ count: 2, bytes: 4 })
    expect(data.browser).toEqual({ pages: 1, bytes: 17 + 3 + 120 })
    expect(data.sandboxes).toBe(1)
    expect(await drafts.sizes()).toEqual([
      { key: 'draft:drf_1', preview: '', files: 1, attachmentName: 'log.txt', bytes: 5000, folderId: 'fld_app', updatedAt: expect.any(Number) },
      { key: 'thread:ses_a', preview: 'Unsent ä', files: 0, bytes: 9 },
    ])
    sideChats.clear()
    expect((await storedData({ db, folder, browserBytes: none, keys })).sideChats).toEqual({ count: 0, threads: 0, bytes: 0 })
  })

  it('lists the damaged copies with what SQLite had beside them, and deletes only those', async () => {
    for (const [name, size] of [['mde.db', 1], ['mde.db.damaged-17', 10], ['mde.db.damaged-17-wal', 5], ['inbox.json.damaged-3', 2], ['mcp-token', 1]] as const) {
      writeFileSync(join(folder, name), 'x'.repeat(size))
    }
    const damaged = async () => (await storedData({ db: memoryDatabase(), folder, browserBytes: none, keys })).damaged
    expect(await damaged()).toEqual([{ name: 'inbox.json.damaged-3', bytes: 2 }, { name: 'mde.db.damaged-17', bytes: 15 }])
    for (const name of ['mde.db', 'mcp-token', '../mde.db.damaged-17', 'mde.db.damaged-18']) await expect(removeDamagedCopy(folder, name)).rejects.toThrow('no longer there')
    await removeDamagedCopy(folder, 'mde.db.damaged-17')
    expect(readdirSync(folder).sort()).toEqual(['inbox.json.damaged-3', 'mcp-token', 'mde.db'])
  })
})

describe('what an earlier version left', () => {
  const write = (name: string, text = 'x'): void => {
    mkdirSync(join(folder, name, '..'), { recursive: true })
    writeFileSync(join(folder, name), text)
  }
  const places = (): { folder: string; roaming: string } => ({ folder: join(folder, 'Local'), roaming: join(folder, 'Roaming') })
  const earlier = async () => (await storedData({ db: memoryDatabase(), ...places(), browserBytes: none, keys })).earlier

  it('is found beside the database, and only its files are deleted', async () => {
    for (const name of ['mde.db', 'mcp-token', 'copy.zip', 'inbox.json.damaged-3']) write(`Local/${name}`)
    expect(await earlier()).toEqual([])
    write('Local/inbox.json', '12345')
    write('Local/inbox-drafts/attachments/a', '123')
    write('Local/workspace.json.12.34.tmp', '1')
    expect(await earlier()).toEqual([{ place: 'data', bytes: 9 }])
    await removeEarlierData(places(), 'data')
    expect(await earlier()).toEqual([])
    expect(readdirSync(places().folder).sort()).toEqual(['copy.zip', 'inbox.json.damaged-3', 'mcp-token', 'mde.db'])
  })

  it('is found in the roaming profile, which goes whole unless that version is open', async () => {
    write('Local/mde.db')
    write('Roaming/copy.zip')
    expect(await earlier()).toEqual([])
    await expect(removeEarlierData(places(), 'roaming', 'win32')).rejects.toThrow('no longer there')
    write('Roaming/inbox.json', '12345')
    write('Roaming/Partitions/mde-browser/Cookies', '123')
    write('Roaming/lockfile', '')
    expect(await earlier()).toEqual([{ place: 'roaming', bytes: 9 }])
    await expect(removeEarlierData(places(), 'roaming', 'win32')).rejects.toThrow('Close it')
    expect(existsSync(join(places().roaming, 'inbox.json'))).toBe(true)
    rmSync(join(places().roaming, 'lockfile'))
    await removeEarlierData(places(), 'roaming', 'win32')
    expect(readdirSync(folder)).toEqual(['Local'])
    await expect(removeEarlierData({ folder: places().folder }, 'roaming')).rejects.toThrow('no longer there')
  })

  it('is left alone where the roaming folder is a link to another one', async () => {
    write('Local/mde.db')
    write('other/inbox.json')
    symlinkSync(join(folder, 'other'), places().roaming, 'junction')
    expect(await earlier()).toEqual([])
    await expect(removeEarlierData(places(), 'roaming', 'win32')).rejects.toThrow('no longer there')
    expect(existsSync(join(folder, 'other', 'inbox.json'))).toBe(true)
  })
})

describe('the MDE browser\'s data', () => {
  const write = (name: string, text: string): void => {
    mkdirSync(join(folder, ...name.split('/').slice(0, -1)), { recursive: true })
    writeFileSync(join(folder, ...name.split('/')), text)
  }
  const bytes = (cookies: object[] = [], cache = 0): Promise<number> =>
    browserDataBytes({ storagePath: folder, cookies: { get: async () => cookies }, getCacheSize: async () => cache } as never)
  /** What a profile has that no page ever used, or whose data was cleared. */
  const profile = (): void => {
    write('Cookies', 'x'.repeat(20_480))
    write('Trust Tokens', 'x'.repeat(36_864))
    write('GPUCache/data_1', 'x'.repeat(270_336))
    write('Local Storage/leveldb/000003.log', 'VERSION')
    write('Local Storage/leveldb/LOG', '2026/12/25-23:46:36 Creating DB')
    write('Service Worker/Database/000003.log', 'INITDATA_DB_VERSION')
    write('Service Worker/ScriptCache/index-dir/the-real-index', 'x'.repeat(48))
    write('WebStorage/QuotaManager', 'x'.repeat(40_960))
    write('Code Cache/js/index', 'x'.repeat(24))
    write('Network Persistent State', '{"net":{"http_server_properties":{"servers":[],"version":5},"network_qualities":{"CAIS":"4G"}}}')
    write('TransportSecurity', '{"sts":[],"version":2}')
    mkdirSync(join(folder, 'IndexedDB'))
  }

  it('is none in a profile with only Chromium\'s own files, or without one', async () => {
    expect(await bytes()).toBe(0)
    profile()
    expect(await bytes()).toBe(0)
  })

  it('loses Chromium\'s own list of visited sites at the start, and nothing else', async () => {
    for (const name of ['DIPS', 'DIPS-wal', 'mde.db', 'Partitions/mde-browser/DIPS', 'Partitions/mde-browser/DIPS-wal', 'Partitions/mde-browser/Cookies']) write(name, 'x')
    await removeSiteLogs(folder, 'persist:mde-browser')
    expect(readdirSync(folder).sort()).toEqual(['Partitions', 'mde.db'])
    expect(readdirSync(join(folder, 'Partitions', 'mde-browser'))).toEqual(['Cookies'])
    await expect(removeSiteLogs(join(folder, 'none'), 'persist:mde-browser')).resolves.toBeUndefined()
  })

  it('counts cookies, the cache and whatever a page stored', async () => {
    profile()
    expect(await bytes([{ name: 'sid', value: 'abc', domain: 'localhost', path: '/' }], 1000)).toBe(1016)
    for (const [name, text] of [
      ['Local Storage/leveldb/000003.log', 'META:http://localhost:3000'],
      ['IndexedDB/http_localhost_3000.indexeddb.leveldb/000003.log', 'rows'],
      ['Code Cache/js/20db13db9185b399_0', 'compiled'],
      ['WebStorage/1/CacheStorage/index.txt', 'c'],
      ['Network Persistent State', '{"net":{"http_server_properties":{"servers":[{"server":"https://app.example.com"}],"version":5}}}'],
      ['TransportSecurity', '{"sts":[{"host":"aGFzaA=="}],"version":2}'],
    ] as const) {
      const before = await bytes()
      write(name, text)
      expect(await bytes(), name).toBeGreaterThan(before)
    }
  })
})

describe('OpenCode\'s data folder', () => {
  it('is read from between the marks, whatever a login script prints', () => {
    expect(parseDataFolder('Welcome!\n\nM\n32\n/home/me/.local/share/opencode\nM\nbye', 'M')).toEqual({ path: '/home/me/.local/share/opencode', bytes: 32768 })
    expect(parseDataFolder('M\r\n4\r\n/data/opencode\r\nM\r\n', 'M')).toEqual({ path: '/data/opencode', bytes: 4096 })
    for (const output of ['', 'M\n\n/home/me\nM', 'M\n3\nrelative\nM', 'M\n3\n/home/me']) expect(parseDataFolder(output, 'M')).toBeNull()
  })

  it.skipIf(process.platform === 'win32')('is found and measured by the script, without making it', () => {
    const { spec } = dataFolderLaunch({ kind: 'native' }, 'MARK')
    const script = spec.args.join('\n').includes('mde_data') ? spec.args : []
    expect(script.length).toBeGreaterThan(0)
    const run = (): string => execFileSync(spec.file, spec.args, { env: { ...process.env, XDG_DATA_HOME: folder }, encoding: 'utf8' })
    expect(run).toThrow()
    expect(existsSync(join(folder, 'opencode'))).toBe(false)
    mkdirSync(join(folder, 'opencode'))
    writeFileSync(join(folder, 'opencode', 'opencode.db'), 'x'.repeat(100_000))
    const found = parseDataFolder(run(), 'MARK')
    expect(found?.path).toBe(join(folder, 'opencode'))
    expect(found!.bytes).toBeGreaterThanOrEqual(100_000)
  })
})
