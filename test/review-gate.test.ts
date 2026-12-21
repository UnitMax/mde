import { describe, expect, it, vi } from 'vitest'
import type { ChatPermission } from '../src/shared/types'
import { ReviewGate, type GateRequest, type ReviewGateDependencies } from '../src/main/inbox/review-gate'

const permission = (resources: string[], extra: Partial<ChatPermission> = {}): ChatPermission => ({
  id: 'per_1', action: 'shell', resources, revision: 'rev-1', ...extra,
})

function setup(options: {
  request?: GateRequest | null | Error
  answer?: string | { status: number }
  approve?: () => Promise<void>
  endpoint?: boolean
} = {}) {
  const answer = options.answer ?? '{"verdict":"allow","risk":"low","reason":"Runs the tests."}'
  let release: (() => void) | null = null
  const fetchGate = new Promise<void>((resolve) => { release = resolve })
  const fetcher = vi.fn(async () => {
    await fetchGate
    return typeof answer === 'string'
      ? new Response(JSON.stringify({ choices: [{ message: { content: answer } }] }))
      : new Response('{}', { status: answer.status })
  })
  const dependencies = {
    readRequest: vi.fn(async () => {
      if (options.request instanceof Error) throw options.request
      return options.request === undefined ? { permission: permission(['npm test']), callId: 'call-1' } : options.request
    }),
    context: vi.fn(async () => ({ directory: '/home/me/app', userMessages: ['Run the tests.'] })),
    endpoint: vi.fn(async () => options.endpoint === false ? null : { baseUrl: 'https://reviewer.example/v1', model: 'm', askMediumRisk: true }),
    approve: vi.fn(options.approve ?? (async () => {})),
    release: vi.fn(),
    changed: vi.fn(),
    remember: vi.fn(async () => {}),
    now: () => 5_000,
    fetch: fetcher as unknown as typeof fetch,
  } satisfies ReviewGateDependencies
  const gate = new ReviewGate(dependencies)
  const settle = async () => {
    release?.()
    for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 0))
  }
  return { gate, dependencies, settle, fetcher }
}

