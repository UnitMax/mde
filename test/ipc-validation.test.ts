import { describe, expect, it } from 'vitest'
import { IpcChannels } from '../src/shared/ipc'
import { assertIpcPayload, IPC_LIMITS, ipcPayloadValidators, type IpcChannel } from '../src/main/ipc-validation'
import { WINDOW_SETTING_LIMIT } from '../src/shared/window-settings'

const palette = { foreground: '#ffffff', background: '#000000' }
const size = { cols: 80, rows: 24 }
const ensure = { terminalId: 'pane', sessionId: 'session', palette, size }
const terminalId = { terminalId: 'pane' }
const model = { id: 'model-1', providerId: 'provider-1' }

/** Explicit legitimate fixtures prevent an exhaustive registry that rejects normal use. */
const configDraft = {
  permissions: [{ action: 'shell', resource: 'git push *', effect: 'deny' }],
  customProviders: [{
    id: 'local', name: 'Local', baseUrl: 'http://localhost:8080/v1', apiKeyEnv: 'LOCAL_KEY',
    models: [{ id: 'qwen', name: 'Qwen', context: 32000, output: null, tools: true, imageInput: false }],
  }],
  disabledProviders: ['opencode'],
}

const validPayloads = {
  [IpcChannels.chatBackgroundStop]: { threadId: 'ses_one', taskId: 'job_server' },
  [IpcChannels.chatStopSubagent]: { threadId: 'ses_one', sessionId: 'ses_child' },
  [IpcChannels.chatBackground]: { threadId: 'ses_one' },
  [IpcChannels.voiceModel]: 'current',
  [IpcChannels.voiceGpuStatus]: undefined,
  [IpcChannels.voiceDevices]: undefined,
  [IpcChannels.voiceStart]: { device: '', backend: 'auto', language: '', idle: '5' },
  [IpcChannels.voiceLevel]: undefined,
  [IpcChannels.voiceStop]: undefined,
  [IpcChannels.voiceCancel]: undefined,
  [IpcChannels.appInfo]: undefined,
  [IpcChannels.platformInfo]: undefined,
  [IpcChannels.workspaceList]: undefined,
  [IpcChannels.todoProjectsCreate]: { name: 'Tasks' },
  [IpcChannels.todoProjectsUpdate]: { id: 'project', patch: { name: 'New' } },
  [IpcChannels.todoProjectsRemove]: 'project',
  [IpcChannels.todoTasksCreate]: { todoProjectId: 'project', columnId: 'todo', title: 'Task', description: '# Notes\n\nText' },
  [IpcChannels.todoTasksUpdate]: { id: 'task', patch: { description: '', threadId: 'ses_1', draftId: null } },
  [IpcChannels.todoTasksMove]: { id: 'task', columnId: 'done', beforeId: null },
  [IpcChannels.todoTasksRemove]: 'task',
  [IpcChannels.ptyEnsure]: ensure,
  [IpcChannels.ptyConfigureInbox]: { distro: 'Debian' },
  [IpcChannels.ptyRestart]: ensure,
  [IpcChannels.ptyWrite]: { terminalId: 'pane', data: '\x03\x1b[A\r\n' },
  [IpcChannels.ptyResize]: { terminalId: 'pane', size },
  [IpcChannels.ptyPalette]: { terminalId: 'pane', palette },
  [IpcChannels.ptyDispose]: 'pane',
  [IpcChannels.ptyStatuses]: undefined,
  [IpcChannels.ptyDirectories]: undefined,
  [IpcChannels.ptyStartInFolder]: { terminalId: 'session:tab:t:pane:p', sessionId: 'session', folder: { sessionId: 'ses_thread', path: 'src' } },
  [IpcChannels.ptyDropFiles]: { terminalId: 'pane', files: [{ name: 'test.txt', nativePath: '/tmp/test.txt' }], mode: 'shell', treeEntry: undefined },
  [IpcChannels.clipboardWriteText]: 'copied\ntext',
  [IpcChannels.clipboardWriteImage]: new Uint8Array([0x89, 0x50]),
  [IpcChannels.clipboardPaste]: undefined,
  [IpcChannels.wslAvailable]: undefined,
  [IpcChannels.wslDistros]: undefined,
  [IpcChannels.wslResourcesWatch]: { enabled: true },
  [IpcChannels.pathBrowse]: undefined,
  [IpcChannels.pathResolve]: { kind: 'wsl', distro: undefined, rawPath: '' },
  [IpcChannels.pathValidate]: { kind: 'native', path: 'C:\\src\\project' },
  [IpcChannels.pathListWslDirectories]: { distro: 'Ubuntu-24.04', path: '/home/me', hidden: true },
  [IpcChannels.pathRevealTerminal]: 'pane',
  [IpcChannels.pathOpenTerminalInVsCode]: 'pane',
  [IpcChannels.pathRevealInbox]: 'ses_thread',
  [IpcChannels.pathOpenInboxInVsCode]: 'fld_1234',
  [IpcChannels.pathRevealTreeFolder]: { sessionId: 'ses_one', path: 'src/lib' },
  [IpcChannels.gitTerminalInfo]: terminalId,
  [IpcChannels.filesList]: { sessionId: 'session', path: '' },
  [IpcChannels.filesRead]: { sessionId: 'session', path: 'src/file.ts' },
  [IpcChannels.filesImage]: { sessionId: 'session', path: 'assets/icon.png' },
  [IpcChannels.inboxList]: undefined,
  [IpcChannels.inboxSetRead]: { id: 'ses_thread', read: true },
  [IpcChannels.inboxSetArchived]: { id: 'ses_thread', archived: false },
  [IpcChannels.inboxSetPinned]: { id: 'ses_thread', pinned: true },
  [IpcChannels.inboxPreviews]: { enabled: true, ids: ['ses_thread', 'ses_other'] },
  [IpcChannels.inboxSetSnoozed]: { id: 'ses_thread', until: 1_800_000_000_000 },
  [IpcChannels.inboxSetCustomTitle]: { id: 'ses_thread', customTitle: 'My task' },
  [IpcChannels.inboxRemove]: { id: 'ses_thread' },
  [IpcChannels.inboxFolders]: undefined,
  [IpcChannels.inboxFoldersAdd]: { kind: 'wsl', distro: 'Ubuntu-24.04', path: '/home/me/app' },
  [IpcChannels.inboxFoldersUpdate]: { id: 'fld_1234', name: 'App', icon: { kind: 'symbol', id: 'rocket', color: 'blue' } },
  [IpcChannels.inboxFoldersRemove]: { id: 'fld_1234' },
  [IpcChannels.inboxComposerSet]: { folderId: 'fld_1234', agent: 'plan', model },
  [IpcChannels.inboxGitInfo]: { folderId: 'fld_1234' },
  [IpcChannels.inboxFolderStatus]: { folderId: 'fld_1234' },
  [IpcChannels.inboxWorktrees]: undefined,
  [IpcChannels.inboxWorktreeRemove]: { target: { kind: 'wsl', distro: 'Ubuntu' }, root: '/home/me/.mde/worktrees/app-1234/abcd1234', force: true, deleteBranch: false },
  [IpcChannels.chatConfigure]: { executable: 'opencode' },
  [IpcChannels.chatOptions]: { folderId: 'fld_1234' },
  [IpcChannels.chatDraft]: { key: 'thread:ses_one', action: 'load' },
  [IpcChannels.chatImage]: { kind: 'tool', threadId: 'ses_one', messageId: 'msg_one', partId: 'call-1', index: 1 },
  [IpcChannels.chatDrafts]: undefined,
  [IpcChannels.chatCreate]: { folderId: 'fld_1234', text: 'Fix the login\n\tplease', agent: 'build', model },
  [IpcChannels.inboxChangeDiff]: { threadId: 'ses_thread', path: 'src/app.ts' },
  [IpcChannels.gitGraph]: { threadId: 'ses_thread', limit: 400, scope: 'all' },
  [IpcChannels.gitCommit]: { terminalId: 'session-1:tab:tab-1:pane:pane-1', hash: 'a'.repeat(40) },
  [IpcChannels.gitFetch]: { threadId: 'ses_thread' },
  [IpcChannels.gitChanges]: { terminalId: 'session-1:tab:tab-1:pane:pane-1' },
  [IpcChannels.gitChangeDiff]: { terminalId: 'session-1:tab:tab-1:pane:pane-1', path: 'src/a.ts' },
  [IpcChannels.gitCommitDiff]: { threadId: 'ses_thread', hash: 'b'.repeat(40), path: 'src/a.ts' },
  [IpcChannels.inboxChanges]: { threadId: 'ses_thread', details: true },
  [IpcChannels.chatMessages]: { threadId: 'ses_thread', cursor: 'eyJpZCI6Im1zZyJ9' },
  [IpcChannels.chatSearch]: { query: 'login redirect', only: ['ses_thread'] },
  [IpcChannels.chatFiles]: { folderId: 'fld_1234', query: 'src/main' },
  [IpcChannels.chatFilesCheck]: { threadId: 'ses_thread', paths: ['src/main.ts'] },
  [IpcChannels.chatSend]: { threadId: 'ses_thread', text: 'Next step', agent: 'plan', model },
  [IpcChannels.chatInterrupt]: { threadId: 'ses_thread' },
  [IpcChannels.chatCompact]: { threadId: 'ses_thread' },
  [IpcChannels.chatGoal]: { threadId: 'ses_thread' },
  [IpcChannels.chatGoalSet]: { threadId: 'ses_thread', action: 'set', objective: 'Make the tests pass', agent: 'build', model: { id: 'free-1', providerId: 'opencode' } },
  [IpcChannels.chatRedo]: { threadId: 'ses_thread' },
  [IpcChannels.chatDiscardPending]: { threadId: 'ses_thread', messageId: 'msg_1995ecb990017ppXoSN0T9zH6a' },
  [IpcChannels.chatSetDelivery]: { threadId: 'ses_thread', messageId: 'msg_1995ecb990017ppXoSN0T9zH6a', delivery: 'queue' },
  [IpcChannels.chatSideAsk]: { threadId: 'ses_thread', chatId: 'chat-1', question: 'Why did we pick SQLite?', messageId: 'msg_2', sourceId: 'msg_1' },
  [IpcChannels.chatSideStop]: { threadId: 'ses_thread', chatId: 'chat-1' },
  [IpcChannels.chatSideTurns]: { threadId: 'ses_thread' },
  [IpcChannels.chatSideDelete]: { threadId: 'ses_thread', chatId: 'chat-1' },
  [IpcChannels.chatSuggest]: { threadId: 'ses_thread' },
  [IpcChannels.chatMcp]: { threadId: 'ses_thread' },
  [IpcChannels.chatMcpSet]: { folderId: 'fld_1234', server: 'context 7', enabled: false },
  [IpcChannels.chatUsage]: { folderId: 'fld_1234', since: 1_700_000_000_000, timezone: 'Europe/Berlin' },
  [IpcChannels.chatUsageHistory]: { folderId: 'fld_1234', spans: [{ from: 1_700_000_000_000, to: 1_700_086_400_000 }] },
  [IpcChannels.chatRevert]: { threadId: 'ses_thread', messageId: 'msg_1995ecb990017ppXoSN0T9zH6a', files: false },
  [IpcChannels.chatFork]: { threadId: 'ses_thread', messageId: 'msg_1995ecb990017ppXoSN0T9zH6a' },
  [IpcChannels.chatPermissionMode]: { threadId: 'ses_thread', mode: 'read-only' },
  [IpcChannels.chatRegenerateTitle]: { threadId: 'ses_thread' },
  [IpcChannels.chatRequests]: { threadId: 'ses_thread' },
  [IpcChannels.chatPermissionReply]: { threadId: 'ses_thread', requestId: 'per_1', decision: 'once' },
  [IpcChannels.chatSavedPermissions]: { threadId: 'ses_thread' },
  [IpcChannels.chatSavedPermissionRemove]: { threadId: 'ses_thread', id: 'psv_1' },
  [IpcChannels.chatFormReply]: { threadId: 'ses_thread', formId: 'frm_1', answer: { q0: 'Red', q1: ['a', 'b'], q2: true, q3: 3 } },
  [IpcChannels.chatSubscribe]: { threadId: 'ses_thread' },
  [IpcChannels.chatUnsubscribe]: { threadId: 'ses_thread' },
  [IpcChannels.chatWatchSubagent]: { threadId: 'ses_thread', sessionId: 'ses_child' },
  [IpcChannels.chatUnwatchSubagent]: { threadId: 'ses_thread', sessionId: 'ses_child' },
  [IpcChannels.opencodeConfigRead]: { kind: 'wsl', distro: 'Ubuntu-24.04' },
  [IpcChannels.automationsList]: undefined,
  [IpcChannels.automationsSave]: { folderId: 'fld_app', text: 'Check the build', agent: 'build', model: { id: 'model-1', providerId: 'provider-1' }, schedule: { kind: 'daily', time: 540, days: [1, 2, 3, 4, 5] } },
  [IpcChannels.automationsRemove]: { id: 'aut_one' },
  [IpcChannels.automationsSetEnabled]: { id: 'aut_one', enabled: false },
  [IpcChannels.automationsRun]: { id: 'aut_one' },
  [IpcChannels.mdeMcpStatus]: { kind: 'wsl', distro: 'Ubuntu-24.04' },
  [IpcChannels.mdeMcpInstall]: { kind: 'native' },
  [IpcChannels.mdeMcpRemove]: { kind: 'wsl', distro: 'Ubuntu-24.04' },
  [IpcChannels.mdeMcpTerminalSettings]: undefined,
  [IpcChannels.mdeMcpThreadSettings]: undefined,
  [IpcChannels.mdeMcpSetThreadSettings]: { start: 'never', read: 'ask', messages: 'send', allowedUntil: null },
  [IpcChannels.mdeMcpRevokeThreadReads]: { threadId: 'ses_one', readId: 'ses_two' },
  [IpcChannels.chatDecideThreadAsk]: { threadId: 'ses_one', askId: 'lnk_1', decision: 'allow-hour' },
  [IpcChannels.chatCancelThreadLink]: { threadId: 'ses_one', kind: 'watch', id: 'ses_two' },
  [IpcChannels.mdeMcpSetTerminalSettings]: { commands: 'ask', allowedUntil: null },
  [IpcChannels.quitSettings]: undefined,
  [IpcChannels.quitSettingsSave]: { openCode: 'keep' },
  [IpcChannels.storedData]: undefined,
  [IpcChannels.storedDrafts]: undefined,
  [IpcChannels.storedOpenCode]: undefined,
  [IpcChannels.storedReveal]: undefined,
  [IpcChannels.storedOpenCodeReveal]: { kind: 'wsl', distro: 'Ubuntu-24.04' },
  [IpcChannels.storedSideChatsClear]: undefined,
  [IpcChannels.storedDamagedRemove]: { name: 'mde.db.damaged-1700000000000' },
  [IpcChannels.storedEarlierRemove]: { place: 'roaming' },
  [IpcChannels.toolReviewerSettings]: undefined,
  [IpcChannels.toolReviewerSave]: { baseUrl: 'https://openrouter.ai/api/v1', model: 'vendor/model:free', askMediumRisk: true, key: null },
  [IpcChannels.toolReviewerTest]: { sample: 'curl', askMediumRisk: true },
  [IpcChannels.sandboxSettings]: undefined,
  [IpcChannels.sandboxSave]: {
    endpoints: [{ id: 'models', name: 'Local models', baseUrl: 'https://llm.example/v1', key: null, models: [{ id: 'coder', contextLimit: 32000 }] }],
    allow: [{ host: 'pypi.org', port: 443 }],
    deny: [],
    upstream: { url: 'http://proxy.example:3128', username: '', bypass: ['*.example'] },
    ca: '',
    images: { base: { base: 'debian:bookworm-slim', python: 'python:3.12', node: 'node:22', rust: 'rust:1', java: 'eclipse-temurin:21-jdk' }, buildProxy: '', buildNoProxy: '', aptMirror: '', npmRegistry: '', pipIndex: '', mavenMirror: '' },
    recipes: [{ id: 'go', name: 'Go', image: 'golang:1-bookworm', packages: ['make'], env: [{ name: 'GOPROXY', value: 'https://proxy.example' }], files: [{ path: '/home/agent/.netrc-free/config', content: 'a = 1\n\tb = 2\n' }] }],
    askSeconds: 60,
    uploadLimitMb: 0,
    memoryMb: 4096,
    cpus: 2,
  },
  [IpcChannels.sandboxAvailability]: { folderId: 'fld_1' },
  [IpcChannels.sandboxState]: { threadId: 'ses_1' },
  [IpcChannels.sandboxDecide]: { threadId: 'ses_1', id: 'c0123456789abcdef', decision: 'sandbox' },
  [IpcChannels.sandboxSetRules]: { threadId: 'ses_1', allow: [{ host: 'example.org', port: 0, private: true }] },
  [IpcChannels.sandboxSetDirectModel]: { threadId: 'ses_1', on: true },
  [IpcChannels.sandboxExport]: { threadId: 'ses_1' },
  [IpcChannels.sandboxStop]: { threadId: 'ses_1' },
  [IpcChannels.sandboxList]: undefined,
  [IpcChannels.sandboxDiskUsage]: { sandboxId: 'sbx0123456789ab' },
  [IpcChannels.sandboxModels]: { sandboxId: 'sbx0123456789ab' },
  [IpcChannels.sandboxUpdateModels]: { sandboxId: 'sbx0123456789ab', restart: false },
  [IpcChannels.sandboxStart]: { sandboxId: 'sbx0123456789ab' },
  [IpcChannels.sandboxRemove]: { sandboxId: 'sbx0123456789ab' },
  [IpcChannels.agentTerminalClaim]: { requestId: 'req-1', terminalId: 'inbox-terminal:tab:default:pane:2', palette },
  [IpcChannels.agentTerminalRefuse]: { requestId: 'req-1', reason: 'The terminal has no room for another pane.' },
  [IpcChannels.agentTerminalDecide]: { terminalId: 'inbox-terminal:tab:default:pane:2', decision: 'run-for-hour' },
  [IpcChannels.terminalReferenceCreate]: { terminalId: 'inbox-terminal:tab:default:pane:pane-2', title: 'Dev server' },
  [IpcChannels.terminalReferenceResolve]: { ref: 'k3m9x2qavw' },
  [IpcChannels.terminalReferenceForget]: { terminalIds: ['inbox-terminal:tab:inbox-terminal:tab:default:pane:pane-1'] },
  [IpcChannels.terminalReadAnswer]: { requestId: 'r1', reading: { title: 'Dev server', directory: null, running: true, totalLines: 2, text: 'a\tb\nc' } },
  [IpcChannels.opencodeConfigPreview]: { kind: 'native', draft: configDraft },
  [IpcChannels.opencodeConfigSave]: { kind: 'wsl', distro: 'Ubuntu-24.04', draft: configDraft, revision: 'a'.repeat(64) },
  [IpcChannels.windowChromeSet]: { color: '#10141b', symbolColor: '#7b8698' },
  [IpcChannels.attentionUpdate]: { indicator: { tone: 'failed', count: 2 }, flash: 'brief' },
  [IpcChannels.attentionBeep]: undefined,
  [IpcChannels.desktopToastsState]: undefined,
  [IpcChannels.desktopToastsUpdate]: { toasts: [{ id: 'toast-3', tone: 'accent', icon: 'approval', label: 'Command waits for approval', title: 'npm test\n  --watch', detail: 'Dev server', duration: 10_000, openable: true, details: { ask: 'Edit files', text: 'Why', code: ['npm test\n  --watch'], changes: { files: 2, additions: 10, deletions: 0 }, duration: '2m', actions: [{ id: 'once', label: 'Allow once', primary: true }], openThread: true, state: 'sending', said: 'Rejected', problem: 'Gone' } }, { id: 'toast-4', tone: 'ok', icon: 'done', label: 'Done', title: 'Fix the build', duration: 6000, leaving: true, openable: false }] },
  [IpcChannels.terminalKeyActive]: { active: true },
  [IpcChannels.inboxComposerKeyActive]: { active: true },
  [IpcChannels.todoKeyActive]: { active: true },
  [IpcChannels.liveWatch]: { active: true },
  [IpcChannels.fileViewerOpen]: { open: true },
  [IpcChannels.shortcutsSet]: { overrides: { 'new-thread': ['Ctrl+Shift+N'], 'toggle-sidebar': [] } },
  [IpcChannels.shortcutsRecording]: { active: true },
  [IpcChannels.windowSettingsSave]: { setting: 'mde.inbox-previews', value: 'on' },
  [IpcChannels.browserState]: undefined,
  [IpcChannels.browserSetEnabled]: { enabled: true },
  [IpcChannels.browserSetWebRTC]: { allowed: false },
  [IpcChannels.browserOpen]: { url: 'http://localhost:5173/' },
  [IpcChannels.browserNewTab]: undefined,
  [IpcChannels.browserNavigate]: { tabId: 'brt_123e4567-e89b-12d3-a456-426614174000', url: 'localhost:3000' },
  [IpcChannels.browserAction]: { tabId: 'brt_123e4567-e89b-12d3-a456-426614174000', action: 'devtools' },
  [IpcChannels.browserSelect]: { tabId: 'brt_123e4567-e89b-12d3-a456-426614174000' },
  [IpcChannels.browserClose]: { tabId: 'brt_123e4567-e89b-12d3-a456-426614174000' },
  [IpcChannels.browserBounds]: { bounds: { x: 900, y: 80.5, width: 360, height: 600 } },
  [IpcChannels.browserAllowHost]: { host: 'staging.example.test' },
  [IpcChannels.browserRemoveHost]: { host: 'staging.example.test' },
  [IpcChannels.browserClearData]: undefined,
  [IpcChannels.browserHistory]: undefined,
} satisfies Record<IpcChannel, unknown>

