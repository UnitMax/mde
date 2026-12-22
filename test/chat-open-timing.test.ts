import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chatOpenAnswered, chatOpenFailed, chatOpenStarted } from '../src/renderer/lib/chat-open-timing'

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 60))

describe('chat open timing', () => {
  const info = vi.fn()

  beforeEach(() => {
    info.mockClear()
    vi.spyOn(console, 'info').mockImplementation(info)
    vi.stubGlobal('document', { hidden: false })
    vi.stubGlobal('requestAnimationFrame', (callback: () => void) => setTimeout(callback, 1))
  })
  afterEach(() => {
    chatOpenStarted(null, 0)
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('writes one line with times and counts and without the thread', async () => {
    chatOpenStarted('ses_one', 12)
    await settle()
    chatOpenAnswered('ses_one', 50, { held: 3, conversation: 40.4, subagents: 0 })
    chatOpenAnswered('ses_one', 50)
    await settle()
    expect(info).toHaveBeenCalledTimes(1)
    const line = String(info.mock.calls[0]![0])
    expect(line).toMatch(/^\[chat open\] total \d+ ms \| first drawing \d+ ms with 12 messages from memory/)
    expect(line).toContain('(held messages 3 ms, conversation 40 ms, subagents 0 ms)')
    expect(line).toMatch(/drawing 50 messages \d+ ms, on screen after \d+ ms$/)
    expect(line).not.toContain('ses_one')
  })

  it('says nothing for later reads, other threads, failures or a thread left before it was drawn', async () => {
    chatOpenAnswered('ses_one', 50)
    chatOpenStarted('ses_one', 0)
    chatOpenAnswered('ses_two', 50)
    chatOpenFailed('ses_one')
    chatOpenAnswered('ses_one', 50)
    chatOpenStarted('ses_one', 0)
    chatOpenAnswered('ses_one', 50)
    chatOpenStarted('ses_two', 0)
    await settle()
    expect(info).not.toHaveBeenCalled()
  })

  it('does not time a hidden window', async () => {
    vi.stubGlobal('document', { hidden: true })
    chatOpenStarted('ses_one', 0)
    chatOpenAnswered('ses_one', 50)
    await settle()
    expect(info).not.toHaveBeenCalled()
  })
})
