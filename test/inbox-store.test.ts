import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { InboxThread } from '../src/shared/types'
import type { InboxFolder } from '../src/shared/types'
import {
  INBOX_MAX_FOLDERS,
  INBOX_MAX_THREADS,
  INBOX_MAX_WORKTREE_FOLDERS,
  InboxStore,
  normalizeInboxFile,
  normalizeInboxFolders,
  validateComposer,
  validateInboxFolder,
  validateInboxThread
} from '../src/main/inbox/store'

const directories: string[] = []

async function temporaryDirectory(): Promise<string> {
  const directory = await fs.mkdtemp(join(tmpdir(), 'mde-inbox-test-'))
  directories.push(directory)
  return directory
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })))
})

function thread(overrides: Partial<InboxThread> = {}): InboxThread {
  return {
    id: 'ses_one',
    title: 'Fix login',
    directory: '/home/me/app',
    target: { kind: 'wsl', distro: 'Ubuntu-24.04' },
    branch: 'main',
    model: { id: 'model-1', providerId: 'provider-1' },
    status: 'completed',
    createdAt: 100,
    lastActivityAt: 200,
    readAt: 0,
    archived: false,
    folderId: 'fld_one',
    ...overrides
  }
}

describe('inbox thread validation', () => {
  it('persists custom names and safely ignores invalid optional overrides', async () => {
    const path = join(await temporaryDirectory(), 'inbox.json')
    const store = new InboxStore(path)
    store.put(thread({ customTitle: 'My task' }))
    await store.flush()
    const reloaded = new InboxStore(path)
    await reloaded.load()
    expect(reloaded.get('ses_one')).toEqual(thread({ customTitle: 'My task' }))
    for (const customTitle of ['', 'x'.repeat(513), 'a\nb', 42]) {
      expect(validateInboxThread({ ...thread(), customTitle })).toEqual(thread())
    }
  })

  it('drops a thread saved as a Terminal chat, a kind that is gone', async () => {
    const path = join(await temporaryDirectory(), 'inbox.json')
    const store = new InboxStore(path)
    store.put({ ...thread(), mode: 'terminal' } as InboxThread)
    store.put(thread({ id: 'ses_legacy' }))
    await store.flush()
    const reloaded = new InboxStore(path)
    await reloaded.load()
    expect(reloaded.get('ses_one')).toBeUndefined()
    expect(reloaded.get('ses_legacy')).toEqual(thread({ id: 'ses_legacy' }))
    expect(validateInboxThread({ ...thread(), mode: 'gui' })).toEqual(thread())
  })

  it('keeps a well-formed thread and drops unknown fields', () => {
    expect(validateInboxThread({ ...thread(), prompt: 'private' })).toEqual(thread())
    expect(validateInboxThread(thread({ status: 'attention', attentionReason: 'question' })))
      .toMatchObject({ status: 'attention', attentionReason: 'question' })
    expect(validateInboxThread(thread({ branch: null, model: undefined })))
      .toMatchObject({ branch: null })
  })

  it('keeps a thread\'s permission mode, and drops one it does not know', () => {
    expect(validateInboxThread(thread({ permissionMode: 'read-only' }))).toEqual(thread({ permissionMode: 'read-only' }))
    // The default mode is the absence of one; OpenCode keeps the rules, so a bad mark only costs the chip its label.
    for (const permissionMode of ['default', 'yolo', 5, null, [{ action: '*', resource: '*', effect: 'allow' }]]) {
      expect(validateInboxThread({ ...thread(), permissionMode })).toEqual(thread())
    }
  })

  it('keeps the thread a fork came from, and drops a pointer that is not a thread', () => {
    expect(validateInboxThread(thread({ forkedFrom: 'ses_origin' }))).toEqual(thread({ forkedFrom: 'ses_origin' }))
    const worktree = { repository: '/home/me/app', root: '/home/me/.mde/worktrees/app-abc/1a2b3c4d', branch: 'mde/1a2b3c4d', base: 'origin/main' }
    expect(validateInboxThread(thread({ worktree }))).toEqual(thread({ worktree }))
    expect(validateInboxThread({ ...thread({ worktree }), worktree: { ...worktree, extra: 'dropped' } })).toEqual(thread({ worktree }))
    // A thread kept after its worktree was deleted stays read only; the mark means nothing without a worktree.
    expect(validateInboxThread(thread({ worktree, worktreeRemovedAt: 5 }))).toEqual(thread({ worktree, worktreeRemovedAt: 5 }))
    expect(validateInboxThread({ ...thread({ worktree }), worktreeRemovedAt: 'soon' })).toEqual(thread({ worktree }))
    expect(validateInboxThread({ ...thread(), worktreeRemovedAt: 5 })).toEqual(thread())
    // A bad worktree record costs the thread its worktree, never the thread.
    for (const bad of ['x', null, [], {}, { ...worktree, root: '' }, { ...worktree, branch: 5 }, { ...worktree, base: 'a\nb' }, { ...worktree, repository: 'x'.repeat(5000) }]) {
      expect(validateInboxThread({ ...thread(), worktree: bad })).toEqual(thread())
    }
    for (const forkedFrom of ['fld_one', '../x', 5, null, '']) {
      expect(validateInboxThread({ ...thread(), forkedFrom })).toEqual(thread())
    }
  })

  it('keeps the mark of a thread an agent started, with or without its parent', () => {
    expect(validateInboxThread(thread({ spawnedBy: { threadId: 'ses_parent' } }))).toEqual(thread({ spawnedBy: { threadId: 'ses_parent' } }))
    expect(validateInboxThread(thread({ spawnedBy: {} }))).toEqual(thread({ spawnedBy: {} }))
    // A parent pointer that is not a thread is dropped; the thread stays marked.
    expect(validateInboxThread({ ...thread(), spawnedBy: { threadId: '../x' } })).toEqual(thread({ spawnedBy: {} }))
    for (const spawnedBy of ['ses_parent', 5, null, []]) {
      expect(validateInboxThread({ ...thread(), spawnedBy })).toEqual(thread())
    }
  })

  it('rejects malformed threads', () => {
    for (const bad of [
      thread({ id: 'not-a-session' }),
      thread({ title: '   ' }),
      thread({ title: 'bad\u0007title' }),
      thread({ directory: '' }),
      thread({ target: { kind: 'wsl', distro: '../escape' } }),
      thread({ status: 'unknown' as never }),
      thread({ status: 'attention' }),
      thread({ status: 'completed', attentionReason: 'permission' }),
      thread({ lastActivityAt: Number.NaN }),
      thread({ readAt: -1 }),
      thread({ archived: 'no' as never }),
      thread({ model: { id: '', providerId: 'provider' } }),
      null,
      []
    ]) {
      expect(validateInboxThread(bad)).toBeNull()
    }
  })

  it('keeps boolean pins and treats missing or malformed pins as unpinned without losing the thread', () => {
    for (const pinned of [true, false]) {
      expect(validateInboxThread(thread({ pinned }))).toEqual(thread({ pinned }))
    }
    for (const pinned of [undefined, null, 'true', 1, {}]) {
      expect(validateInboxThread({ ...thread(), pinned })).toEqual(thread())
    }
  })

  it('normalizes the file: drops bad and duplicate records, settles working threads, sorts and caps', () => {
    const threads = normalizeInboxFile({
      version: 1,
      threads: [
        thread({ id: 'ses_old', lastActivityAt: 100 }),
        thread({ id: 'ses_busy', status: 'working', lastActivityAt: 300, workingSince: 250 }),
        thread({ id: 'ses_old', title: 'Duplicate', lastActivityAt: 900 }),
        { id: 'broken' }
      ]
    })
    expect(threads.map((item) => [item.id, item.status])).toEqual([
      ['ses_busy', 'idle'],
      ['ses_old', 'completed']
    ])
    expect(threads.every((item) => !('workingSince' in item))).toBe(true)
    expect(normalizeInboxFile({ threads: 'nope' })).toEqual([])
    expect(normalizeInboxFile(null)).toEqual([])

    const many = Array.from({ length: INBOX_MAX_THREADS + 5 }, (_, index) =>
      thread({ id: `ses_${index}`, lastActivityAt: index }))
    const capped = normalizeInboxFile({ threads: many })
    expect(capped).toHaveLength(INBOX_MAX_THREADS)
    expect(capped[0]?.id).toBe(`ses_${INBOX_MAX_THREADS + 4}`)
  })
})

