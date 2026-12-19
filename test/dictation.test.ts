// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cancel, installVoiceKeys, preferences, registerComposer, state, stop, toggle } from '../src/renderer/voice/dictation'

const voice = {
  start: vi.fn(async () => undefined),
  stop: vi.fn(async () => ({ text: 'one\n\x1btwo\r', backend: 'CPU' })),
  level: vi.fn(async () => ({ level: 0, streams: null, committed: '', tentative: '' })),
  cancel: vi.fn(async () => undefined),
}
const element = document.createElement('div')
element.tabIndex = 0
installVoiceKeys()
const insertText = vi.fn(() => true)

beforeEach(() => {
  vi.stubGlobal('api', { voice })
  preferences.setState({ enabled: true })
  document.body.append(element)
  vi.spyOn(element, 'getClientRects').mockReturnValue([new DOMRect()] as unknown as DOMRectList)
})

afterEach(() => {
  cancel()
  element.remove()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

it('leaves the shortcut alone outside an Inbox composer', () => {
  element.focus()
  const key = new KeyboardEvent('keydown', { code: 'KeyM', ctrlKey: true, shiftKey: true, cancelable: true })
  window.dispatchEvent(key)
  expect(key.defaultPrevented).toBe(false)
  expect(voice.start).not.toHaveBeenCalled()
})

it('discards a late transcription when the draft changes', async () => {
  const remove = registerComposer({ element, insert: insertText })
  await toggle(element)
  const pending = stop()
  remove()
  await pending
  expect(state.getState().phase).toBe('idle')
  expect(insertText).not.toHaveBeenCalled()
})

it('inserts once into the original composer on toggle', async () => {
  const remove = registerComposer({ element, insert: insertText })
  await toggle(element)
  await toggle(element)
  expect(insertText).toHaveBeenCalledTimes(1)
  expect(state.getState().backend).toBe('CPU')
  remove()
})

it('keeps recording when MDE loses focus', async () => {
  const remove = registerComposer({ element, insert: insertText })
  await toggle(element)
  window.dispatchEvent(new Event('blur'))
  await Promise.resolve()
  expect(state.getState().phase).toBe('recording')
  expect(voice.cancel).not.toHaveBeenCalled()
  expect(voice.stop).not.toHaveBeenCalled()
  remove()
})

it('transcribes a hold-to-record dictation when focus leaves before the key-up', async () => {
  preferences.setState({ hold: true, shortcut: 'M' })
  const remove = registerComposer({ element, insert: insertText })
  const input = document.createElement('textarea')
  element.append(input)
  input.focus()
  window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyM', key: 'M', ctrlKey: true, shiftKey: true }))
  await vi.waitFor(() => expect(state.getState().phase).toBe('recording'))
  window.dispatchEvent(new Event('blur'))
  await vi.waitFor(() => expect(insertText).toHaveBeenCalledWith('one  two'))
  expect(voice.cancel).not.toHaveBeenCalled()
  preferences.setState({ hold: false })
  remove()
})
