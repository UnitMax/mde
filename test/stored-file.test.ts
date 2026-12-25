import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { MessageBoxOptions } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { InboxThread, Session } from '../src/shared/types'
import { BrowserHistory } from '../src/main/browser-history'
import { InboxAsideHistory } from '../src/main/inbox/asides'
import { InboxDraftStore } from '../src/main/inbox/drafts'
import { ReviewHistory, type ReviewRecord } from '../src/main/inbox/review-history'
import { InboxStore } from '../src/main/inbox/store'
import { ToolReviewerSettingsStore } from '../src/main/inbox/tool-reviewer-settings'
import { TerminalDirectoryStore, TERMINAL_DIRECTORIES_FILE } from '../src/main/pty/directories'
import { openStore, parseStoredObject, readStoredText, StoredFileError } from '../src/main/store/stored-file'
import { createTodoProject, initWorkspaceStore, loadWorkspace } from '../src/main/store/workspace'

let directory: string
beforeEach(async () => { directory = await fs.mkdtemp(join(tmpdir(), 'mde-stored-')) })
afterEach(async () => {
  vi.restoreAllMocks()
  await fs.rm(directory, { recursive: true, force: true })
})

const failure = (code: string): Error => Object.assign(new Error(code), { code })
/** Refuses every read of the file called `name`, which itself stays as it is. */
function refuse(name: string, code = 'EIO'): { mockRestore(): void } {
  const read = fs.readFile
  return vi.spyOn(fs, 'readFile').mockImplementation(((path: string, ...rest: []) =>
    String(path).endsWith(name) ? Promise.reject(failure(code)) : read(path, ...rest)) as typeof fs.readFile)
}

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
  const open = (load: () => Promise<unknown>, answers: string[]) => {
    const asked: MessageBoxOptions[] = []
    const opened = openStore({
      name: 'your Inbox', startingOver: 'The Inbox is then empty.', load, now: () => 5,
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
    const file = join(directory, 'inbox.json')
    await fs.writeFile(file, '{broken')
    const { opened, asked } = open(() => new InboxStore(file).load(), ['Quit'])
    await expect(opened).resolves.toBe(false)
    expect(asked[0]!.buttons![asked[0]!.cancelId!]).toBe('Quit')
    expect(await fs.readdir(directory)).toEqual(['inbox.json'])
    expect(await fs.readFile(file, 'utf8')).toBe('{broken')
  })

  it('starts over a damaged file only when told to, and keeps it under another name', async () => {
    const file = join(directory, 'inbox.json')
    await fs.writeFile(file, '{broken')
    const store = new InboxStore(file)
    await expect(open(() => store.load(), ['Start Over']).opened).resolves.toBe(true)
    expect(store.list()).toEqual([])
    expect(await fs.readFile(`${file}.damaged-5`, 'utf8')).toBe('{broken')
  })

  it('does not hide any other failure', async () => {
    await expect(open(async () => { throw new Error('a bug') }, []).opened).rejects.toThrow('a bug')
  })
})

