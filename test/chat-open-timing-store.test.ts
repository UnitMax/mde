// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { useInboxChat } from '../src/renderer/store/inbox-chat'
import { useWorkspace } from '../src/renderer/store/workspace'

describe('chat open timing in the store', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('times the thread that was chosen, once, from the choice to its drawn messages', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    vi.stubGlobal('api', {
      inbox: { folders: async () => ({ folders: [], composer: {} }) },
      chat: {
        onEvent: () => () => undefined,
        configure: async () => undefined,
        subscribe: async () => undefined,
        unsubscribe: async () => undefined,
        requests: async () => ({ permissions: [], forms: [] }),
        goal: async () => null,
        messages: async () => ({ messages: [], older: null, running: false, timing: { held: 1, conversation: 2, subagents: 3 } }),
      },
    })
    const stop = useInboxChat.getState().init()
    useWorkspace.getState().selectInboxThread('ses_one')
    const leave = useInboxChat.getState().openThread('ses_one')
    await vi.waitFor(() => expect(info).toHaveBeenCalledTimes(1))
    expect(String(info.mock.calls[0]![0])).toContain('(held messages 1 ms, conversation 2 ms, subagents 3 ms)')

    await useInboxChat.getState().refresh('ses_one')
    await new Promise((resolve) => setTimeout(resolve, 80))
    expect(info).toHaveBeenCalledTimes(1)
    leave()
    stop()
  })
})
