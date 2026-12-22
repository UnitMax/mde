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

describe('provider failure details', () => {
  function failure(message: string, body: unknown, type = 'provider.internal') {
    const note = parseMessage({
      id: 'n1', type: 'idle', outcome: 'failed', time: { created: 3 },
      error: { type, message, status: 503, response: { body: typeof body === 'string' ? body : JSON.stringify(body), headers: { authorization: 'private' } } },
    })
    if (note?.kind !== 'note') throw new Error('not a note')
    return note
  }
  const wrapped = (raw: unknown, name?: string) => ({ error: { message: 'Provider returned error', code: 503, metadata: { raw, ...(name && { provider_name: name }) } } })

  it('keeps OpenCode’s message when the body is malformed, a web page or too large', () => {
    for (const body of ['<html>private</html>', '{', 'private', JSON.stringify({ message: 'private'.repeat(10000) })]) {
      const note = failure('Slow down', body, 'provider.rate-limit')
      expect(note).toMatchObject({ tone: 'warn', text: 'Slow down', providerError: { status: '503 Service Unavailable' } })
      expect(note.providerError).not.toHaveProperty('from')
      expect(JSON.stringify(note)).not.toContain('private')
    }
  })

  it.each([
    ['JSON in a string', '{"error":{"message":"Screening is unavailable"}}'],
    ['JSON whose error is a string', '{"error":"Screening is unavailable"}'],
    ['JSON in a list', '[{"error":{"message":"Screening is unavailable"}}]'],
    ['a detail field', '{"detail":"Screening is unavailable"}'],
    ['an object', { message: 'Screening is unavailable' }],
    ['plain words', 'Screening is unavailable'],
  ])('says what the upstream provider said, sent as %s', (_, raw) => {
    expect(failure('Provider returned error', wrapped(raw, 'Nvidia'))).toMatchObject({
      text: 'Screening is unavailable',
      providerError: { from: 'upstream', upstream: 'Nvidia', opencodeMessage: 'Provider returned error' },
    })
  })

  it('shows no web page or broken JSON as upstream words', () => {
    for (const raw of ['<html>private</html>', '{"error":"private']) {
      const note = failure('Provider returned error', wrapped(raw))
      expect(note).toMatchObject({ text: 'Provider returned error', providerError: { from: 'provider' } })
      expect(JSON.stringify(note)).not.toContain('private')
    }
  })

  it('keeps an OpenCode message that says more, with the provider’s beside it', () => {
    const note = failure('Free limit reached. Resets in 3 hours', { error: { message: 'Rate limit exceeded' } }, 'provider.free-limit')
    expect(note).toMatchObject({ text: 'Free limit reached. Resets in 3 hours', providerError: { providerMessage: 'Rate limit exceeded' } })
    expect(note.providerError).not.toHaveProperty('from')
  })

  it('keeps long messages and their lines, and says where one was cut', () => {
    const long = `First line\n${'word '.repeat(500)}end`
    expect(failure(long, { error: { message: long } }).text).toBe(long)
    expect(failure('Provider returned error', wrapped(long)).text).toBe(long)
    const cut = failure('Provider returned error', wrapped('word '.repeat(2000))).text
    expect(cut.length).toBeLessThanOrEqual(4001)
    expect(cut.endsWith('…')).toBe(true)
  })

  it('takes credentials out but leaves long model names', () => {
    const say = (raw: string) => failure('Provider returned error', wrapped(raw)).text
    for (const name of [
      'some_really_long_model_name_v3_instruct_turbo', 'nvidia/llama-3.3-nemotron-super-49b-v1-instruct-2507',
      'Qwen3-235B-A22B-Instruct-2507-FP8-Throughput', 'claude-sonnet-4-20250514-long-context-window',
    ]) expect(say(`No endpoints for ${name} found`)).toBe(`No endpoints for ${name} found`)
    for (const secret of [
      `sk-or-v1-${'3f9a'.repeat(16)}`, 'sk-proj-Ab3dEf6hIj9kLmN0pQrStUvWxYz123456', '3f2b1c9d-8e7f-4a6b-9c0d-1e2f3a4b5c6d',
      'a'.repeat(40), 'gsk_x7Kq92LmPz04RtYw81VbNc55HdJf',
    ]) expect(say(`Bad key ${secret} here`)).toBe('Bad key … here')
    expect(say('Refused Bearer private')).toBe('Refused Bearer …')
  })

  it('knows a failure nobody answered only by its type', () => {
    expect(parseMessage({ id: 'n1', type: 'idle', outcome: 'failed', time: { created: 3 }, error: { type: 'provider.transport', message: 'ETIMEDOUT' } }))
      .toMatchObject({ text: 'ETIMEDOUT', providerError: { type: 'provider.transport' } })
  })
})
