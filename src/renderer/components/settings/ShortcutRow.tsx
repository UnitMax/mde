import { useContext, useEffect, useRef, useState } from 'react'
import { Plus, RotateCcw, SquareTerminal } from 'lucide-react'
import { Highlight, SettingsQueryContext, settingsMatch } from '@/components/settings/settings-ui'
import { Button } from '@/components/ui/button'
import { useKeyCapture } from '@/lib/use-key-capture'
import { cn } from '@/lib/utils'
import { useShortcutEditor, type ShortcutClash } from '@/store/shortcut-editor'
import { useShortcutKeys } from '@/store/shortcuts'
import {
  chordCaps, defaultKeys, formatChord, MAX_SHORTCUT_KEYS, sameKeys, shortcutCommand, terminalLoss, type ShortcutId,
} from '@shared/shortcuts'
import type { HostPlatform } from '@shared/types'

/** A chord drawn as key caps. */
export function KeyCaps({ chord, platform, quiet }: { chord: string; platform: HostPlatform; quiet?: boolean }): JSX.Element {
  return (
    <span className="inline-flex items-center gap-[3px]">
      {chordCaps(chord, platform).map((cap, index) => (
        <kbd
          key={index}
          className={cn(
            'inline-flex h-5 min-w-5 items-center justify-center rounded-[5px] border px-1.5 font-sans text-[11px] leading-none transition-colors',
            quiet ? 'border-line text-fg-subtle' : 'border-line-strong bg-canvas text-fg-muted',
          )}
        >
          {cap}
        </kbd>
      ))}
    </span>
  )
}

const iconButton = 'flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-fg-subtle transition hover:bg-hover hover:text-fg'

/**
 * One command and its keys. A click on a key waits for new ones; a key that is taken asks what to do under the row.
 * `place` tells two rows of the same command apart (Dictate is also on the Voice page).
 */
