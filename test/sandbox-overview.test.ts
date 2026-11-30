import { describe, expect, it } from 'vitest'
import { sandboxStatusLabel } from '../src/renderer/components/inbox/SandboxOverview'

describe('sandboxStatusLabel', () => {
  it('tells apart what MDE knows and what Docker says', () => {
    expect(sandboxStatusLabel({ status: 'running', containers: 'running' }).label).toBe('Running')
    expect(sandboxStatusLabel({ status: 'stopped', containers: 'running' }).label).toBe('Running, not watched')
    expect(sandboxStatusLabel({ status: 'running', containers: 'stopped' }).label).toBe('Broken')
    expect(sandboxStatusLabel({ status: 'stopped', containers: 'stopped' }).label).toBe('Stopped')
    expect(sandboxStatusLabel({ status: 'stopped', containers: 'missing' }).label).toBe('Missing')
    expect(sandboxStatusLabel({ status: 'failed', containers: 'running' }).label).toBe('Failed')
    expect(sandboxStatusLabel({ status: 'starting', containers: 'stopped' }).label).toBe('Starting')
  })
})
