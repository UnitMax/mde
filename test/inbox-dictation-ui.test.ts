// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ChatComposer, type ChatComposerProps } from '../src/renderer/components/inbox/ChatComposer'
import { cancel, preferences } from '../src/renderer/voice/dictation'
import type { ChatDraft, ChatDraftRequest } from '../src/shared/types'
import type { VoiceLevel } from '../src/shared/voice'
import { messageInput } from './helpers/chat-input'

let dispose: (() => void) | undefined
let level: VoiceLevel
let draft: ChatDraft
const voice = {
  start: vi.fn(async () => undefined),
  level: vi.fn(async () => level),
  stop: vi.fn(async () => ({ text: 'hello world', backend: 'Vulkan' })),
  cancel: vi.fn(async () => undefined),
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  preferences.setState({ enabled: true })
})

afterEach(async () => {
  await act(async () => cancel())
  await act(async () => dispose?.())
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  document.body.innerHTML = ''
})

async function setup(onSend: ChatComposerProps['onSend'] = async () => {}) {
  draft = { text: 'Check the', revision: 0, attachments: [] }
  const request = vi.fn(async (input: ChatDraftRequest) => {
    if (input.action === 'text') draft = { ...draft, text: input.text, revision: draft.revision + 1 }
    return draft
  })
  Object.defineProperty(window, 'api', { configurable: true, value: { chat: { draft: request }, voice } })
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  dispose = () => root.unmount()
  const props: ChatComposerProps = {
    draftKey: 'thread:ses_one', agent: 'build', model: { id: 'm', providerId: 'p' },
    options: { status: 'ready', value: { agents: [], models: [], defaultModel: null, defaultAgent: null, skills: [] } },
    onAgentChange: () => {}, onModelChange: () => {}, onSend,
  }
  await act(async () => root.render(createElement(ChatComposer, props)))
  const find = (id: string) => container.querySelector(`[data-testid="${id}"]`)
  const box = find('chat-composer') as HTMLElement
  // The caret at the end, where the words go.
  const view = messageInput(container)
  await act(async () => view.dispatch({ selection: { anchor: view.state.doc.length } }))
  await act(async () => (container.querySelector('button[aria-label="Dictate"]') as HTMLButtonElement).click())
  return { container, box, find }
}

it('shows a streaming model’s words in the box, where they will be inserted, and inserts them on stop', async () => {
  level = { level: 0.4, streams: true, committed: 'hello', tentative: ' wor' }
  const { box, find } = await setup()
  await vi.waitFor(() => expect(find('chat-dictation')?.textContent).toBe(' hello wor'))
  expect(find('chat-dictation')!.lastElementChild!.textContent).toBe(' wor')
  expect(box.hasAttribute('data-dictating')).toBe(true)
  expect(find('voice-capsule')).toBeNull()
  expect(find('voice-stop')?.textContent).toContain('0:00')
  // New settled words are added to what is drawn, not redrawn with it.
  level = { ...level, committed: 'hello world', tentative: '' }
  await vi.waitFor(() => expect(find('chat-dictation')?.textContent).toBe(' hello world'))
  expect(Array.from(find('chat-dictation')!.querySelectorAll('.cm-dictation-new')).map((word) => word.textContent)).toEqual([' hello', ' world'])
  await act(async () => (find('voice-stop') as HTMLButtonElement).click())
  await vi.waitFor(() => expect(draft.text).toBe('Check the hello world '))
  expect(find('chat-dictation')).toBeNull()
  expect(box.hasAttribute('data-dictating')).toBe(false)
  expect(find('voice-stop')).toBeNull()
})

it('floats a waveform above the box for a model that does not stream', async () => {
  level = { level: 0.5, streams: false, committed: '', tentative: '' }
  const { box, find } = await setup()
  await vi.waitFor(() => expect(find('voice-capsule')).not.toBeNull())
  expect(box.contains(find('voice-capsule'))).toBe(true)
  expect(find('voice-waveform')!.children).toHaveLength(40)
  expect(find('chat-dictation')).toBeNull()
  expect(box.hasAttribute('data-dictating')).toBe(false)
  await act(async () => (find('voice-capsule')!.querySelector('button[aria-label="Discard dictation"]') as HTMLButtonElement).click())
  expect(find('voice-capsule')).toBeNull()
  expect(voice.cancel).toHaveBeenCalled()
  expect(draft.text).toBe('Check the')
})

it('shows only the stop button until the model has loaded', async () => {
  level = { level: 0.2, streams: null, committed: '', tentative: '' }
  const { find } = await setup()
  await vi.waitFor(() => expect(voice.level).toHaveBeenCalled())
  expect(find('voice-stop')).not.toBeNull()
  expect(find('voice-capsule')).toBeNull()
  expect(find('chat-dictation')).toBeNull()
})

it('replaces the waveform with a single progress indicator while transcribing', async () => {
  level = { level: 0.5, streams: false, committed: '', tentative: '' }
  const { find } = await setup()
  await vi.waitFor(() => expect(find('voice-waveform')).not.toBeNull())
  voice.stop.mockReturnValueOnce(new Promise(() => {}))
  await act(async () => (find('voice-stop') as HTMLButtonElement).click())
  const capsule = find('voice-capsule')!
  expect(find('voice-waveform')).toBeNull()
  expect(capsule.querySelector('svg')?.nextElementSibling?.textContent).toBe('Transcribing…')
  expect(capsule.querySelector('button[aria-label="Discard dictation"]')).not.toBeNull()
})

it('sends with the send button while recording: stops, inserts the words and sends them in one click', async () => {
  level = { level: 0.4, streams: true, committed: 'hello', tentative: '' }
  const onSend = vi.fn(async () => {})
  const { find } = await setup(onSend)
  await vi.waitFor(() => expect(find('chat-dictation')).not.toBeNull())
  const send = find('chat-send') as HTMLButtonElement
  expect(send.disabled).toBe(false)
  await act(async () => send.click())
  await vi.waitFor(() => expect(onSend).toHaveBeenCalledTimes(1))
  expect(voice.stop).toHaveBeenCalledTimes(1)
  expect((onSend.mock.calls[0] as unknown[])[0]).toBe('Check the hello world ')
  expect(find('voice-stop')).toBeNull()
})

it('sends nothing when the recording it stops held no speech', async () => {
  level = { level: 0.1, streams: false, committed: '', tentative: '' }
  voice.stop.mockResolvedValueOnce({ text: '  ', backend: 'Vulkan' })
  const onSend = vi.fn(async () => {})
  const { find } = await setup(onSend)
  await vi.waitFor(() => expect(find('voice-capsule')).not.toBeNull())
  await act(async () => (find('chat-send') as HTMLButtonElement).click())
  await vi.waitFor(() => expect(voice.stop).toHaveBeenCalled())
  await act(async () => {})
  expect(onSend).not.toHaveBeenCalled()
  expect(find('voice-stop')).toBeNull()
})
