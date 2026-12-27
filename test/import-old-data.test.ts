import { existsSync, promises as fs, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { MessageBoxOptions } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InboxAsideHistory } from '../src/main/inbox/asides'
import { InboxAutomations } from '../src/main/inbox/automations'
import { InboxDraftStore } from '../src/main/inbox/drafts'
import { ReviewHistory } from '../src/main/inbox/review-history'
import { InboxStore } from '../src/main/inbox/store'
import { BrowserHistory } from '../src/main/browser-history'
import { QuitSettingsStore } from '../src/main/quit/settings'
import { TerminalDirectoryStore } from '../src/main/pty/directories'
import { openDatabase, type Database } from '../src/main/store/database'
import { finishImport, importOldData, type ImportOptions } from '../src/main/store/import'
import { cleanupFingerprint, isOldFile } from '../src/main/store/import/old-files'
import { oldSettings, oldZoom } from '../src/main/store/import/window'
import { readZip } from '../src/main/store/import/zip'
import { initWorkspaceStore, loadWorkspace } from '../src/main/store/workspace'
import { WindowSettingsStore } from '../src/main/window-settings'
import { listed } from './helpers/database'

vi.mock('electron', () => ({ ipcMain: { on: () => undefined }, BrowserWindow: class {} }))

let folder = ''
let outside = ''
const opened: Database[] = []
beforeEach(async () => {
  folder = await fs.mkdtemp(join(tmpdir(), 'mde-import-'))
  outside = await fs.mkdtemp(join(tmpdir(), 'mde-backup-'))
})
afterEach(async () => {
  vi.restoreAllMocks()
  for (const db of opened.splice(0)) db.close()
  await fs.rm(folder, { recursive: true, force: true })
  await fs.rm(outside, { recursive: true, force: true })
})

const attachment = '0f8fad5b-d9cb-469f-a165-70867728950e'
const missing = '7c9e6679-7425-40de-944b-e07fc1f90ae7'
const at = '2026-12-01T10:00:00.000Z'
const thread = (id: string, extra: object = {}): object => ({
  id, folderId: 'fld_app', title: `Thread ${id}`, directory: '/home/me/app', target: { kind: 'native' }, branch: 'main',
  status: 'completed', createdAt: 1, lastActivityAt: 2, readAt: 2, archived: false, ...extra,
})
const sandbox = {
  id: 'sbx000000000001', host: { kind: 'wsl', distro: 'Ubuntu' }, stack: 'base', folderId: 'fld_app', repository: '/home/me/app', prefix: '', base: 'main',
  seedCommit: 'a'.repeat(40), branch: 'mde/sandbox-00000001', createdAt: 1, agentImage: 'a', proxyImage: 'p', allow: [], password: 'pw', token: 't',
}

const write = async (name: string, value: unknown): Promise<void> => {
  await fs.mkdir(join(folder, name, '..'), { recursive: true })
  await fs.writeFile(join(folder, name), typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value, null, 2))
}

