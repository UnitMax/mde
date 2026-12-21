// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ThreadHoverCard, ThreadHoverCardBody } from '../src/renderer/components/inbox/ThreadHoverCard'
import { useWorkspace } from '../src/renderer/store/workspace'
import type { InboxThread } from '../src/shared/types'

function thread(overrides: Partial<InboxThread> = {}): InboxThread {
  return {
    id: 'ses_one', title: 'Fix login', directory: '/home/me/app', target: { kind: 'wsl', distro: 'Ubuntu' }, branch: 'feature/login',
    model: { id: 'model-1', providerId: 'provider-1' }, status: 'completed', createdAt: 1, lastActivityAt: Date.now() - 60_000,
    readAt: Date.now(), archived: false, folderId: 'fld_app', ...overrides,
  }
}

let root: Root
let container: HTMLDivElement
const text = (selector: string): string => (document.body.querySelector(selector)?.textContent ?? '').replace(/\s+/g, ' ').trim()

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  useWorkspace.setState({ inboxThreads: [thread({ id: 'ses_parent', title: 'Old work' })] })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('the thread hover card', () => {
  it('says in words what the row only draws as icons, and where, on what and with what the thread runs', async () => {
    const shown = thread({
      forkedFrom: 'ses_parent', spawnedBy: {}, pinned: true, permissionMode: 'read-only',
      worktree: { repository: '/home/me/app', root: '/home/me/.wt/app', branch: 'mde/fix', base: 'main' },
    })
    await act(async () => root.render(createElement(ThreadHoverCardBody, { thread: shown, project: null, branch: 'mde/fix', hasDraft: true })))
    expect(text('[data-testid="inbox-thread-hover-where"]')).toBe('Ubuntu')
    // The worktree by its folder's name, and the branch it was cut from above its own.
    expect(text('[data-testid="inbox-thread-hover-place"]')).toBe('Worktree app')
    expect(text('[data-testid="inbox-thread-hover-base"]')).toBe('main')
    expect(text('[data-testid="inbox-thread-hover-branch"]')).toBe('mde/fix')
    expect(text('[data-testid="inbox-thread-hover-model"]')).toBe('provider-1/model-1')
    expect(text('[data-testid="inbox-thread-hover-permissions"]')).toBe('Read-only')
    expect(text('[data-testid="inbox-thread-hover-fork"]')).toBe('Forked from “Old work”')
    expect(text('[data-testid="inbox-thread-hover-agent"]')).toContain('Started by an agent')
    expect(text('[data-testid="inbox-thread-hover-pinned"]')).toContain('Pinned')
    expect(text('[data-testid="inbox-thread-hover-draft"]')).toContain('unsent message')
  })

  it('names a sandbox by its id, and the model by its full id once', async () => {
    const shown = thread({
      target: { kind: 'sandbox', sandbox: 'sbx48a9bfed0247' },
      sandbox: { stack: 'base', branch: 'mde/sandbox-48a9bfed', base: 'mybranch' } as InboxThread['sandbox'],
      model: { id: 'nvidia/nemotron:free', providerId: 'openrouter', variant: 'high' },
    })
    await act(async () => root.render(createElement(ThreadHoverCardBody, { thread: shown, project: null, branch: null, hasDraft: false })))
    expect(text('[data-testid="inbox-thread-hover-place"]')).toBe('Base sandbox')
    expect(text('[data-testid="inbox-thread-hover-sandbox-id"]')).toBe('sbx48a9bfed0247')
    expect(text('[data-testid="inbox-thread-hover-base"]')).toBe('mybranch')
    expect(text('[data-testid="inbox-thread-hover-branch"]')).toBe('mde/sandbox-48a9bfed')
    expect(text('[data-testid="inbox-thread-hover-model"]')).toBe('openrouter/nvidia/nemotron:free (high)')
  })

  it('says when a thread in the project folder is on no branch', async () => {
    await act(async () => root.render(createElement(ThreadHoverCardBody, { thread: thread(), project: null, branch: null, hasDraft: false })))
    expect(text('[data-testid="inbox-thread-hover-place"]')).toBe('Project folder')
    expect(document.body.querySelector('[data-testid="inbox-thread-hover-base"]')).toBeNull()
    expect(text('[data-testid="inbox-thread-hover-branch"]')).toBe('Not on a branch')
  })

  it('opens after the pointer rests on the row, not on the changes chip, and goes when it leaves', async () => {
    vi.useFakeTimers()
    const row = document.createElement('div')
    const chip = document.createElement('button')
    chip.dataset.testid = 'inbox-changes-ses_one'
    row.append(chip)
    document.body.append(row)
    await act(async () => root.render(createElement(ThreadHoverCard, { thread: thread(), anchor: row, project: null, branch: null, hasDraft: false })))
    const card = (): Element | null => document.body.querySelector('[data-testid="inbox-thread-hover-card"]')

    await act(async () => { row.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' })) })
    // It waits a third of a second, so running the pointer down the list opens nothing.
    await act(async () => { vi.advanceTimersByTime(300) })
    expect(card()).toBeNull()
    await act(async () => { vi.advanceTimersByTime(30) })
    expect(card()).not.toBeNull()
    expect(card()?.getAttribute('aria-hidden')).toBe('true')

    // Onto the changes chip, whose own list takes over.
    await act(async () => { chip.dispatchEvent(new PointerEvent('pointermove', { pointerType: 'mouse', bubbles: true })) })
    expect(card()).toBeNull()

    await act(async () => { row.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' })) })
    await act(async () => { vi.advanceTimersByTime(350) })
    expect(card()).not.toBeNull()
    await act(async () => { row.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' })) })
    expect(card()).toBeNull()
    row.remove()
  })
})
