import { LoaderCircle, Square, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { cancel, LEVEL_HISTORY, plainText, preferences, state, stop } from './dictation'

const clock = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`

/**
 * Takes the microphone's place in the message box while it records: the last few levels, the time, and a square
 * that stops it. While the words are worked out it waits with a spinner.
 */
export function VoiceStopPill(): JSX.Element {
  const phase = state((s) => s.phase)
  const seconds = state((s) => s.seconds)
  const levels = state((s) => s.levels)
  const shortcut = preferences((s) => s.shortcut)
  const busy = phase === 'transcribing'
  const recent = Array.from({ length: 5 }, (_, i) => levels[levels.length - 5 + i] ?? 0)
  return (
    <button
      type="button"
      data-testid="voice-stop"
      aria-label={busy ? 'Transcribing' : 'Stop dictation'}
      title={busy ? 'Transcribing…' : `Stop dictation (Ctrl+Shift+${shortcut})`}
      disabled={busy}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => void stop()}
      className="mr-1 flex h-7 shrink-0 items-center gap-2 rounded-full bg-accent/12 pl-2.5 pr-2 text-[12.5px] font-medium text-accent transition-colors hover:bg-accent/20 disabled:pointer-events-none"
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
    <span aria-hidden data-testid="voice-waveform" className="flex h-8 items-center gap-[2.5px]">
      {bars.map((level, i) => (
        <span
          key={i}
          className="voice-bar w-[3px] rounded-full transition-[height] duration-100"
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
      <span aria-hidden className="relative flex h-8 items-center gap-[2.5px]">
        {Array.from({ length: LEVEL_HISTORY }, (_, i) => <span key={i} className="h-[3px] w-[3px] rounded-full bg-fg-subtle/60" />)}
        <span className="voice-sweep absolute inset-x-0 top-[14px] h-[3px] rounded-full" />
      </span>
      <span className="pr-1 text-[12.5px] text-fg-muted">Transcribing…</span>
    </>
  )
}

/**
 * The recording, drawn as a waveform with the time and a way to discard it. It sits centred above the message box
 * for a model that does not show words while recording, and floats at the bottom of the window for a terminal.
 * There, a model that does show words gets them above the waveform.
 */
export function VoiceCapsule({ words, className }: { words?: boolean; className?: string }): JSX.Element {
  const phase = state((s) => s.phase)
  const seconds = state((s) => s.seconds)
  const preview = state((s) => s.preview)
  const text = words ? plainText(preview.committed + preview.tentative).trim() : ''
  return (
    <div
      role="status"
      data-testid="voice-capsule"
      className={cn(
        'voice-glass soft-card pointer-events-auto flex flex-col border shadow-xl',
        text ? 'max-w-[min(34rem,calc(100vw-2rem))] gap-1 rounded-2xl px-3.5 pb-1.5 pt-2.5' : 'rounded-full',
        className,
      )}
    >
      {text && (
        // Newest words stay at the bottom; older lines scroll out of the top.
        <div className="flex max-h-[4.5em] flex-col justify-end overflow-hidden text-[13px] leading-normal text-fg-muted">
          <p className="break-words">{text}</p>
        </div>
      )}
      <div className={cn('flex items-center gap-3', !text && 'py-2 pl-3.5 pr-2')}>
        {phase === 'transcribing' ? <Transcribing /> : phase === 'opening' ? (
          <span className="flex h-8 items-center gap-2 pr-1 text-[12.5px] text-fg-muted">
            <LoaderCircle aria-hidden className="h-3.5 w-3.5 text-accent motion-safe:animate-spin" />Opening microphone…
          </span>
        ) : <>
          <span aria-hidden className="voice-dot h-2 w-2 shrink-0 rounded-full bg-danger" />
          <Waveform />
          <span className="w-9 text-right text-[12.5px] tabular-nums text-fg">{clock(seconds)}</span>
        </>}
        <span aria-hidden className="h-4 w-px bg-line-strong" />
        <span className="flex items-center gap-1 text-[11.5px] text-fg-subtle">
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
    </div>
  )
}