/** Everything MDE 0.2.1 could leave behind, in the form it wrote it. */
async function old(): Promise<void> {
  await write('inbox.json', {
    version: 1,
    threads: [
      thread('ses_one', { pinned: true, customTitle: 'Mine', snoozedUntil: 99, preview: 'Done.', permissionMode: 'reviewed' }),
      thread('ses_two', { status: 'working', lastActivityAt: 5 }),
      { id: 'broken' },
    ],
    folders: [{ id: 'fld_app', name: 'app', directory: '/home/me/app', target: { kind: 'native' }, createdAt: 1, lastUsedAt: 2, icon: { kind: 'emoji', emoji: '🚀' } }],
    composer: { folderId: 'fld_app', agent: 'plan', model: { id: 'm', providerId: 'p' } },
  })
  await write('inbox-drafts/index.json', {
    version: 1,
    drafts: {
      'thread:ses_one': { revision: 3, text: 'Not sent', attachments: [{ id: attachment, name: 'a.bin', mime: 'application/octet-stream', size: 3 }] },
      'draft:drf_new': { revision: 1, text: 'A new thread', attachments: [{ id: missing, name: 'gone.txt', mime: 'text/plain', size: 9 }], folderId: 'fld_app', updatedAt: 7, choice: { agent: 'build' } },
      'folder:fld_app': { revision: 1, text: 'From long ago', attachments: [] },
      'thread:ses_deleted': { revision: 1, text: 'Its thread is gone', attachments: [] },
    },
  })
  await write(`inbox-drafts/attachments/${attachment}`, Buffer.from([1, 2, 3]))
  await write('inbox-asides.json', { version: 1, threads: { ses_one: [{ id: 'x', question: 'Why?', answer: 'Because.', askedAt: 5 }, { id: '' }], ses_deleted: [{ id: 'y', question: 'Q', answer: 'A', askedAt: 5 }] } })
  await write('inbox-reviews/ses_one.json', { version: 1, records: [{ callId: 'prt_1', by: 'you', decision: 'reject', at: 5 }, { callId: '' }] })
  await write('inbox-reviews/ses_deleted.json', { version: 1, records: [{ callId: 'prt_1', by: 'you', decision: 'reject', at: 5 }] })
  await write('inbox-automations.json', { version: 1, automations: [{ id: 'aut_one', folderId: 'fld_app', text: 'Check', agent: 'build', model: { id: 'm', providerId: 'p' }, schedule: { kind: 'interval', minutes: 60 }, enabled: true, createdAt: 1, nextRunAt: 100, runs: 2 }] })
  const columns = [{ id: 'todo', name: 'To Do' }, { id: 'in-progress', name: 'In Progress' }, { id: 'done', name: 'Done' }]
  const task = (id: string, number: number, extra: object = {}): object => ({ id, todoProjectId: 'p', columnId: 'todo', number, title: id, description: '', createdAt: at, updatedAt: at, ...extra })
  await write('workspace.json', {
    todoProjects: [{ id: 'p', name: 'App', shorthand: 'APP', nextTaskNumber: 9, columns, createdAt: at }],
    todoTasks: [task('second', 2), task('first', 1), task('done', 3, { columnId: 'done', doneAt: at, threadId: 'ses_one' })],
    sessions: [{ id: 's', name: 'From the Sessions view', kind: 'native' }],
  })
  // The same terminal twice: the later one counts, as it did.
  const pane = { terminalId: 'pane', sessionId: 'inbox-terminal', kind: 'native', directory: join(folder, 'a') }
  await write('terminal-directories.json', { terminals: [pane, { ...pane, directory: join(folder, 'b') }] })
  await write('browser.json', { version: 1, enabled: true, webrtc: false, allowedHosts: ['staging.test'] })
  await write('browser-history.json', { version: 1, entries: [{ url: 'http://localhost:4000/', title: 'New', visitedAt: 9 }, { url: 'http://localhost:3000/', title: 'Old', visitedAt: 9 }] })
  await write('sandboxes.json', [sandbox])
  await write('sandbox.json', { endpoints: [], askSeconds: 30 })
  await write('tool-reviewer.json', { baseUrl: 'https://r.example/v1', model: 'm', askMediumRisk: false, key: 'ZW5j' })
  await write('quit.json', { openCode: 'keep' })
  await write('mde-mcp.json', { terminalCommands: 'run' })
  await write('mde-mcp-standby.json', { version: 1, places: [{ target: { kind: 'native' }, directory: '/home/me/app' }] })
  await write('voice-model.json', JSON.stringify('/home/me/model.gguf'))
  await write('opencode-tui.json', { enabled: true })
  await write('inbox.json.4242.1798161351637.tmp', '{"half')
  await write('Local Storage/leveldb/000003.log', 'settings')
  await write('Local Storage/leveldb/LOCK', '')
  await write('Preferences', '{}')
  // Not the import's to touch.
  await write('mcp-token', 'secret')
  await write('inbox.json.damaged-5', '{')
}
const LEFT = ['Local Storage', 'Preferences', 'inbox.json.damaged-5', 'mcp-token', 'mde.db']

function options(answers: string[], extra: Partial<ImportOptions> = {}): { asked: MessageBoxOptions[]; run: ImportOptions; left: string[] } {
  const asked: MessageBoxOptions[] = []
  return {
    asked,
    left: answers,
    run: {
      folder,
      ask: async (question) => {
        asked.push(question)
        const answer = answers.shift()
        const response = question.buttons!.indexOf(answer!)
        if (response < 0) throw new Error(`Asked “${question.message}” with ${question.buttons!.join(', ')}, not ${answer}.`)
        return { response }
      },
      saveAs: async (save) => join(outside, save.defaultPath!),
      readWindow: async () => ({ settings: { 'mde.inbox-previews': 'on' }, zoom: 1.2 }),
      now: () => new Date(2026, 11, 5),
      ...extra,
    },
  }
}
const open = (): Database => {
  const db = openDatabase(join(folder, 'mde.db'))
  opened.push(db)
  return db
}
/** What is in the folder, with every file's contents, to compare. */
async function snapshot(): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const name of (await fs.readdir(folder, { recursive: true })).sort()) {
    const stat = await fs.stat(join(folder, name))
    if (stat.isFile()) out[name.split('\\').join('/')] = (await fs.readFile(join(folder, name))).toString('base64')
  }
  return out
}