describe('a file that cannot be read for a moment', () => {
  const thread: InboxThread = {
    id: 'ses_one', folderId: 'fld_app', title: 'One', directory: '/home/me/app', target: { kind: 'native' }, branch: 'main',
    status: 'completed', createdAt: 1, lastActivityAt: 2, readAt: 2, archived: false,
  }

  it('costs the Inbox neither its threads nor their drafts, files and side questions', async () => {
    const start = async (load = true) => {
      const inbox = new InboxStore(join(directory, 'inbox.json'))
      const exists = (id: string): boolean => Boolean(inbox.get(id))
      if (load) await inbox.load()
      return {
        inbox,
        drafts: new InboxDraftStore(join(directory, 'inbox-drafts'), undefined, (key) => !key.startsWith('thread:') || exists(key.slice('thread:'.length))),
        asides: new InboxAsideHistory(join(directory, 'inbox-asides.json'), exists),
      }
    }
    const first = await start()
    first.inbox.put(thread)
    await first.inbox.flush()
    await first.drafts.text('thread:ses_one', 'Not sent yet')
    await first.drafts.add('thread:ses_one', 'a.txt', 'text/plain', new Uint8Array([1, 2]))
    await first.asides.add('ses_one', 'Why?', 'Because.')
    await first.asides.flush()

    const refused = refuse('inbox.json')
    const blocked = await start(false)
    // Loading fails, so MDE asks and goes no further; it used to go on with no threads and save that.
    await expect(blocked.inbox.load()).rejects.toMatchObject({ reason: 'unreadable' })
    await blocked.inbox.flush()
    refused.mockRestore()

    const next = await start()
    expect(next.inbox.list().map((item) => item.id)).toEqual(['ses_one'])
    expect(await next.drafts.get('thread:ses_one')).toMatchObject({ text: 'Not sent yet', attachments: [{ name: 'a.txt' }] })
    expect(await next.asides.list('ses_one')).toHaveLength(1)
  })

  it('costs To Do nothing, and the next call reads it', async () => {
    initWorkspaceStore(directory)
    await createTodoProject({ name: 'Kept' })
    initWorkspaceStore(directory)
    const refused = refuse('workspace.json')
    await expect(loadWorkspace()).rejects.toMatchObject({ reason: 'unreadable' })
    await expect(createTodoProject({ name: 'New' })).rejects.toMatchObject({ reason: 'unreadable' })
    refused.mockRestore()
    expect((await loadWorkspace()).todoProjects.map((project) => project.name)).toEqual(['Kept'])
  })

  it('refuses a damaged To Do file, and takes one from before To Do had tasks', async () => {
    const file = join(directory, 'workspace.json')
    initWorkspaceStore(directory)
    await fs.writeFile(file, '{"todoProjects":')
    await expect(loadWorkspace()).rejects.toMatchObject({ reason: 'damaged' })
    await fs.writeFile(file, '{"sessions":[]}')
    await expect(loadWorkspace()).resolves.toEqual({ todoProjects: [], todoTasks: [] })
  })

  it('costs the side questions nothing: this run keeps its own in memory', async () => {
    const file = join(directory, 'inbox-asides.json')
    const before = new InboxAsideHistory(file)
    await before.add('ses_one', 'Why?', 'Because.')
    await before.flush()
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const refused = refuse('inbox-asides.json')
    const history = new InboxAsideHistory(file)
    await history.add('ses_one', 'And now?', 'Now this.')
    await history.remove('ses_two')
    await history.flush()
    expect((await history.list('ses_one')).map((entry) => entry.question)).toEqual(['And now?'])
    refused.mockRestore()
    expect((await new InboxAsideHistory(file).list('ses_one')).map((entry) => entry.question)).toEqual(['Why?'])
  })

  it('costs a thread none of its review decisions, and still deletes them with the thread', async () => {
    const decision = (callId: string): ReviewRecord => ({ callId, by: 'you', decision: 'once', at: 1 })
    const folder = join(directory, 'inbox-reviews')
    const before = new ReviewHistory(folder)
    await before.add('ses_one', decision('prt_1'))
    await before.flush()
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const refused = refuse('ses_one.json')
    const history = new ReviewHistory(folder)
    await history.add('ses_one', decision('prt_2'))
    await history.add('ses_two', decision('prt_3'))
    await history.flush()
    refused.mockRestore()
    const next = new ReviewHistory(folder)
    expect((await next.list('ses_one')).map((item) => item.callId)).toEqual(['prt_1'])
    // Another thread's decisions are saved as ever.
    expect((await next.list('ses_two')).map((item) => item.callId)).toEqual(['prt_3'])
    await history.remove('ses_one')
    expect(await fs.readdir(folder)).toEqual(['ses_two.json'])
  })

  it('costs the terminal none of its directories', async () => {
    const session: Session = { id: 'inbox-terminal', name: 'Terminal', kind: 'native', createdAt: '' }
    const before = new TerminalDirectoryStore()
    await before.configure(directory)
    before.remember('pane-a', session, join(directory, 'a'))
    await before.flush()
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const refused = refuse(TERMINAL_DIRECTORIES_FILE)
    const store = new TerminalDirectoryStore()
    await store.configure(directory)
    store.remember('pane-b', session, join(directory, 'b'))
    await store.flush()
    expect(store.get('pane-b', session)).toBe(join(directory, 'b'))
    refused.mockRestore()
    const next = new TerminalDirectoryStore()
    await next.configure(directory)
    expect(next.get('pane-a', session)).toBe(join(directory, 'a'))
  })

  it('costs the browser history nothing, and clearing it still deletes the file', async () => {
    const file = join(directory, 'browser-history.json')
    const before = new BrowserHistory(file)
    await before.load()
    before.visit('http://localhost:3000/', 'App')
    await before.flush()
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const refused = refuse('browser-history.json')
    const history = new BrowserHistory(file)
    await history.load()
    history.visit('http://localhost:4000/', 'Docs')
    await history.flush()
    refused.mockRestore()
    const next = new BrowserHistory(file)
    await next.load()
    expect(next.list().map((entry) => entry.title)).toEqual(['App'])

    await history.clear()
    await expect(fs.stat(file)).rejects.toMatchObject({ code: 'ENOENT' })
    // Nothing is left to protect, so what comes next is saved again.
    history.visit('http://localhost:5000/', 'New')
    await history.flush()
    await next.load()
    expect(next.list().map((entry) => entry.title)).toEqual(['New'])
  })

  it('costs the tool reviewer neither its key nor its rules: reading, saving and reviewing fail until it can be read', async () => {
    const file = join(directory, 'tool-reviewer.json')
    const cipher = { available: () => true, encrypt: (text: string) => Buffer.from(text), decrypt: (data: Buffer) => data.toString() }
    const settings = { baseUrl: 'https://r.example/v1', model: 'm', askMediumRisk: true }
    await new ToolReviewerSettingsStore(file, cipher).save({ ...settings, key: 'sk-1' })
    const refused = refuse('tool-reviewer.json')
    const store = new ToolReviewerSettingsStore(file, cipher)
    await expect(store.get()).rejects.toThrow('could not read tool-reviewer.json')
    await expect(store.endpoint()).rejects.toMatchObject({ reason: 'unreadable' })
    await expect(store.save({ ...settings, model: 'other' })).rejects.toMatchObject({ reason: 'unreadable' })
    refused.mockRestore()
    await expect(store.endpoint()).resolves.toMatchObject({ model: 'm', key: 'sk-1' })
  })
})