describe('review gate', () => {
  it('shows the request as being reviewed, then answers a safe one once and never lets it through', async () => {
    const { gate, dependencies, settle } = setup()
    gate.begin('ses_thread', 'ses_thread', 'per_1')
    // It says when the review began, and, once the settings are read, which model looks.
    expect(gate.review('per_1')).toEqual({ state: 'reviewing', since: 5_000 })
    expect(gate.holding('per_1')).toBe(true)
    expect(dependencies.changed).toHaveBeenCalledWith('ses_thread')
    await settle()
    expect(dependencies.approve).toHaveBeenCalledWith('ses_thread', 'ses_thread', 'per_1', 'rev-1', expect.any(Function))
    expect(dependencies.release).not.toHaveBeenCalled()
    expect(gate.review('per_1')).toBeUndefined()
    expect(dependencies.remember).toHaveBeenCalledWith('ses_thread', { callId: 'call-1', reason: 'Runs the tests.', by: 'model', at: 5_000, ms: 0, model: 'm' })
  })

  it('answers a subagent\'s request under the subagent\'s session', async () => {
    const { gate, dependencies, settle } = setup()
    gate.begin('ses_thread', 'ses_child', 'per_1')
    await settle()
    expect(dependencies.readRequest).toHaveBeenCalledWith('ses_thread', 'ses_child', 'per_1')
    expect(dependencies.approve).toHaveBeenCalledWith('ses_thread', 'ses_child', 'per_1', 'rev-1', expect.any(Function))
  })

  it('lets a risky request through with the reviewer\'s reason', async () => {
    const { gate, dependencies, settle } = setup({ answer: '{"verdict":"ask","risk":"high","reason":"Uploads a file."}' })
    gate.begin('ses_thread', 'ses_thread', 'per_1')
    await settle()
    expect(dependencies.approve).not.toHaveBeenCalled()
    expect(dependencies.release).toHaveBeenCalledWith('ses_thread')
    expect(gate.review('per_1')).toEqual({ state: 'asked', risk: 'high', reason: 'Uploads a file.', by: 'model', model: 'm' })
    expect(gate.holding('per_1')).toBe(false)
  })

  it('asks, saying why, when the reviewer cannot be reached or is not set up', async () => {
    const down = setup({ answer: { status: 503 } })
    down.gate.begin('ses_thread', 'ses_thread', 'per_1')
    await down.settle()
    expect(down.dependencies.release).toHaveBeenCalled()
    expect(down.gate.review('per_1')).toEqual({ state: 'unavailable', reason: 'The reviewer endpoint has a problem right now.' })

    const none = setup({ endpoint: false })
    none.gate.begin('ses_thread', 'ses_thread', 'per_1')
    await none.settle()
    expect(none.dependencies.approve).not.toHaveBeenCalled()
    expect(none.gate.review('per_1')).toMatchObject({ state: 'unavailable' })
  })

  it('gives way when the person answers during the review', async () => {
    const { gate, dependencies, settle } = setup()
    gate.begin('ses_thread', 'ses_thread', 'per_1')
    gate.settle('per_1')
    await settle()
    expect(dependencies.approve).not.toHaveBeenCalled()
    expect(dependencies.release).not.toHaveBeenCalled()
    expect(gate.review('per_1')).toBeUndefined()
  })

  it('drops the reviews of a thread that leaves the mode, once, and leaves other threads\' alone', async () => {
    const { gate, dependencies, settle } = setup()
    gate.begin('ses_thread', 'ses_thread', 'per_1')
    gate.begin('ses_thread', 'ses_child', 'per_2')
    gate.begin('ses_other', 'ses_other', 'per_3')
    gate.invalidate('ses_thread')
    gate.invalidate('ses_thread')
    expect(dependencies.release.mock.calls).toEqual([['ses_thread']])
    expect(gate.holding('per_1')).toBe(false)
    // Announced again, it is still not reviewed.
    gate.begin('ses_thread', 'ses_thread', 'per_1')
    await settle()
    expect(dependencies.approve.mock.calls.map((call) => (call as unknown[])[0])).toEqual(['ses_other'])
    expect(dependencies.release).toHaveBeenCalledTimes(1)
    for (const id of ['per_1', 'per_2']) expect(gate.review(id)).toMatchObject({ state: 'unavailable' })
    gate.settle('per_1')
    expect(gate.review('per_1')).toBeUndefined()
  })

  it('keeps what the reviewer said about a request it already left to the person', async () => {
    const { gate, dependencies, settle } = setup({ answer: '{"verdict":"ask","risk":"high","reason":"Uploads a file."}' })
    gate.begin('ses_thread', 'ses_thread', 'per_1')
    await settle()
    gate.invalidate('ses_thread')
    expect(gate.review('per_1')).toMatchObject({ state: 'asked', reason: 'Uploads a file.' })
    expect(dependencies.release).toHaveBeenCalledTimes(1)
  })

  it('still marks a call whose approval was already sent when the thread left the mode', async () => {
    let sent!: () => void
    const { gate, dependencies, settle } = setup({ approve: () => new Promise<void>((resolve) => { sent = resolve }) })
    gate.begin('ses_thread', 'ses_thread', 'per_1')
    await settle()
    gate.invalidate('ses_thread')
    sent()
    await settle()
    expect(dependencies.remember).toHaveBeenCalledWith('ses_thread', expect.objectContaining({ callId: 'call-1', by: 'model', model: 'm' }))
    expect(gate.review('per_1')).toBeUndefined()
  })

  it('still counts an approved call as answered when its mark cannot be kept', async () => {
    const { gate, dependencies, settle } = setup()
    dependencies.remember.mockRejectedValueOnce(new Error('disk full'))
    gate.begin('ses_thread', 'ses_thread', 'per_1')
    await settle()
    expect(dependencies.approve).toHaveBeenCalled()
    expect(dependencies.release).not.toHaveBeenCalled()
    expect(gate.review('per_1')).toBeUndefined()
  })

  it('lets the request through when the approval is refused, as for a request that changed', async () => {
    const { gate, dependencies, settle } = setup({ approve: async () => { throw new Error('This permission request changed.') } })
    gate.begin('ses_thread', 'ses_thread', 'per_1')
    await settle()
    expect(dependencies.release).toHaveBeenCalled()
    expect(gate.review('per_1')).toMatchObject({ state: 'unavailable', reason: expect.stringContaining('could not answer') })
    expect(dependencies.remember).not.toHaveBeenCalled()
  })

  it('drops a request that is gone before it could be read, and asks about one it cannot read', async () => {
    const gone = setup({ request: null })
    gone.gate.begin('ses_thread', 'ses_thread', 'per_1')
    await gone.settle()
    expect(gone.dependencies.release).not.toHaveBeenCalled()
    expect(gone.gate.review('per_1')).toBeUndefined()

    const broken = setup({ request: { permission: permission([], { incomplete: true }) } })
    broken.gate.begin('ses_thread', 'ses_thread', 'per_1')
    await broken.settle()
    expect(broken.fetcher).not.toHaveBeenCalled()
    expect(broken.dependencies.release).toHaveBeenCalled()

    const partial = setup({ request: { permission: permission(['git status'], { saveIncomplete: true }) } })
    partial.gate.begin('ses_thread', 'ses_thread', 'per_1')
    await partial.settle()
    expect(partial.dependencies.approve).not.toHaveBeenCalled()
    expect(partial.dependencies.release).toHaveBeenCalled()

    const failing = setup({ request: new Error('offline') })
    failing.gate.begin('ses_thread', 'ses_thread', 'per_1')
    await failing.settle()
    expect(failing.dependencies.release).toHaveBeenCalled()
    expect(failing.gate.review('per_1')).toMatchObject({ state: 'unavailable' })
  })

  it('reviews a request once, however often it is announced', async () => {
    const { gate, dependencies, settle } = setup()
    gate.begin('ses_thread', 'ses_thread', 'per_1')
    gate.begin('ses_thread', 'ses_thread', 'per_1')
    await settle()
    expect(dependencies.readRequest).toHaveBeenCalledTimes(1)
  })
})