const channels = Object.values(IpcChannels)

function rejects(channel: IpcChannel, payload: unknown): void {
  expect(() => assertIpcPayload(channel, payload)).toThrow(`Invalid IPC payload for ${channel}.`)
}

describe('IPC payload boundary', () => {
  it('covers every channel exactly once', () => {
    expect(Object.keys(ipcPayloadValidators).sort()).toEqual([...channels].sort())
    expect(Object.keys(validPayloads).sort()).toEqual([...channels].sort())
  })

  it.each(channels)('accepts structured-cloned normal requests on %s', (channel) => {
    expect(() => assertIpcPayload(channel, structuredClone(validPayloads[channel]))).not.toThrow()
  })

  it('fetches for a thread, a terminal or a project folder, and for nothing else', () => {
    expect(() => assertIpcPayload(IpcChannels.gitFetch, { folderId: 'fld_1234' })).not.toThrow()
    expect(() => assertIpcPayload(IpcChannels.gitFetch, { terminalId: 'session-1:tab:tab-1:pane:pane-1' })).not.toThrow()
    rejects(IpcChannels.gitFetch, { folderId: 'ses_thread' })
    rejects(IpcChannels.gitFetch, { folderId: 'fld_1234', threadId: 'ses_thread' })
    rejects(IpcChannels.gitFetch, { folderId: '/home/me/app' })
    // Only the fetch takes a folder: the graph channels still name a thread or a terminal.
    rejects(IpcChannels.gitGraph, { folderId: 'fld_1234', limit: 400, scope: 'all' })
    rejects(IpcChannels.gitGraph, { threadId: 'ses_thread', limit: 400, scope: 'all', threads: 'yes' })
  })

  it('starts a sandbox from a built-in stack or a recipe ID, and nothing else', () => {
    const create = (stack: unknown) => ({ folderId: 'fld_1234', text: 'Hi', agent: 'build', model: validPayloads[IpcChannels.chatCreate].model, sandbox: { base: 'main', stack } })
    expect(() => assertIpcPayload(IpcChannels.chatCreate, create('rust'))).not.toThrow()
    expect(() => assertIpcPayload(IpcChannels.chatCreate, create('custom:java-gradle'))).not.toThrow()
    rejects(IpcChannels.chatCreate, create('custom:../x'))
    rejects(IpcChannels.chatCreate, create('go'))
    const save = validPayloads[IpcChannels.sandboxSave]
    rejects(IpcChannels.sandboxSave, { ...save, recipes: [{ ...save.recipes[0], files: [{ path: '/x', content: 'y'.repeat(64 * 1024 + 1) }] }] })
    rejects(IpcChannels.sandboxSave, { ...save, recipes: [{ ...save.recipes[0], dockerfile: 'RUN x' }] })
  })

  it('takes certificates as the multi-line PEM text they are, with any line endings, but no other control characters', () => {
    const save = validPayloads[IpcChannels.sandboxSave]
    const pem = '-----BEGIN CERTIFICATE-----\nMIIB\tAA==\n-----END CERTIFICATE-----\n'
    expect(() => assertIpcPayload(IpcChannels.sandboxSave, { ...save, ca: pem })).not.toThrow()
    expect(() => assertIpcPayload(IpcChannels.sandboxSave, { ...save, ca: pem.replace(/\n/g, '\r\n') })).not.toThrow()
    rejects(IpcChannels.sandboxSave, { ...save, ca: `${pem}\u0000` })
    rejects(IpcChannels.sandboxSave, { ...save, ca: `${pem}\u001b[31m` })
  })

  it('takes browser tabs by their own IDs, finite bounds and only the known actions', () => {
    const tabId = 'brt_123e4567-e89b-12d3-a456-426614174000'
    expect(() => assertIpcPayload(IpcChannels.browserBounds, { bounds: null })).not.toThrow()
    rejects(IpcChannels.browserBounds, { bounds: { x: Number.NaN, y: 0, width: 10, height: 10 } })
    rejects(IpcChannels.browserBounds, { bounds: { x: 0, y: 0, width: Infinity, height: 10 } })
    rejects(IpcChannels.browserBounds, { bounds: { x: 0, y: 0, width: 10 } })
    rejects(IpcChannels.browserAction, { tabId, action: 'executeJavaScript' })
    rejects(IpcChannels.browserSelect, { tabId: 'ses_thread' })
    rejects(IpcChannels.browserOpen, { url: 'x'.repeat(8193) })
    rejects(IpcChannels.browserOpen, { url: 'http://localhost/\u0000' })
  })

  it('searches the files of a project for Ctrl+P with a flag, and only with a true or false one', () => {
    expect(() => assertIpcPayload(IpcChannels.chatFiles, { threadId: 'ses_thread', query: 'src/app', search: true })).not.toThrow()
    rejects(IpcChannels.chatFiles, { threadId: 'ses_thread', query: 'app', search: 'yes' })
  })

  it.each(channels)('rejects malformed, oversized and prototype-shaped requests on %s', (channel) => {
    for (const value of [null, true, 42, [], new Date(), Object.create({ name: 'Inherited' }),
      JSON.parse('{"__proto__":{"polluted":true}}'), 'x'.repeat(IPC_LIMITS.text + 1)]) {
      rejects(channel, value)
    }
    const normal = validPayloads[channel]
    const extra = normal && typeof normal === 'object' ? { ...normal, unexpected: true } : { unexpected: true }
    rejects(channel, extra)
  })

  it('accepts a distro with an optional path and hidden flag when listing WSL folders', () => {
    const channel = IpcChannels.pathListWslDirectories
    expect(() => assertIpcPayload(channel, { distro: 'Ubuntu-24.04' })).not.toThrow()
    expect(() => assertIpcPayload(channel, { distro: 'Ubuntu-24.04', path: '/home/me/src' })).not.toThrow()
    rejects(channel, {})
    rejects(channel, { distro: '-d' })
    rejects(channel, { distro: 'Ubuntu\n' })
    rejects(channel, { distro: 'Ubuntu', path: '' })
    rejects(channel, { distro: 'Ubuntu', path: '/home/me\n/x' })
    rejects(channel, { distro: 'Ubuntu', path: 'x'.repeat(IPC_LIMITS.path + 1) })
    rejects(channel, { distro: 'Ubuntu', hidden: 'yes' })
    rejects(channel, { distro: 'Ubuntu', command: 'ls' })
  })

  it('accepts only a WSL name or the default for the Inbox terminal', () => {
    expect(() => assertIpcPayload(IpcChannels.ptyConfigureInbox, { distro: null })).not.toThrow()
    for (const distro of ['', '-d', 'Ubuntu\n', 'a'.repeat(129), 42]) {
      rejects(IpcChannels.ptyConfigureInbox, { distro })
    }
    rejects(IpcChannels.ptyConfigureInbox, {})
    rejects(IpcChannels.ptyConfigureInbox, { distro: 'Debian', shell: 'sh' })
  })

  it('accepts only OpenCode session IDs and booleans for inbox changes', () => {
    rejects(IpcChannels.inboxSetRead, { id: 'thread', read: true })
    rejects(IpcChannels.inboxSetRead, { id: 'ses_thread', read: 'yes' })
    rejects(IpcChannels.inboxSetArchived, { id: 'ses_../escape', archived: true })
    rejects(IpcChannels.inboxSetPinned, { id: 'thread', pinned: true })
    rejects(IpcChannels.inboxSetPinned, { id: 'ses_thread', pinned: 'yes' })
    rejects(IpcChannels.inboxSetPinned, { id: 'ses_thread' })
    rejects(IpcChannels.inboxPreviews, { enabled: true, ids: ['/home/me/app'] })
    rejects(IpcChannels.inboxPreviews, { enabled: true, ids: Array.from({ length: 201 }, (_, index) => `ses_${index}`) })
    rejects(IpcChannels.inboxPreviews, { ids: [] })
    rejects(IpcChannels.inboxPreviews, { enabled: 'yes', ids: [] })
    expect(() => assertIpcPayload(IpcChannels.inboxSetSnoozed, { id: 'ses_thread', until: null })).not.toThrow()
    rejects(IpcChannels.inboxSetSnoozed, { id: 'ses_thread' })
    rejects(IpcChannels.inboxSetSnoozed, { id: 'ses_thread', until: '1800000000000' })
    rejects(IpcChannels.inboxSetSnoozed, { id: 'ses_thread', until: 1.5 })
    rejects(IpcChannels.inboxSetSnoozed, { id: 'ses_thread', until: Infinity })
    rejects(IpcChannels.inboxSetSnoozed, { id: 'thread', until: null })
    const automation = { folderId: 'fld_app', text: 'Check the build', agent: 'build', model: { id: 'model-1', providerId: 'provider-1' } }
    expect(() => assertIpcPayload(IpcChannels.automationsSave, { ...automation, id: 'aut_one', worktree: { base: 'main' }, schedule: { kind: 'interval', minutes: 60 } })).not.toThrow()
    rejects(IpcChannels.automationsSave, { ...automation, schedule: { kind: 'interval', minutes: 1 } })
    rejects(IpcChannels.automationsSave, { ...automation, schedule: { kind: 'daily', time: 1440 } })
    rejects(IpcChannels.automationsSave, { ...automation, schedule: { kind: 'daily', time: 540, days: [7] } })
    rejects(IpcChannels.automationsSave, { ...automation, schedule: { kind: 'daily', time: 540, days: [1, 1] } })
    rejects(IpcChannels.automationsSave, { ...automation, schedule: { kind: 'interval', minutes: 60, extra: true } })
    rejects(IpcChannels.automationsSave, { ...automation, text: '   ', schedule: { kind: 'interval', minutes: 60 } })
    rejects(IpcChannels.automationsSave, { ...automation, worktree: { base: 'main', branch: 'mine' }, schedule: { kind: 'interval', minutes: 60 } })
    rejects(IpcChannels.automationsSave, { ...automation, attachmentIds: ['a'], schedule: { kind: 'interval', minutes: 60 } })
    const named = (name: unknown): unknown => ({ ...automation, name, schedule: { kind: 'interval', minutes: 60 } })
    expect(() => assertIpcPayload(IpcChannels.automationsSave, named('Morning triage'))).not.toThrow()
    for (const name of ['', '  ', 'x'.repeat(81), 'two\nlines', 7]) rejects(IpcChannels.automationsSave, named(name))
    rejects(IpcChannels.automationsRun, { id: 'ses_thread' })
    rejects(IpcChannels.inboxRemove, { id: '' })
    expect(() => assertIpcPayload(IpcChannels.inboxRemove, { id: 'ses_thread', removeWorktree: true })).not.toThrow()
    rejects(IpcChannels.inboxRemove, { id: 'ses_thread', removeWorktree: 'yes' })
    rejects(IpcChannels.inboxGitInfo, { folderId: '../fld' })
    rejects(IpcChannels.inboxGitInfo, { folderId: 'fld_1234', directory: '/home/me/app' })
    rejects(IpcChannels.inboxWorktreeRemove, { target: { kind: 'native', distro: 'Ubuntu' }, root: '/home/me/x' })
    rejects(IpcChannels.inboxWorktreeRemove, { target: { kind: 'wsl' }, root: '/home/me/x' })
    rejects(IpcChannels.inboxWorktreeRemove, { target: { kind: 'native' }, root: '/home/me/x', force: 'yes' })
    rejects(IpcChannels.inboxList, { id: 'ses_thread' })
  })

  it('bounds chat requests', () => {
    rejects(IpcChannels.chatRedo, { threadId: 'ses_../escape' })
    for (const bad of [
      { threadId: 'ses_thread' },
      { threadId: 'ses_thread', messageId: 'ses_thread' },
      { threadId: 'ses_thread', messageId: 'msg_../escape' },
      { threadId: 'ses_thread', messageId: 'msg_' },
      { threadId: 'ses_thread', messageId: 'msg_1', files: 'no' },
      { threadId: 'ses_thread', messageId: 'msg_1', text: 'Injected' },
      { threadId: 'ses_../escape', messageId: 'msg_1' },
    ]) rejects(IpcChannels.chatRevert, bad)
    expect(() => assertIpcPayload(IpcChannels.chatRevert, { threadId: 'ses_thread', messageId: 'msg_1' })).not.toThrow()
    rejects(IpcChannels.chatRedo, { threadId: 'ses_thread', files: false })
    for (const bad of [
      {},
      { threadId: 'ses_../escape' },
      { threadId: 'ses_thread', messageId: 'ses_thread' },
      { threadId: 'ses_thread', messageId: 'msg_../escape' },
      { threadId: 'ses_thread', messageId: 'msg_' },
      { threadId: 'ses_thread', messageId: null },
      { threadId: 'ses_thread', before: 'msg_1' },
      { threadId: 'ses_thread', messageId: 'msg_1', title: 'Injected' },
    ]) rejects(IpcChannels.chatFork, bad)
    // A fork of the whole conversation names no message.
    expect(() => assertIpcPayload(IpcChannels.chatFork, { threadId: 'ses_thread' })).not.toThrow()
    expect(() => assertIpcPayload(IpcChannels.chatFork, { threadId: 'ses_thread', messageId: 'msg_1' })).not.toThrow()
  })

  it('takes only a known permission mode for a thread', () => {
    for (const mode of ['default', 'read-only', 'ask', 'auto-edit', 'full', 'full-web-asks']) {
      expect(() => assertIpcPayload(IpcChannels.chatPermissionMode, { threadId: 'ses_thread', mode })).not.toThrow()
    }
    for (const bad of [
      { threadId: 'ses_thread', mode: 'yolo' },
      { threadId: 'ses_thread', mode: [{ action: '*', resource: '*', effect: 'allow' }] },
      { threadId: 'ses_thread' },
      { threadId: '../ses', mode: 'full' },
      { threadId: 'ses_thread', mode: 'full', rules: [] },
    ]) rejects(IpcChannels.chatPermissionMode, bad)
    const started = { folderId: 'fld_1234', text: 'Hi', agent: 'build', model }
    expect(() => assertIpcPayload(IpcChannels.chatCreate, { ...started, permissionMode: 'full' })).not.toThrow()
    rejects(IpcChannels.chatCreate, { ...started, permissionMode: 'everything' })
    // A thread started with `/goal`: the flag is true or absent, nothing else.
    expect(() => assertIpcPayload(IpcChannels.chatCreate, { ...started, goal: true })).not.toThrow()
    for (const goal of [false, 'yes', 1]) rejects(IpcChannels.chatCreate, { ...started, goal })
    // Taking back a held message names the thread and the message, and nothing else.
    for (const bad of [
      {},
      { threadId: 'ses_thread' },
      { messageId: 'msg_1' },
      { threadId: 'ses_../escape', messageId: 'msg_1' },
      { threadId: 'ses_thread', messageId: 'ses_thread' },
      { threadId: 'ses_thread', messageId: 'msg_../escape' },
      { threadId: 'ses_thread', messageId: 'msg_' },
      { threadId: 'ses_thread', messageId: 'msg_1', delivery: 'steer' },
    ]) rejects(IpcChannels.chatDiscardPending, bad)
    expect(() => assertIpcPayload(IpcChannels.chatDiscardPending, { threadId: 'ses_thread', messageId: 'msg_1' })).not.toThrow()
    // Switching a held message names the thread, the message and one of the two ways of delivery.
    for (const bad of [
      {},
      { threadId: 'ses_thread', messageId: 'msg_1' },
      { threadId: 'ses_thread', delivery: 'steer' },
      { messageId: 'msg_1', delivery: 'steer' },
      { threadId: 'ses_thread', messageId: 'msg_1', delivery: 'later' },
      { threadId: 'ses_thread', messageId: 'msg_1', delivery: 'STEER' },
      { threadId: 'ses_thread', messageId: 'msg_1', delivery: null },
      { threadId: 'ses_thread', messageId: 'msg_1', delivery: ['steer'] },
      { threadId: 'ses_../escape', messageId: 'msg_1', delivery: 'steer' },
      { threadId: 'ses_thread', messageId: 'msg_../escape', delivery: 'steer' },
      { threadId: 'ses_thread', messageId: 'ses_thread', delivery: 'steer' },
      { threadId: 'ses_thread', messageId: 'msg_1', delivery: 'steer', text: 'Injected' },
    ]) rejects(IpcChannels.chatSetDelivery, bad)
    for (const delivery of ['steer', 'queue']) {
      expect(() => assertIpcPayload(IpcChannels.chatSetDelivery, { threadId: 'ses_thread', messageId: 'msg_1', delivery })).not.toThrow()
    }
    // A send may say how it reaches a busy agent; anything but the two ways is refused.
    for (const delivery of ['steer', 'queue']) {
      expect(() => assertIpcPayload(IpcChannels.chatSend, { threadId: 'ses_thread', text: 'Hi', delivery })).not.toThrow()
    }
    for (const delivery of ['later', 'STEER', '', null, 1, ['queue'], { mode: 'queue' }]) {
      rejects(IpcChannels.chatSend, { threadId: 'ses_thread', text: 'Hi', delivery })
    }
    // A question of a side chat names a recorded thread and a side chat, and has a question of ordinary prompt text; it takes nothing else.
    expect(() => assertIpcPayload(IpcChannels.chatSideAsk, { threadId: 'ses_thread', chatId: 'chat-1', question: 'Why SQLite?\nAnd why not Postgres?' })).not.toThrow()
    for (const bad of [
      {},
      { threadId: 'ses_thread', chatId: 'chat-1' },
      { threadId: 'ses_thread', question: 'Why?' },
      { threadId: 'ses_thread', chatId: '', question: 'Why?' },
      { threadId: 'ses_thread', chatId: 'x'.repeat(201), question: 'Why?' },
      { threadId: 'ses_thread', chatId: 'chat-1', question: 'Why?', messageId: 'ses_1' },
      { question: 'Why?' },
      { threadId: 'ses_thread', chatId: 'chat-1', question: '' },
      { threadId: 'ses_thread', chatId: 'chat-1', question: ' \n\t ' },
      { threadId: 'ses_thread', chatId: 'chat-1', question: 7 },
      { threadId: 'ses_thread', chatId: 'chat-1', question: null },
      { threadId: 'ses_thread', chatId: 'chat-1', question: 'bell\u0007' },
      { threadId: 'ses_thread', chatId: 'chat-1', question: 'x'.repeat(100_001) },
      { threadId: 'ses_../escape', chatId: 'chat-1', question: 'Why?' },
      { threadId: 'msg_1', chatId: 'chat-1', question: 'Why?' },
      { threadId: 'ses_thread', chatId: 'chat-1', question: 'Why?', prompt: 'Injected preamble' },
    ]) rejects(IpcChannels.chatSideAsk, bad)
    // A goal names a recorded thread and either an objective to set or one of the three actions; never both, never anything else.
    for (const action of ['pause', 'resume', 'clear']) {
      expect(() => assertIpcPayload(IpcChannels.chatGoalSet, { threadId: 'ses_thread', action })).not.toThrow()
    }
    expect(() => assertIpcPayload(IpcChannels.chatGoalSet, { threadId: 'ses_thread', action: 'set', objective: 'Fix the build.\nThen run the tests.' })).not.toThrow()
    expect(() => assertIpcPayload(IpcChannels.chatGoalSet, { threadId: 'ses_thread', action: 'set', objective: 'x'.repeat(4000) })).not.toThrow()
    for (const bad of [
      {},
      { threadId: 'ses_thread' },
      { action: 'pause' },
      { threadId: 'ses_thread', action: 'stop' },
      { threadId: 'ses_thread', action: 'PAUSE' },
      { threadId: 'ses_thread', action: 'pause', objective: 'Sneaked in' },
      { threadId: 'ses_thread', action: 'clear', agent: 'build' },
      { threadId: 'ses_thread', action: 'set' },
      { threadId: 'ses_thread', action: 'set', objective: '' },
      { threadId: 'ses_thread', action: 'set', objective: ' \n ' },
      { threadId: 'ses_thread', action: 'set', objective: 7 },
      { threadId: 'ses_thread', action: 'set', objective: 'x'.repeat(4001) },
      { threadId: 'ses_thread', action: 'set', objective: 'bell\u0007' },
      // OpenCode would read these as the actions, so they cannot be objectives.
      { threadId: 'ses_thread', action: 'set', objective: 'pause' },
      { threadId: 'ses_thread', action: 'set', objective: ' Resume ' },
      { threadId: 'ses_thread', action: 'set', objective: '"clear"' },
      { threadId: 'ses_../escape', action: 'pause' },
      { threadId: 'msg_1', action: 'pause' },
      { threadId: 'ses_thread', action: 'set', objective: 'Do it', agent: '../build' },
      { threadId: 'ses_thread', action: 'set', objective: 'Do it', model: { id: 'm' } },
    ]) rejects(IpcChannels.chatGoalSet, bad)
    rejects(IpcChannels.chatGoal, { threadId: 'ses_thread', action: 'pause' })
    rejects(IpcChannels.chatRegenerateTitle, { threadId: 'ses_../escape' })
    rejects(IpcChannels.chatRegenerateTitle, { threadId: 'ses_thread', title: 'Injected' })
    expect(() => assertIpcPayload(IpcChannels.chatCreate, { folderId: 'fld_1234', text: '', attachmentIds: ['a'], draftRevision: 1, agent: 'build', model })).not.toThrow()
    // A thread is a chat; the interface it once could name is no longer taken.
    rejects(IpcChannels.chatCreate, { folderId: 'fld_1234', text: 'Hi', agent: 'build', model, mode: 'terminal' })
    rejects(IpcChannels.chatCreate, { folderId: 'fld_1234', text: 'x'.repeat(100_001), agent: 'build', model })
    rejects(IpcChannels.chatCreate, { folderId: 'fld_1234', text: 'bell\u0007', agent: 'build', model })
    rejects(IpcChannels.chatCreate, { folderId: '../fld', text: 'Hi', agent: 'build', model })
    rejects(IpcChannels.chatCreate, { folderId: 'fld_1234', text: 'Hi', agent: '../build', model })
    rejects(IpcChannels.chatCreate, { folderId: 'fld_1234', text: 'Hi', agent: 'build', model: { id: 'm' } })
    // A worktree request names the branch to start from and, optionally, a valid name for the new one; never a path.
    const create = { folderId: 'fld_1234', text: 'Hi', agent: 'build', model }
    expect(() => assertIpcPayload(IpcChannels.chatCreate, { ...create, worktree: { base: 'origin/main' } })).not.toThrow()
    rejects(IpcChannels.chatCreate, { ...create, worktree: {} })
    rejects(IpcChannels.chatCreate, { ...create, worktree: { base: '' } })
    rejects(IpcChannels.chatCreate, { ...create, worktree: { base: 'x'.repeat(257) } })
    rejects(IpcChannels.chatCreate, { ...create, worktree: { base: 'main\nother' } })
    rejects(IpcChannels.chatCreate, { ...create, worktree: { base: 'main', path: '/home/me/elsewhere' } })
    expect(() => assertIpcPayload(IpcChannels.chatCreate, { ...create, worktree: { base: 'main', branch: 'feature/dark-mode_2' } })).not.toThrow()
    for (const branch of ['', ' ', '-f', '--force', 'two words', 'a..b', 'a//b', '/a', 'a/', 'a.lock', '.hidden', 'HEAD', 'x'.repeat(101), 'tab\there', 'new\nline', 'ünï', 'a:b', 'a~1']) {
      rejects(IpcChannels.chatCreate, { ...create, worktree: { base: 'main', branch } })
    }
    rejects(IpcChannels.chatCreate, { ...create, worktree: { base: 'main', branch: 42 } })
    rejects(IpcChannels.chatCreate, { ...create, worktree: { base: 'main', branch: null } })
    rejects(IpcChannels.chatCreate, { ...create, worktree: 'main' })
    rejects(IpcChannels.chatSend, { threadId: 'thread', text: 'Hi' })
    rejects(IpcChannels.chatMessages, { threadId: 'ses_thread', cursor: 'has space' })
    // A subagent is named by its session ID, like a thread; anything else is refused before it reaches OpenCode.
    expect(() => assertIpcPayload(IpcChannels.chatMessages, { threadId: 'ses_thread', sessionId: 'ses_child' })).not.toThrow()
    rejects(IpcChannels.chatMessages, { threadId: 'ses_thread', sessionId: '../ses_child' })
    rejects(IpcChannels.chatWatchSubagent, { threadId: 'ses_thread' })
    rejects(IpcChannels.chatWatchSubagent, { threadId: 'ses_thread', sessionId: 'msg_1' })
    rejects(IpcChannels.chatPermissionReply, { threadId: 'ses_thread', requestId: 'per_1', decision: 'maybe' })
    rejects(IpcChannels.chatPermissionReply, { threadId: 'ses_thread', requestId: 'frm_1', decision: 'once' })
    rejects(IpcChannels.chatSavedPermissionRemove, { threadId: 'ses_thread', id: 'per_1' })
    expect(() => assertIpcPayload(IpcChannels.chatSavedPermissionRemove, { folderId: 'fld_1234', id: 'psv_1' })).not.toThrow()
    expect(() => assertIpcPayload(IpcChannels.chatSavedPermissions, { folderId: 'fld_1234' })).not.toThrow()
    rejects(IpcChannels.chatSavedPermissions, { folderId: 'fld_1234', threadId: 'ses_thread' })
    rejects(IpcChannels.chatSavedPermissions, {})
    rejects(IpcChannels.inboxFolderStatus, { folderId: '/home/me/app' })
    rejects(IpcChannels.chatSavedPermissionRemove, { threadId: 'ses_thread', id: 'psv_../x' })
    rejects(IpcChannels.chatFormReply, { threadId: 'ses_thread', formId: 'frm_1', answer: { q0: { nested: true } } })
    rejects(IpcChannels.chatFormReply, { threadId: 'ses_thread', formId: 'frm_1', answer: [] })
    rejects(IpcChannels.chatFormReply, {
      threadId: 'ses_thread', formId: 'frm_1',
      answer: Object.fromEntries(Array.from({ length: 51 }, (_, index) => [`q${index}`, 'x']))
    })
    rejects(IpcChannels.inboxFoldersAdd, { kind: 'docker', path: '/home/me/app' })
    expect(() => assertIpcPayload(IpcChannels.chatOptions, { threadId: 'ses_thread' })).not.toThrow()
    rejects(IpcChannels.chatOptions, {})
    rejects(IpcChannels.chatOptions, { folderId: 'fld_1234', threadId: 'ses_thread' })
  })

  it('names exactly one place, and a bounded query or list of paths, in the file requests', () => {
    expect(() => assertIpcPayload(IpcChannels.chatFiles, { threadId: 'ses_thread', query: '' })).not.toThrow()
    rejects(IpcChannels.chatFiles, { query: 'a' })
    rejects(IpcChannels.chatFiles, { folderId: 'fld_1234', threadId: 'ses_thread', query: 'a' })
    rejects(IpcChannels.chatFiles, { folderId: 'fld_1234', query: 'a'.repeat(301) })
    rejects(IpcChannels.chatFiles, { folderId: 'fld_1234', query: 'a\nb' })
    rejects(IpcChannels.chatFiles, { folderId: 'fld_1234' })
    expect(() => assertIpcPayload(IpcChannels.chatFilesCheck, { folderId: 'fld_1234', paths: [] })).not.toThrow()
    rejects(IpcChannels.chatFilesCheck, { folderId: 'fld_1234', paths: Array.from({ length: 21 }, (_, index) => `f${index}`) })
    rejects(IpcChannels.chatFilesCheck, { folderId: 'fld_1234', paths: ['ok', 7] })
    rejects(IpcChannels.chatFilesCheck, { paths: ['a'] })
  })

  it('starts a thread in a new sandbox or an existing one, never both', () => {
    const base = { folderId: 'fld_1', text: 'Hi', agent: 'build', model: { providerId: 'p', id: 'm' } }
    expect(() => assertIpcPayload(IpcChannels.chatCreate, { ...base, sandbox: { existing: 'sbx0123456789ab' } })).not.toThrow()
    expect(() => assertIpcPayload(IpcChannels.chatCreate, { ...base, sandbox: { base: 'main', stack: 'python' } })).not.toThrow()
    rejects(IpcChannels.chatCreate, { ...base, sandbox: { existing: 'sbx0123456789ab', base: 'main', stack: 'python' } })
    rejects(IpcChannels.chatCreate, { ...base, sandbox: { existing: '../x' } })
  })

  it('names a sandbox through exactly one of a thread or its ID', () => {
    expect(() => assertIpcPayload(IpcChannels.sandboxState, { sandboxId: 'sbx0123456789ab' })).not.toThrow()
    expect(() => assertIpcPayload(IpcChannels.sandboxSetRules, { sandboxId: 'sbx0123456789ab', allow: [] })).not.toThrow()
    rejects(IpcChannels.sandboxState, {})
    rejects(IpcChannels.sandboxState, { threadId: 'ses_1', sandboxId: 'sbx0123456789ab' })
    rejects(IpcChannels.sandboxStop, { sandboxId: 'sbx../escape' })
    rejects(IpcChannels.sandboxDiskUsage, { sandboxId: 'other' })
    rejects(IpcChannels.sandboxModels, { sandboxId: 'other' })
    rejects(IpcChannels.sandboxUpdateModels, { sandboxId: 'sbx0123456789ab', restart: 'yes' })
    rejects(IpcChannels.sandboxUpdateModels, { sandboxId: 'sbx0123456789ab', restart: false, endpoints: [] })
    rejects(IpcChannels.sandboxStart, { sandboxId: 'SBX0123456789AB' })
    rejects(IpcChannels.sandboxRemove, { threadId: 'ses_1' })
  })

  it('takes the model-host answer and a plain on/off for direct model access', () => {
    expect(() => assertIpcPayload(IpcChannels.sandboxDecide, { sandboxId: 'sbx0123456789ab', id: 'c0123456789abcdef', decision: 'model' })).not.toThrow()
    expect(() => assertIpcPayload(IpcChannels.sandboxSetDirectModel, { sandboxId: 'sbx0123456789ab', on: false })).not.toThrow()
    rejects(IpcChannels.sandboxSetDirectModel, { sandboxId: 'sbx0123456789ab', on: 'yes' })
    rejects(IpcChannels.sandboxSetDirectModel, { sandboxId: 'sbx0123456789ab' })
  })

  it('names exactly one place and a plain server name in the MCP requests', () => {
    expect(() => assertIpcPayload(IpcChannels.chatMcp, { folderId: 'fld_1234' })).not.toThrow()
    rejects(IpcChannels.chatMcp, {})
    rejects(IpcChannels.chatMcp, { folderId: 'fld_1234', threadId: 'ses_thread' })
    rejects(IpcChannels.chatMcp, { threadId: 'ses_../escape' })
    const set = { threadId: 'ses_thread', enabled: true }
    for (const server of ['demo_math', 'context 7', 'a.b', 'a/b', 'é', '.well-known', 'x'.repeat(200)]) {
      expect(() => assertIpcPayload(IpcChannels.chatMcpSet, { ...set, server })).not.toThrow()
    }
    // Names that would leave the URL path, or are not a name at all.
    for (const server of ['', '.', '..', '...', 'x'.repeat(201), 'a\nb', 'a\u0000b', 'a\u007fb', 3, null, ['a']]) {
      rejects(IpcChannels.chatMcpSet, { ...set, server })
    }
    rejects(IpcChannels.chatMcpSet, { threadId: 'ses_thread', server: 'demo_math' })
    rejects(IpcChannels.chatMcpSet, { threadId: 'ses_thread', server: 'demo_math', enabled: 'yes' })
    rejects(IpcChannels.chatMcpSet, { server: 'demo_math', enabled: true })
    rejects(IpcChannels.chatMcpSet, { folderId: 'fld_1234', threadId: 'ses_thread', server: 'demo_math', enabled: true })
  })

  it('accepts a usage overview for one folder, with an optional start and time zone', () => {
    expect(() => assertIpcPayload(IpcChannels.chatUsage, { folderId: 'fld_1234' })).not.toThrow()
    expect(() => assertIpcPayload(IpcChannels.chatUsage, { folderId: 'fld_1234', timezone: 'America/Argentina/Buenos_Aires' })).not.toThrow()
    rejects(IpcChannels.chatUsage, {})
    rejects(IpcChannels.chatUsage, { threadId: 'ses_thread' })
    rejects(IpcChannels.chatUsage, { folderId: 'fld_1234', since: -1 })
    rejects(IpcChannels.chatUsage, { folderId: 'fld_1234', since: 1.5 })
    rejects(IpcChannels.chatUsage, { folderId: 'fld_1234', timezone: '../etc' })
    rejects(IpcChannels.chatUsage, { folderId: 'fld_1234', timezone: 'Europe/Berlin&tools=none' })
    const span = { from: 1_700_000_000_000, to: 1_700_086_400_000 }
    expect(() => assertIpcPayload(IpcChannels.chatUsageHistory, { folderId: 'fld_1234', spans: Array(12).fill(span) })).not.toThrow()
    rejects(IpcChannels.chatUsageHistory, { folderId: 'fld_1234', spans: Array(13).fill(span) })
    rejects(IpcChannels.chatUsageHistory, { folderId: 'fld_1234', spans: [{ from: span.to, to: span.from }] })
    rejects(IpcChannels.chatUsageHistory, { folderId: 'fld_1234', spans: [{ from: span.from }] })
  })

  it('rejects getters without executing them and inherited/unknown nested fields', () => {
    let accessed = false
    const payload = Object.defineProperty({}, 'name', { get: () => { accessed = true; return 'Project' } })
    rejects(IpcChannels.todoProjectsCreate, payload)
    expect(accessed).toBe(false)
    rejects(IpcChannels.todoTasksUpdate, { id: 'task', patch: { number: 2 } })
    rejects(IpcChannels.todoTasksUpdate, { id: 'task', patch: { threadId: 'other' } })
    rejects(IpcChannels.todoTasksUpdate, { id: 'task', patch: { draftId: '../x' } })
    rejects(IpcChannels.todoTasksUpdate, { id: 'task', patch: Object.create({ title: 'Inherited' }) })
    rejects(IpcChannels.todoProjectsUpdate, { id: 'project', patch: JSON.parse('{"constructor":{}}') })
    rejects(IpcChannels.todoProjectsCreate, { name: 'Plan', [Symbol('extra')]: true })
  })

  it.each([NaN, Infinity, -Infinity, 0, -1, 1.5, IPC_LIMITS.terminalDimension + 1, '80'])('rejects invalid terminal dimensions: %s', (cols) => {
    rejects(IpcChannels.ptyEnsure, { ...ensure, size: { cols, rows: 24 } })
    rejects(IpcChannels.ptyResize, { terminalId: 'pane', size: { cols, rows: 24 } })
  })

  it('bounds labels, IDs, paths and text without logging the payload', () => {
    rejects(IpcChannels.todoProjectsCreate, { name: 'x'.repeat(IPC_LIMITS.label + 1) })
    rejects(IpcChannels.todoProjectsRemove, 'x'.repeat(IPC_LIMITS.id + 1))
    rejects(IpcChannels.pathValidate, { kind: 'native', path: 'x'.repeat(IPC_LIMITS.path + 1) })
    rejects(IpcChannels.ptyWrite, { terminalId: 'pane', data: 'private'.repeat(IPC_LIMITS.text) })
    expect(() => assertIpcPayload(IpcChannels.clipboardWriteText, 'private'.repeat(IPC_LIMITS.text)))
      .toThrow(/^Invalid IPC payload for clipboard:write-text\.$/)
    rejects(IpcChannels.todoTasksCreate, { ...validPayloads[IpcChannels.todoTasksCreate], description: 42 })
    rejects(IpcChannels.todoProjectsUpdate, { id: 'project', patch: null })
  })

  it('rejects invalid enums and controls in process/path/identity fields', () => {
    rejects(IpcChannels.pathValidate, { kind: 'remote', path: '/tmp' })
    for (const color of ['red', 'rgb(0,0,0)', 'url(x)', '#12', '#12345', '#1234567', '#gggggg', '10141b', '#10141b;', ' #10141b', '']) {
      rejects(IpcChannels.windowChromeSet, { color, symbolColor: '#ffffff' })
      rejects(IpcChannels.windowChromeSet, { color: '#ffffff', symbolColor: color })
    }
    rejects(IpcChannels.windowChromeSet, { color: '#ffffff' })
    for (const indicator of [{ tone: 'error', count: 1 }, { tone: 'done', count: 0 }, { tone: 'done', count: 100 }, { tone: 'done', count: 1.5 }, { tone: 'done' }, { tone: 'done', count: 1, extra: true }, undefined]) {
      rejects(IpcChannels.attentionUpdate, { indicator })
    }
    rejects(IpcChannels.attentionUpdate, { indicator: null, flash: 'always' })
    rejects(IpcChannels.attentionUpdate, { indicator: null, flash: null })
    rejects(IpcChannels.attentionUpdate, { flash: 'brief' })
    rejects(IpcChannels.attentionBeep, {})
    rejects(IpcChannels.terminalKeyActive, { active: 'yes' })
    rejects(IpcChannels.terminalKeyActive, {})
    rejects(IpcChannels.inboxComposerKeyActive, { active: 1 })
    rejects(IpcChannels.todoKeyActive, { active: 'yes' })
    rejects(IpcChannels.liveWatch, {})
    rejects(IpcChannels.shortcutsRecording, { active: 1 })
    rejects(IpcChannels.windowSettingsSave, { setting: 'mde.unknown', value: 'on' })
    rejects(IpcChannels.windowSettingsSave, { setting: 'mde.inbox-previews', value: 1 })
    rejects(IpcChannels.windowSettingsSave, { setting: 'mde.inbox-previews', value: 'x'.repeat(WINDOW_SETTING_LIMIT + 1) })
    expect(() => assertIpcPayload(IpcChannels.windowSettingsSave, { setting: 'mde.inbox-previews', value: null })).not.toThrow()
    rejects(IpcChannels.shortcutsSet, {})
    rejects(IpcChannels.shortcutsSet, { overrides: { unknown: ['Ctrl+K'] } })
    rejects(IpcChannels.shortcutsSet, { overrides: { find: 'Ctrl+K' } })
    rejects(IpcChannels.shortcutsSet, { overrides: { find: ['Shift+Ctrl+K'] } })
    rejects(IpcChannels.shortcutsSet, { overrides: { find: ['Ctrl+A', 'Ctrl+B', 'Ctrl+D', 'Ctrl+E'] } })
    rejects(IpcChannels.wslResourcesWatch, { enabled: 1 })
    rejects(IpcChannels.wslResourcesWatch, undefined)
    expect(() => assertIpcPayload(IpcChannels.attentionUpdate, { indicator: null })).not.toThrow()
    expect(() => assertIpcPayload(IpcChannels.attentionUpdate, { indicator: { tone: 'input', count: 99 }, flash: 'continuous' })).not.toThrow()
    expect(() => assertIpcPayload(IpcChannels.windowChromeSet, { color: '#FFF', symbolColor: '#aBc123' })).not.toThrow()
    rejects(IpcChannels.pathResolve, { kind: 'native', rawPath: '/tmp/a\0b' })
    rejects(IpcChannels.todoProjectsRemove, 'project\r')
  })

  it('refuses a renderer-supplied launch on ensure and restart', () => {
    const launch = { sourceTerminalId: 'source', agent: { kind: 'codex', command: { executable: 'codex', args: ['--model', 'example'] } } }
    rejects(IpcChannels.ptyEnsure, { ...ensure, launch })
    rejects(IpcChannels.ptyRestart, { ...ensure, launch })
  })

  it('validates bounded drop arrays and safe relative file paths', () => {
    const drop = { terminalId: 'pane', files: [], treeEntry: { sessionId: 'source', path: 'src/a.ts' }, mode: 'shell' }
    expect(() => assertIpcPayload(IpcChannels.ptyDropFiles, drop)).not.toThrow()
    rejects(IpcChannels.ptyDropFiles, { ...drop, files: Array(2) })
    rejects(IpcChannels.ptyDropFiles, { ...drop, files: Array(257).fill({ name: 'file' }) })
    rejects(IpcChannels.ptyDropFiles, { ...drop, files: [{ name: 'file', nativePath: 42 }] })
    for (const path of ['../outside', '/absolute', 'src/../outside', 'src\\outside', 'src//file', 'a\nfile']) {
      rejects(IpcChannels.ptyDropFiles, { ...drop, treeEntry: { sessionId: 'source', path } })
      rejects(IpcChannels.filesRead, { sessionId: 'session', path })
      rejects(IpcChannels.filesList, { sessionId: 'session', path })
    }
  })

  it('names a folder of the Files tree by an Inbox ID only, never by a terminal or a path outside it', () => {
    for (const channel of [IpcChannels.filesList, IpcChannels.filesRead]) {
      expect(() => assertIpcPayload(channel, { sessionId: 'ses_one', path: 'src/main.ts' })).not.toThrow()
      rejects(channel, { terminalId: 'pane', directory: '/workspace/current', path: 'src/main.ts' })
      rejects(channel, { sessionId: 'ses_one', directory: '/workspace/current', path: 'src/main.ts' })
      rejects(channel, { sessionId: 'ses_one', path: '../outside' })
    }
  })

})


