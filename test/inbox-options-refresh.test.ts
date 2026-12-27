// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatOptions, InboxFolder, InboxThread } from '../src/shared/types'
import { cancelScheduledRefreshes, OPTIONS_REFRESH_DELAY_MS, useInboxChat } from '../src/renderer/store/inbox-chat'
import { useWorkspace } from '../src/renderer/store/workspace'

const target = { kind: 'wsl' as const, distro: 'Ubuntu' }
const folder: InboxFolder = { id: 'fld_app', name: 'app', directory: '/home/me/app', target, createdAt: 1, lastUsedAt: 1 }
const thread = (id: string): InboxThread => ({
  id, title: id, directory: '/home/me/app', target, branch: 'main', status: 'idle',
  createdAt: 1, lastActivityAt: 1, readAt: 1, archived: false, folderId: 'fld_app',
} as InboxThread)
const offering = (...providers: string[]): ChatOptions => ({
  agents: [{ id: 'build', name: 'Build' }],
  models: providers.map((id) => ({ id: 'm', providerId: id, providerName: id, name: 'M' })),
  defaultModel: null, defaultAgent: 'build', skills: [],
})
const read = vi.fn<(key: unknown) => Promise<ChatOptions>>()
const shown = (id: string): string[] | string | undefined => {
  const state = useInboxChat.getState().options[id]
  return state?.status === 'ready' ? state.value.models.map((model) => model.providerId) : state?.status
}
const changed = (directory?: string, distro = 'Ubuntu'): void =>
  useInboxChat.getState().applyEvent({ type: 'models', target: { kind: 'wsl', distro }, ...(directory ? { directory } : {}) })
const settle = (): Promise<unknown> => vi.advanceTimersByTimeAsync(OPTIONS_REFRESH_DELAY_MS)

beforeEach(() => {
  vi.useFakeTimers()
  read.mockReset()
  vi.stubGlobal('api', { chat: { options: read } })
  cancelScheduledRefreshes()
  useWorkspace.setState({ inboxThreads: [thread('ses_one'), thread('ses_two')], selectedInboxThreadId: null })
  useInboxChat.setState({ folders: [folder], options: {}, threads: {} })
})

afterEach(() => {
  cancelScheduledRefreshes()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('models that change while the Inbox is open', () => {
  it('replaces an incomplete list once OpenCode has loaded the folder, reading once for both events', async () => {
    read.mockResolvedValueOnce(offering('openrouter')).mockResolvedValue(offering('openrouter', 'opencode'))
    await useInboxChat.getState().loadOptions({ folderId: folder.id })
    changed('/home/me/app')
    changed('/home/me/app')
    // The old choices stay usable meanwhile.
    expect(shown('folder:fld_app')).toEqual(['openrouter'])
    await settle()
    expect(shown('folder:fld_app')).toEqual(['openrouter', 'opencode'])
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('ignores other folders and other services', async () => {
    read.mockResolvedValue(offering('openrouter'))
    await useInboxChat.getState().loadOptions({ folderId: folder.id })
    changed('/home/me/other')
    changed('/home/me/app', 'Other')
    await settle()
    expect(read).toHaveBeenCalledTimes(1)
    changed()
    await settle()
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('reads the open thread at once and another one when it is opened', async () => {
    read.mockResolvedValue(offering('openrouter'))
    const { loadOptions } = useInboxChat.getState()
    await loadOptions({ threadId: 'ses_one' })
    await loadOptions({ threadId: 'ses_two' })
    useWorkspace.setState({ selectedInboxThreadId: 'ses_one' })
    read.mockClear()
    read.mockResolvedValue(offering('openrouter', 'opencode'))
    changed('/home/me/app')
    await settle()
    expect(read.mock.calls).toEqual([[{ threadId: 'ses_one' }]])
    const opening = loadOptions({ threadId: 'ses_two' })
    expect(shown('thread:ses_two')).toEqual(['openrouter'])
    await opening
    expect(shown('thread:ses_two')).toEqual(['openrouter', 'opencode'])
    await loadOptions({ threadId: 'ses_two' })
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('does not let a slow first read undo a later one', async () => {
    let answer!: (value: ChatOptions) => void
    read.mockReturnValueOnce(new Promise((resolve) => { answer = resolve })).mockResolvedValue(offering('openrouter', 'opencode'))
    const first = useInboxChat.getState().loadOptions({ folderId: folder.id })
    changed('/home/me/app')
    await settle()
    expect(shown('folder:fld_app')).toEqual(['openrouter', 'opencode'])
    answer(offering('openrouter'))
    await first
    expect(shown('folder:fld_app')).toEqual(['openrouter', 'opencode'])
  })

  it('does not let a slow read undo a later one that changed nothing', async () => {
    read.mockResolvedValue(offering('openrouter', 'opencode'))
    await useInboxChat.getState().loadOptions({ folderId: folder.id })
    let answer!: (value: ChatOptions) => void
    read.mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
    changed('/home/me/app')
    await settle()
    changed('/home/me/app')
    await settle()
    expect(read).toHaveBeenCalledTimes(3)
    answer(offering('openrouter'))
    await vi.advanceTimersByTimeAsync(0)
    expect(shown('folder:fld_app')).toEqual(['openrouter', 'opencode'])
  })

  it('keeps the choices when reading them again fails, and the same object when nothing changed', async () => {
    read.mockImplementation(async () => offering('opencode'))
    await useInboxChat.getState().loadOptions({ folderId: folder.id })
    const before = useInboxChat.getState().options
    changed('/home/me/app')
    await settle()
    expect(read).toHaveBeenCalledTimes(2)
    expect(useInboxChat.getState().options).toBe(before)
    read.mockRejectedValueOnce(new Error('down'))
    changed('/home/me/app')
    await settle()
    expect(shown('folder:fld_app')).toEqual(['opencode'])
  })
})
