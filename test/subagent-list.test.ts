import { describe, expect, it } from 'vitest'
import type { ChatMessage, ChatPart } from '../src/shared/types'
import { plainPreview, subagentEntries, subagentLabel, subagentTally } from '../src/renderer/lib/subagent-list'

type ToolPart = Extract<ChatPart, { kind: 'tool' }>

const call = (id: string, description: string, extra: Partial<ToolPart> = {}): ToolPart => ({
  kind: 'tool', id, name: 'subagent', status: 'completed',
  input: JSON.stringify({ agent: 'explore', description, prompt: `Look at **${description}**.\nDo not edit files.` }),
  output: `<subagent sessionID="ses_${id}" state="completed">\nThe **core** loop is in \`main.ts\`.\n</subagent>`,
  subagent: { sessionId: `ses_${id}` },
  durationMs: 4000,
  ...extra,
})
const step = (id: string, parts: ChatPart[]): ChatMessage =>
  ({ kind: 'assistant', id, time: 1, agent: 'build', model: { id: 'm', providerId: 'p' }, parts, completed: true }) as ChatMessage

describe('subagentEntries', () => {
  it('lists the working subagents first, then the rest newest first, each with a plain preview', () => {
    const messages = [
      step('a1', [call('one', 'structure'), { kind: 'text', text: 'Started.' }]),
      step('a2', [call('two', 'logic', { status: 'running', output: undefined, durationMs: undefined, startedAt: 5 }), call('three', 'tests', { status: 'error', error: 'Model overloaded (sessionID: ses_three)' })]),
    ]
    const entries = subagentEntries(messages)
    expect(entries.map((entry) => entry.id)).toEqual(['two', 'three', 'one'])
    const [working, failed, done] = entries
    expect(working).toMatchObject({ active: true, title: 'logic', label: 'Explore subagent', preview: 'Look at logic. Do not edit files.', sessionId: 'ses_two' })
    // A task that starts with its title goes on from there; one that is only its title has no preview.
    const echo = (prompt: string) => subagentEntries([step('x', [call('e', 'Check the cache', { status: 'running', output: undefined, input: JSON.stringify({ description: 'Check the cache', prompt }) })])])[0]!.preview
    expect(echo('Check the cache. report back with paths.')).toBe('Report back with paths.')
    expect(echo('Check the cache')).toBeNull()
    expect(failed).toMatchObject({ active: false, preview: 'Model overloaded' })
    expect(failed!.info.state).toBe('failed')
    expect(done).toMatchObject({ active: false, preview: 'The core loop is in main.ts.' })
  })

  it('folds a background subagent’s report into it, so one that reported back is done', () => {
    const background = call('bg', 'docs', { background: true, startedAt: 1000, output: 'Started in the background.' })
    const report = { kind: 'note', id: 'n1', time: 9000, tone: 'info', text: 'Subagent finished', detail: '<background-result kind="subagent" sessionID="ses_bg" state="completed" description="docs">\nSoft rain in the night\nsilver threads on glass\n</background-result>', subagentReport: { sessionId: 'ses_bg', state: 'completed' } } as ChatMessage
    expect(subagentEntries([step('a1', [background])])[0]!.active).toBe(true)
    const [entry] = subagentEntries([step('a1', [background]), report])
    // OpenCode's wrapper is gone, and the answer's lines stay apart even when they start small.
    expect(entry).toMatchObject({ active: false, preview: 'Soft rain in the night · silver threads on glass' })
    expect(subagentEntries([step('a1', [background])], new Set(['ses_bg']))[0]!.info.state).toBe('unreported')
  })

  it('names one with no title by its task, and one not started by that', () => {
    const untitled = call('u', 'x', { input: JSON.stringify({ agent: 'general', prompt: 'Count the `lines`\nin a.ts' }) })
    expect(subagentEntries([step('a1', [untitled])])[0]!.title).toBe('Count the lines in a.ts')
    const starting = call('s', 'x', { status: 'pending', input: '{"agent": "gen', output: undefined, subagent: undefined })
    expect(subagentEntries([step('a1', [starting])])[0]).toMatchObject({ title: 'Starting…', sessionId: null, label: 'Subagent' })
  })
})

describe('subagentTally', () => {
  it('counts all, working and failed, and nothing in a thread without subagents', () => {
    const messages = [step('a1', [call('one', 'a'), call('two', 'b', { status: 'running', output: undefined }), call('three', 'c', { status: 'error', error: 'boom' })])]
    expect(subagentTally(messages)).toEqual({ all: 3, active: 1, failed: 1 })
    expect(subagentTally([step('a1', [{ kind: 'text', text: 'Hi' }])])).toEqual({ all: 0, active: 0, failed: 0 })
  })
})

describe('the pieces of a row', () => {
  it('says what kind of subagent it is', () => {
    expect(subagentLabel('general')).toBe('General subagent')
    expect(subagentLabel(null)).toBe('Subagent')
  })

  it('turns Markdown into one plain line, cut when long', () => {
    // The heading says nothing yet, a list item and a poem's lines stay apart, and a wrapped line runs on.
    expect(plainPreview('## Result\n\n- **one** [link](http://x)\n- Two\n```ts\ncode\n```\n> quoted')).toBe('one link · Two quoted')
    expect(plainPreview('Silent server hums\nCooling fans breathe\nLight blooms')).toBe('Silent server hums · Cooling fans breathe · Light blooms')
    expect(plainPreview('Done.\nNext line')).toBe('Done. Next line')
    expect(plainPreview('## Only a heading')).toBe('Only a heading')
    expect(plainPreview('soft rain\nsilver threads', 280, { breaks: 'apart' })).toBe('soft rain · silver threads')
    expect(plainPreview('  ')).toBeNull()
    expect(plainPreview('x'.repeat(400))).toHaveLength(280)
  })
})