it('rejects attachment paths, unknown operations, foreign shapes and oversized bytes', () => {
  const valid = { key: 'thread:ses_one', action: 'add', name: 'screen.png', mime: 'image/png', data: new Uint8Array([1]) }
  expect(() => assertIpcPayload(IpcChannels.chatDraft, valid)).not.toThrow()
  for (const payload of [
    { ...valid, key: 'thread:../outside' },
    { ...valid, action: 'fetch' },
    { ...valid, path: '/some/file' },
    { ...valid, data: [1, 2] },
    { ...valid, data: new Uint8Array(20 * 1024 * 1024 + 1) },
    { key: 'draft:drf_one', action: 'tree', sessionId: 'source', path: '../secret' },
  ]) expect(() => assertIpcPayload(IpcChannels.chatDraft, payload)).toThrow()
})

it('accepts a new thread’s draft with the folder it is for, on every kind of change, and nothing foreign', () => {
  const key = 'draft:drf_0b1c2d3e-aaaa-bbbb-cccc-1234567890ab'
  for (const payload of [
    { key, action: 'text', text: 'Fix it', folderId: 'fld_one' },
    { key, action: 'prepend', text: 'Fix it', folderId: 'fld_one' },
    { key, action: 'add', name: 'a.png', mime: 'image/png', data: new Uint8Array([1]), folderId: 'fld_one' },
    { key, action: 'tree', sessionId: 'source', path: 'src/a.ts', folderId: 'fld_one' },
    { key, action: 'remove', attachmentId: 'abc', folderId: 'fld_one' },
    { key, action: 'load', folderId: 'fld_one' },
    { key, action: 'flush', folderId: 'fld_one' },
    { key, action: 'clear' },
    { key, action: 'load' },
  ]) expect(() => assertIpcPayload(IpcChannels.chatDraft, payload)).not.toThrow()
  for (const payload of [
    { key: 'draft:drf_', action: 'load' },
    { key: 'draft:../outside', action: 'load' },
    { key: 'draft:drf_one/../x', action: 'load' },
    { key: `draft:drf_${'a'.repeat(65)}`, action: 'load' },
    { key: 'draft:ses_one', action: 'load' },
    // The old key for a folder’s one draft is not a key any more.
    { key: 'folder:fld_one', action: 'load' },
    { key, action: 'text', text: 'Fix it', folderId: '../outside' },
    { key, action: 'text', text: 'Fix it', folderId: 'ses_one' },
    { key, action: 'text', text: 'Fix it', folderId: 42 },
    { key, action: 'text', text: 'Fix it', folder: 'fld_one' },
  ]) expect(() => assertIpcPayload(IpcChannels.chatDraft, payload)).toThrow()
})

