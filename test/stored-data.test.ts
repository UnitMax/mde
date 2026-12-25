import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { InboxAsideHistory } from '../src/main/inbox/asides'
import { InboxDraftStore } from '../src/main/inbox/drafts'
import { dataFolderLaunch, parseDataFolder } from '../src/main/opencode/data-folder'
import { folderBytes, removeDamagedCopy, storedData } from '../src/main/stored-data'
import { memoryDatabase } from './helpers/database'

let folder = ''
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'mde-stored-data-')) })
afterEach(() => rmSync(folder, { recursive: true, force: true }))

const keys = async () => ({ reviewer: 1, sandboxes: 0 })

describe('what is stored', () => {
  it('is nothing in a new database', async () => {
    expect(await storedData({ db: memoryDatabase(), folder, browserFolder: null, keys })).toEqual({
      drafts: { count: 0, files: 0, bytes: 0 }, sideChats: { count: 0, threads: 0, bytes: 0 }, threads: { count: 0, bytes: 0 },
      todo: { tasks: 0, automations: 0, bytes: 0 }, browser: { pages: 0, bytes: 0 }, keys: { reviewer: 1, sandboxes: 0 }, damaged: [], sandboxes: 0,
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
    const asides = new InboxAsideHistory(db)
    asides.add('ses_a', 'Wh\u00fc?', 'Yes')
    asides.add('ses_a', 'And?', 'No')
    db.run('INSERT INTO browser_page VALUES (?, ?, ?)', 'http://localhost/', 'App', 1)
    db.run('INSERT INTO sandbox VALUES (?, ?, ?)', 'sbx', 0, '{}')
    mkdirSync(join(folder, 'browser', 'Cache'), { recursive: true })
    writeFileSync(join(folder, 'browser', 'Cookies'), 'x'.repeat(100))
    writeFileSync(join(folder, 'browser', 'Cache', 'a'), 'x'.repeat(20))
    const data = await storedData({ db, folder, browserFolder: join(folder, 'browser'), keys })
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
    asides.clear()
    expect((await storedData({ db, folder, browserFolder: null, keys })).sideChats).toEqual({ count: 0, threads: 0, bytes: 0 })
  })

  it('lists the damaged copies with what SQLite had beside them, and deletes only those', async () => {
    for (const [name, size] of [['mde.db', 1], ['mde.db.damaged-17', 10], ['mde.db.damaged-17-wal', 5], ['inbox.json.damaged-3', 2], ['mcp-token', 1]] as const) {
      writeFileSync(join(folder, name), 'x'.repeat(size))
    }
    const damaged = async () => (await storedData({ db: memoryDatabase(), folder, browserFolder: null, keys })).damaged
    expect(await damaged()).toEqual([{ name: 'inbox.json.damaged-3', bytes: 2 }, { name: 'mde.db.damaged-17', bytes: 15 }])
    for (const name of ['mde.db', 'mcp-token', '../mde.db.damaged-17', 'mde.db.damaged-18']) await expect(removeDamagedCopy(folder, name)).rejects.toThrow('no longer there')
    await removeDamagedCopy(folder, 'mde.db.damaged-17')
    expect(readdirSync(folder).sort()).toEqual(['inbox.json.damaged-3', 'mcp-token', 'mde.db'])
  })

  it('takes a folder that is not there for empty', async () => {
    expect(await folderBytes(join(folder, 'none'))).toBe(0)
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
