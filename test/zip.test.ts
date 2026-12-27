import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readZip, writeZip, type ZipEntry } from '../src/main/store/import/zip'

let directory = ''
beforeEach(async () => { directory = await fs.mkdtemp(join(tmpdir(), 'mde-zip-')) })
afterEach(async () => { await fs.rm(directory, { recursive: true, force: true }) })

const entry = (name: string, data: Buffer | string): ZipEntry => ({ name, modified: new Date(2026, 11, 25, 13, 45, 30), read: async () => Buffer.from(data) })
const files: [string, Buffer][] = [
  ['inbox.json', Buffer.from(JSON.stringify({ threads: Array.from({ length: 500 }, (_, id) => ({ id, title: 'Überprüfung' })) }))],
  // Does not get smaller, so it is stored as it is.
  ['inbox-drafts/attachments/picture', randomBytes(70_000)],
  ['empty', Buffer.alloc(0)],
  ['Local Storage/leveldb/Grüße.log', Buffer.from('x')],
]
const read = async (path: string): Promise<[string, Buffer][]> => {
  const out: [string, Buffer][] = []
  for await (const { name, data } of readZip(path)) out.push([name, data])
  return out
}

describe('the backup ZIP file', () => {
  it('holds every file as it was, and only its owner can read it', async () => {
    const path = join(directory, 'backup.zip')
    await writeZip(path, files.map(([name, data]) => entry(name, data)))
    expect(await read(path)).toEqual(files)
    expect(await fs.readdir(directory)).toEqual(['backup.zip'])
    if (process.platform !== 'win32') expect((await fs.stat(path)).mode & 0o777).toBe(0o600)
  })

  it('preserves an unrelated partial download beside the chosen ZIP on success and failure', async () => {
    const path = join(directory, 'backup.zip')
    await fs.writeFile(`${path}.part`, 'download')
    await writeZip(path, [entry('a', 'first')])
    await expect(writeZip(path, [{ ...entry('b', ''), read: async () => { throw new Error('busy') } }])).rejects.toThrow('busy')
    expect(await fs.readFile(`${path}.part`, 'utf8')).toBe('download')
    expect((await fs.readdir(directory)).sort()).toEqual(['backup.zip', 'backup.zip.part'])
    expect(await read(path)).toEqual([['a', Buffer.from('first')]])
  })

  it('is one other programs can open', async () => {
    const path = join(directory, 'backup.zip')
    await writeZip(path, files.map(([name, data]) => entry(name, data)))
    const out = join(directory, 'out')
    await fs.mkdir(out)
    if (process.platform === 'win32') execFileSync('powershell.exe', ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${path}' -DestinationPath '${out}'`])
    else {
      try {
        execFileSync('unzip', ['-q', path, '-d', out])
      } catch (error) {
        // Not every system has it.
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
        throw error
      }
    }
    for (const [name, data] of files) expect((await fs.readFile(join(out, ...name.split('/')))).equals(data), name).toBe(true)
  // PowerShell takes its time to start.
  }, 30_000)

  it('leaves nothing behind, and an earlier file alone, when a file cannot be read', async () => {
    const path = join(directory, 'backup.zip')
    await fs.writeFile(path, 'earlier')
    await expect(writeZip(path, [entry('a', 'a'), { ...entry('b', ''), read: async () => { throw new Error('busy') } }])).rejects.toThrow('busy')
    expect(await fs.readdir(directory)).toEqual(['backup.zip'])
    expect(await fs.readFile(path, 'utf8')).toBe('earlier')
  })

  it('notices any damage when it is read', async () => {
    const path = join(directory, 'backup.zip')
    await writeZip(path, files.map(([name, data]) => entry(name, data)))
    const whole = await fs.readFile(path)
    for (const at of [40, 4_000, 60_000, whole.length - 60]) {
      const broken = Buffer.from(whole)
      broken[at]! ^= 0xff
      await fs.writeFile(path, broken)
      // Either it is refused, or what differs is a name or a time and not the contents.
      const result = await read(path).catch((error: Error) => error)
      if (Array.isArray(result)) expect(result.map(([, data]) => data)).toEqual(files.map(([, data]) => data))
      else expect(result.message).toContain('damaged')
    }
    await fs.writeFile(path, whole.subarray(0, whole.length - 100))
    await expect(read(path)).rejects.toThrow('damaged')
  })
})