it('accepts how a new thread would start with a draft, and nothing it would not understand', () => {
  const key = 'draft:drf_0b1c2d3e-aaaa-bbbb-cccc-1234567890ab'
  const choice = { agent: 'build', model, worktree: { base: 'origin/main', branch: 'feature/dark-mode' } }
  for (const payload of [
    { key, action: 'text', text: 'Fix it', folderId: 'fld_one', choice },
    { key, action: 'prepend', text: 'Fix it', folderId: 'fld_one', choice },
    { key, action: 'add', name: 'a.png', mime: 'image/png', data: new Uint8Array([1]), folderId: 'fld_one', choice },
    { key, action: 'tree', sessionId: 'source', path: 'src/a.ts', folderId: 'fld_one', choice },
    { key, action: 'remove', attachmentId: 'abc', folderId: 'fld_one', choice },
    { key, action: 'load', folderId: 'fld_one', choice },
    { key, action: 'flush', folderId: 'fld_one', choice },
    { key, action: 'flush', folderId: 'fld_one', choice: {} },
    { key, action: 'flush', folderId: 'fld_one', choice: { agent: 'plan' } },
    { key, action: 'flush', folderId: 'fld_one', choice: { worktree: { base: 'main' } } },
    { key, action: 'flush', folderId: 'fld_one', choice: { sandbox: { base: 'main', stack: 'custom:go' } } },
    { key, action: 'flush', folderId: 'fld_one', choice: { sandbox: { existing: 'sbx0123456789ab' } } },
    { key, action: 'flush', folderId: 'fld_one', choice: { sandbox: { unresolved: true } } },
    // A name still being typed is no reason to lose the text: only the size is checked here.
    { key, action: 'text', text: 'Fix it', folderId: 'fld_one', choice: { ...choice, worktree: { base: 'main', branch: 'topic/' } } },
  ]) expect(() => assertIpcPayload(IpcChannels.chatDraft, payload)).not.toThrow()
  const text = { key, action: 'text', text: 'Fix it', folderId: 'fld_one' }
  for (const choice of [
    'build',
    null,
    [],
    { agent: '../build' },
    { agent: 7 },
    { model: { id: 'm' } },
    { model: 'free-1' },
    { sandbox: { existing: 'bad' } },
    { sandbox: { base: '', stack: 'base' } },
    { sandbox: { base: 'main', stack: '../invalid' } },
    { sandbox: { existing: 'sbx0123456789ab', base: 'main', stack: 'base' } },
    { sandbox: { existing: 'sbx0123456789ab' }, worktree: { base: 'main' } },
    { worktree: 'main' },
    { worktree: {} },
    { worktree: { base: 5 } },
    { worktree: { base: 'x'.repeat(257) } },
    { worktree: { base: 'main', branch: 'x'.repeat(257) } },
    { worktree: { base: 'main', branch: 5 } },
    // A blank name is left out by the page, not sent.
    { worktree: { base: 'main', branch: '  ' } },
    { worktree: { base: 'main', branch: 'topic\n/x' } },
    { worktree: { base: 'main', directory: '/home/me/app' } },
    { agent: 'build', directory: '/home/me/app' },
  ]) expect(() => assertIpcPayload(IpcChannels.chatDraft, { ...text, choice })).toThrow()
})

