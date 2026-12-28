import { LoaderCircle, Square, TriangleAlert, X } from 'lucide-react'
import { cancel, LEVEL_HISTORY, state, stop } from './dictation'
import { cn } from '@/lib/utils'
import { useShortcutLabel } from '@/store/shortcuts'

const clock = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`

/**
 * Takes the microphone's place in the message box while it records: the last few levels, the time, and a square
 * that stops it. While the words are worked out it waits with a spinner. `small` is for a line of text.
 */
export function VoiceStopPill({ small = false }: { small?: boolean }): JSX.Element {
  const phase = state((s) => s.phase)
  const seconds = state((s) => s.seconds)
  const levels = state((s) => s.levels)
  const shortcut = useShortcutLabel('dictate')
  const busy = phase === 'transcribing'
  const recent = Array.from({ length: 5 }, (_, i) => levels[levels.length - 5 + i] ?? 0)
  return (
    <button
      type="button"
      data-testid="voice-stop"
      aria-label={busy ? 'Transcribing' : 'Stop dictation'}
      title={busy ? 'Transcribing…' : `Stop dictation${shortcut.hint}`}
      disabled={busy}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => void stop()}
      className={cn('flex shrink-0 items-center gap-2 rounded-full bg-accent/12 pl-2.5 pr-2 font-medium text-accent transition-colors hover:bg-accent/20 disabled:pointer-events-none', small ? 'h-6 text-[12px]' : 'mr-1 h-7 text-[12.5px]')}
    >
      {busy ? <LoaderCircle aria-hidden className="h-3.5 w-3.5 motion-safe:animate-spin" /> : (
        <span aria-hidden className="flex h-3.5 items-center gap-[2px]">
          {recent.map((level, i) => (
            <span key={i} className="w-[2.5px] rounded-full bg-current transition-[height] duration-100" style={{ height: 3 + level * 11 }} />
          ))}
        </span>
      )}
      <span className="tabular-nums">{clock(seconds)}</span>
      {!busy && <Square aria-hidden className="h-2.5 w-2.5 fill-current" />}
    </button>
  )
}

/** Mirrored bars of the recent levels, oldest on the left and fainter. */
function Waveform(): JSX.Element {
  const levels = state((s) => s.levels)
  const bars = Array.from({ length: LEVEL_HISTORY }, (_, i) => levels[levels.length - LEVEL_HISTORY + i] ?? 0)
  return (
    <span aria-hidden data-testid="voice-waveform" className="flex h-8 min-w-0 items-center justify-end gap-[2.5px] overflow-hidden">
      {bars.map((level, i) => (
        <span
          key={i}
          className="voice-bar w-[3px] shrink-0 rounded-full transition-[height] duration-100"
          style={{ height: Math.max(3, level * 30), opacity: 0.35 + 0.65 * (i / LEVEL_HISTORY) }}
        />
      ))}
    </span>
  )
}

function Transcribing(): JSX.Element {
  return (
    <>
      <LoaderCircle aria-hidden className="h-3.5 w-3.5 shrink-0 text-accent motion-safe:animate-spin" />
      <span className="flex h-8 items-center pr-1 text-[12.5px] text-fg-muted">Transcribing…</span>
    </>
  )
}

/** Waveform above a message box for models without live words. Over a narrow one it shows fewer of the older levels. */
export function VoiceCapsule(): JSX.Element {
  const phase = state((s) => s.phase)
  const seconds = state((s) => s.seconds)
  return (
    <div
      role="status"
      data-testid="voice-capsule"
      className="voice-glass soft-card voice-capsule-in pointer-events-auto flex min-w-0 max-w-full items-center gap-3 rounded-full border py-2 pl-3.5 pr-2 shadow-xl"
    >
      {phase === 'transcribing' ? <Transcribing /> : <>
        <span aria-hidden className="voice-dot h-2 w-2 shrink-0 rounded-full bg-danger" />
        <Waveform />
        <span className="w-9 shrink-0 text-right text-[12.5px] tabular-nums text-fg">{clock(seconds)}</span>
      </>}
      <span aria-hidden className="h-4 w-px shrink-0 bg-line-strong" />
      <span className="flex shrink-0 items-center gap-1 text-[11.5px] text-fg-subtle">
        <kbd aria-hidden className="rounded border border-line-strong px-1 font-sans text-[10.5px]">Esc</kbd>
        <button
          type="button"
          aria-label="Discard dictation"
          title="Discard (Esc)"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => cancel()}
          className="flex h-6 w-6 items-center justify-center rounded-full transition-colors hover:bg-hover hover:text-fg"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </span>
    </div>
  )
}

export function VoiceError() {
  const message = state((s) => s.phase === 'error' ? s.message : '')
  if (!message) return null
  return (
    <div role="status" className="voice-glass soft-card voice-capsule-in fixed bottom-12 left-1/2 z-[100] flex max-w-[min(32rem,calc(100vw-2rem))] -translate-x-1/2 items-center gap-2.5 rounded-full border py-1.5 pl-3.5 pr-1.5 text-[12.5px] text-fg shadow-xl">
      <TriangleAlert aria-hidden className="h-3.5 w-3.5 shrink-0 text-danger" />
      <span className="min-w-0">{message}</span>
      <button type="button" aria-label="Dismiss" onClick={() => cancel()} className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-fg-subtle transition-colors hover:bg-hover hover:text-fg">
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  )
}