describe('moving the data of an earlier MDE into the database', () => {
  it.each(['folder', 'file', 'hard link'])('keeps the draft without copying bytes through a linked %s', async (kind) => {
    await old()
    const external = join(outside, attachment)
    const directory = join(folder, 'inbox-drafts', 'attachments')
    const copy = join(directory, attachment)
    await fs.writeFile(external, 'abc')
    await fs.rm(copy)
    if (kind === 'folder') {
      await fs.rmdir(directory)
      await fs.symlink(outside, directory, 'junction')
    } else if (kind === 'hard link') await fs.link(external, copy)
    else if (process.platform !== 'win32') await fs.symlink(external, copy)
    else return // Windows file symlinks require special privileges.

    await expect(importOldData(options(['Continue Without Backup']).run)).resolves.toBe(true)
    const db = open()
    await finishImport(db, folder, true)
    const drafts = new InboxDraftStore(db)
    expect((await drafts.get('thread:ses_one')).text).toBe('Not sent')
    await expect(drafts.bytes('thread:ses_one', attachment)).rejects.toThrow('missing')
    expect(await fs.readFile(external, 'utf8')).toBe('abc')
  })

  it('takes over everything, as the stores then find it', async () => {
    await old()
    const { run, asked } = options(['Continue Without Backup'])
    await expect(importOldData(run)).resolves.toBe(true)
    expect(asked).toHaveLength(1)
    const db = open()
    // Chromium has its storage open in this run, so that goes at the next start.
    await finishImport(db, folder, true)
    expect(readdirSync(folder).sort()).toEqual([...LEFT, 'mde.db-wal'].sort())
    await finishImport(db, folder, false)
    expect(readdirSync(folder).sort()).toEqual([...LEFT.filter((name) => name !== 'Local Storage'), 'mde.db-wal'].sort())
    expect(db.setting('import.cleanup')).toBeUndefined()

    const inbox = new InboxStore(db)
    inbox.load()
    expect(inbox.list().map((item) => [item.id, item.status])).toEqual([['ses_two', 'idle'], ['ses_one', 'completed']])
    expect(inbox.get('ses_one')).toEqual(thread('ses_one', { pinned: true, customTitle: 'Mine', snoozedUntil: 99, preview: 'Done.', permissionMode: 'reviewed' }))
    expect(inbox.folders()).toEqual([expect.objectContaining({ id: 'fld_app', icon: { kind: 'emoji', emoji: '🚀' } })])
    expect(inbox.composer()).toEqual({ folderId: 'fld_app', agent: 'plan', model: { id: 'm', providerId: 'p' } })

    const drafts = new InboxDraftStore(db)
    expect(await drafts.threadIds()).toEqual(['ses_one'])
    expect(await drafts.get('thread:ses_one')).toMatchObject({ text: 'Not sent', revision: 3, attachments: [{ id: attachment, name: 'a.bin' }] })
    expect(await drafts.bytes('thread:ses_one', attachment)).toEqual(Buffer.from([1, 2, 3]))
    expect((await drafts.list()).map(({ preview, folderId, choice }) => ({ preview, folderId, choice })).sort((a, b) => a.preview.localeCompare(b.preview))).toEqual([
      { preview: 'A new thread', folderId: 'fld_app', choice: { agent: 'build' } },
      { preview: 'From long ago', folderId: 'fld_app', choice: undefined },
    ])
    // Its copy was missing before, and is still said to be.
    await expect(drafts.files('draft:drf_new', [missing], 1)).rejects.toThrow('missing')

    expect(new InboxAsideHistory(db).list('ses_one')).toEqual([{ id: 'x', question: 'Why?', answer: 'Because.', askedAt: 5 }])
    expect(new ReviewHistory(db).list('ses_one')).toEqual([{ callId: 'prt_1', by: 'you', decision: 'reject', at: 5 }])
    const automations = new InboxAutomations(db, { now: () => 0, folderExists: () => true, threadExists: () => true, busy: () => false, run: async () => { throw new Error() }, onChanged: () => undefined })
    automations.load()
    expect(automations.list()).toEqual([expect.objectContaining({ id: 'aut_one', text: 'Check', runs: 2, nextRunAt: 100 })])

    initWorkspaceStore(db)
    const todo = await loadWorkspace()
    expect(todo.todoProjects.map((project) => project.name)).toEqual(['App'])
    expect(todo.todoTasks.map((task) => task.id)).toEqual(['second', 'first', 'done'])
    expect(todo.todoTasks[2]).toMatchObject({ doneAt: at, threadId: 'ses_one' })

    const directories = new TerminalDirectoryStore()
    directories.configure(db)
    expect(directories.get('pane', { id: 'inbox-terminal', name: '', kind: 'native', createdAt: '' })).toBe(join(folder, 'b'))
    expect(new BrowserHistory(db).list().map((page) => page.title)).toEqual(['New', 'Old'])
    expect(listed(db, 'sandbox')).toEqual([sandbox])
    expect(await new QuitSettingsStore(db).get()).toEqual({ openCode: 'keep' })
    expect(Object.fromEntries(['browser', 'sandbox', 'tool-reviewer', 'mde-mcp', 'mcp-standby', 'voice-model', 'zoom'].map((key) => [key, db.setting(key)]))).toEqual({
      browser: { enabled: true, webrtc: false, allowedHosts: ['staging.test'] },
      sandbox: { endpoints: [], askSeconds: 30 },
      'tool-reviewer': { baseUrl: 'https://r.example/v1', model: 'm', askMediumRisk: false, key: 'ZW5j' },
      'mde-mcp': { terminalCommands: 'run' },
      'mcp-standby': { places: [{ target: { kind: 'native' }, directory: '/home/me/app' }] },
      'voice-model': '/home/me/model.gguf',
      zoom: 1.2,
    })
    expect(new WindowSettingsStore(db).all()).toEqual({ 'mde.inbox-previews': 'on' })
  })

  it('takes what 0.2.0 left, which had no finished dates, thread links or quit choice', async () => {
    await write('inbox.json', { version: 1, threads: [thread('ses_one')], folders: [], composer: {} })
    await write('workspace.json', {
      sessions: [], todoProjects: [{ id: 'p', name: 'Board', shorthand: 'BRD', nextTaskNumber: 2, columns: [{ id: 'todo', name: 'To Do' }, { id: 'review', name: 'Review' }], createdAt: at }],
      todoTasks: [{ id: 't', todoProjectId: 'p', columnId: 'review', number: 1, title: 'Card', description: 'Text', createdAt: at, updatedAt: at }],
    })
    await expect(importOldData(options(['Continue Without Backup']).run)).resolves.toBe(true)
    initWorkspaceStore(open())
    expect((await loadWorkspace()).todoTasks).toEqual([expect.objectContaining({ id: 't', columnId: 'review', description: 'Text' })])
  })

  it('asks nothing of someone new, and does nothing once there is a database', async () => {
    const fresh = options([])
    await expect(importOldData(fresh.run)).resolves.toBe(true)
    expect(readdirSync(folder)).toEqual([])
    // Chromium makes its storage for everyone, and other names in it are not MDE's.
    await write('Local Storage/leveldb/000003.log', Buffer.from('VERSION\u00011 _app://mde\u0000\u0001other', 'latin1'))
    await write('mcp-token', 'secret')
    await expect(importOldData(fresh.run)).resolves.toBe(true)
    expect(existsSync(join(folder, 'mde.db'))).toBe(false)
    open().saveSetting('quit', { openCode: 'keep' })
    // An earlier MDE was started again and wrote its files: they are not this MDE's to take or to delete.
    await write('inbox.json', { threads: [thread('ses_later')] })
    await expect(importOldData(fresh.run)).resolves.toBe(true)
    await finishImport(opened[0]!, folder, false)
    expect(existsSync(join(folder, 'inbox.json'))).toBe(true)
    expect(existsSync(join(folder, 'Local Storage'))).toBe(true)
    expect(fresh.asked).toEqual([])
  })
})

