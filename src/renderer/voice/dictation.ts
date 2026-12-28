import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { maxRecordingSeconds, type VoiceOptions } from '@shared/voice'
import { createWaveformMeter } from './waveform'
import { windowSettings } from '@/lib/window-settings'
import { isShortcut } from '@/store/shortcuts'

interface Preferences extends VoiceOptions {
  enabled: boolean
  hold: boolean
}

export const preferences = create<Preferences>()(persist<Preferences>(() => ({
  enabled: false, hold: false, device: '', backend: 'auto', language: '', idle: '5',
}), { name: 'mde.voice', storage: createJSONStorage(() => ({
  getItem: () => windowSettings.getItem('mde.voice'),
  setItem: (_name, value) => windowSettings.setItem('mde.voice', value),
  removeItem: () => windowSettings.removeItem('mde.voice'),
})) }))

interface Composer {
  element: HTMLElement
  /** What the box writes to, for those who show it. */
  id?: string
  insert(text: string): boolean
}

const composers = new WeakMap<HTMLElement, Composer>()
export function registerComposer(target: Composer): () => void {
  composers.set(target.element, target)
  return () => {
    composers.delete(target.element)
    if (state.getState().target === target) cancel()
  }
}

/** The box the element is in, or null: the innermost, as the answer to a quote is a box inside the message box. */
export function boxAt(element: Element | null): HTMLElement | null {
  let at = element as HTMLElement | null
  while (at && !composers.has(at)) at = at.parentElement
  return at
}

interface Status {
  phase: 'idle' | 'opening' | 'recording' | 'transcribing' | 'error'
  target?: Composer
  message: string
  backend: string
  /** Whole seconds recorded. */
  seconds: number
  /** Recent display heights (0 to 1, oldest first), one per poll, for the waveform. */
  levels: number[]
  /** Whether the model shows words while recording; null until it has loaded. */
  streams: boolean | null
  /** The words so far, when it does: settled, and the end the model may still change. */
  preview: { committed: string; tentative: string }
}

/** How many peaks the waveform keeps: four seconds at one poll per 100 ms. */
export const LEVEL_HISTORY = 40
const quiet = (): Pick<Status, 'seconds' | 'levels' | 'streams' | 'preview'> => ({
  seconds: 0, levels: [], streams: null, preview: { committed: '', tentative: '' },
})

export const state = create<Status>(() => ({ phase: 'idle', message: '', backend: '', ...quiet() }))
let generation = 0
let poller: ReturnType<typeof setInterval> | undefined

export function resetDictation(message = ''): void {
  generation++
  clearInterval(poller)
  state.setState({ phase: message ? 'error' : 'idle', target: undefined, message, ...quiet() })
}

export function cancel(message = ''): void {
  resetDictation(message)
  void window.api.voice.cancel().catch(() => undefined)
}

// Reads the level, the clock and the live words while recording. A hidden window's timers can run as rarely as
// once a second, so it stops a little before the helper's cutoff.
function poll(token: number): void {
  clearInterval(poller)
  const start = Date.now()
  const meter = createWaveformMeter()
  poller = setInterval(async () => {
    if (token !== generation || state.getState().phase !== 'recording') return clearInterval(poller)
    const seconds = Math.floor((Date.now() - start) / 1000)
    if (seconds >= maxRecordingSeconds - 2) return void stop()
    try {
      const { level, streams, committed, tentative } = await window.api.voice.level()
      if (token !== generation || state.getState().phase !== 'recording') return
      const { levels, preview } = state.getState()
      state.setState({
        seconds,
        streams,
        levels: [...levels.slice(1 - LEVEL_HISTORY), meter(level)],
        preview: preview.committed === committed && preview.tentative === tentative ? preview : { committed, tentative },
      })
    } catch {
      if (token === generation && state.getState().phase === 'recording') cancel('Check microphone access and the input in Settings → Voice.')
    }
  }, 100)
}

function fail(error: unknown): void {
  cancel(String(error).split('Error: ').pop() || 'Dictation failed.')
}

// Control, line-separator and bidi characters become spaces before insertion.
function plainText(text: string): string {
  return text.replace(/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/g, ' ')
}

/** Ends the recording and puts the words in the box; true once they are there. */
export async function stop(): Promise<boolean> {
  const { phase, target } = state.getState()
  if (phase === 'opening') {
    cancel()
    return false
  }
  if (phase !== 'recording' || !target) return false
  const token = generation
  clearInterval(poller)
  state.setState({ phase: 'transcribing' })
  try {
    const { text, backend } = await window.api.voice.stop()
    if (token !== generation) return false
    const message = plainText(text).trim()
    if (!message) {
      cancel('No speech detected.')
      return false
    }
    if (!target.element.isConnected || !target.element.getClientRects().length || !target.insert(message)) {
      cancel('The original message box is no longer available.')
      return false
    }
    state.setState({ phase: 'idle', backend, target: undefined, ...quiet() })
    return true
  } catch (error) {
    if (token === generation) fail(error)
    return false
  }
}

export async function toggle(element: HTMLElement | null): Promise<void> {
  const { enabled, device, backend, language, idle } = preferences.getState()
  if (!enabled) return
  if (state.getState().phase === 'recording') {
    await stop()
    return
  }
  if (state.getState().target) return
  const target = element && composers.get(element)
  if (!target) return
  const token = ++generation
  state.setState({ phase: 'opening', target, message: '', ...quiet() })
  try {
    await window.api.voice.start({ device, backend, language, idle })
    if (generation !== token) return
    state.setState({ phase: 'recording' })
    poll(token)
  } catch (error) {
    if (token === generation) fail(error)
  }
}

export function installVoiceKeys(): void {
  let held = ''
  window.addEventListener('keydown', (event) => {
    const { enabled, hold } = preferences.getState()
    const { phase } = state.getState()
    if (event.key === 'Escape' && phase !== 'idle') {
      event.stopImmediatePropagation()
      event.preventDefault()
      cancel()
      return
    }
    if (!enabled || !isShortcut(event, 'dictate')) return
    const element = boxAt(document.activeElement)
    if (!element) return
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
