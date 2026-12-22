import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { promises as realFs } from 'node:fs'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DropPtyFile } from '../src/shared/ipc'
import type { DirectoryContext } from '../src/shared/types'

const wslMock = vi.hoisted(() => ({
  runWslCommand: vi.fn(),
  toWsl: vi.fn()
}))

const fsMock = vi.hoisted(() => ({ stat: vi.fn() }))

vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>()
  return { ...actual, stat: fsMock.stat }
})

vi.mock('../src/main/wsl/distros', async () => {
  const actual = await vi.importActual<typeof import('../src/main/wsl/distros')>(
    '../src/main/wsl/distros'
  )
  return { ...actual, runWslCommand: wslMock.runWslCommand }
})

vi.mock('../src/main/wsl/paths', async () => {
  const actual = await vi.importActual<typeof import('../src/main/wsl/paths')>(
    '../src/main/wsl/paths'
  )
  return { ...actual, toWsl: wslMock.toWsl }
})

import {
  fileUriToNativePath,
  fileTreeDropFile,
  formatAgentDrop,
  formatTerminalDrop,
  isSafeDroppedPath,
  isShellInertPath,
  resolveTerminalDrop,
} from '../src/main/pty/drop'
import {
  FILE_TREE_DROP_TYPE,
  readFileTreeDrop,
  fileDropUris,
  isFileDrop,
  terminalDropMode,
  terminalDropNotice,
  terminalDropQuotingNotice
} from '../src/renderer/terminal/drop'

function session(overrides: Partial<DirectoryContext> = {}): DirectoryContext {
  return {
    id: 'session-1',
    name: 'App',
    kind: 'native',
    path: '/tmp',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  }
}

function droppedFile(nativePath?: string, name = 'image.png'): DropPtyFile {
  return { name, ...(nativePath ? { nativePath } : {}) }
}

/**
 * The terminals there are: a shell in WSL on Windows, which takes Windows paths translated, and a native one on Linux and
 * macOS. Both are tested on every system, with the paths and answers of the one they are about.
 */
const TERMINALS = [
  {
    where: 'WSL on Windows',
    platform: 'win32',
    target: { kind: 'wsl', distro: 'Ubuntu-24.04', path: '/home/me' },
    dropped: (name: string) => `C:\\Users\\Me\\${name}`,
    pasted: (name: string) => `/mnt/c/Users/Me/${name}`,
  },
  {
    where: 'a native terminal',
    platform: 'linux',
    target: { kind: 'native', path: '/home/me' },
    dropped: (name: string) => `/home/me/${name}`,
    pasted: (name: string) => `/home/me/${name}`,
  },
] as const

/** Every dropped file exists, wherever the terminal looks for it. */
function dropsExist(): void {
  fsMock.stat.mockResolvedValue({})
  wslMock.toWsl.mockImplementation(async (_distro: string, path: string) => path.replace('C:', '/mnt/c').replaceAll('\\', '/'))
  wslMock.runWslCommand.mockResolvedValue({ stdout: '', stderr: '', code: 0 })
}

