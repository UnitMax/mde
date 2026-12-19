import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { VoiceOptions } from '@shared/voice'

interface Preferences extends VoiceOptions {
  enabled: boolean
  shortcut: 'M' | 'D'
  hold: boolean
}

export const preferences = create<Preferences>()(persist<Preferences>(() => ({
  enabled: false, shortcut: 'M', hold: false, device: '', backend: 'auto', language: '', idle: '5',
}), { name: 'mde.voice' }))

interface Destination {
  element: HTMLElement
  terminal: boolean
  insert(text: string): boolean
}

const destinations = new WeakMap<HTMLElement, Destination>()
export function registerDestination(target: Destination): () => void {
  destinations.set(target.element, target)
  return () => {
    destinations.delete(target.element)
    if (state.getState().target === target) cancel()
  }
}

interface Status {
  phase: 'idle' | 'opening' | 'recording' | 'transcribing' | 'review' | 'error'
  target?: Destination
  message: string
  backend: string
}

export const state = create<Status>(() => ({ phase: 'idle', message: '', backend: '' }))
let generation = 0

export function cancel(message = ''): void {
  generation++
  state.setState({ phase: message ? 'error' : 'idle', target: undefined, message })
  void window.api.voice.cancel().catch(() => undefined)
}

function fail(error: unknown): void {
  cancel(String(error).split('Error: ').pop() || 'Dictation failed.')
}

// Control, line-separator and bidi characters become spaces before text is shown or inserted.
export function plainText(text: string): string {
  return text.replace(/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/g, ' ')
}

export function insert(text: string): void {
  const { target } = state.getState()
  if (!target || !target.element.isConnected || !target.element.getClientRects().length || !target.insert(text)) {
    cancel('The original input is no longer available.')
    return
  }
  state.setState({ phase: 'idle', target: undefined, message: '' })
}

export async function stop(): Promise<void> {
  const { phase, target } = state.getState()
  if (phase === 'opening') return cancel()
  if (phase !== 'recording' || !target) return
  const token = generation
  state.setState({ phase: 'transcribing' })
  try {
    const { text, backend } = await window.api.voice.stop()
    if (token !== generation) return
    const message = plainText(text).trim()
    if (!message) return cancel('No speech detected.')
    state.setState({ backend })
    if (target.terminal) state.setState({ phase: 'review', message })
    else insert(message)
  } catch (error) {
    if (token === generation) fail(error)
  }
}

export async function toggle(element: HTMLElement | null): Promise<void> {
  const { enabled, device, backend, language, idle } = preferences.getState()
  if (!enabled) return
  if (state.getState().phase === 'recording') return stop()
  if (state.getState().target) return
  while (element && !destinations.has(element)) element = element.parentElement
  const target = element && destinations.get(element)
  if (!target) return
  const token = ++generation
  state.setState({ phase: 'opening', target, message: '' })
  try {
    await window.api.voice.start({ device, backend, language, idle })
    if (generation === token) state.setState({ phase: 'recording' })
  } catch (error) {
    if (token === generation) fail(error)
  }
}

export function installVoiceKeys(): void {
  let held = ''
  window.addEventListener('keydown', (event) => {
    const { enabled, shortcut, hold } = preferences.getState()
    const { phase, target } = state.getState()
    if (event.key === 'Escape' && phase !== 'idle' && phase !== 'review') {
      event.stopImmediatePropagation()
      event.preventDefault()
      cancel()
      return
    }
    if (!enabled || !event.ctrlKey || !event.shiftKey || event.altKey || event.metaKey ||
        event.code !== 'Key' + shortcut || phase === 'review') return
    let element = document.activeElement as HTMLElement | null
    while (element && !destinations.has(element)) element = element.parentElement
    if (!target && !element) return
    event.preventDefault()
    event.stopImmediatePropagation()
    if (event.repeat) return
    if (hold) held = event.code
    void toggle(element)
  }, true)
  window.addEventListener('keyup', (event) => {
    if (held && event.code === held) {
      held = ''
      void stop()
    }
  }, true)
  // Dictation keeps recording while MDE is minimized or in the background. Only a
  // held shortcut ends here, because its key-up now goes to another window.
  window.addEventListener('blur', () => {
    if (!held) return
    held = ''
    void stop()
  })
}
