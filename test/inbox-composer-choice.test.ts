import { describe, expect, it } from 'vitest'
import { composerChoice, rememberChoice } from '../src/shared/inbox-composer'
import { initialChoice } from '../src/renderer/lib/chat'

const host = { id: 'opus', providerId: 'anthropic' }
const box = { id: 'small', providerId: 'sandbox-endpoint' }

describe('composer choices for host and sandbox threads', () => {
  it('keeps a sandbox pick out of the host slot, and the other way round', () => {
    let composer = rememberChoice({ folderId: 'fld_one' }, false, { agent: 'plan', model: host })
    composer = rememberChoice(composer, true, { agent: 'build', model: box })
    expect(composer).toEqual({ folderId: 'fld_one', agent: 'plan', model: host, sandbox: { agent: 'build', model: box } })
    expect(composerChoice(composer, false)).toEqual({ agent: 'plan', model: host })
    expect(composerChoice(composer, true)).toEqual({ agent: 'build', model: box })
  })

  it('changes only what was picked, and nothing for an empty pick', () => {
    const composer = { agent: 'plan', model: host, sandbox: { agent: 'build', model: box } }
    expect(rememberChoice(composer, true, { agent: 'plan' })).toEqual({ ...composer, sandbox: { agent: 'plan', model: box } })
    expect(rememberChoice(composer, false, {})).toBe(composer)
  })

  it('starts sandbox pages with no remembered choice until one is made', () => {
    expect(composerChoice({ agent: 'plan', model: host }, true)).toEqual({})
  })

  it('opens a host page with its earlier model after a sandbox thread picked another', () => {
    const options = {
      agents: [{ id: 'build', name: 'Build' }, { id: 'plan', name: 'Plan' }],
      models: [{ id: 'opus', providerId: 'anthropic', name: 'Opus' }, { id: 'other', providerId: 'anthropic', name: 'Other' }],
      defaultModel: { id: 'other', providerId: 'anthropic' },
      defaultAgent: 'build',
    }
    const composer = rememberChoice({ agent: 'plan', model: host }, true, { agent: 'build', model: box })
    expect(initialChoice(options as Parameters<typeof initialChoice>[0], composerChoice(composer, false))).toEqual({ agent: 'plan', model: host })
  })
})
