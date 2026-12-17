import { describe, expect, it } from 'vitest'
import type { SandboxNetworkEvent } from '@shared/sandbox'
import { sandboxConnections, sandboxHostSummaries } from '../src/renderer/lib/sandbox-network'

let seq = 0
const event = (kind: SandboxNetworkEvent['kind'], id: string, time: number, extra: Partial<SandboxNetworkEvent> = {}): SandboxNetworkEvent =>
  ({ seq: ++seq, kind, id, time, ...extra })

const log: SandboxNetworkEvent[] = [
  event('allow', 'c1', 10, { host: 'openrouter.ai', port: 443, provider: 'openrouter' }),
  event('end', 'c1', 12, { host: 'openrouter.ai', port: 443, provider: 'openrouter', sent: 100, received: 200 }),
  event('ask', 'c2', 13, { host: 'agent.example.ai', port: 443 }),
  event('block', 'c2', 20, { host: 'agent.example.ai', port: 443, reason: 'refused' }),
  event('allow', 'c3', 30, { host: 'openrouter.ai', port: 443, provider: 'openrouter' }),
  event('end', 'c4', 31, { host: 'pypi.org', port: 443, sent: 5, received: 50 }),
  event('block', 'c5', 40, { host: 'agent.example.ai', port: 443 }),
]

describe('sandbox network log', () => {
  it('names a non-inference broker call by method and path', () => {
    const rows = sandboxConnections([
      event('block', 'c9', 50, { host: 'openrouter.ai', port: 443, via: 'broker', provider: 'openrouter', method: 'POST', path: '/keys', reason: 'denied' }),
      event('allow', 'c10', 51, { host: 'openrouter.ai', port: 443, via: 'broker', provider: 'openrouter' }),
    ])
    expect(rows.map((row) => row.call ?? null)).toEqual(['POST /keys', null])
  })

  it('marks what the tool reviewer of MDE sent for the sandbox', () => {
    const rows = sandboxConnections([event('allow', 'c11', 60, { host: 'llm.example', port: 443, via: 'reviewer' }), event('end', 'c11', 60, { host: 'llm.example', port: 443, via: 'reviewer', sent: 900 })])
    expect(rows).toEqual([expect.objectContaining({ reviewer: true, sent: 900, open: false })])
  })

  it('sums tool reviewer calls apart from the connections of the sandbox itself to the same host', () => {
    const hosts = sandboxHostSummaries([
      event('allow', 'm1', 70, { host: 'openrouter.ai', port: 443, via: 'broker', provider: 'openrouter' }),
      event('end', 'm1', 71, { host: 'openrouter.ai', port: 443, via: 'broker', provider: 'openrouter', sent: 100 }),
      event('allow', 'r1', 72, { host: 'openrouter.ai', port: 443, via: 'reviewer' }),
      event('end', 'r1', 72, { host: 'openrouter.ai', port: 443, via: 'reviewer', sent: 2000 }),
      event('allow', 'r2', 73, { host: 'openrouter.ai', port: 443, via: 'reviewer' }),
      event('end', 'r2', 73, { host: 'openrouter.ai', port: 443, via: 'reviewer', sent: 2200 }),
    ])
    expect(hosts.map((host) => [host.reviewer ?? false, host.count, host.sent])).toEqual([[true, 2, 4200], [false, 1, 100]])
  })

  it('makes one row of a connection’s opening and end, keeps refusals, and drops questions', () => {
    const rows = sandboxConnections(log)
    expect(rows.map((row) => [row.id, row.kind, row.open, row.sent ?? null])).toEqual([
      ['c1', 'allowed', false, 100],
      ['c2', 'refused', false, null],
      ['c3', 'allowed', true, null],
      ['c4', 'allowed', false, 5],
      ['c5', 'refused', false, null],
    ])
  })

  it('sums each host once, refused hosts first', () => {
    expect(sandboxHostSummaries(log).map((item) => [item.host, item.refused, item.count, item.open, item.sent, item.received, item.last])).toEqual([
      ['agent.example.ai', true, 2, 0, 0, 0, 40],
      ['pypi.org', false, 1, 0, 5, 50, 31],
      ['openrouter.ai', false, 2, 1, 100, 200, 30],
    ])
  })
})
