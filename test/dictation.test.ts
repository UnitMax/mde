// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cancel, insert, preferences, registerDestination, state, stop, toggle } from '../src/renderer/voice/dictation'

const voice = {
  start: vi.fn(async () => undefined),
  stop: vi.fn(async () => ({ text: 'one\n\x1btwo\r', backend: 'CPU' })),
  cancel: vi.fn(async () => undefined),
}
const element = document.createElement('div')
const paste = vi.fn(() => true)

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

it('requires review and strips control characters before a terminal paste', async () => {
  const remove = registerDestination({ element, terminal: true, insert: paste })
  await toggle(element)
  await stop()
  expect(state.getState().phase).toBe('review')
  expect(paste).not.toHaveBeenCalled()
  insert(state.getState().message)
  expect(paste).toHaveBeenCalledWith('one  two')
  remove()
})

it('discards a late transcription when the draft changes', async () => {
  const remove = registerDestination({ element, terminal: false, insert: paste })
  await toggle(element)
  const pending = stop()
  remove()
  await pending
  expect(state.getState().phase).toBe('idle')
  expect(paste).not.toHaveBeenCalled()
})

it('inserts once into the original composer on toggle', async () => {
  const remove = registerDestination({ element, terminal: false, insert: paste })
  await toggle(element)
  await toggle(element)
  expect(paste).toHaveBeenCalledTimes(1)
  expect(state.getState().backend).toBe('CPU')
  remove()
})