it('takes the draft list without a payload, and a thread started from a draft by its id', () => {
  expect(() => assertIpcPayload(IpcChannels.chatDrafts, undefined)).not.toThrow()
  for (const payload of [{}, null, 'all', { folderId: 'fld_one' }]) expect(() => assertIpcPayload(IpcChannels.chatDrafts, payload)).toThrow()
  const create = { folderId: 'fld_1234', text: 'Fix it', agent: 'build', model, draftId: 'drf_0b1c2d3e-aaaa-bbbb-cccc-1234567890ab', attachmentIds: ['abc'], draftRevision: 3 }
  expect(() => assertIpcPayload(IpcChannels.chatCreate, create)).not.toThrow()
  for (const draftId of ['', 'fld_one', 'drf_', 'drf_../x', `drf_${'a'.repeat(65)}`, 7, null]) {
    expect(() => assertIpcPayload(IpcChannels.chatCreate, { ...create, draftId })).toThrow()
  }
})

it('accepts prepending prompt text to a draft, and nothing else with it', () => {
  const valid = { key: 'thread:ses_one', action: 'prepend', text: 'Fix the login\n\tplease' }
  expect(() => assertIpcPayload(IpcChannels.chatDraft, valid)).not.toThrow()
  for (const payload of [
    { ...valid, text: 'bell\u0007' },
    { ...valid, text: 'x'.repeat(100_001) },
    { ...valid, text: 42 },
    { ...valid, name: 'file.txt' },
    { ...valid, key: 'thread:../outside' },
    { key: 'thread:ses_one', action: 'prepend' },
  ]) expect(() => assertIpcPayload(IpcChannels.chatDraft, payload)).toThrow()
})


