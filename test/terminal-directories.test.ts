import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Session } from '../src/shared/types'
import { inboxTerminalSession } from '../src/shared/inbox-terminal'
import { TerminalDirectoryStore } from '../src/main/pty/directories'
import type { Database } from '../src/main/store/database'
import { memoryDatabase } from './helpers/database'

const session: Session = {
  id: 'inbox-terminal', name: 'Terminal', kind: 'native', createdAt: '',
}
/** An absolute path on whatever system runs the tests. */
const directory = join(tmpdir(), 'mde-terminal-directories')
let db: Database
beforeEach(() => { db = memoryDatabase() })

function open(): TerminalDirectoryStore {
  const store = new TerminalDirectoryStore()
  store.configure(db)
  return store
}

describe('saved terminal directories', () => {
  it('restores separate pane directories across application runs', () => {
    const first = open()
    first.remember('pane-a', session, join(directory, 'folder with spaces'))
    first.remember('pane-b', session, join(directory, 'other'))
    first.remember('pane-a', session, join(directory, 'most recent'))

    const nextRun = open()
    expect(nextRun.get('pane-a', session)).toBe(join(directory, 'most recent'))
    expect(nextRun.get('pane-b', session)).toBe(join(directory, 'other'))
    expect(nextRun.get('new-pane', session)).toBeUndefined()
    const stored = db.get<{ data: string }>('SELECT data FROM terminal_directory')!
    expect(Object.keys(JSON.parse(stored.data)).sort()).toEqual(['directory', 'kind', 'sessionId', 'terminalId'])
  })

  it('keeps the shared Inbox terminal directory under its stable identity', () => {
    const inbox = inboxTerminalSession('darwin', [])!
    const pane = `${inbox.id}:tab:default:pane:1`
    const store = open()
    store.remember(pane, inbox, directory)
    expect(open().get(pane, inboxTerminalSession('darwin', [])!)).toBe(directory)
  })

  it('does not share directories between owners, native targets or WSL distros', () => {
    const store = open()
    const wsl = { ...session, kind: 'wsl' as const, distro: 'Ubuntu-24.04' }
    store.remember('pane', wsl, '/home/me/project')
    expect(store.get('pane', wsl)).toBe('/home/me/project')
    expect(store.get('pane', { ...wsl, id: 'other-session' })).toBeUndefined()
    expect(store.get('pane', { ...wsl, distro: 'Debian' })).toBeUndefined()
    expect(store.get('pane', session)).toBeUndefined()
  })

  it('forgets removed panes and sessions even when their terminals are not running', () => {
    const store = open()
    store.remember('pane-a', session, directory)
    store.remember('pane-b', session, directory)
    store.forget('pane-a')
    store.forgetSession(session.id)
    const nextRun = open()
    expect(nextRun.get('pane-a', session)).toBeUndefined()
    expect(nextRun.get('pane-b', session)).toBeUndefined()
  })

  it('drops the folders of the workspace sessions MDE used to have', () => {
    const other = { ...session, id: 'session-1' }
    const store = open()
    store.remember('old', other, directory)
    store.remember('pane', session, directory)
    const nextRun = open()
    expect(nextRun.get('old', other)).toBeUndefined()
    expect(nextRun.get('pane', session)).toBe(directory)
  })

  it('ignores corrupt records and never treats relative or control-containing paths as saved directories', () => {
    const entry = { terminalId: 'pane', sessionId: session.id, kind: 'native', directory }
    for (const [index, value] of [
      null, { ...entry, terminalId: 'relative', directory: '../relative' },
      { ...entry, terminalId: 'control', directory: '/tmp/line\nfeed' },
      { ...entry, terminalId: 'x'.repeat(2049) }, entry,
    ].entries()) db.run('INSERT INTO terminal_directory VALUES (?, ?)', `row-${index}`, JSON.stringify(value))
    db.run('INSERT INTO terminal_directory VALUES (?, ?)', 'broken', '{')
    const store = open()
    expect(store.get('pane', session)).toBe(directory)
    expect(store.get('relative', session)).toBeUndefined()
    expect(store.get('control', session)).toBeUndefined()
  })
})
