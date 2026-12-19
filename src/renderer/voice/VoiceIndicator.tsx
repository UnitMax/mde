import { useEffect, useState } from 'react'
import { Mic, Square, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { cancel, insert, state, stop } from './dictation'

export function VoiceIndicator() {
  const { phase, message, backend } = state()
  const [level, setLevel] = useState(0)
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    if (phase !== 'recording') return
    const start = Date.now()
    setSeconds(0)
    setLevel(0)
    let disposed = false
    const interval = setInterval(async () => {
      const elapsed = Math.floor((Date.now() - start) / 1000)
      setSeconds(elapsed)
      if (elapsed >= 119) return void stop()
      try {
        const peak = await window.api.voice.level()
        if (!disposed) setLevel(Math.min(1, Math.sqrt(peak)))
      } catch {
        if (!disposed && state.getState().phase === 'recording') cancel('Check microphone access and the input in Settings → Voice.')
      }
    }, 100)
    return () => {
      disposed = true
      clearInterval(interval)
    }
  }, [phase])

  if (phase === 'idle') return null
  if (phase === 'review') return (
    <Dialog open onOpenChange={() => cancel()}>
      <DialogContent>
        <DialogTitle>Paste into terminal?</DialogTitle>
        <DialogDescription>Review the transcription from {backend}. MDE won’t press Enter.</DialogDescription>
        <p className="max-h-60 overflow-auto whitespace-pre-wrap break-words rounded bg-elevated p-3 font-mono text-sm">{message}</p>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => cancel()}>Cancel</Button>
          <Button onClick={() => insert(message)}>Paste</Button>
        </div>
      </DialogContent>
    </Dialog>
  )
  return (
    <div role="status" className="fixed bottom-12 left-1/2 z-[100] flex max-w-lg -translate-x-1/2 items-center gap-3 rounded-xl border border-line-strong bg-elevated px-3 py-2 text-sm text-fg shadow-xl">
      <Mic className="size-4 shrink-0 text-accent" />
      {phase === 'recording' ? <>
        <span className="tabular-nums">Recording {seconds}s</span>
        <span className="h-1 w-16 overflow-hidden rounded bg-hover"><span className="block h-full bg-accent" style={{ width: level * 100 + '%' }} /></span>
        <Button size="sm" onClick={() => void stop()}><Square className="size-3" /> Stop</Button>
      </> : phase === 'opening' ? 'Opening microphone…' : phase === 'transcribing' ? 'Transcribing locally…' : message}
      <Button size="icon-sm" variant="ghost" aria-label="Dismiss dictation" onClick={() => cancel()}><X className="size-4" /></Button>
    </div>
  )
}