describe('inbox store', () => {
  it('starts empty without a file or with invalid JSON', async () => {
    const directory = await temporaryDirectory()
    const store = new InboxStore(join(directory, 'inbox.json'))
    await store.load()
    expect(store.list()).toEqual([])

    await fs.writeFile(join(directory, 'inbox.json'), '{not json')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await store.load()
    expect(store.list()).toEqual([])
    warn.mockRestore()
  })

  it('debounces writes and saves atomically in the stored order', async () => {
    const directory = await temporaryDirectory()
    const file = join(directory, 'inbox.json')
    const writeFile = vi.fn(async () => {})
    const store = new InboxStore(file, { writeFile, writeDelayMs: 60_000 })
    store.put(thread({ id: 'ses_a', lastActivityAt: 1 }))
    store.put(thread({ id: 'ses_b', lastActivityAt: 2 }))
    expect(writeFile).not.toHaveBeenCalled()
    await store.flush()
    expect(writeFile).toHaveBeenCalledTimes(1)
    expect(writeFile).toHaveBeenCalledWith(file, {
      version: 1,
      threads: [expect.objectContaining({ id: 'ses_b' }), expect.objectContaining({ id: 'ses_a' })],
      folders: [],
      composer: {}
    })
    await store.flush()
    expect(writeFile).toHaveBeenCalledTimes(1)
  })

  it('round-trips through the real file and leaves no temporary files behind', async () => {
    const directory = await temporaryDirectory()
    const file = join(directory, 'inbox.json')
    const store = new InboxStore(file)
    store.put(thread({ pinned: true }))
    store.put(thread({ id: 'ses_two', status: 'working', lastActivityAt: 50 }))
    expect(store.remove('ses_missing')).toBe(false)
    await store.flush()
    expect(await fs.readdir(directory)).toEqual(['inbox.json'])

    const reloaded = new InboxStore(file)
    await reloaded.load()
    expect(reloaded.list()).toEqual([thread({ pinned: true }), thread({ id: 'ses_two', status: 'idle', lastActivityAt: 50 })])
  })

  it('reports no eviction for threads left out while loading', async () => {
    const many = Array.from({ length: INBOX_MAX_THREADS + 1 }, (_, index) => thread({ id: `ses_${index}`, lastActivityAt: index }))
    let source = JSON.stringify({ version: 1, threads: many })
    const store = new InboxStore('/unused', { readFile: async () => source, writeFile: async () => {} })
    const evicted = vi.fn()
    store.onEvicted(evicted)
    await store.load()
    expect(store.list()).toHaveLength(INBOX_MAX_THREADS)
    source = '{not json'
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await store.load()
    warn.mockRestore()
    expect(store.list()).toEqual([])
    expect(evicted).not.toHaveBeenCalled()
  })

  it('drops the oldest threads beyond the cap', () => {
    const store = new InboxStore('/unused', { writeFile: async () => {}, writeDelayMs: 60_000 })
    const evicted: string[] = []
    store.onEvicted((id) => {
      expect(store.get(id)).toBeUndefined()
      evicted.push(id)
    })
    for (let index = 0; index < INBOX_MAX_THREADS; index += 1) {
      store.put(thread({ id: `ses_${index}`, lastActivityAt: index + 1 }))
    }
    // Neither a change to a thread nor a delete is an eviction.
    store.put(thread({ id: 'ses_1', title: 'Renamed', lastActivityAt: 2 }))
    store.remove('ses_2')
    store.put(thread({ id: 'ses_2', lastActivityAt: 3 }))
    expect(evicted).toEqual([])
    store.put(thread({ id: `ses_${INBOX_MAX_THREADS}`, lastActivityAt: INBOX_MAX_THREADS + 1 }))
    expect(evicted).toEqual(['ses_0'])
    expect(store.list()).toHaveLength(INBOX_MAX_THREADS)
    expect(store.get('ses_0')).toBeUndefined()
    void store.flush()
  })
})