describe('custom Inbox name validation', () => {
  it('accepts names and clearing, and rejects malformed requests', () => {
    const channel = IpcChannels.inboxSetCustomTitle
    expect(() => assertIpcPayload(channel, { id: 'ses_thread', customTitle: null })).not.toThrow()
    expect(() => assertIpcPayload(channel, { id: 'ses_thread', customTitle: 'My task' })).not.toThrow()
    for (const customTitle of ['', '   ', 'x'.repeat(513), 'a\nb', 42, undefined]) {
      rejects(channel, { id: 'ses_thread', customTitle })
    }
    rejects(channel, { id: 'invalid', customTitle: 'My task' })
  })
})

describe('Inbox project validation', () => {
  const update = IpcChannels.inboxFoldersUpdate
  const add = IpcChannels.inboxFoldersAdd

  it('accepts a built-in icon with an optional tint, one emoji, and clearing the icon', () => {
    for (const icon of [
      { kind: 'symbol', id: 'folder' },
      { kind: 'symbol', id: 'rocket', color: 'teal' },
      { kind: 'emoji', emoji: '🚀' },
      { kind: 'emoji', emoji: '🛠️' },
      { kind: 'emoji', emoji: '👩‍💻' },
      { kind: 'emoji', emoji: '🇩🇪' },
      { kind: 'emoji', emoji: '1️⃣' },
      { kind: 'monogram' },
      { kind: 'monogram', text: 'OC', color: 'violet' },
      null,
    ]) expect(() => assertIpcPayload(update, { id: 'fld_1234', icon })).not.toThrow()
    expect(() => assertIpcPayload(update, { id: 'fld_1234', name: 'Docs' })).not.toThrow()
    expect(() => assertIpcPayload(add, { kind: 'native', path: '/home/me/app', name: 'App', icon: { kind: 'emoji', emoji: '📦' } })).not.toThrow()
  })

  it('rejects an unknown icon, a colour that is not on the palette, words, and extra keys', () => {
    for (const icon of [
      { kind: 'symbol', id: 'not-an-icon' },
      { kind: 'symbol', id: 'rocket', color: '#ff0000' },
      { kind: 'symbol', id: 'rocket', color: 'url(javascript:alert(1))' },
      { kind: 'symbol', id: 'rocket', extra: true },
      { kind: 'symbol' },
      { kind: 'image', data: 'data:image/png;base64,AAAA' },
      { kind: 'emoji', emoji: 'hello' },
      { kind: 'emoji', emoji: '🚀🚀' },
      { kind: 'monogram', text: 'ABCD' },
      { kind: 'monogram', text: '<b>' },
      { kind: 'monogram', color: 'url(x)' },
      { kind: 'monogram', extra: true },
      { kind: 'emoji', emoji: '🚀 ' },
      { kind: 'emoji', emoji: '' },
      { kind: 'emoji', emoji: '🚀\n' },
      { kind: 'emoji', emoji: '<img src=x>' },
      { kind: 'emoji', emoji: 7 },
      { kind: 'emoji', emoji: '🚀', extra: true },
      'rocket',
      [],
    ]) rejects(update, { id: 'fld_1234', icon })
    rejects(add, { kind: 'native', path: '/home/me/app', icon: { kind: 'emoji', emoji: 'abc' } })
  })

  it('needs a real project id, and a name that is not blank, too long or holding control characters', () => {
    rejects(update, { id: 'ses_thread', name: 'Docs' })
    rejects(update, { id: '../fld_1234', name: 'Docs' })
    rejects(update, { name: 'Docs' })
    for (const name of ['', '   ', 'x'.repeat(513), 'a\nb', 42, null]) rejects(update, { id: 'fld_1234', name })
    expect(() => assertIpcPayload(update, { id: 'fld_1234', name: 'x'.repeat(512) })).not.toThrow()
  })
})

