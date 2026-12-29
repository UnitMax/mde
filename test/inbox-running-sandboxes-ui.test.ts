// @vitest-environment happy-dom
import { act, createElement, Fragment } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SandboxSummary } from '../src/shared/sandbox'
import type { InboxThread } from '../src/shared/types'
import { InboxPanel } from '../src/renderer/components/InboxPanel'
import { InboxSidebarTools } from '../src/renderer/components/inbox/InboxSidebarTools'
import { useInboxChat } from '../src/renderer/store/inbox-chat'
import { useInboxDrafts } from '../src/renderer/store/inbox-drafts'
import { useInboxView } from '../src/renderer/store/inbox-view'
import { useSandboxOverview } from '../src/renderer/store/sandbox-overview'
import { refreshSandboxStatus } from '../src/renderer/store/sandbox-status'
import { useWorkspace } from '../src/renderer/store/workspace'

const OLD = Date.now() - 40 * 24 * 3_600_000
function thread(id: string, sandbox?: string, overrides: Partial<InboxThread> = {}): InboxThread {
  return {
    id, title: id, directory: '/home/me/app', branch: 'main', folderId: 'fld_app', createdAt: 1, lastActivityAt: OLD, readAt: Date.now(),
    archived: false, status: 'completed', target: sandbox ? { kind: 'sandbox', sandbox } : { kind: 'native' },
    ...(sandbox ? { sandbox: { stack: 'base' as const, branch: `mde/${sandbox}`, base: 'main' } } : {}), ...overrides,
  }
}
function sandbox(sandboxId: string, containers: SandboxSummary['containers'], threadIds: string[], overrides: Partial<SandboxSummary> = {}): SandboxSummary {
  return {
    sandboxId, containers, threadIds, folderId: 'fld_app', stack: 'base', branch: `mde/${sandboxId}`, base: 'main', createdAt: 1, host: 'This computer',
    // Left running while MDE was closed: Docker says so, MDE does not watch it yet.
    status: 'stopped', questions: 0, uploaded: 0, allow: [], directModel: false, ...overrides,
  }
}

let list: SandboxSummary[]
let root: Root
let container: HTMLDivElement
const stop = vi.fn(async (_ref: { sandboxId: string }) => undefined)
const q = (id: string): HTMLElement | null => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const click = (id: string) => act(async () => q(id)!.click())
const rows = (): string[] => Array.from(document.querySelectorAll('[data-testid^="inbox-thread-title-"]'), (item) => item.textContent!).sort()
const reread = () => act(async () => refreshSandboxStatus())
const menu = (id: string) => act(async () => { q(`inbox-thread-${id}`)!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })) })

beforeEach(async () => {
  localStorage.clear()
  vi.clearAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('IntersectionObserver', undefined)
  list = [
    sandbox('sbx_a', 'running', ['old', 'parked']),
    sandbox('sbx_b', 'stopped', ['asleep']),
    sandbox('sbx_c', 'partly', [], { folderId: 'fld_web' }),
  ]
  vi.stubGlobal('api', {
    inbox: { changes: vi.fn(), previews: vi.fn(async () => undefined) },
    chat: { drafts: vi.fn(async () => ({ drafts: [], threads: [] })) },
    automations: { list: vi.fn(async () => []) },
    sandbox: {
      state: async () => ({ ...list[2], events: [], questions: [] }),
      diskUsage: async () => ({ workspace: 0, home: 0, settings: 0, containers: 0 }),
      list: async () => list, settings: async () => ({ recipes: [] }), onChanged: () => () => undefined, stop,
    },
  })
  useWorkspace.setState({
    platform: { platform: 'darwin', isWindows: false }, selectedInboxThreadId: null, inboxCues: {},
    inboxThreads: [thread('plain', undefined, { lastActivityAt: Date.now() }), thread('old', 'sbx_a'), thread('parked', 'sbx_a', { archived: true }), thread('asleep', 'sbx_b')],
  })
  useInboxView.setState({ previews: false, snoozedOpen: false, olderOpen: true, projectFilter: null })
  useInboxDrafts.setState({ drafts: [], threadDrafts: [], page: { id: 'drf_page', opened: false } })
  useInboxChat.setState({ foldersLoaded: true, folders: ['app', 'web'].map((name) => ({
    id: `fld_${name}`, name, directory: `/home/me/${name}`, target: { kind: 'native' as const }, createdAt: 1, lastUsedAt: 1,
  })) })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root.render(createElement(Fragment, null, createElement(InboxPanel), createElement(InboxSidebarTools))))
  await reread()
})

