import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { listCommandFolder, readCommandFolderFile, type CommandFolder } from '../src/main/files/tree'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

/** The commands run here, as they would in a container: argv straight to the program, text back. */
function folder(): { root: string; folder: CommandFolder } {
  const base = mkdtempSync(join(tmpdir(), 'mde-command-folder-'))
  dirs.push(base)
  const root = join(base, 'project')
  mkdirSync(join(root, 'src'), { recursive: true })
  mkdirSync(join(root, '.git'))
  writeFileSync(join(root, 'src', 'main.py'), 'print("hi")\n')
  writeFileSync(join(root, 'data.bin'), Buffer.from([1, 2, 0, 3]))
  writeFileSync(join(base, 'secret.txt'), 'outside')
  symlinkSync(join(base, 'secret.txt'), join(root, 'link.txt'))
  return {
    root,
    folder: {
      root,
      run: (argv, options) => new Promise((resolve) => {
        execFile(argv[0]!, argv.slice(1), { encoding: 'utf8', maxBuffer: options?.maxBuffer ?? 1024 * 1024 }, (error, stdout, stderr) => {
          resolve({ stdout, stderr, code: error ? (typeof error.code === 'number' ? error.code : 1) : 0 })
        })
      }),
    },
  }
}

// These run the container's GNU utilities and /proc/self/fd checks directly on the test host.
describe.runIf(process.platform === 'linux')('files of a folder reached through commands (a sandbox)', () => {
  it('lists a folder without .git, and refuses paths that leave it', async () => {
    const { folder: place } = folder()
    const listing = await listCommandFolder(place, '')
    expect(listing.entries).toEqual([
      { name: 'src', kind: 'directory' },
      { name: 'data.bin', kind: 'file' },
      { name: 'link.txt', kind: 'symlink' },
    ])
    expect((await listCommandFolder(place, 'src')).entries).toEqual([{ name: 'main.py', kind: 'file' }])
    await expect(listCommandFolder(place, '../')).rejects.toThrow(/Invalid/)
  })

  it('reads text, marks binary files, and refuses a link out of the folder', async () => {
    const { folder: place } = folder()
    expect(await readCommandFolderFile(place, 'src/main.py')).toEqual({ path: 'src/main.py', content: 'print("hi")\n', size: 12, binary: false, tooLarge: false })
    expect(await readCommandFolderFile(place, 'data.bin')).toMatchObject({ binary: true, content: null, size: 4 })
    await expect(readCommandFolderFile(place, 'link.txt')).rejects.toThrow(/outside/)
    await expect(readCommandFolderFile(place, 'src')).rejects.toThrow(/Not a file/)
    await expect(readCommandFolderFile(place, '../secret.txt')).rejects.toThrow(/Invalid/)
  })
})
