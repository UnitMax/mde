import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openDatabase } from '../src/main/store/database'
import { currentDataFolder, dataHome, moveDataFolder } from '../src/main/data-folder'

let root = ''
let roaming = ''
let local = ''
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'mde-data-folder-'))
  roaming = join(root, 'Roaming')
  local = join(root, 'Local')
  mkdirSync(roaming)
  mkdirSync(local)
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const from = (): string => join(roaming, 'mde')
const to = (): string => join(local, 'mde')
const move = (rename?: Parameters<typeof moveDataFolder>[3]): string => moveDataFolder(roaming, local, 'win32', rename)
const current = (): string => currentDataFolder(roaming, local)
const failing = (code: string) => (): never => { throw Object.assign(new Error(code), { code }) }

/** What 0.2.1 left: its files, Chromium's key for the saved API keys, and the MDE browser's logins. */
function old(): void {
  mkdirSync(join(from(), 'Partitions', 'mde-browser', 'Cache'), { recursive: true })
  writeFileSync(join(from(), 'inbox.json'), 'threads')
  writeFileSync(join(from(), 'Local State'), 'key')
  writeFileSync(join(from(), 'Partitions', 'mde-browser', 'Cookies'), 'login')
  writeFileSync(join(from(), 'Partitions', 'mde-browser', 'Cache', 'a'), 'cache')
}

describe('where MDE keeps its data', () => {
  it('is the part of a Windows profile that stays on the computer, and Electron\'s folder elsewhere', () => {
    const env = { LOCALAPPDATA: 'C:\\Users\\Me\\AppData\\Local' }
    expect(dataHome('C:\\Users\\Me\\AppData\\Roaming', 'win32', env)).toBe(env.LOCALAPPDATA)
    expect(dataHome('C:\\Users\\Me\\AppData\\Roaming', 'win32', {})).toBe('C:\\Users\\Me\\AppData\\Roaming')
    expect(dataHome('/Users/me/Library/Application Support', 'darwin', env)).toBe('/Users/me/Library/Application Support')
    old()
    expect(moveDataFolder(roaming, roaming, 'darwin')).toBe(from())
    expect(readFileSync(join(from(), 'inbox.json'), 'utf8')).toBe('threads')
  })

  it('moves there whole at the first start, and an MCP bridge follows', () => {
    old()
    expect(current()).toBe(from())
    expect(move()).toBe(to())
    expect(existsSync(from())).toBe(false)
    expect(readFileSync(join(to(), 'Local State'), 'utf8')).toBe('key')
    expect(readFileSync(join(to(), 'Partitions', 'mde-browser', 'Cookies'), 'utf8')).toBe('login')
    expect([current(), move()]).toEqual([to(), to()])
  })

  it('is made for someone new', () => {
    expect(move()).toBe(to())
    expect(existsSync(to())).toBe(true)
  })

  it('stays where it is while an earlier MDE is open or a file is in use, and moves at a later start', () => {
    old()
    writeFileSync(join(from(), 'lockfile'), '')
    expect([move(), current()]).toEqual([from(), from()])
    rmSync(join(from(), 'lockfile'))
    for (const code of ['EPERM', 'EBUSY']) expect(move(failing(code))).toBe(from())
    expect(readFileSync(join(from(), 'inbox.json'), 'utf8')).toBe('threads')
    expect(existsSync(to())).toBe(false)
    expect(move()).toBe(to())
  })

  it('is copied from another drive or share, without the caches, and only then deleted there', () => {
    old()
    expect(move(failing('EXDEV'))).toBe(to())
    expect(readFileSync(join(to(), 'inbox.json'), 'utf8')).toBe('threads')
    expect(readdirSync(join(to(), 'Partitions', 'mde-browser'))).toEqual(['Cookies'])
    expect(existsSync(from())).toBe(false)
    expect(readdirSync(local)).toEqual(['mde'])
  })

  it('finishes deleting a folder it had copied', () => {
    old()
    writeFileSync(join(from(), 'moved-to-local'), '')
    mkdirSync(to())
    openDatabase(join(to(), 'mde.db')).close()
    expect(move()).toBe(to())
    expect(existsSync(from())).toBe(false)
  })

  it.each(['missing', 'empty', 'zip', 'damaged', 'partial'])('keeps the original when the destination is %s', (state) => {
    old()
    writeFileSync(join(from(), 'moved-to-local'), '')
    if (state !== 'missing') mkdirSync(to())
    if (state === 'zip') writeFileSync(join(to(), 'backup.zip'), 'backup')
    if (state === 'damaged') writeFileSync(join(to(), 'mde.db'), 'broken')
    if (state === 'partial') writeFileSync(join(to(), 'inbox.json'), 'different')
    move()
    expect(readFileSync(join(from(), 'inbox.json'), 'utf8')).toBe('threads')
    expect(existsSync(join(from(), 'moved-to-local'))).toBe(false)
  })

  it('accepts a matching legacy copy before conversion', () => {
    old()
    cpSync(from(), to(), { recursive: true })
    writeFileSync(join(from(), 'moved-to-local'), '')
    expect(move()).toBe(to())
    expect(existsSync(from())).toBe(false)
  })

  it('keeps the data it has when an earlier MDE was used again in between, and never deletes that one\'s', () => {
    old()
    mkdirSync(to())
    writeFileSync(join(to(), 'mde.db'), 'new')
    expect([current(), move()]).toEqual([to(), to()])
    expect(readFileSync(join(from(), 'inbox.json'), 'utf8')).toBe('threads')
  })

  it('moves again after going back to an earlier MDE the way the backup says', () => {
    old()
    expect(move()).toBe(to())
    renameSync(to(), join(local, 'mde-new'))
    old()
    expect([current(), move(), move()]).toEqual([from(), to(), to()])
    expect(existsSync(from())).toBe(false)
    expect(readFileSync(join(to(), 'inbox.json'), 'utf8')).toBe('threads')
  })

  it('leaves a folder of that name alone that has something else in it', () => {
    old()
    mkdirSync(to())
    writeFileSync(join(to(), 'other.txt'), 'not MDE\'s')
    expect([current(), move()]).toEqual([from(), from()])
    expect(readdirSync(to())).toEqual(['other.txt'])
  })
})
