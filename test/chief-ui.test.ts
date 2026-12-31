// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InboxChiefRow } from '../src/renderer/components/inbox/InboxChief'
import { briefMe } from '../src/renderer/lib/chief'
import { threadActions } from '../src/renderer/lib/go-anywhere-actions'
import { countUnreadInboxThreads } from '../src/renderer/lib/inbox'
import { needsYou, needsYouCount } from '../src/renderer/lib/needs-you'
import { useInboxChat } from '../src/renderer/store/inbox-chat'
import { useInboxChanges } from '../src/renderer/store/inbox-changes'
import { useInboxDialogs } from '../src/renderer/store/inbox-dialogs'
import { useWorkspace } from '../src/renderer/store/workspace'
import type { InboxThread } from '../src/shared/types'

const model = { id: 'model-1', providerId: 'provider-1' }
const thread = (id: string, extra: Partial<InboxThread> = {}): InboxThread => ({
  id, title: id, directory: '/home/me/app', target: { kind: 'native' }, branch: 'main', folderId: 'fld_app',
  createdAt: 1, lastActivityAt: 100, readAt: 100, archived: false, status: 'completed', ...extra,
})
const chief = thread('ses_chief', { chief: true, title: 'x', customTitle: 'Chief of staff', readAt: 1 })

describe('the chief of staff’s row', () => {
  let root: Root
  let container: HTMLElement
  const status = vi.fn(async () => ({ state: 'missing', file: '~/.config/opencode/opencode.json', parseError: null }))
  const install = vi.fn(async () => ({ state: 'installed', file: '~/.config/opencode/opencode.json', parseError: null }))
  const startChief = vi.fn(async () => chief)
  const send = vi.fn(async (_request: unknown) => null)
  const settle = () => act(async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve() })
  const find = (id: string) => document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)
  const click = async (id: string) => { await act(async () => find(id)!.click()); await settle() }
  const show = async (threads: InboxThread[]) => {
    useWorkspace.setState({ ready: true, inboxThreads: threads, selectedInboxThreadId: null, fileTreeCollapsed: false })
    await act(async () => root.render(createElement(InboxChiefRow, { threads, now: 200 })))
    await settle()
  }

  beforeEach(() => {
    for (const mock of [status, install, startChief, send]) mock.mockClear()
    useInboxDialogs.setState({ chief: false })
    useInboxChat.setState({
      folders: [{ id: 'fld_app', name: 'App', directory: '/home/me/app', target: { kind: 'native' }, createdAt: 1, lastUsedAt: 1 }],
      composer: { model }, threads: {},
      options: { 'folder:fld_app': { status: 'ready', value: { agents: [], models: [] } } } as never,
      loadOptions: async () => {},
    })
    vi.stubGlobal('api', {
      mdeMcp: { status, install },
      chat: { startChief, send, messages: vi.fn(async () => ({ messages: [], older: null, running: false })), subscribe: vi.fn(async () => {}), requests: vi.fn(async () => ({ permissions: [], forms: [] })) },
      inbox: { setRead: vi.fn(async () => chief) },
    })
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
  })

  it('is set up in a dialog that installs the MDE MCP before it can start', async () => {
    await show([thread('a')])
    expect(find('inbox-chief')!.textContent).toContain('Set up')
    await click('inbox-chief')
    expect(find('chief-dialog')!.textContent).toContain('its model’s provider gets what it reads')
    expect(find('chief-start')!.disabled).toBe(true)
    await click('chief-install')
    expect(install).toHaveBeenCalledWith({ kind: 'native' })
    expect(find('chief-start')!.disabled).toBe(false)
    await click('chief-start')
    expect(startChief).toHaveBeenCalledWith({ folderId: 'fld_app', model })
    expect(useWorkspace.getState().selectedInboxThreadId).toBe('ses_chief')
    expect(find('chief-dialog')).toBeNull()
  })

  it('tells why it could not start and stays open', async () => {
    status.mockResolvedValueOnce({ state: 'installed', file: 'f', parseError: null })
    startChief.mockRejectedValueOnce(new Error('OpenCode does not have the MDE MCP server yet.'))
    await show([])
    await click('inbox-chief')
    await click('chief-start')
    expect(find('chief-error')!.textContent).toContain('does not have the MDE MCP server yet')
    expect(find('chief-start')!.disabled).toBe(false)
  })

  it('opens the thread once there is one, and beside it what needs the person', async () => {
    await show([chief, thread('asks', { status: 'attention', attentionReason: 'question' })])
    expect(find('inbox-chief-needs')!.title).toBe('Needs you: 1 waiting')
    await click('inbox-chief-needs')
    expect(useInboxChanges.getState().tab).toBe('needs')
    await click('inbox-chief')
    expect(useWorkspace.getState().selectedInboxThreadId).toBe('ses_chief')
    expect(find('chief-dialog')).toBeNull()
  })

  it('asks for a briefing without touching an unsent message, and not while it works', async () => {
    await show([chief])
    await act(async () => briefMe())
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ threadId: 'ses_chief', keepDraft: true }))
    send.mockClear()
    await show([{ ...chief, status: 'working' }])
    await act(async () => briefMe())
    expect(send).not.toHaveBeenCalled()
  })

  it('counts nowhere as one of the threads, and offers nothing a project’s thread has', () => {
    expect(countUnreadInboxThreads([chief])).toBe(0)
    expect(needsYouCount(needsYou([chief]))).toBe(0)
    expect(threadActions(chief, () => {}).map((action) => action.id)).toEqual(['find', 'rename'])
  })
})
