// @vitest-environment happy-dom
import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { InboxThread } from '../src/shared/types'
import { SandboxStoppedState, useSandboxGate } from '../src/renderer/components/inbox/SandboxStopped'
import { ChatComposer } from '../src/renderer/components/inbox/ChatComposer'
import { useSandboxOverview } from '../src/renderer/store/sandbox-overview'

const thread = {
  id: 'ses_box',
  title: 'In a box',
  target: { kind: 'sandbox', sandbox: 'sbx0f37a930aaaa' },
  sandbox: { stack: 'base', branch: 'mde/sandbox-0f37a930', base: 'main' },
} as unknown as InboxThread

let status: string
let changed: ((next: { sandboxId: string; status: string }) => void) | undefined
const start = vi.fn<(req: { threadId: string }) => Promise<void>>()
let root: Root
let container: HTMLElement
const onStarted = vi.fn()

function Gate(): ReactElement | null {
  const gate = useSandboxGate(thread, onStarted)
  return gate.shut ? createElement(SandboxStoppedState, { thread, gate }) : createElement('p', { 'data-testid': 'open' })
}

const q = (selector: string): HTMLElement | null => container.querySelector<HTMLElement>(selector)

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  status = 'stopped'
  start.mockReset().mockImplementation(async () => { changed?.({ sandboxId: 'sbx0f37a930aaaa', status: 'running' }) })
  onStarted.mockReset()
  vi.stubGlobal('api', {
    sandbox: {
      state: vi.fn(async () => ({ sandboxId: 'sbx0f37a930aaaa', status, events: [], questions: [] })),
      onChanged: (callback: typeof changed) => { changed = callback; return () => { changed = undefined } },
      start,
      list: vi.fn(async () => []),
    },
  })
  useSandboxOverview.setState({ open: false, sandboxId: null })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

describe('a sandbox thread whose sandbox is stopped', () => {
  it('says so once, without red, and offers Start and the sandbox details', async () => {
    await act(async () => root.render(createElement(Gate)))
    await vi.waitFor(() => expect(q('[data-testid="sandbox-stopped"]')).not.toBeNull())
    expect(container.textContent).toContain('The sandbox is stopped')
    expect(container.textContent).toContain('0f37a930')
    expect(container.textContent).not.toContain('send a message')
    expect(q('[role="alert"]')).toBeNull()
    expect(q('[data-testid="sandbox-stopped-start"]')?.textContent).toBe('Start sandbox')
    await act(async () => q('[data-testid="sandbox-stopped-details"]')!.click())
    expect(useSandboxOverview.getState()).toMatchObject({ open: true, sandboxId: 'sbx0f37a930aaaa' })
  })

  it('starts the sandbox, then lets the thread load again', async () => {
    let finish!: () => void
    start.mockImplementation(() => new Promise<void>((resolve) => { finish = () => { changed?.({ sandboxId: 'sbx0f37a930aaaa', status: 'running' }); resolve() } }))
    await act(async () => root.render(createElement(Gate)))
    await vi.waitFor(() => expect(q('[data-testid="sandbox-stopped-start"]')).not.toBeNull())
    await act(async () => q('[data-testid="sandbox-stopped-start"]')!.click())
    expect(start).toHaveBeenCalledWith({ threadId: 'ses_box' })
    expect(q('[data-testid="sandbox-stopped-start"]')?.textContent).toBe('Starting…')
    expect((q('[data-testid="sandbox-stopped-start"]') as HTMLButtonElement).disabled).toBe(true)
    expect(container.textContent).toContain('Starting the sandbox…')
    await act(async () => finish())
    await vi.waitFor(() => expect(q('[data-testid="open"]')).not.toBeNull())
    expect(onStarted).toHaveBeenCalledTimes(1)
  })

  it('shows why a start failed, and Try again starts it once more', async () => {
    start.mockRejectedValueOnce(new Error('Docker is not running.'))
    await act(async () => root.render(createElement(Gate)))
    await vi.waitFor(() => expect(q('[data-testid="sandbox-stopped-start"]')).not.toBeNull())
    await act(async () => q('[data-testid="sandbox-stopped-start"]')!.click())
    await vi.waitFor(() => expect(q('[role="alert"]')?.textContent).toContain('Docker is not running.'))
    expect(q('[data-testid="sandbox-stopped-start"]')?.textContent).toBe('Try again')
    expect(onStarted).not.toHaveBeenCalled()
    await act(async () => q('[data-testid="sandbox-stopped-start"]')!.click())
    expect(start).toHaveBeenCalledTimes(2)
    await vi.waitFor(() => expect(onStarted).toHaveBeenCalledTimes(1))
  })

  it('leaves a running sandbox alone', async () => {
    status = 'running'
    await act(async () => root.render(createElement(Gate)))
    await vi.waitFor(() => expect(q('[data-testid="open"]')).not.toBeNull())
    expect(q('[data-testid="sandbox-stopped"]')).toBeNull()
  })
})

describe('the message box while the sandbox cannot be used', () => {
  it('says why quietly instead of an error, and takes no text', async () => {
    await act(async () => root.render(createElement(ChatComposer, {
      options: { status: 'error', error: 'The sandbox is stopped. Start it to continue.' },
      agent: null,
      model: null,
      onAgentChange: () => {},
      onModelChange: () => {},
      onRetryOptions: () => {},
      onSend: async () => {},
      unavailable: { text: 'Sandbox stopped' },
      placeholder: 'Start the sandbox to continue this thread',
    } as unknown as Parameters<typeof ChatComposer>[0])))
    expect(q('[data-testid="chat-composer-unavailable"]')?.textContent).toBe('Sandbox stopped')
    expect(container.textContent).not.toContain('Retry')
    expect(container.textContent).not.toContain('Start it to continue')
    expect(q('[data-testid="chat-input"] [contenteditable]')?.getAttribute('contenteditable')).toBe('false')
  })
})
