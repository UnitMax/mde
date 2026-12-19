import { TriangleAlert, X } from 'lucide-react'
import { PastePreview } from '@/components/PastePreview'
import { pasteReview } from '@/terminal/paste-review'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { cancel, insert, state } from './dictation'
import { VoiceCapsule } from './VoiceUi'

/**
 * Dictation outside the message box: the waveform for a terminal (with the words, for a model that shows them),
 * the review before terminal text is pasted, and why a dictation ended. The message box draws its own.
 */
export function VoiceIndicator() {
  const { phase, message, backend, target, streams } = state()

  // Dictation strips line breaks. Review the exact remaining text with the
  // terminal's stricter unbracketed policy before allowing any paste.
  const review = phase === 'review' ? pasteReview(message, false) : null
  if (phase === 'review') return (
    <Dialog open onOpenChange={() => cancel()}>
      <DialogContent>
        <DialogTitle>Paste into terminal?</DialogTitle>
        <DialogDescription>Review the transcription from {backend}. MDE won’t press Enter.</DialogDescription>
        {review ? <PastePreview review={review} /> : (
          <p className="max-h-60 overflow-auto whitespace-pre-wrap break-words rounded bg-elevated p-3 font-mono text-sm">{message}</p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => cancel()}>Cancel</Button>
          <Button onClick={() => insert(message)}>Paste</Button>
        </div>
      </DialogContent>
    </Dialog>
  )
  if (phase === 'error') return (
    <div role="status" className="voice-glass soft-card voice-capsule-in fixed bottom-12 left-1/2 z-[100] flex max-w-[min(32rem,calc(100vw-2rem))] -translate-x-1/2 items-center gap-2.5 rounded-full border py-1.5 pl-3.5 pr-1.5 text-[12.5px] text-fg shadow-xl">
      <TriangleAlert aria-hidden className="h-3.5 w-3.5 shrink-0 text-danger" />
      <span className="min-w-0">{message}</span>
      <button type="button" aria-label="Dismiss" onClick={() => cancel()} className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-fg-subtle transition-colors hover:bg-hover hover:text-fg">
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  )
  if (phase === 'idle' || !target?.terminal) return null
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-12 z-[100] flex justify-center px-4">
      <VoiceCapsule words={!!streams} className="voice-capsule-in" />
    </div>
  )
}
