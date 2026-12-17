import { describe, expect, it } from 'vitest'
import { sandboxStatusLabel } from '../src/renderer/lib/sandbox-status'

describe('sandboxStatusLabel', () => {
  it('tells apart what MDE knows and what Docker says', () => {
    expect(sandboxStatusLabel({ status: 'running', containers: 'running' }).label).toBe('Running')
    expect(sandboxStatusLabel({ status: 'stopped', containers: 'running' }).label).toBe('Running, not watched')
    expect(sandboxStatusLabel({ status: 'running', containers: 'stopped' }).label).toBe('Broken')
    expect(sandboxStatusLabel({ status: 'stopped', containers: 'stopped' }).label).toBe('Stopped')
    expect(sandboxStatusLabel({ status: 'stopped', containers: 'missing' }).label).toBe('Missing')
    for (const status of ['running', 'stopped'] as const) {
      expect(sandboxStatusLabel({ status, containers: 'unknown' }).label).toBe('Unknown')
      expect(sandboxStatusLabel({ status, containers: 'partly' }).label).toBe('Partly running')
    }
    expect(sandboxStatusLabel({ status: 'failed', containers: 'running' }).label).toBe('Failed')
    expect(sandboxStatusLabel({ status: 'starting', containers: 'stopped' }).label).toBe('Starting')
  })
})

describe('the thread list sandbox switch', () => {
  it('is on unless turned off', async () => {
    const store = new Map<string, string>()
    const storage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value) } }
    const previous = (globalThis as { localStorage?: unknown }).localStorage
    ;(globalThis as { localStorage?: unknown }).localStorage = storage
    try {
      const { getInboxSandboxRows, saveInboxSandboxRows } = await import('../src/renderer/lib/inbox-settings')
      expect(getInboxSandboxRows()).toBe(true)
      saveInboxSandboxRows(false)
      expect(getInboxSandboxRows()).toBe(false)
      saveInboxSandboxRows(true)
      expect(getInboxSandboxRows()).toBe(true)
    } finally {
      ;(globalThis as { localStorage?: unknown }).localStorage = previous
    }
  })
})
