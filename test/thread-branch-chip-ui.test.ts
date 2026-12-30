// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ThreadBranchChip } from '../src/renderer/components/inbox/ThreadBranchChip'
import { useInboxChanges } from '../src/renderer/store/inbox-changes'
import type { InboxThread } from '../src/shared/types'

const thread = (patch: Partial<InboxThread> = {}): InboxThread => ({
  id: 'ses_one', title: 'Add numbers', directory: '/home/me/app', target: { kind: 'native' }, branch: 'main', status: 'idle',
  createdAt: 1, lastActivityAt: 1, readAt: 1, archived: false, folderId: 'fld_app', ...patch,
})

let root: Root
let container: HTMLDivElement
const openGraph = useInboxChanges.getState().openGraph
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
  useInboxChanges.setState({ openGraph })
  vi.unstubAllGlobals()
})
const render = (value: InboxThread): Promise<void> => act(async () => root.render(createElement(ThreadBranchChip, { thread: value })))
const chip = (): HTMLElement | null => container.querySelector('[data-testid="chat-thread-branch"]')

describe('the branch under an open thread’s message box', () => {
  it('opens the branch’s Git graph', async () => {
    const open = vi.fn()
    useInboxChanges.setState({ openGraph: open })
    await render(thread())
    expect(chip()?.textContent).toBe('main')
    await act(async () => { chip()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    await act(async () => document.querySelector<HTMLElement>('[data-testid="chat-thread-branch-graph"]')!.click())
    expect(open).toHaveBeenCalledWith('ses_one')
  })

  it('says that a thread works in a worktree', async () => {
    await render(thread({ worktree: { repository: '/home/me/app', root: '/home/me/tree', branch: 'mde/1', base: 'main' }, branch: undefined }))
    expect(chip()?.textContent).toBe('mde/1')
    expect(chip()?.getAttribute('title')).toBe('Works in a worktree, on mde/1')
  })

  it('is not there without a branch', async () => {
    await render(thread({ branch: undefined }))
    expect(chip()).toBeNull()
  })
})