function folder(overrides: Partial<InboxFolder> = {}): InboxFolder {
  return {
    id: 'fld_one',
    name: 'app',
    directory: '/home/me/app',
    target: { kind: 'wsl', distro: 'Ubuntu-24.04' },
    createdAt: 1,
    lastUsedAt: 2,
    ...overrides
  }
}

describe('inbox folders', () => {
  it('validates folders and composer choices', () => {
    expect(validateInboxFolder({ ...folder(), extra: true })).toEqual(folder())
    for (const bad of [
      folder({ id: 'one' }),
      folder({ id: 'fld_../x' }),
      folder({ name: '' }),
      folder({ directory: 'x'.repeat(5000) }),
      folder({ target: { kind: 'wsl', distro: '' } }),
      folder({ lastUsedAt: -1 })
    ]) {
      expect(validateInboxFolder(bad)).toBeNull()
    }
    expect(validateComposer({ folderId: 'fld_one', agent: 'plan', model: { id: 'm', providerId: 'p' }, other: 1 }))
      .toEqual({ folderId: 'fld_one', agent: 'plan', model: { id: 'm', providerId: 'p' } })
    expect(validateComposer({ agent: 'plan', sandbox: { agent: 'build', model: { id: 'b', providerId: 'q' }, other: 1 } }))
      .toEqual({ agent: 'plan', sandbox: { agent: 'build', model: { id: 'b', providerId: 'q' } } })
    expect(validateComposer({ agent: 'plan', sandbox: { agent: '', model: 'x' } })).toEqual({ agent: 'plan' })
    expect(validateComposer({ agent: 'plan', sandbox: [] })).toEqual({ agent: 'plan' })
    expect(validateComposer({ folderId: 'nope', agent: '../x', model: { id: '' } })).toEqual({})
    expect(validateComposer(null)).toEqual({})
  })

  describe('project icons', () => {
    it('keeps a built-in icon with its tint and an emoji, and leaves out anything else', () => {
      for (const icon of [
        { kind: 'symbol', id: 'rocket' },
        { kind: 'symbol', id: 'rocket', color: 'blue' },
        { kind: 'emoji', emoji: '🚀' },
        { kind: 'emoji', emoji: '👩‍💻' },
      ] as const) {
        expect(validateInboxFolder(folder({ icon }))).toEqual(folder({ icon }))
      }
      // Extra fields on the icon are dropped, the folder itself is not.
      expect(validateInboxFolder({ ...folder(), icon: { kind: 'symbol', id: 'bug', extra: 1 } })).toEqual(folder({ icon: { kind: 'symbol', id: 'bug' } }))
      // A bad icon costs the folder its picture, not its place in the Inbox.
      for (const bad of [
        { kind: 'symbol', id: 'nope' },
        { kind: 'symbol', id: 'bug', color: '#ff0000' },
        { kind: 'emoji', emoji: 'text' },
        { kind: 'emoji', emoji: '🚀🚀' },
        { kind: 'image', data: 'data:image/png;base64,AAAA' },
        'bug',
        7,
        [],
        null,
      ]) {
        const loaded = validateInboxFolder({ ...folder(), icon: bad })
        expect(loaded).toEqual(folder())
        expect(loaded).not.toHaveProperty('icon')
      }
    })

    it('saves the icon and reads it back from the file', async () => {
      const directory = await temporaryDirectory()
      const file = join(directory, 'inbox.json')
      const store = new InboxStore(file, { writeDelayMs: 60_000 })
      store.putFolder(folder({ icon: { kind: 'symbol', id: 'database', color: 'orange' } }))
      store.putFolder(folder({ id: 'fld_two', name: 'docs', directory: '/home/me/docs', icon: { kind: 'emoji', emoji: '📚' } }))
      store.putFolder(folder({ id: 'fld_three', name: 'plain', directory: '/home/me/plain' }))
      await store.flush()
      const reloaded = new InboxStore(file)
      await reloaded.load()
      expect(reloaded.folder('fld_one')?.icon).toEqual({ kind: 'symbol', id: 'database', color: 'orange' })
      expect(reloaded.folder('fld_two')?.icon).toEqual({ kind: 'emoji', emoji: '📚' })
      expect(reloaded.folder('fld_three')).not.toHaveProperty('icon')
    })
  })

  describe('worktree folders', () => {
    const worktree = { repository: '/home/me/app', root: '/home/me/.mde/worktrees/app-abc/1a2b3c4d', branch: 'mde/1a2b3c4d', base: 'origin/main' }

    it('keeps the worktree record of a folder, and drops a malformed one without losing the folder', () => {
      const tree = folder({ id: 'fld_tree', directory: worktree.root, worktree })
      expect(validateInboxFolder({ ...tree, worktree: { ...worktree, extra: 1 } })).toEqual(tree)
      for (const bad of [{ ...worktree, branch: '' }, { ...worktree, root: 7 }, { repository: '/home/me/app' }, 'worktree', [], null]) {
        expect(validateInboxFolder({ ...tree, worktree: bad })).toEqual(folder({ id: 'fld_tree', directory: worktree.root }))
      }
      expect(validateInboxFolder(folder())).not.toHaveProperty('worktree')
    })

    it('limits worktree folders on their own, so they cannot push real folders out', () => {
      const real = Array.from({ length: INBOX_MAX_FOLDERS }, (_, index) => folder({ id: `fld_real${index}`, lastUsedAt: index }))
      const trees = Array.from({ length: INBOX_MAX_WORKTREE_FOLDERS + 5 }, (_, index) =>
        folder({ id: `fld_tree${index}`, name: `tree ${index}`, lastUsedAt: 10_000 + index, worktree }))
      const kept = normalizeInboxFolders({ version: 1, folders: [...real, ...trees] })
      expect(kept.filter((item) => !item.worktree)).toHaveLength(INBOX_MAX_FOLDERS)
      expect(kept.filter((item) => item.worktree)).toHaveLength(INBOX_MAX_WORKTREE_FOLDERS)
      // The worktree folders that go are the least recently used ones.
      expect(kept.some((item) => item.id === 'fld_tree0')).toBe(false)
      expect(kept.some((item) => item.id === `fld_tree${INBOX_MAX_WORKTREE_FOLDERS + 4}`)).toBe(true)

      const store = new InboxStore('/unused', { writeFile: async () => {}, writeDelayMs: 60_000 })
      for (const item of [...real, ...trees]) store.putFolder(item)
      expect(store.folders().filter((item) => !item.worktree)).toHaveLength(INBOX_MAX_FOLDERS)
      expect(store.folders().filter((item) => item.worktree)).toHaveLength(INBOX_MAX_WORKTREE_FOLDERS)
      expect(store.folder('fld_real0')).toBeDefined()
      expect(store.folder('fld_tree0')).toBeUndefined()
    })
  })

  it('requires a valid folder', () => {
    expect(validateInboxThread(thread({ folderId: 'fld_two' }))).toMatchObject({ folderId: 'fld_two' })
    expect(validateInboxThread(thread({ folderId: 'one' }))).toBeNull()
    const { folderId: _folderId, ...withoutFolder } = thread()
    expect(validateInboxThread(withoutFolder)).toBeNull()
  })

  it('sorts and caps folders, and reads a file without any', () => {
    expect(normalizeInboxFolders({ version: 1, threads: [] })).toEqual([])
    const many = Array.from({ length: INBOX_MAX_FOLDERS + 3 }, (_, index) =>
      folder({ id: `fld_${index}`, lastUsedAt: index }))
    const folders = normalizeInboxFolders({ version: 1, folders: [...many, folder({ id: 'fld_0', name: 'Duplicate' })] })
    expect(folders).toHaveLength(INBOX_MAX_FOLDERS)
    expect(folders[0]?.id).toBe(`fld_${INBOX_MAX_FOLDERS + 2}`)
  })

  it('round-trips folders and the composer, and forgets a composer folder that was removed', async () => {
    const directory = await temporaryDirectory()
    const file = join(directory, 'inbox.json')
    await fs.writeFile(file, JSON.stringify({ version: 1, threads: [thread()] }))
    const store = new InboxStore(file)
    await store.load()
    expect(store.list()).toEqual([thread()])
    expect(store.folders()).toEqual([])
    store.putFolder(folder())
    store.putFolder(folder({ id: 'fld_two', name: 'api', lastUsedAt: 5 }))
    store.setComposer({ folderId: 'fld_one', agent: 'plan' })
    await store.flush()

    const reloaded = new InboxStore(file)
    await reloaded.load()
    expect(reloaded.folders().map((item) => item.id)).toEqual(['fld_two', 'fld_one'])
    expect(reloaded.composer()).toEqual({ folderId: 'fld_one', agent: 'plan' })
    expect(reloaded.removeFolder('fld_one')).toBe(true)
    expect(reloaded.composer()).toEqual({ agent: 'plan' })
    await reloaded.flush()

    await fs.writeFile(file, JSON.stringify({ version: 1, threads: [], folders: [], composer: { folderId: 'fld_gone' } }))
    await reloaded.load()
    expect(reloaded.composer()).toEqual({})
  })
})