describe('terminal file drops', () => {
  beforeEach(() => {
    wslMock.runWslCommand.mockReset()
    wslMock.toWsl.mockReset()
    fsMock.stat.mockReset().mockImplementation(realFs.stat)
  })

  it('formats POSIX paths with safe single-quote escaping', () => {
    expect(
      formatTerminalDrop(['/tmp/My Screenshot.png', "/tmp/it's.png"])
    ).toBe("'/tmp/My Screenshot.png' '/tmp/it'\\''s.png' ")
  })

  it('keeps agent-TUI paths separate', () => {
    expect(
      formatAgentDrop(['/mnt/c/Users/TestUser/My Image.png', '/tmp/other.png'])
    ).toEqual({
      insertions: ['/mnt/c/Users/TestUser/My Image.png ', '/tmp/other.png '],
      quotedForSafety: 0
    })
  })

  it('classifies which paths a shell would act on', () => {
    expect(isShellInertPath('/tmp/My Screenshot.png')).toBe(true)
    // Ordinary non-ASCII names must not be dragged into the quoted path.
    expect(isShellInertPath('/tmp/Berichte/Übersicht 2026.pdf')).toBe(true)
    expect(isShellInertPath('/tmp/写真.png')).toBe(true)

    for (const hostile of [
      '/tmp/a$(touch sentinel).png',
      '/tmp/a`touch sentinel`.png',
      '/tmp/a;touch sentinel.png',
      '/tmp/a|touch sentinel.png',
      '/tmp/a&touch sentinel.png',
      '/tmp/a>sentinel.png',
      "/tmp/it's.png",
      '/tmp/a\\b.png'
    ]) {
      expect(isShellInertPath(hostile)).toBe(false)
    }
  })

  it('quotes an agent-TUI drop the shell would act on, and only that one', () => {
    // The pane says TUI, but terminal output controls that state, so the
    // hostile name still has to land inert.
    expect(
      formatAgentDrop(['/tmp/plain.png', '/tmp/a$(touch sentinel).png'])
    ).toEqual({
      insertions: ["/tmp/plain.png ", "'/tmp/a$(touch sentinel).png' "],
      quotedForSafety: 1
    })
  })

  it('rejects control characters before they reach a shell', () => {
    expect(isSafeDroppedPath('/tmp/normal.png')).toBe(true)
    expect(isSafeDroppedPath('/tmp/line\nfeed.png')).toBe(false)
    expect(isSafeDroppedPath('/tmp/escape\u001b.png')).toBe(false)
  })

  it('identifies file drags without claiming other drag payloads', () => {
    const makeTransfer = (types: string[], kinds: string[] = []): Pick<DataTransfer, 'types' | 'items'> => ({
      types,
      items: {
        length: kinds.length,
        ...Object.fromEntries(kinds.map((kind, index) => [index, { kind }]))
      } as unknown as DataTransferItemList
    })

    expect(isFileDrop(makeTransfer(['text/plain']))).toBe(false)
    expect(isFileDrop(makeTransfer(['Files']))).toBe(true)
    expect(isFileDrop(makeTransfer([FILE_TREE_DROP_TYPE]))).toBe(true)
    expect(isFileDrop(makeTransfer(['text/plain'], ['file']))).toBe(true)
  })

  it('reads tree drops and ignores malformed payloads', () => {
    const transfer = (value: string) => ({ getData: () => value })
    expect(readFileTreeDrop(transfer('invalid'))).toBeNull()
    expect(readFileTreeDrop(transfer('null'))).toBeNull()
    expect(readFileTreeDrop(transfer('{"sessionId":1,"path":"src"}'))).toBeNull()
    expect(readFileTreeDrop(transfer('{"sessionId":"source","path":""}'))).toBeNull()
    expect(readFileTreeDrop(transfer('{"sessionId":"source","path":"src/My File.ts"}')))
      .toEqual({ sessionId: 'source', path: 'src/My File.ts' })
  })

  it('resolves tree paths from their source root on native hosts', async () => {
    await expect(fileTreeDropFile(session({ path: '/tmp/project' }), 'src/My File.ts', 'linux'))
      .resolves.toEqual({ name: 'My File.ts', nativePath: '/tmp/project/src/My File.ts' })
    await expect(fileTreeDropFile(session({ path: 'C:\\Projects\\App' }), 'src/My File.ts', 'win32'))
      .resolves.toEqual({ name: 'My File.ts', nativePath: 'C:\\Projects\\App\\src\\My File.ts' })
  })

  it.each(['../outside', '/tmp/outside', 'src/../../outside', 'src\\file', 'src/line\nfeed', '']) (
    'rejects invalid tree path %j', async (path) => {
      await expect(fileTreeDropFile(session(), path, 'linux')).rejects.toThrow('Invalid tree entry path.')
    }
  )

  it('pastes a tree folder into a terminal with a different root', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'mde-tree-drop-'))
    try {
      const descriptor = await fileTreeDropFile(session({ path: tmpdir() }), basename(directory), process.platform)
      await expect(resolveTerminalDrop(session({ path: '/different/root' }), process.platform, [descriptor], 'shell'))
        .resolves.toEqual({ insertions: [`'${directory}' `], acceptedCount: 1, rejections: [] })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('keeps WSL tree origins for same-distro conversion and cross-distro rejection', async () => {
    const source = session({ kind: 'wsl', distro: 'Ubuntu-24.04', path: '/home/me/app' })
    const descriptor = await fileTreeDropFile(source, 'src/My Folder', 'win32')
    expect(descriptor.nativePath).toBe('\\\\wsl.localhost\\Ubuntu-24.04\\home\\me\\app\\src\\My Folder')
    wslMock.runWslCommand.mockResolvedValue({ stdout: '', stderr: '', code: 0 })
    await expect(resolveTerminalDrop(source, 'win32', [descriptor], 'shell')).resolves.toEqual({
      insertions: ["'/home/me/app/src/My Folder' "], acceptedCount: 1, rejections: [],
    })
    await expect(resolveTerminalDrop({ ...source, distro: 'Debian' }, 'win32', [descriptor], 'shell'))
      .resolves.toEqual({
        insertions: [], acceptedCount: 0,
        rejections: [{ name: 'My Folder', code: 'wrong-distro', distro: 'Debian' }],
      })
  })

  it('extracts only file URLs from a URI-list payload', () => {
    expect(fileDropUris('# comment\nfile:///tmp/My%20Image.png\nhttps://example.com')).toEqual([
      'file:///tmp/My%20Image.png'
    ])
  })

  it('maps agent buffer state to the drop mode', () => {
    expect(terminalDropMode('alternate')).toBe('tui')
    expect(terminalDropMode('normal')).toBe('shell')
  })

  it('explains why a path was quoted in an agent pane', () => {
    expect(terminalDropQuotingNotice(1)).toContain('One path was quoted')
    expect(terminalDropQuotingNotice(3)).toContain('3 paths were quoted')
  })

  it('explains drop rejection causes without exposing paths', () => {
    expect(
      terminalDropNotice([
        { name: 'screenshot.png', code: 'translation-failed', distro: 'Ubuntu-24.04' }
      ])
    ).toContain('could not translate')
    expect(
      terminalDropNotice([
        { name: 'screenshot.png', code: 'inaccessible', distro: 'Ubuntu-24.04' }
      ])
    ).not.toContain('/mnt/')
  })

  it('converts file URLs for Windows and POSIX hosts', () => {
    expect(fileUriToNativePath('file:///C:/Users/TestUser/My%20Image.png', 'win32')).toBe(
      'C:\\Users\\TestUser\\My Image.png'
    )
    expect(fileUriToNativePath('file:///Users/test-user/My%20Image.png', 'darwin')).toBe(
      '/Users/test-user/My Image.png'
    )
    expect(fileUriToNativePath('https://example.com/image.png', 'win32')).toBeNull()
  })

  it('resolves a file URL when Electron did not expose a native path', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'mde-drop-url-'))
    try {
      await expect(
        resolveTerminalDrop(
          session({ path: directory }),
          process.platform,
          [{ name: 'folder', fileUri: pathToFileURL(directory).toString() }],
          'shell'
        )
      ).resolves.toEqual({
        insertions: [`'${directory}' `],
        acceptedCount: 1,
        rejections: []
      })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it.each(TERMINALS)('does not paste a live command when a spoofed pane claims to be a TUI: $where', async ({ platform, target, dropped, pasted }) => {
    // Terminal output can enter the alternate screen and never leave it, so a
    // real shell prompt can be drawing in a pane mde classifies as a TUI. A
    // dropped filename from a cloned repository must stay inert there.
    dropsExist()
    const hostile = 'a$(touch sentinel).png'
    await expect(
      resolveTerminalDrop(
        session(target),
        platform,
        [droppedFile(dropped('plain.png'), 'plain.png'), droppedFile(dropped(hostile), hostile)],
        'tui'
      )
    ).resolves.toEqual({
      insertions: [`${pasted('plain.png')} `, `'${pasted(hostile)}' `],
      acceptedCount: 2,
      rejections: [],
      quotedForSafety: 1
    })
  })

  it.each(TERMINALS)('leaves an ordinary agent-TUI drop unquoted: $where', async ({ platform, target, dropped, pasted }) => {
    dropsExist()
    const name = 'My Screenshot.png'
    await expect(
      resolveTerminalDrop(session(target), platform, [droppedFile(dropped(name), name)], 'tui')
    ).resolves.toEqual({
      insertions: [`${pasted(name)} `],
      acceptedCount: 1,
      rejections: []
    })
  })

  it('translates an accessible Windows drop into the active WSL distro', async () => {
    wslMock.toWsl.mockResolvedValue('/mnt/c/Users/me/image.png')
    wslMock.runWslCommand.mockResolvedValue({ stdout: '', stderr: '', code: 0 })

    const result = await resolveTerminalDrop(
      session({ kind: 'wsl', distro: 'Ubuntu-24.04', path: '/home/me' }),
      'win32',
      [droppedFile(String.raw`C:\Users\me\image.png`)],
      'tui'
    )

    expect(result).toEqual({
      insertions: ['/mnt/c/Users/me/image.png '],
      acceptedCount: 1,
      rejections: []
    })
    expect(wslMock.runWslCommand).toHaveBeenCalledWith(
      'Ubuntu-24.04',
      ['test', '-e', '/mnt/c/Users/me/image.png']
    )
  })

  it('rejects drops from a different WSL distro', async () => {
    const result = await resolveTerminalDrop(
      session({ kind: 'wsl', distro: 'Ubuntu-24.04', path: '/home/me' }),
      'win32',
      [droppedFile('\\\\wsl.localhost\\Debian\\home\\me\\image.png')],
      'tui'
    )

    expect(result).toEqual({
      insertions: [],
      acceptedCount: 0,
      rejections: [{ name: 'image.png', code: 'wrong-distro', distro: 'Ubuntu-24.04' }]
    })
    expect(wslMock.runWslCommand).not.toHaveBeenCalled()
  })

  it('reports a WSL translation failure separately from an inaccessible file', async () => {
    wslMock.toWsl.mockResolvedValue(null)

    await expect(
      resolveTerminalDrop(
        session({ kind: 'wsl', distro: 'Ubuntu-24.04', path: '/home/me' }),
        'win32',
        [droppedFile(String.raw`C:\Users\me\image.png`)],
        'tui'
      )
    ).resolves.toEqual({
      insertions: [],
      acceptedCount: 0,
      rejections: [{ name: 'image.png', code: 'translation-failed', distro: 'Ubuntu-24.04' }]
    })
    expect(wslMock.runWslCommand).not.toHaveBeenCalled()
  })

  it('reports a file that WSL cannot see as inaccessible', async () => {
    wslMock.toWsl.mockResolvedValue('/mnt/c/Users/me/missing.png')
    wslMock.runWslCommand.mockResolvedValue({ stdout: '', stderr: '', code: 1 })

    await expect(
      resolveTerminalDrop(
        session({ kind: 'wsl', distro: 'Ubuntu-24.04', path: '/home/me' }),
        'win32',
        [droppedFile(String.raw`C:\Users\me\missing.png`)],
        'tui'
      )
    ).resolves.toEqual({
      insertions: [],
      acceptedCount: 0,
      rejections: [{ name: 'image.png', code: 'inaccessible', distro: 'Ubuntu-24.04' }]
    })
  })

  it('reports an unresolved native path', async () => {
    await expect(
      resolveTerminalDrop(session(), 'linux', [droppedFile()], 'shell')
    ).resolves.toEqual({
      insertions: [],
      acceptedCount: 0,
      rejections: [{ name: 'image.png', code: 'path-unresolved' }]
    })
  })
})