describe('what the window kept by itself', () => {
  it('is reason enough for an import, also without any other file', async () => {
    await write('Local Storage/leveldb/000003.log', Buffer.from('_app://mde\u0000\u0001mde.inbox-previews\u0001on', 'latin1'))
    const { run, asked } = options(['Continue Without Backup'])
    await expect(importOldData(run)).resolves.toBe(true)
    expect(asked).toHaveLength(1)
    expect(new WindowSettingsStore(open()).all()).toEqual({ 'mde.inbox-previews': 'on' })
  })

  it('is its settings without choices that are gone, and the fonts of a still older version', () => {
    expect(oldSettings([['mde.inbox-previews', 'on'], ['mde.inbox-compact-chat', 'on'], ['mde.terminal-font-settings', '{"size":14}']])).toEqual({
      'mde.inbox-previews': 'on', 'mde.terminal-settings': '{"size":14}',
    })
    expect(oldSettings([['mde.terminal-settings', '{"size":12}'], ['mde.terminal-font-settings', '{"size":14}']])).toEqual({ 'mde.terminal-settings': '{"size":12}' })
  })

  it('is the zoom level Chromium noted for the page, wherever the folder was', () => {
    const levels = (hosts: object): string => JSON.stringify({ partition: { per_host_zoom_levels: { 513442515834619380: hosts } } })
    expect(oldZoom(levels({ mde: 1.4390194395059626 }), 'mde')).toBe(1.3)
    for (const other of [levels({}), levels({ mde: 'x' }), levels({ mde: 50 }), '{}', '', '{']) expect(oldZoom(other, 'mde')).toBeNull()
  })
})