describe('sandbox threads', () => {
  const base = {
    id: 'ses_box', title: 'Boxed', directory: '/workspace', branch: 'mde/sandbox-01234567', status: 'idle',
    createdAt: 1, lastActivityAt: 1, readAt: 1, archived: false, folderId: 'fld_abc',
  }
  it('keeps a sandbox thread with its sandbox', () => {
    const thread = validateInboxThread({ ...base, target: { kind: 'sandbox', sandbox: 'sbx0123456789ab' }, sandbox: { stack: 'rust', branch: 'mde/sandbox-01234567', base: 'main' } })
    expect(thread?.target).toEqual({ kind: 'sandbox', sandbox: 'sbx0123456789ab' })
    expect(thread?.sandbox).toEqual({ stack: 'rust', branch: 'mde/sandbox-01234567', base: 'main' })
  })
  it('drops a sandbox target without its record, a record without the target, and bad sandbox names', () => {
    expect(validateInboxThread({ ...base, target: { kind: 'sandbox', sandbox: 'sbx0123456789ab' } })).toBeNull()
    expect(validateInboxThread({ ...base, target: { kind: 'native' }, sandbox: { stack: 'rust', branch: 'b', base: 'main' } })).toBeNull()
    expect(validateInboxThread({ ...base, target: { kind: 'sandbox', sandbox: '../x' }, sandbox: { stack: 'rust', branch: 'b', base: 'main' } })).toBeNull()
    expect(validateInboxThread({ ...base, target: { kind: 'sandbox', sandbox: 'sbx0123456789ab' }, sandbox: { stack: 'cobol', branch: 'b', base: 'main' } })).toBeNull()
  })
})
