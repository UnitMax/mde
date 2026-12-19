import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Mic, Square, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { maxRecordingSeconds } from '@shared/voice'
import { cancel, insert, plainText, state, stop } from './dictation'

export function VoiceIndicator() {
  const { phase, message, backend } = state()
  const [level, setLevel] = useState(0)
  const [seconds, setSeconds] = useState(0)
  const [preview, setPreview] = useState({ committed: '', tentative: '' })
  const [overflowing, setOverflowing] = useState(false)
  const previewRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const box = previewRef.current
    // Content that overflows the top of a bottom-aligned box is not counted in scrollHeight.
    setOverflowing(!!box?.firstElementChild && box.firstElementChild.clientHeight > box.clientHeight + 1)
  }, [preview])
  useEffect(() => {
    if (phase !== 'recording') return
    const start = Date.now()
    setSeconds(0)
    setLevel(0)
    setPreview({ committed: '', tentative: '' })
    let disposed = false
    const interval = setInterval(async () => {
      const elapsed = Math.floor((Date.now() - start) / 1000)
      setSeconds(elapsed)
      // A hidden window's timers can run as rarely as once a second; stop well before the helper's cutoff.
      if (elapsed >= maxRecordingSeconds - 2) return void stop()
      try {
        const { level: peak, committed, tentative } = await window.api.voice.level()
        if (disposed) return
        setLevel(Math.min(1, Math.sqrt(peak)))
        setPreview((last) => last.committed === committed && last.tentative === tentative ? last : { committed, tentative })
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
  const live = (phase === 'recording' || phase === 'transcribing') && (preview.committed + preview.tentative).trim()
  return (
    <div role="status" className="fixed bottom-12 left-1/2 z-[100] flex w-max max-w-[min(32rem,calc(100vw-2rem))] -translate-x-1/2 flex-col gap-2 rounded-xl border border-line-strong bg-elevated px-3 py-2 text-sm text-fg shadow-xl">
      {live && (
        // Newest words stay at the bottom; older lines scroll out of the top.
        <div ref={previewRef} data-testid="voice-preview" className={'flex max-h-[4.5em] min-w-72 flex-col justify-end overflow-hidden leading-normal' + (overflowing ? ' [mask-image:linear-gradient(to_bottom,transparent,black_1.2em)]' : '')}>
          <p className="break-words">
            {plainText(preview.committed)}
            {preview.tentative && <span className="text-fg-muted">{plainText(preview.tentative)}</span>}
          </p>
        </div>
      )}
      <div className="flex items-center gap-3">
        <Mic className="size-4 shrink-0 text-accent" />
        {phase === 'recording' ? <>
          <span className="tabular-nums">Recording {seconds}s</span>
          <span className="h-1 w-16 overflow-hidden rounded bg-hover"><span className="block h-full bg-accent" style={{ width: level * 100 + '%' }} /></span>
          <Button size="sm" onClick={() => void stop()}><Square className="size-3" /> Stop</Button>
        </> : phase === 'opening' ? 'Opening microphone…' : phase === 'transcribing' ? (live ? 'Finishing…' : 'Transcribing locally…') : message}
        <Button size="icon-sm" variant="ghost" className="ml-auto" aria-label="Dismiss dictation" onClick={() => cancel()}><X className="size-4" /></Button>
      </div>
    </div>
  )
}