it('is not undone by what a database that is gone left beside it', async () => {
  const file = join(folder, 'mde.db')
  const gone = openDatabase(file)
  gone.saveSetting('quit', { openCode: 'keep' })
  const wal = await fs.readFile(`${file}-wal`)
  gone.close()
  await fs.rm(file)
  await fs.writeFile(`${file}-wal`, wal)
  await write('quit.json', { openCode: 'quit' })
  await expect(importOldData(options(['Continue Without Backup']).run)).resolves.toBe(true)
  await expect(new QuitSettingsStore(open()).get()).resolves.toEqual({ openCode: 'quit' })
})

describe('the backup before it', () => {
  it('skips linked folders and files while keeping ordinary files beside them', async () => {
    await write('inbox-drafts/index.json', { version: 1, drafts: {} })
    const other = join(outside, 'other')
    await fs.mkdir(other)
    await fs.writeFile(join(other, 'private.txt'), 'unrelated')
    await fs.symlink(other, join(folder, 'inbox-drafts', 'linked'), 'junction')
    await fs.link(join(other, 'private.txt'), join(folder, 'inbox-drafts', 'hard-link'))
    if (process.platform !== 'win32') {
      await fs.symlink(join(other, 'private.txt'), join(folder, 'inbox-drafts', 'file'))
    }

    const zip = join(outside, 'copy.zip')
    await expect(importOldData(options(['Save Backup…'], { saveAs: async () => zip }).run)).resolves.toBe(true)
    const names = []
    for await (const { name } of readZip(zip)) names.push(name)
    expect(names).toEqual(['READ ME.txt', 'inbox-drafts/index.json'])
  })

  it('refuses destinations subject to cleanup even through a linked parent, then keeps the retry', async () => {
    await old()
    const alias = join(outside, 'alias')
    await fs.symlink(join(folder, 'inbox-drafts'), alias, 'junction')
    const unsafe = [
      join(folder, 'inbox-drafts', 'attachments', 'copy.zip'),
      join(folder, 'Local Storage', 'copy.zip'),
      join(alias, 'copy.zip'),
      join(folder, 'mde.db.new'),
    ]
    const safe = join(folder, 'copy.zip')
    const places = [...unsafe, safe]
    const { run, asked } = options(places.map(() => 'Save Backup…'), { saveAs: async () => places.shift() })
    await expect(importOldData(run)).resolves.toBe(true)
    expect(asked).toHaveLength(unsafe.length + 1)
    for (const warning of asked.slice(1)) expect(warning.detail).toContain('Choose another folder')
    for (const path of unsafe) expect(existsSync(path)).toBe(false)
    const db = open()
    await finishImport(db, folder, true)
    await finishImport(db, folder, false)
    const names = []
    for await (const { name } of readZip(safe)) names.push(name)
    expect(names).toContain('inbox-drafts/index.json')
  })

  it('is a ZIP with every old file as it was, which puts an earlier MDE back', async () => {
    await old()
    const before = await snapshot()
    const { run, asked } = options(['Save Backup…'])
    await expect(importOldData(run)).resolves.toBe(true)
    expect(asked[0]!.detail).toContain('not encrypted')
    const files: Record<string, string> = {}
    for await (const { name, data } of readZip(join(outside, 'mde-backup-2026-12-05.zip'))) files[name] = data.toString('base64')
    const { 'READ ME.txt': readme, ...rest } = files
    expect(Buffer.from(readme!, 'base64').toString()).toContain('To go back to an earlier version')
    // With the folder left there, a later update would stay in the roaming profile (data-folder.test.ts).
    expect(Buffer.from(readme!, 'base64').toString()).toContain('rename the folder %LOCALAPPDATA%\\mde')
    // Not the MCP secret, the mark of a running Chromium, or a copy kept of a damaged file.
    const { 'mcp-token': _token, 'Local Storage/leveldb/LOCK': _lock, 'inbox.json.damaged-5': _damaged, ...expected } = before
    expect(rest).toEqual(expected)
  })

  it('asks again when no place is chosen or it cannot be saved, and changes nothing until there is an answer', async () => {
    await old()
    const before = await snapshot()
    const places = [undefined, join(outside, 'no', 'such', 'folder.zip')]
    const { run, asked } = options(['Save Backup…', 'Save Backup…', 'Quit'], { saveAs: async () => places.shift() })
    await expect(importOldData(run)).resolves.toBe(false)
    expect(asked.map((question) => question.message)).toEqual(['MDE now keeps its data in one file', 'MDE now keeps its data in one file', 'The backup could not be saved'])
    expect(asked[2]!.detail).not.toContain(outside)
    expect(await snapshot()).toEqual(before)
  })
})

