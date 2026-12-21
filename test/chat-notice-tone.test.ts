import { describe, expect, it } from 'vitest'
import { errorTone, parseMessage } from '../src/main/opencode/service/parse'

describe('how serious an OpenCode error reads', () => {
  it('reads a stop as quiet, a limit as a warning and anything else as a failure', () => {
    expect(errorTone({ type: 'aborted', message: 'Step interrupted' })).toBe('quiet')
    for (const type of ['provider.free-limit', 'provider.rate-limit', 'provider.budget-limit', 'provider.quota']) expect(errorTone({ type })).toBe('warn')
    for (const value of [{ type: 'provider.auth' }, { type: 'provider.timeout' }, { message: 'no type' }, null]) expect(errorTone(value)).toBeUndefined()
  })

  it('marks an interrupted step and a run that stopped or hit a limit', () => {
    const step = parseMessage({ id: 'a1', type: 'assistant', model: { providerID: 'opencode', id: 'm' }, content: [], time: { created: 1, completed: 2 }, error: { type: 'aborted', message: 'Step interrupted' } })
    expect(step).toMatchObject({ error: 'Step interrupted', errorTone: 'quiet' })
    expect(parseMessage({ id: 'n1', type: 'idle', outcome: 'interrupted', time: { created: 3 } })).toMatchObject({ tone: 'info', runStopped: true, text: 'Stopped' })
    expect(parseMessage({ id: 'n2', type: 'idle', outcome: 'failed', error: { type: 'provider.rate-limit', message: 'Slow down' }, time: { created: 3 } }))
      .toMatchObject({ tone: 'warn', runFailure: true, text: 'Slow down' })
    expect(parseMessage({ id: 'n3', type: 'idle', outcome: 'failed', error: { type: 'provider.auth', message: 'Bad key' }, time: { created: 3 } }))
      .toMatchObject({ tone: 'error', runFailure: true })
  })
})
