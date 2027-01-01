import { InboxAutomations } from '../../src/main/inbox/automations'
import { InboxDraftStore } from '../../src/main/inbox/drafts'
import { ReviewHistory } from '../../src/main/inbox/review-history'
import { InboxStore } from '../../src/main/inbox/store'
import { SideChats } from '../../src/main/inbox/side-chats'
import { ToolReviewerSettingsStore } from '../../src/main/inbox/tool-reviewer-settings'
import { BrowserHistory } from '../../src/main/browser-history'
import { AgentTerminals } from '../../src/main/mcp/agent-terminals'
import { STANDBY_SETTING, standbyPlaces } from '../../src/main/mcp/standby'
import { TerminalDirectoryStore } from '../../src/main/pty/directories'
import { QuitSettingsStore } from '../../src/main/quit/settings'
import { isSandboxRecord, type SandboxRecord } from '../../src/main/sandbox/manager'
import { SandboxSettingsStore } from '../../src/main/sandbox/settings'
import type { Database } from '../../src/main/store/database'
import { StoredList } from '../../src/main/store/stored-list'
import { createTodoProject, createTodoTask, initWorkspaceStore, loadWorkspace, updateTodoTask } from '../../src/main/store/workspace'
import { WindowSettingsStore } from '../../src/main/window-settings'
import { savedZoomFactor, ZOOM_SETTING } from '../../src/main/zoom'
import { SANDBOX_DEFAULT_SETTINGS } from '../../src/shared/sandbox'
import type { InboxThread, Session } from '../../src/shared/types'

/** Stands in for the system's keychain. */
const cipher = { available: () => true, encrypt: (text: string) => Buffer.from(`locked:${text}`), decrypt: (data: Buffer) => data.toString().slice('locked:'.length) }
const session: Session = { id: 'inbox-terminal', name: '', kind: 'wsl', distro: 'Ubuntu', createdAt: '' }
const wsl = { kind: 'wsl', distro: 'Ubuntu' } as const
const threads = ['ses_one', 'ses_two']

const automations = (db: Database): InboxAutomations => new InboxAutomations(db, {
  now: () => 1_000, folderExists: () => true, threadExists: () => true, busy: () => false,
  run: async () => ({ id: 'ses_one' }) as InboxThread, onChanged: () => undefined,
})

/**
 * Fills a new database with something of every kind MDE stores, all of it made up, through the stores themselves.
 * Something new that is stored belongs here and in `readSample`; the samples of earlier releases stay as they are.
 */