describe('an import that does not go through', () => {
  it('stops at a file it cannot read, and goes on once it can', async () => {
    await old()
    const before = await snapshot()
    const read = fs.readFile
    let refusals = 1
    vi.spyOn(fs, 'readFile').mockImplementation(((path: string, ...rest: []) =>
      String(path).endsWith('workspace.json') && refusals-- > 0 ? Promise.reject(Object.assign(new Error('EIO'), { code: 'EIO' })) : read(path, ...rest)) as typeof fs.readFile)
    const quit = options(['Continue Without Backup', 'Quit'])
    await expect(importOldData(quit.run)).resolves.toBe(false)
    expect(quit.asked[1]).toMatchObject({ message: 'MDE can’t move all of your data', buttons: ['Try Again', 'Quit'] })
    expect(await snapshot()).toEqual(before)
    refusals = 1
    await expect(importOldData(options(['Continue Without Backup', 'Try Again']).run)).resolves.toBe(true)
    initWorkspaceStore(open())
    expect((await loadWorkspace()).todoTasks).toHaveLength(3)
  })

  it('asks when it cannot even look what is there, instead of taking that for nothing', async () => {
    await old()
    const list = vi.spyOn(fs, 'readdir').mockRejectedValueOnce(Object.assign(new Error('EACCES'), { code: 'EACCES' }))
    const { run, asked } = options(['Quit'])
    await expect(importOldData(run)).resolves.toBe(false)
    list.mockRestore()
    expect(asked[0]).toMatchObject({ message: 'MDE couldn’t move your data', detail: 'EACCES. Nothing was changed.' })
    expect(existsSync(join(folder, 'mde.db'))).toBe(false)
  })

  it('goes on without a damaged file only when told to, and leaves it where it is', async () => {
    await old()
    await write('workspace.json', '{"todoProjects":')
    await write('inbox-reviews/ses_one.json', '{"records":')
    const { run, asked } = options(['Continue Without Backup', 'Leave It Out', 'Leave It Out'])
    await expect(importOldData(run)).resolves.toBe(true)
    expect(asked[1]!.buttons).toEqual(['Try Again', 'Leave It Out', 'Quit'])
    const db = open()
    await finishImport(db, folder, true)
    expect(readdirSync(folder).sort()).toEqual([...LEFT, 'inbox-reviews', 'mde.db-wal', 'workspace.json'].sort())
    expect(db.all('SELECT id FROM thread')).toHaveLength(2)
  })

  it('keeps what belongs to the threads beside an inbox.json that was left out', async () => {
    await old()
    await write('inbox.json', '{')
    await expect(importOldData(options(['Continue Without Backup', 'Leave It Out']).run)).resolves.toBe(true)
    const db = open()
    await finishImport(db, folder, true)
    expect(readdirSync(folder).sort()).toEqual([...LEFT, 'inbox-asides.json', 'inbox-drafts', 'inbox-reviews', 'inbox.json', 'mde.db-wal'].sort())
    // What belongs to no thread is taken over all the same.
    expect((await new InboxDraftStore(db).list()).map((draft) => draft.preview).sort()).toEqual(['A new thread', 'From long ago'])
  })

  it('leaves no half database when something fails on the way, and says why without a path', async () => {
    await old()
    const before = await snapshot()
    const { run, asked } = options(['Continue Without Backup', 'Quit'], { readWindow: async () => ({ settings: { 'mde.voice': { toString: () => 'x' } as unknown as string }, zoom: null }) })
    await expect(importOldData(run)).resolves.toBe(false)
    expect(asked[1]!.message).toBe('MDE couldn’t move your data')
    expect(asked[1]!.detail).not.toContain(folder)
    expect(await snapshot()).toEqual(before)
  })

  it('starts again after a crash before the database had its name, and finishes deleting after one later', async () => {
    await old()
    await write('mde.db.new', 'half a database')
    await expect(importOldData(options(['Continue Without Backup']).run)).resolves.toBe(true)
    expect(existsSync(join(folder, 'mde.db.new'))).toBe(false)
    // MDE was killed here: the database is there and so are the old files. The next start asks nothing.
    const next = options([])
    await expect(importOldData(next.run)).resolves.toBe(true)
    expect(existsSync(join(folder, 'inbox.json'))).toBe(true)
    const db = open()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.spyOn(fs, 'rm').mockRejectedValueOnce(Object.assign(new Error('EIO'), { code: 'EIO' }))
    await finishImport(db, folder, false)
    expect(warn).toHaveBeenCalledOnce()
    // What could not be finished is noted until it is.
    expect(db.setting('import.cleanup')).toBeDefined()
    await finishImport(db, folder, false)
    expect(db.setting('import.cleanup')).toBeUndefined()
    expect(readdirSync(folder).filter(isOldFile)).toEqual([])
  })

  it('leaves files alone that an earlier MDE wrote between the import and the next start', async () => {
    await old()
    await expect(importOldData(options(['Continue Without Backup']).run)).resolves.toBe(true)
    const db = open()
    await finishImport(db, folder, true)
    await write('inbox.json', { threads: [thread('ses_later')] })
    await finishImport(db, folder, false)
    expect(existsSync(join(folder, 'inbox.json'))).toBe(true)
  })

  it.each(['leveldb/000003.log', 'leveldb/000005.ldb'])('keeps later settings in %s across deferred cleanup', async (file) => {
    await old()
    await expect(importOldData(options(['Continue Without Backup']).run)).resolves.toBe(true)
    const db = open()
    await finishImport(db, folder, true)
    await write(`Local Storage/${file}`, 'settings from an earlier version')
    await finishImport(db, folder, false)
    expect(await fs.readFile(join(folder, 'Local Storage', file), 'utf8')).toBe('settings from an earlier version')
    expect(db.setting('import.cleanup')).toBeUndefined()
  })

  it('leaves a replaced file alone after an interrupted import', async () => {
    await old()
    await expect(importOldData(options(['Continue Without Backup']).run)).resolves.toBe(true)
    await write('workspace.json', { todoTasks: [], todoProjects: [] })
    const db = open()
    await finishImport(db, folder, false)
    expect(existsSync(join(folder, 'workspace.json'))).toBe(true)
    expect(existsSync(join(folder, 'inbox.json'))).toBe(false)
    expect(db.setting('import.cleanup')).toBeUndefined()
  })

  it('deletes only files of its own, whatever the database says', async () => {
    await write('mcp-token', 'secret')
    await fs.writeFile(join(outside, 'mine.txt'), 'mine')
    const db = open()
    const other = `../${outside.split(/[\\/]/).at(-1)}`
    db.saveSetting('import.cleanup', { files: {
      'mcp-token': await cleanupFingerprint(folder, 'mcp-token'),
      [other]: await cleanupFingerprint(folder, other),
      'mde.db': await cleanupFingerprint(folder, 'mde.db'),
    } })
    await finishImport(db, folder, true)
    expect(existsSync(join(folder, 'mcp-token'))).toBe(true)
    expect(existsSync(join(outside, 'mine.txt'))).toBe(true)
  })
})
