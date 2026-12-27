import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { MessageBoxOptions } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openDatabase, type Database } from '../src/main/store/database'
import { openStore, parseStoredObject, readStoredText, StoredFileError } from '../src/main/store/stored-file'

let directory: string
beforeEach(async () => { directory = await fs.mkdtemp(join(tmpdir(), 'mde-stored-')) })
afterEach(async () => {
  vi.restoreAllMocks()
  await fs.rm(directory, { recursive: true, force: true })
})

const failure = (code: string): Error => Object.assign(new Error(code), { code })
describe('reading a stored file', () => {
  it('takes only a missing file for one that was never written', async () => {
    const file = join(directory, 'some.json')
    await expect(readStoredText(file)).resolves.toBeNull()
    await fs.writeFile(file, 'text')
    await expect(readStoredText(file)).resolves.toBe('text')
    await expect(readStoredText(file, async () => { throw failure('EIO') })).rejects.toMatchObject({ reason: 'unreadable', code: 'EIO' })
  })

  it('tries again while another program has the file open, and gives up in the end', async () => {
    const codes = ['EBUSY', 'EPERM', 'EACCES']
    await expect(readStoredText('file', async () => {
      const code = codes.shift()
      if (code) throw failure(code)
      return 'text'
    }, [1, 1, 1])).resolves.toBe('text')
    let calls = 0
    await expect(readStoredText('file', async () => { calls += 1; throw failure('EBUSY') }, [1, 1])).rejects.toMatchObject({ reason: 'unreadable', code: 'EBUSY' })
    expect(calls).toBe(3)
  })

  it('tells a damaged file from one that holds what MDE writes, without naming its folder', () => {
    expect(parseStoredObject('/home/me/inbox.json', '{"threads":[]}', ['threads', 'folders'])).toEqual({ threads: [] })
    for (const text of ['', '{"threads":[', 'null', '[]', '"text"', '{"threads":{}}']) {
      let error: unknown
      try { parseStoredObject('/home/me/inbox.json', text, ['threads']) } catch (caught) { error = caught }
      expect(error).toBeInstanceOf(StoredFileError)
      expect(error).toMatchObject({ reason: 'damaged', message: 'inbox.json is damaged.' })
    }
  })
})

describe('opening a store whose data cannot be made again', () => {
  const open = (load: () => unknown, answers: string[]) => {
    const asked: MessageBoxOptions[] = []
    const opened = openStore({
      name: 'your data', startingOver: 'MDE is then as new.', load, now: () => 5,
      ask: async (options) => {
        asked.push(options)
        return { response: options.buttons!.indexOf(answers.shift()!) }
      },
    })
    return { opened, asked }
  }

  it('asks nothing when the file can be used', async () => {
    const { opened, asked } = open(async () => undefined, [])
    await expect(opened).resolves.toBe(true)
    expect(asked).toEqual([])
  })

  it('tries again as often as asked, and never offers to start over a file it only could not read', async () => {
    let calls = 0
    const { opened, asked } = open(async () => {
      calls += 1
      if (calls < 3) throw new StoredFileError(join(directory, 'inbox.json'), 'unreadable', 'EBUSY')
    }, ['Try Again', 'Try Again'])
    await expect(opened).resolves.toBe(true)
    expect(asked.map((options) => options.buttons)).toEqual([['Try Again', 'Quit'], ['Try Again', 'Quit']])
    expect(asked[0]!.detail).toContain('EBUSY')
    expect(asked[0]!.detail).not.toContain(directory)
  })

  it('leaves the file alone when MDE is quit instead, also by closing the question', async () => {
    const file = join(directory, 'mde.db')
    await fs.writeFile(file, '{broken')
    const { opened, asked } = open(() => openDatabase(file), ['Quit'])
    await expect(opened).resolves.toBe(false)
    expect(asked[0]!.buttons![asked[0]!.cancelId!]).toBe('Quit')
    expect(await fs.readdir(directory)).toEqual(['mde.db'])
    expect(await fs.readFile(file, 'utf8')).toBe('{broken')
  })

  it('starts over a damaged file only when told to, and keeps it under another name', async () => {
    const file = join(directory, 'mde.db')
    await fs.writeFile(file, '{broken')
    let db: Database | undefined
    await expect(open(() => { db = openDatabase(file) }, ['Start Over']).opened).resolves.toBe(true)
    expect(db!.setting('quit')).toBeUndefined()
    db!.close()
    expect(await fs.readFile(`${file}.damaged-5`, 'utf8')).toBe('{broken')
  })

  it('sets the changes SQLite had not put into a damaged file aside with it, so a new one does not get them', async () => {
    const file = join(directory, 'mde.db')
    await fs.writeFile(file, 'damaged')
    await fs.writeFile(`${file}-wal`, 'changes')
    let calls = 0
    await expect(open(() => { if ((calls += 1) === 1) throw new StoredFileError(file, 'damaged') }, ['Start Over']).opened).resolves.toBe(true)
    expect((await fs.readdir(directory)).sort()).toEqual(['mde.db.damaged-5', 'mde.db.damaged-5-wal'])
  })

  it('can only quit over data of a newer MDE, which this one could not keep whole', async () => {
    const { opened, asked } = open(async () => { throw new StoredFileError(join(directory, 'mde.db'), 'newer') }, ['Quit'])
    await expect(opened).resolves.toBe(false)
    expect(asked[0]!.buttons).toEqual(['Quit'])
    expect(asked[0]!.detail).toContain('saved by a newer version of MDE')
  })

  it('says that an update failed, and never offers to start over then', async () => {
    const { opened, asked } = open(async () => { throw new StoredFileError(join(directory, 'mde.db'), 'outdated', 'database or disk is full, 13') }, ['Quit'])
    await expect(opened).resolves.toBe(false)
    expect(asked[0]!.buttons).toEqual(['Try Again', 'Quit'])
    expect(asked[0]!.detail).toContain('MDE could not update mde.db for this version (database or disk is full, 13). Nothing was changed.')
    expect(asked[0]!.detail).not.toContain('Another program')
  })

  it('does not hide any other failure', async () => {
    await expect(open(async () => { throw new Error('a bug') }, []).opened).rejects.toThrow('a bug')
  })
})