describe('OpenCode configuration validation', () => {
  const save = (draft: unknown, extra: Record<string, unknown> = {}): unknown => ({ kind: 'native', revision: 'abc', draft, ...extra })
  const draftWith = (patch: Record<string, unknown>): unknown => ({ ...configDraft, ...patch })

  it('accepts an empty draft, a draft without a distro, and a WSL target', () => {
    for (const draft of [{ permissions: [], customProviders: [], disabledProviders: [] }, configDraft]) {
      expect(() => assertIpcPayload(IpcChannels.opencodeConfigSave, save(draft))).not.toThrow()
      expect(() => assertIpcPayload(IpcChannels.opencodeConfigPreview, { kind: 'native', draft })).not.toThrow()
    }
    expect(() => assertIpcPayload(IpcChannels.opencodeConfigRead, { kind: 'native' })).not.toThrow()
  })

  it('rejects a target that is not native or a WSL distro name', () => {
    rejects(IpcChannels.opencodeConfigRead, { kind: 'remote' })
    rejects(IpcChannels.opencodeConfigRead, { kind: 'wsl', distro: '../etc' })
    rejects(IpcChannels.opencodeConfigRead, { kind: 'native', path: '/etc/passwd' })
    rejects(IpcChannels.opencodeConfigRead, { kind: 'native', configPath: '/etc/passwd' })
  })

  it('takes only a target for the MDE MCP, never a command or a path', () => {
    for (const channel of [IpcChannels.mdeMcpStatus, IpcChannels.mdeMcpInstall, IpcChannels.mdeMcpRemove]) {
      expect(() => assertIpcPayload(channel, { kind: 'native' })).not.toThrow()
      rejects(channel, { kind: 'wsl', distro: '../etc' })
      rejects(channel, { kind: 'native', command: ['/bin/sh'] })
      rejects(channel, { kind: 'native', path: '/etc/passwd' })
    }
  })

  it('rejects malformed rules, providers and models, and fields that do not belong', () => {
    const rule = { action: 'shell', resource: '*', effect: 'ask' }
    const provider = (configDraft.customProviders as Record<string, unknown>[])[0]!
    const model = (provider.models as Record<string, unknown>[])[0]!
    for (const draft of [
      draftWith({ permissions: [{ ...rule, effect: 'maybe' }] }),
      draftWith({ permissions: [{ ...rule, unexpected: true }] }),
      draftWith({ permissions: [{ action: 'shell', resource: '*' }] }),
      draftWith({ permissions: [{ ...rule, resource: 'x'.repeat(2001) }] }),
      draftWith({ permissions: Array.from({ length: 501 }, () => rule) }),
      draftWith({ customProviders: [{ ...provider, extra: 1 }] }),
      draftWith({ customProviders: [{ ...provider, models: [{ ...model, context: 1.5 }] }] }),
      draftWith({ customProviders: [{ ...provider, models: [{ ...model, context: 0 }] }] }),
      draftWith({ customProviders: [{ ...provider, models: [{ ...model, tools: 'yes' }] }] }),
      draftWith({ customProviders: [{ ...provider, baseUrl: 'h'.repeat(2049) }] }),
      draftWith({ customProviders: Array.from({ length: 51 }, () => provider) }),
      draftWith({ disabledProviders: Array.from({ length: 201 }, (_, index) => `p${index}`) }),
      draftWith({ disabledProviders: [42] }),
      { permissions: [], customProviders: [] },
    ]) {
      rejects(IpcChannels.opencodeConfigPreview, { kind: 'native', draft })
      rejects(IpcChannels.opencodeConfigSave, save(draft))
    }
  })

  it('rejects a missing or oversized revision and one smuggled in as a path', () => {
    rejects(IpcChannels.opencodeConfigSave, { kind: 'native', draft: configDraft })
    rejects(IpcChannels.opencodeConfigSave, save(configDraft, { revision: 'a'.repeat(129) }))
    rejects(IpcChannels.opencodeConfigSave, save(configDraft, { path: '/home/me/.config/opencode/opencode.jsonc' }))
  })
})

it('validates draft instructions and accepts only known reviewer samples', () => {
  const draft = { sample: 'github', askMediumRisk: true, reviewAll: true }
  for (const customPrompt of ['', ' ', 'x'.repeat(12_001), 'a\0b']) {
    rejects(IpcChannels.toolReviewerTest, { ...draft, customPrompt })
  }
  rejects(IpcChannels.toolReviewerTest, { ...draft, sample: 'unknown' })
  rejects(IpcChannels.toolReviewerTest, { ...draft, baseUrl: 'https://example.com' })
})