export function ShortcutRow({ id, place = 'shortcuts', title, detail, picked = false }: {
  id: ShortcutId
  place?: string
  title?: string
  detail?: string
  /** The page has already decided that the row matches what is searched for. */
  picked?: boolean
}): JSX.Element | null {
  const { keys, platform } = useShortcutKeys()
  const command = shortcutCommand(id)
  const name = title ?? command.title
  const about = detail ?? command.detail
  const list = keys[id]
  const query = useContext(SettingsQueryContext)
  const shown = picked || shortcutMatches(query, id, list, platform, [name, about])
  const recording = useShortcutEditor((state) => state.target?.id === id && state.target.place === place ? state.target.index : null)
  const refused = useShortcutEditor((state) => state.refused)
  const clash = useShortcutEditor((state) => state.clash?.id === id && state.clash.place === place ? state.clash : null)
  const { record, stop, press, remove, setRefused, reset } = useShortcutEditor.getState()
  const [held, setHeld] = useState<string[]>([])
  const row = useRef<HTMLDivElement>(null)

  useKeyCapture(recording !== null && shown, {
    onHeld: (modifiers) => {
      setHeld(modifiers)
      if (modifiers.length) setRefused(null)
    },
    onChord: (chord) => {
      if (chord === 'Esc') stop()
      else if (chord === 'Backspace' || chord === 'Delete') remove()
      else press(chord)
      return useShortcutEditor.getState().target === null
    },
  })
  // A click anywhere else gives up.
  useEffect(() => {
    if (recording === null) return
    const away = (event: PointerEvent): void => {
      if (!(event.target instanceof Element && event.target.closest('[data-shortcut-recording]'))) stop()
    }
    window.addEventListener('pointerdown', away, true)
    return () => window.removeEventListener('pointerdown', away, true)
  }, [recording, stop])
  useEffect(() => () => {
    const { target } = useShortcutEditor.getState()
    if (target?.id === id && target.place === place) stop()
  }, [id, place, stop])
  // The keyboard stays with the row, also when the button it was on is gone.
  const busy = recording !== null || clash !== null
  const wasBusy = useRef(false)
  useEffect(() => {
    if (busy && recording !== null) row.current?.querySelector<HTMLElement>('[data-shortcut-recording]')?.focus({ preventScroll: true })
    if (!busy && wasBusy.current && !row.current?.contains(document.activeElement)) {
      row.current?.querySelector<HTMLElement>('[data-shortcut-key]')?.focus({ preventScroll: true })
    }
    wasBusy.current = busy
  }, [busy, recording])

  if (!shown) return null
  const original = defaultKeys(id, platform)
  const changed = !sameKeys(list, original)
  const loss = recording === null ? list.map((chord) => terminalLoss(id, chord, platform)).find(Boolean) : undefined
  const slots = recording !== null && recording >= list.length ? [...list, ''] : list
  return (
    <div
      ref={row}
      data-setting-match=""
      data-testid={`keyboard-shortcut-row-${id}`}
      className={cn('group transition-colors', busy && 'bg-fg/[0.025]')}
    >
      <div className="flex min-h-[46px] items-center gap-3 py-1.5 pl-4 pr-2.5">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-[13px] font-medium text-fg">
            <span><Highlight text={name} /></span>
            {changed && <span title="Changed" className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent"><span className="sr-only">Changed</span></span>}
          </div>
          {recording !== null ? (
            <div role="status" data-testid="shortcut-recording-hint" className={cn('mt-0.5 text-[12px] leading-snug', refused ? 'text-warn' : 'text-fg-muted')}>
              {refused ?? (list[recording] ? 'Esc cancels, Backspace removes the shortcut' : 'Esc cancels')}
            </div>
          ) : about && <div className="mt-0.5 text-[12px] leading-snug text-fg-muted"><Highlight text={about} /></div>}
          {loss && (
            <div data-testid="shortcut-terminal-loss" className="mt-0.5 flex items-center gap-1.5 text-[12px] leading-snug text-fg-subtle">
              <SquareTerminal aria-hidden className="h-3 w-3 shrink-0" />
              {loss}
            </div>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-0.5" data-testid={`keyboard-shortcut-keys-${id}`}>
          {recording === null && list.length > 0 && list.length < MAX_SHORTCUT_KEYS && (
            <button
              type="button"
              aria-label={`Add another shortcut for ${name}`}
              title="Add another shortcut"
              data-testid="shortcut-add"
              onClick={() => record({ id, place, index: list.length })}
              className={cn(iconButton, 'opacity-0 focus-visible:opacity-100 group-hover:opacity-100')}
            >
              <Plus aria-hidden className="h-3.5 w-3.5" />
            </button>
          )}
          {recording === null && changed && (
            <button
              type="button"
              aria-label={`Reset ${name}`}
              title={`Reset to ${original.map((chord) => formatChord(chord, platform)).join(', ')}`}
              data-testid="shortcut-reset"
              onClick={() => reset(id, place)}
              className={iconButton}
            >
              <RotateCcw aria-hidden className="h-3.5 w-3.5" />
            </button>
          )}
          {slots.map((chord, index) => {
            const waiting = recording === index
            return (
              <button
                key={index}
                type="button"
                data-shortcut-key=""
                data-shortcut-recording={waiting ? '' : undefined}
                aria-label={waiting ? `Press the new keys for ${name}` : `${name}: ${formatChord(chord, platform)}. Change`}
                title={waiting ? undefined : 'Change'}
                onClick={() => { if (!waiting) record({ id, place, index }) }}
                className={cn(
                  'flex h-7 cursor-pointer items-center rounded-md transition-colors',
                  waiting
                    ? 'min-w-[6.5rem] justify-center bg-elevated px-1.5 text-[12px] text-fg-muted outline-none ring-2 ring-accent/50'
                    : 'px-1 hover:bg-hover [&:hover_kbd]:text-fg',
                )}
              >
                {!waiting ? <KeyCaps chord={chord} platform={platform} />
                  : held.length > 0 ? <><KeyCaps chord={held.join('+')} platform={platform} /><span className="ml-1 text-fg-subtle">…</span></>
                    : <span className="motion-safe:animate-pulse">Press keys</span>}
              </button>
            )
          })}
          {slots.length === 0 && (
            <button
              type="button"
              data-shortcut-key=""
              aria-label={`${name}: no shortcut. Set one`}
              onClick={() => record({ id, place, index: 0 })}
              className="h-7 cursor-pointer rounded-md px-2 text-[12px] text-fg-subtle transition-colors hover:bg-hover hover:text-fg"
            >
              Not set
            </button>
          )}
        </div>
      </div>
      {clash && <Clash clash={clash} left={keys[clash.owner].filter((chord) => !clash.next.includes(chord))} platform={platform} />}
    </div>
  )
}

/** Whether a command is among what is searched for: by its name, what it does, or its keys. */
export function shortcutMatches(query: string, id: ShortcutId, keys: readonly string[], platform: HostPlatform, texts: readonly (string | undefined)[] = []): boolean {
  const command = shortcutCommand(id)
  return settingsMatch(query, [
    command.title, command.detail, command.keywords, ...texts, 'keyboard shortcut hotkey', ...keys, ...keys.map((chord) => formatChord(chord, platform)),
  ])
}

/** The keys belong to another command: say to which, and what each answer does to it. */
function Clash({ clash, left, platform }: { clash: ShortcutClash; left: readonly string[]; platform: HostPlatform }): JSX.Element {
  const { settle, escape } = useShortcutEditor.getState()
  const first = useRef<HTMLButtonElement>(null)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    first.current?.focus({ preventScroll: true })
    box.current?.scrollIntoView({ block: 'nearest' })
  }, [clash])
  return (
    <div ref={box} role="group" aria-label="This shortcut is already used" data-testid="shortcut-clash" className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-line/60 py-2.5 pl-4 pr-3">
      <div role="status" className="flex min-w-[14rem] flex-1 flex-wrap items-center gap-1.5 text-[12.5px] text-fg-muted">
        <KeyCaps chord={clash.chord} platform={platform} /> is used by <span className="font-medium text-fg">{shortcutCommand(clash.owner).title}</span>
        <span className="basis-full text-[12px] text-fg-subtle">
          {clash.swap && `Swap gives it ${formatChord(clash.swap, platform)}. `}
          Replace leaves it {left.length > 0 ? `with ${left.map((chord) => formatChord(chord, platform)).join(' and ')}` : 'without a shortcut'}.
        </span>
      </div>
      <div className="flex items-center gap-1.5">
        <Button type="button" variant="ghost" size="sm" className="rounded-md" onClick={() => escape()}>Cancel</Button>
        <Button ref={clash.swap ? undefined : first} type="button" variant="secondary" size="sm" className="rounded-md" data-testid="shortcut-replace" onClick={() => settle('replace')}>Replace</Button>
        {clash.swap && <Button ref={first} type="button" size="sm" className="rounded-md" data-testid="shortcut-swap" onClick={() => settle('swap')}>Swap</Button>}
      </div>
    </div>
  )
}
