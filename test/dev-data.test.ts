import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { dataFolderInUse, prepareDevData } from '../src/main/dev-data'
import { openDatabase } from '../src/main/store/database'

let appData = ''
let installed = ''
beforeEach(() => {
  appData = mkdtempSync(join(tmpdir(), 'mde-dev-data-'))
  installed = join(appData, 'mde')
})
afterEach(() => rmSync(appData, { recursive: true, force: true }))

function fill(): void {
  mkdirSync(join(installed, 'inbox-drafts', 'attachments'), { recursive: true })
  mkdirSync(join(installed, 'Cache'))
  writeFileSync(join(installed, 'inbox.json'), '{"threads":[]}')
  writeFileSync(join(installed, 'inbox-drafts', 'attachments', 'a'), 'bytes')
  writeFileSync(join(installed, 'inbox-automations.json'), JSON.stringify({ version: 1, automations: [{ id: 'aut_a', enabled: true }, { id: 'aut_b', enabled: false }] }))
  writeFileSync(join(installed, 'mcp-token'), 'secret')
  writeFileSync(join(installed, 'mde-mcp-standby.json'), '{}')
}

describe('the data of a development build', () => {
  it('starts as a copy of the installed app\'s, without its caches and token, and with the automations paused', () => {
    fill()
    const folder = prepareDevData(appData, 'linux')
    expect(folder).toBe(join(appData, 'mde-dev'))
    expect(readdirSync(folder).sort()).toEqual(['inbox-automations.json', 'inbox-drafts', 'inbox.json'])
    expect(readFileSync(join(folder, 'inbox-drafts', 'attachments', 'a'), 'utf8')).toBe('bytes')
    const enabled = (path: string): boolean[] => JSON.parse(readFileSync(join(path, 'inbox-automations.json'), 'utf8')).automations.map((item: { enabled: boolean }) => item.enabled)
    expect(enabled(folder)).toEqual([false, false])
    expect(enabled(installed)).toEqual([true, false])
  })

  it('is a copy of the database once the installed app has one', () => {
    fill()
    const db = openDatabase(join(installed, 'mde.db'))
    db.run('INSERT INTO automation VALUES (?, ?, ?)', 'aut_a', 0, JSON.stringify({ id: 'aut_a', text: 'Check', enabled: true }))
    db.saveSetting('quit', { openCode: 'keep' })
    db.saveSetting('mcp-standby', { places: [] })
    db.close()
    const folder = prepareDevData(appData, 'linux')
    // Files an earlier version left beside it are not read by the installed app either.
    expect(readdirSync(folder)).toEqual(['mde.db'])
    const copy = openDatabase(join(folder, 'mde.db'))
    expect(copy.all('SELECT data FROM automation')).toEqual([{ data: '{"id":"aut_a","text":"Check","enabled":false}' }])
    expect([copy.setting('quit'), copy.setting('mcp-standby')]).toEqual([{ openCode: 'keep' }, undefined])
    copy.close()
  })

  it('is copied once: later starts keep what the development build saved', () => {
    fill()
    const folder = prepareDevData(appData, 'linux')
    writeFileSync(join(folder, 'inbox.json'), 'changed')
    prepareDevData(appData, 'linux')
    expect(readFileSync(join(folder, 'inbox.json'), 'utf8')).toBe('changed')
  })

  it('starts empty where MDE is not installed', () => {
    expect(existsSync(prepareDevData(appData, 'linux'))).toBe(false)
    expect(readdirSync(appData)).toEqual([])
  })

  it('copies nothing while MDE is open, or when a file cannot be copied', () => {
    fill()
    writeFileSync(join(installed, 'lockfile'), '')
    expect(() => prepareDevData(appData, 'win32')).toThrow('Close MDE')
    rmSync(join(installed, 'lockfile'))
    writeFileSync(join(installed, 'inbox-automations.json'), '{broken')
    expect(() => prepareDevData(appData, 'win32')).toThrow()
    expect(readdirSync(appData)).toEqual(['mde'])
  })

  // Making links needs a right that Windows accounts do not have.
  it.skipIf(process.platform === 'win32')('knows an open MDE from a mark a crash left behind', () => {
    mkdirSync(installed)
    expect(dataFolderInUse(installed, 'darwin')).toBe(false)
    symlinkSync(`my-mac.local-${process.pid}`, join(installed, 'SingletonLock'))
    expect(dataFolderInUse(installed, 'darwin')).toBe(true)
    rmSync(join(installed, 'SingletonLock'))
    symlinkSync('my-mac.local-99999999', join(installed, 'SingletonLock'))
    expect(dataFolderInUse(installed, 'darwin')).toBe(false)
  })
})
