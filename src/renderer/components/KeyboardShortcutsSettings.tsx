import { useContext, useEffect, useRef, useState } from 'react'
import { ChevronRight, Keyboard, RotateCcw, Search, X } from 'lucide-react'
import { Highlight, SettingsQueryContext, settingsMatch } from '@/components/settings/settings-ui'
import { KeyCaps, ShortcutRow, shortcutMatches } from '@/components/settings/ShortcutRow'
import { Button } from '@/components/ui/button'
import { useKeyCapture } from '@/lib/use-key-capture'
import { cn } from '@/lib/utils'
import { changedShortcuts, useShortcutEditor } from '@/store/shortcut-editor'
import { useShortcutKeys } from '@/store/shortcuts'
import { fixedShortcuts, formatChord, SHORTCUT_COMMANDS, SHORTCUT_GROUPS } from '@shared/shortcuts'

const NOTICE_MS = 6000

/** At the right of the page's title, once something was changed. */
export function ResetShortcuts(): JSX.Element | null {
  const { keys } = useShortcutKeys()
  if (changedShortcuts(keys).length === 0) return null
  return (
    <Button type="button" variant="ghost" size="sm" className="rounded-lg" data-testid="shortcuts-reset-all" onClick={() => useShortcutEditor.getState().resetAll()}>
      <RotateCcw aria-hidden className="h-3.5 w-3.5" />
      Reset all
    </Button>
  )
}

/** What a swap, a removal or a reset just did, with the way back, at the bottom of Settings for a few seconds. */
export function ShortcutNotice(): JSX.Element | null {
  const notice = useShortcutEditor((state) => state.notice)
  const [hovered, setHovered] = useState(false)
  useEffect(() => {
    if (!notice || hovered) return
    const timer = window.setTimeout(() => useShortcutEditor.getState().dismissNotice(), NOTICE_MS)
    return () => window.clearTimeout(timer)
  }, [notice, hovered])
  if (!notice) return null
  return (
    <div className="pointer-events-none absolute bottom-4 left-60 right-0 z-10 flex justify-center px-4">
      <div
        role="status"
        data-testid="shortcut-notice"
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
        className="soft-card pointer-events-auto flex items-center gap-3 rounded-xl border bg-elevated py-1.5 pl-3.5 pr-1.5 text-[12.5px] text-fg [animation:mde-menu-in_120ms_ease-out] motion-reduce:animate-none"
      >
        {notice.text}
        <Button type="button" variant="ghost" size="sm" className="rounded-md" data-testid="shortcut-undo" onClick={() => { setHovered(false); useShortcutEditor.getState().undo() }}>Undo</Button>
      </div>
    </div>
  )
}