afterEach(async () => {
  await act(async () => root.unmount())
  useSandboxOverview.setState({ open: false, sandboxId: null })
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

it('counts running sandboxes, also those MDE does not watch and those without a thread, and marks their rows', async () => {
  expect(q('inbox-running-sandboxes')!.textContent).toContain('2 sandboxes running')
  expect(q('sandbox-running-count')!.textContent).toBe('2')
  expect(q('sandbox-overview-button')!.getAttribute('aria-label')).toBe('Sandboxes (2 running)')
  expect(q('inbox-thread-sandbox-old')!.dataset.running).toBe('true')
  expect(q('inbox-thread-sandbox-asleep')!.dataset.running).toBeUndefined()
})

it('narrows the list to the threads of running sandboxes, parked ones too, and back', async () => {
  expect(rows()).toEqual(['asleep', 'old', 'plain'])
  await click('inbox-running-sandboxes')
  expect(q('inbox-running-sandboxes')!.getAttribute('aria-pressed')).toBe('true')
  expect(rows()).toEqual(['old', 'parked'])
  expect(q('inbox-threadless-sandboxes')!.textContent).toContain('1 without a thread')
  await click('inbox-threadless-sandboxes')
  expect(useSandboxOverview.getState()).toMatchObject({ open: true, sandboxId: 'sbx_c' })
  await act(async () => useSandboxOverview.getState().close())
  await click('inbox-running-sandboxes')
  expect(rows()).toEqual(['asleep', 'old', 'plain'])
})

it('goes away with the last running sandbox and does not narrow the list again by itself', async () => {
  await click('inbox-running-sandboxes')
  const before = list
  list = list.map((item) => ({ ...item, containers: 'stopped' as const }))
  await reread()
  expect(q('inbox-running-sandboxes')).toBeNull()
  expect(q('sandbox-running-count')).toBeNull()
  expect(rows()).toEqual(['asleep', 'old', 'plain'])
  list = before
  await reread()
  expect(q('inbox-running-sandboxes')!.getAttribute('aria-pressed')).toBe('false')
  expect(rows()).toEqual(['asleep', 'old', 'plain'])
})

it('counts only the project’s sandboxes in the line under a project filter, and all of them on the button', async () => {
  await act(async () => useInboxView.setState({ projectFilter: 'fld_web' }))
  expect(q('inbox-running-sandboxes')!.textContent).toContain('1 sandbox running')
  expect(q('sandbox-running-count')!.textContent).toBe('2')
  await click('inbox-running-sandboxes')
  expect(container.textContent).toContain('No thread uses a running sandbox.')
})

it('stops a running sandbox from the thread’s menu, saying how many threads share it', async () => {
  await menu('old')
  expect(q('inbox-thread-stop-sandbox-old')!.textContent).toBe('Stop sandbox2 threads')
  await click('inbox-thread-stop-sandbox-old')
  expect(stop).toHaveBeenCalledExactlyOnceWith({ sandboxId: 'sbx_a' })
})

it('does not offer Stop sandbox for a stopped sandbox or a thread without one', async () => {
  await menu('asleep')
  expect(document.querySelector('[role="menu"]')).toBeTruthy()
  expect(q('inbox-thread-stop-sandbox-asleep')).toBeNull()
  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  await menu('plain')
  expect(q('inbox-thread-stop-sandbox-plain')).toBeNull()
})