export async function fillSample(db: Database): Promise<void> {
  const inbox = new InboxStore(db)
  inbox.putFolder({ id: 'fld_app', name: 'App', directory: '/home/me/app', target: wsl, createdAt: 1, lastUsedAt: 2, icon: { kind: 'emoji', emoji: '🚀' } })
  const thread: InboxThread = {
    id: 'ses_one', title: 'Fix the login', customTitle: 'Login', directory: '/home/me/.mde/worktrees/app/login', target: wsl, branch: 'login',
    model: { id: 'model', providerId: 'provider', variant: 'high' }, status: 'completed', createdAt: 1, lastActivityAt: 9, readAt: 5, archived: false,
    pinned: true, folderId: 'fld_app', forkedFrom: 'ses_two', worktree: { repository: '/home/me/app', root: '/home/me/.mde/worktrees/app/login', branch: 'login', base: 'main' },
    permissionMode: 'reviewed', preview: 'Done — größer ✓',
    links: {
      asks: [{ kind: 'message', id: 'lnk_1', at: 5, threadId: 'ses_two', text: 'Two\nlines', notify: true, always: 'permissions' }, { kind: 'read', id: 'lnk_2', at: 6, threadId: 'ses_two' }],
      reads: ['ses_two'], watches: [{ threadId: 'ses_two', at: 7 }], hops: 2, held: true,
      mail: [
        { kind: 'message', id: 'lnk_3', at: 8, threadId: 'ses_two', title: 'Other', text: 'Go\non', hops: 1 },
        { kind: 'stop', id: 'lnk_4', at: 8, threadId: 'ses_two', title: 'Other', state: 'finished', hops: 0 },
        { kind: 'answer', id: 'lnk_5', at: 8, threadId: 'ses_two', title: 'Other', about: 'read', allowed: true },
      ],
    },
  }
  inbox.put(thread)
  inbox.put({
    id: 'ses_two', title: 'In a sandbox', directory: '/workspace', target: { kind: 'sandbox', sandbox: 'sbx000000000001' }, branch: null, status: 'idle',
    createdAt: 1, lastActivityAt: 3, readAt: 3, archived: true, folderId: 'fld_app', sandbox: { stack: 'base', branch: 'mde/sandbox-1', base: 'main' },
  })
  inbox.setComposer({ folderId: 'fld_app', agent: 'plan', model: { id: 'model', providerId: 'provider' } })

  const drafts = new InboxDraftStore(db, undefined, () => 7)
  await drafts.text('thread:ses_one', 'Not sent yet')
  await drafts.add('thread:ses_one', 'notes.txt', 'text/plain', new Uint8Array([1, 2, 3]))
  await drafts.text('draft:drf_new', 'A new thread', { folderId: 'fld_app', choice: { agent: 'build', worktree: { base: 'main' } } })
  await drafts.save()
  const sideChats = new SideChats(db, () => 5)
  sideChats.add('ses_one', { chatId: 'chat_1', question: 'Why?', answer: 'Because.', messageId: 'msg_1', sourceId: 'msg_0' })
  sideChats.add('ses_one', { chatId: 'chat_1', question: 'And then?', answer: 'Nothing.', messageId: 'msg_2' })
  const reviews = new ReviewHistory(db)
  reviews.add('ses_one', { callId: 'prt_1', by: 'model', decision: 'once', reason: 'Only reads', model: 'reviewer', at: 5, ms: 20 })
  reviews.add('ses_one', { callId: 'prt_2', by: 'you', decision: 'reject', at: 6 })
  const scheduled = automations(db)
  const automation = scheduled.save({ name: 'Morning check', folderId: 'fld_app', text: 'Check the build', agent: 'build', model: { id: 'model', providerId: 'provider' }, worktree: { base: 'main' }, schedule: { kind: 'daily', time: 540, days: [1, 5] } })
  // A run, for the history.
  await scheduled.runNow(automation.id)

  initWorkspaceStore(db)
  const project = await createTodoProject({ name: 'Roadmap' })
  await createTodoTask({ todoProjectId: project.id, columnId: 'todo', title: 'First', description: 'With\nlines' })
  const second = await createTodoTask({ todoProjectId: project.id, columnId: 'todo', title: 'Second', description: '' })
  await updateTodoTask({ id: second.id, patch: { columnId: 'done' } })

  new StoredList<SandboxRecord>(db, 'sandbox').save([{
    id: 'sbx000000000001', host: wsl, stack: 'base', folderId: 'fld_app', repository: '/home/me/app', prefix: '', base: 'main', seedCommit: 'a'.repeat(40),
    branch: 'mde/sandbox-1', createdAt: 1, agentImage: 'agent', proxyImage: 'proxy', allow: [], password: 'made-up',
    parts: { gate: 'gate', web: 'web', model: 'model', link: 'link', agent: 'agent' },
  }])
  const directories = new TerminalDirectoryStore()
  directories.configure(db)
  directories.remember('pane', session, '/home/me/app')
  let visited = 0
  const pages = new BrowserHistory(db, () => ++visited)
  pages.visit('http://localhost:3000/', 'Old')
  pages.visit('http://localhost:4000/', 'New')

  await new QuitSettingsStore(db).save({ openCode: 'keep' })
  const reviewer = new ToolReviewerSettingsStore(db, cipher)
  await reviewer.save({ ...await reviewer.get(), baseUrl: 'https://reviewer.example/v1', model: 'reviewer', key: 'made-up-key' })
  await new SandboxSettingsStore(db, cipher).save({ ...SANDBOX_DEFAULT_SETTINGS, endpoints: [{ id: 'one', name: 'One', baseUrl: 'https://models.example/v1', models: [{ id: 'model', name: 'Model' }], key: 'made-up-key' }], upstream: null })
  await new AgentTerminals(db).setSettings({ commands: 'run' })
  db.saveSetting('thread-messages', { messages: 'send' })
  db.saveSetting(STANDBY_SETTING, { places: [{ target: wsl, directory: '/home/me/app' }] })
  db.saveSetting('browser', { enabled: true, webrtc: false, allowedHosts: ['staging.example'] })
  db.saveSetting('voice-model', '/home/me/model.gguf')
  db.saveSetting(ZOOM_SETTING, 1.2)
  const window = new WindowSettingsStore(db)
  window.save('mde.inbox-previews', 'on')
  window.save('mde.terminal-settings', '{"theme":"neutral-light"}')
}

/** All that the stores find in a database, as plain JSON. */
export async function readSample(db: Database): Promise<Record<string, unknown>> {
  const inbox = new InboxStore(db)
  inbox.load()
  const drafts = new InboxDraftStore(db)
  const own = await drafts.get('thread:ses_one')
  const scheduled = automations(db)
  scheduled.load()
  initWorkspaceStore(db)
  const directories = new TerminalDirectoryStore()
  directories.configure(db)
  const reviewer = new ToolReviewerSettingsStore(db, cipher)
  const sandboxes = new SandboxSettingsStore(db, cipher)
  return JSON.parse(JSON.stringify({
    threads: inbox.list(),
    folders: inbox.folders(),
    composer: inbox.composer(),
    draft: own,
    attachment: [...await drafts.bytes('thread:ses_one', own.attachments[0]!.id)],
    newThreads: await drafts.list(),
    // What 0.3.0 called them; the samples of releases keep the name.
    asides: threads.map((id) => new SideChats(db).list(id)),
    reviews: threads.map((id) => new ReviewHistory(db).list(id)),
    automations: scheduled.list(),
    todo: await loadWorkspace(),
    sandboxes: new StoredList<SandboxRecord>(db, 'sandbox').load((values) => values.filter(isSandboxRecord)),
    directory: directories.get('pane', session),
    pages: new BrowserHistory(db).list(),
    settings: {
      quit: await new QuitSettingsStore(db).get(),
      reviewer: { ...await reviewer.get(), ...await reviewer.endpoint() },
      sandbox: { ...await sandboxes.get(), secrets: await sandboxes.secrets() },
      terminals: await new AgentTerminals(db).settings(),
      threadMessages: db.setting('thread-messages'),
      standby: standbyPlaces(db.setting(STANDBY_SETTING)),
      browser: db.setting('browser'),
      voiceModel: db.setting('voice-model'),
      zoom: savedZoomFactor(db.setting(ZOOM_SETTING)),
    },
    window: new WindowSettingsStore(db).all(),
  })) as Record<string, unknown>
}
