import { useEffect, useState, type RefObject } from 'react'
import { preferences, registerComposer, state, stop, toggle } from './dictation'

export interface BoxDictation {
  /** Voice dictation is on in the settings. */
  enabled: boolean
  /** A dictation goes into this box, from opening the microphone until its words are there. */
  active: boolean
  /** It can be stopped and sent now. */
  recording: boolean
  /** The box is waiting for the words, to send them. */
  sending: boolean
  /** The model shows words while recording: they are drawn in the box as they come. */
  preview: { committed: string; tentative: string } | null
  /** The model does not: a waveform floats above the box instead. */
  waveform: boolean
  toggle: () => void
  /** Stops the recording, puts its words in the box, and then sends with `onSend`. Nothing heard, nothing sent. */
  send: (background?: boolean) => Promise<void>
}

/** Dictation into a message box: the Inbox's own and a side chat's. */
export function useDictation({ box, id, ready, insert, onSend }: {
  box: RefObject<HTMLElement>
  /** What the box writes to; a dictation does not follow it to another. */
  id: string | undefined
  /** The box takes text now. */
  ready: boolean
  /** Puts the words at the caret; false when they no longer belong there. */
  insert: (text: string) => boolean
  /** Sends what the box holds, called once it has the words. */
  onSend: (background: boolean) => void
}): BoxDictation {
  const enabled = preferences((s) => s.enabled)
  useEffect(() => {
    const element = box.current
    if (!element || !enabled || !ready) return undefined
    return registerComposer({ element, insert })
    // `insert` is the one of the render that registered, so that it still knows the `id` it was for.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, ready, id])

  const target = state((s) => s.target)
  const phase = state((s) => s.phase)
  const streams = state((s) => s.streams)
  const preview = state((s) => s.preview)
  const active = !!target && target.element === box.current && (phase === 'opening' || phase === 'recording' || phase === 'transcribing')

  // 'stopping' while the words are worked out; then the next render, which has them in the box, sends.
  const [pending, setPending] = useState<{ step: 'stopping' | 'ready'; background: boolean } | null>(null)
  useEffect(() => {
    if (pending?.step !== 'ready') return
    setPending(null)
    onSend(pending.background)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending])

  return {
    enabled,
    active,
    recording: active && phase === 'recording' && !pending,
    sending: pending !== null,
    preview: active && streams === true ? preview : null,
    waveform: active && streams === false && phase !== 'opening',
    toggle: () => void toggle(box.current),
    send: async (background = false) => {
      setPending({ step: 'stopping', background })
      setPending(await stop() ? { step: 'ready', background } : null)
    },
  }
}
