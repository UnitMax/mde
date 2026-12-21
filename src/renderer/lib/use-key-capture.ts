import { useEffect, useRef } from 'react'
import { chordOf, heldModifiers } from '@shared/shortcuts'
import { pressOf, useShortcuts } from '@/store/shortcuts'

interface KeyCapture {
  /** The modifiers held down right now, without a key yet. */
  onHeld: (modifiers: string[]) => void
  /** A whole chord was pressed. Returns whether that was all; otherwise the capture goes on. */
  onChord: (chord: string) => boolean
}

function swallow(event: KeyboardEvent): void {
  event.preventDefault()
  event.stopImmediatePropagation()
}

/** The keys just captured are still down: nothing answers them, nor their repeats, until one is let go. */
function untilReleased(): void {
  const again = (event: KeyboardEvent): void => { if (event.repeat) swallow(event) }
  const done = (event: Event): void => {
    if (event instanceof KeyboardEvent) swallow(event)
    window.removeEventListener('keydown', again, true)
    window.removeEventListener('keyup', done, true)
    window.removeEventListener('blur', done)
    window.removeEventListener('pointerdown', done, true)
    useShortcuts.getState().setRecording(false)
  }
  window.addEventListener('keydown', again, true)
  window.addEventListener('keyup', done, true)
  window.addEventListener('blur', done)
  window.addEventListener('pointerdown', done, true)
}

/** While active, every key press goes here and nowhere else: no shortcut, dialog or window menu sees it. */
export function useKeyCapture(active: boolean, capture: KeyCapture): void {
  const latest = useRef(capture)
  latest.current = capture
  useEffect(() => {
    if (!active) return
    useShortcuts.getState().setRecording(true)
    let captured = false
    const onKeyDown = (event: KeyboardEvent): void => {
      swallow(event)
      if (event.repeat || event.isComposing) return
      const press = pressOf(event)
      const chord = chordOf(press)
      if (chord === null) latest.current.onHeld(heldModifiers(press))
      else if (latest.current.onChord(chord)) captured = true
      else latest.current.onHeld([])
    }
    const onKeyUp = (event: KeyboardEvent): void => {
      swallow(event)
      latest.current.onHeld(heldModifiers(pressOf(event)))
    }
    const onBlur = (): void => latest.current.onHeld([])
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('keyup', onKeyUp, true)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('keyup', onKeyUp, true)
      window.removeEventListener('blur', onBlur)
      latest.current.onHeld([])
      if (captured) untilReleased()
      else useShortcuts.getState().setRecording(false)
    }
  }, [active])
}