export function KeyboardShortcutsSettings({ escapeExitsFullscreen }: { escapeExitsFullscreen: boolean }): JSX.Element {
  const { keys, platform } = useShortcutKeys()
  const [typed, setTyped] = useState('')
  const [onlyChanged, setOnlyChanged] = useState(false)
  const [fixedOpen, setFixedOpen] = useState(false)
  const [held, setHeld] = useState<string[]>([])
  const lookup = useShortcutEditor((state) => state.lookup)
  const { setLookup } = useShortcutEditor.getState()
  const input = useRef<HTMLInputElement>(null)
  // While Settings itself is searched, its words pick the shortcuts and the page's own tools step aside.
  const settingsQuery = useContext(SettingsQueryContext)
  const query = settingsQuery || typed.trim().toLowerCase()
  const chord = !settingsQuery && lookup !== null && lookup !== 'waiting' ? lookup : null
  useEffect(() => () => useShortcutEditor.getState().clear(), [])
  useKeyCapture(lookup === 'waiting' && !settingsQuery, {
    onHeld: setHeld,
    onChord: (pressed) => {
      setLookup(pressed === 'Esc' ? null : pressed)
      return true
    },
  })
  const wasLookup = useRef(false)
  useEffect(() => {
    if (lookup === null && wasLookup.current) input.current?.focus()
    wasLookup.current = lookup !== null
  }, [lookup])

  const changed = changedShortcuts(keys)
  // The last change was undone: the filter would be left with nothing to show.
  const changedOnly = onlyChanged && changed.length > 0 && !settingsQuery
  const groups = SHORTCUT_GROUPS.map((group) => ({
    ...group,
    commands: SHORTCUT_COMMANDS.filter((command) => command.group === group.id &&
      (!changedOnly || changed.includes(command.id)) &&
      (chord === null || keys[command.id].includes(chord)) &&
      shortcutMatches(query, command.id, keys[command.id], platform, [group.label])),
  })).filter((group) => group.commands.length > 0)
  const narrowed = query !== '' || chord !== null
  const fixed = changedOnly ? [] : fixedShortcuts(platform).filter((entry) =>
    (chord === null || (entry.taken ?? entry.keys).includes(chord)) &&
    settingsMatch(query, [entry.title, entry.keywords, 'keyboard shortcut', ...entry.keys, ...entry.keys.map((key) => formatChord(key, platform))]))
  const showFixed = fixedOpen || narrowed

  return (
    <section className="space-y-6" aria-label="Keyboard shortcuts" data-testid="keyboard-shortcuts-settings">
      {!settingsQuery && (
        <div className="flex items-center gap-2">
          <div className={cn(
            'relative flex h-9 min-w-0 flex-1 items-center rounded-lg border bg-elevated pl-9 pr-1.5 transition-colors',
            lookup === 'waiting' ? 'border-accent/60 ring-2 ring-accent/15' : 'border-line focus-within:border-accent/60',
          )}>
            <Search aria-hidden className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-fg-subtle" />
            {lookup === null ? (
              <input
                ref={input}
                value={typed}
                onChange={(event) => setTyped(event.target.value)}
                placeholder="Search shortcuts"
                aria-label="Search shortcuts"
                data-testid="keyboard-shortcuts-search"
                className="min-w-0 flex-1 bg-transparent text-[13px] text-fg outline-none placeholder:text-fg-subtle"
              />
            ) : (
              <button
                type="button"
                data-testid="shortcut-lookup-field"
                title={chord ? 'Press other keys' : undefined}
                onClick={() => setLookup('waiting')}
                className="flex h-full min-w-0 flex-1 items-center text-left text-[13px] text-fg-subtle outline-none"
              >
                {chord ? <KeyCaps chord={chord} platform={platform} />
                  : held.length > 0 ? <KeyCaps chord={held.join('+')} platform={platform} /> : 'Press the keys to look up'}
              </button>
            )}
            <button
              type="button"
              aria-pressed={lookup !== null}
              aria-label="Look up by pressing keys"
              title={lookup === null ? 'Look up by pressing keys' : 'Back to searching by words'}
              data-testid="shortcut-lookup"
              onClick={() => {
                setTyped('')
                setLookup(lookup === null ? 'waiting' : null)
              }}
              className={cn(
                'flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md transition-colors',
                lookup !== null ? 'bg-active text-fg' : 'text-fg-subtle hover:bg-hover hover:text-fg',
              )}
            >
              {lookup === null ? <Keyboard aria-hidden className="h-3.5 w-3.5" /> : <X aria-hidden className="h-3.5 w-3.5" />}
            </button>
          </div>
          {changed.length > 0 && (
            <button
              type="button"
              aria-pressed={changedOnly}
              data-testid="shortcuts-changed"
              onClick={() => setOnlyChanged(!changedOnly)}
              className={cn(
                'flex h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-line px-3 text-[13px] transition-colors',
                changedOnly ? 'bg-active text-fg' : 'text-fg-muted hover:bg-hover hover:text-fg',
              )}
            >
              Changed <span className="tabular-nums text-fg-subtle">{changed.length}</span>
            </button>
          )}
        </div>
      )}

      {groups.map((group) => (
        <section key={group.id} aria-labelledby={`shortcut-group-${group.id}`}>
          <div className="mb-2 flex items-baseline justify-between gap-3">
            <h3 id={`shortcut-group-${group.id}`} className="text-[13px] font-semibold text-fg">{group.label}</h3>
            <span className="text-[11.5px] text-fg-subtle">{group.where}</span>
          </div>
          <div className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-elevated">
            {/* The rows were picked above, also by their group's name, so each shows; the words are still marked. */}
            {group.commands.map((command) => (
              <ShortcutRow
                key={command.id}
                id={command.id}
                picked
                detail={command.id === 'terminal-fullscreen' && escapeExitsFullscreen ? 'Esc leaves it too' : undefined}
              />
            ))}
          </div>
        </section>
      ))}

      {groups.length === 0 && fixed.length === 0 && !settingsQuery && (
        <p className="py-6 text-center text-[13px] text-fg-muted" data-testid="keyboard-shortcuts-empty">
          {chord ? `Nothing uses ${formatChord(chord, platform)}. It is free.` : `No shortcut matches “${typed.trim()}”.`}
        </p>
      )}

      {fixed.length > 0 && (
        <section aria-label="Keys that cannot be changed">
          {narrowed ? <h3 className="mb-2 text-[13px] font-semibold text-fg-muted">Keys that cannot be changed</h3> : (
            <button
              type="button"
              aria-expanded={fixedOpen}
              data-testid="shortcuts-fixed"
              onClick={() => setFixedOpen(!fixedOpen)}
              className="flex cursor-pointer items-center gap-1.5 rounded text-[13px] font-medium text-fg-muted transition-colors hover:text-fg"
            >
              <ChevronRight aria-hidden className={cn('h-3.5 w-3.5 transition-transform motion-reduce:transition-none', fixedOpen && 'rotate-90')} />
              Keys that cannot be changed
            </button>
          )}
          {showFixed && (
            <div className="mt-2 divide-y divide-line rounded-xl border border-line">
              {fixed.map((entry) => (
                <div key={entry.title} data-setting-match="" data-testid="fixed-shortcut" className="flex min-h-10 items-center gap-3 px-4 py-1.5 text-[13px] text-fg-muted">
                  <span className="min-w-0 flex-1"><Highlight text={entry.title} /></span>
                  <span className="flex shrink-0 gap-2">{entry.keys.map((key) => <KeyCaps key={key} chord={key} platform={platform} quiet />)}</span>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </section>
  )
}
