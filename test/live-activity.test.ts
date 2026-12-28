import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { describeCall, LiveActivityFeed } from '../src/main/inbox/live-activity'
import { parseServiceEvent, type ServiceEvent } from '../src/main/opencode/service/events'
import { LIVE_LABEL_MAX_LENGTH, type LiveActivity } from '../src/shared/live'
import type { OpenCodeTarget } from '../src/shared/types'

const target: OpenCodeTarget = { kind: 'wsl', distro: 'Ubuntu' }
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

function setup(threadOf: (sessionId: string) => Promise<string | null> = async (id) => id) {
  const sent: LiveActivity[] = []
  const feed = new LiveActivityFeed({ threadOf: (_target, id) => threadOf(id), send: (activity) => sent.push(activity) })
  const emit = (type: string, data: Record<string, unknown>): void => feed.apply({ type: `session.${type}`, data: { sessionID: 'ses_1', ...data } }, target)
  return { feed, sent, emit }
}

/** What OpenCode really sent in a turn, as recorded for the chat's tests. */
const recorded = (name: string): ServiceEvent[] => readFileSync(join(__dirname, 'fixtures/opencode-chat', `${name}.jsonl`), 'utf8')
  .split('\n').filter(Boolean).map((line) => parseServiceEvent(line)!)

describe('the live activity feed', () => {
  it('tells the calls of a real turn, and how each ended', async () => {
    const { feed, sent } = setup()
    feed.setActive(true)
    for (const name of ['run-tools', 'shell', 'permission', 'question']) for (const event of recorded(name)) feed.apply(event, target)
    await settle()
    expect(sent.map((item) => item.type === 'started' ? `${item.kind} ${item.label}` : item.ok ? 'ok' : 'failed'))
      // The refused read fails; the question is no call to show.
      .toEqual(['read note.txt', 'ok', 'edit copy.txt', 'ok', 'run echo spike-ok', 'ok', 'read .env', 'failed'])
  })

  it('says nothing while the view is closed', async () => {
    const { feed, sent, emit } = setup()
    emit('tool.called', { id: 'call_1', input: { command: 'ls' } })
    feed.setActive(true)
    feed.setActive(false)
    emit('tool.called', { id: 'call_2', input: { command: 'ls' } })
    await settle()
    expect(sent).toEqual([])
  })

  it('counts a command that exits with an error as failed', async () => {
    const { feed, sent, emit } = setup()
    feed.setActive(true)
    emit('tool.input.started', { id: 'call_1', name: 'shell' })
    emit('tool.called', { id: 'call_1', input: { command: 'npm test' } })
    emit('tool.success', { id: 'call_1', metadata: { exit: 1 } })
    await settle()
    expect(sent.at(-1)).toEqual({ type: 'ended', threadId: 'ses_1', callId: 'call_1', ok: false })
  })

  it('files a subagent\'s calls under its thread, and never ends a call before it began', async () => {
    let answer!: (threadId: string) => void
    const owner = new Promise<string>((resolve) => { answer = resolve })
    const { feed, sent, emit } = setup(() => owner)
    feed.setActive(true)
    emit('tool.called', { sessionID: 'ses_child', id: 'call_1', input: { path: '/x/a.ts' } })
    emit('tool.success', { sessionID: 'ses_child', id: 'call_1' })
    answer('ses_1')
    await settle()
    expect(sent).toEqual([
      { type: 'started', threadId: 'ses_1', callId: 'call_1', kind: 'other', label: 'a.ts', subagent: true },
      { type: 'ended', threadId: 'ses_1', callId: 'call_1', ok: true },
    ])
  })

  it.each([['succeeded', true], ['failed', false]] as const)('keeps a subagent in the background going until it %s, past the end of the turn', async (how, ok) => {
    // As OpenCode 2.6.7 tells it.
    const { feed, sent, emit } = setup()
    feed.setActive(true)
    emit('tool.input.started', { id: 'call_1', name: 'subagent' })
    emit('tool.called', { id: 'call_1', input: { description: 'Read the note' } })
    emit('tool.success', { id: 'call_1', metadata: { sessionID: 'ses_child', status: 'running', truncated: false } })
    emit('execution.succeeded', {})
    await settle()
    expect(sent).toMatchObject([{ type: 'started', kind: 'agent', label: 'Read the note' }])
    emit(`execution.${how}`, { sessionID: 'ses_child' })
    await settle()
    expect(sent.at(-1)).toEqual({ type: 'ended', threadId: 'ses_1', callId: 'call_1', ok })
  })

  it('leaves out sessions of no thread, and goes on when one cannot be told', async () => {
    const { feed, sent, emit } = setup(async (id) => { if (id === 'ses_1') return null; throw new Error('No answer.') })
    feed.setActive(true)
    emit('tool.called', { id: 'call_1', input: {} })
    emit('tool.called', { sessionID: 'ses_2', id: 'call_2', input: {} })
    emit('tool.called', { id: 7, input: {} })
    await settle()
    expect(sent).toEqual([])
  })

  it('ends what still runs when its session stops or the connection was lost', async () => {
    const { feed, sent, emit } = setup()
    feed.setActive(true)
    emit('tool.called', { id: 'call_1', input: { command: 'sleep 9' } })
    emit('execution.interrupted', {})
    emit('tool.called', { id: 'call_2', input: { command: 'sleep 9' } })
    await settle()
    expect(sent.filter((item) => item.type === 'ended').map((item) => item.callId)).toEqual(['call_1'])
    feed.reconnected({ kind: 'wsl', distro: 'Other' })
    expect(sent).toHaveLength(3)
    feed.reconnected(target)
    expect(sent.at(-1)).toEqual({ type: 'ended', threadId: 'ses_1', callId: 'call_2', ok: true })
  })
})

describe('a call in a few words', () => {
  it.each([
    ['shell', { command: 'cd "/home/me/my app" && npm test\nexit' }, 'run', 'npm test'],
    [undefined, { command: 'git status' }, 'run', 'git status'],
    ['Grep', { pattern: 'isShortcut', path: '/home/me/app' }, 'search', 'isShortcut'],
    ['edit', { path: 'C:\\Users\\Me\\app\\main.ts' }, 'edit', 'main.ts'],
    ['apply_patch', { patchText: '*** Begin Patch\n*** Update File: src/a.ts\n@@' }, 'edit', 'a.ts'],
    ['webfetch', { url: 'https://www.example.com/docs?key=1' }, 'web', 'example.com'],
    ['task', { description: 'Review the parser', prompt: 'A long one' }, 'agent', 'Review the parser'],
    ['github_create-issue', {}, 'other', 'github create issue'],
  ])('%s %o', (tool, input, kind, label) => {
    expect(describeCall(tool, input)).toEqual({ kind, label })
  })

  it('is one short line without hidden characters', () => {
    expect(describeCall('shell', { command: '\n  echo\t\u202eone\u0007 \ntwo' }).label).toBe('echo one')
    const { label } = describeCall('shell', { command: '😀'.repeat(500) })
    expect(Array.from(label)).toHaveLength(LIVE_LABEL_MAX_LENGTH)
    expect(label.endsWith('…')).toBe(true)
  })
})
