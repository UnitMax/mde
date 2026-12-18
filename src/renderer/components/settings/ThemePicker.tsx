import { useState } from 'react'
import { Check, Moon, Sun } from 'lucide-react'
import { DARK_THEMES, LIGHT_THEMES, getApplicationTheme, type ApplicationThemeOption } from '@/theme/themes'
import type { ApplicationThemeId } from '@/theme/types'
import { cn } from '@/lib/utils'

/** A theme in miniature: its side panel, a few lines of text in its colours, and its accent. */
function ThemePreview({ theme }: { theme: ApplicationThemeOption }): JSX.Element {
  const { bg, panel, elevated, line, fg, fgMuted, fgSubtle, accent } = theme.application
  return (
    <span aria-hidden="true" className="flex h-[68px] overflow-hidden" style={{ backgroundColor: bg }}>
      <span className="flex w-[30%] flex-col gap-1.5 border-r p-2" style={{ backgroundColor: panel, borderColor: line }}>
        <span className="h-1.5 w-4/5 rounded-full" style={{ backgroundColor: fgMuted, opacity: 0.55 }} />
        <span className="h-1.5 w-3/5 rounded-full" style={{ backgroundColor: fgSubtle, opacity: 0.45 }} />
        <span className="h-1.5 w-2/3 rounded-full" style={{ backgroundColor: fgSubtle, opacity: 0.45 }} />
      </span>
      <span className="flex flex-1 flex-col gap-1.5 p-2">
        <span className="h-1.5 w-11/12 rounded-full" style={{ backgroundColor: fg, opacity: 0.8 }} />
        <span className="h-1.5 w-3/4 rounded-full" style={{ backgroundColor: fgMuted, opacity: 0.6 }} />
        <span className="mt-auto flex items-center justify-end gap-1.5">
          <span className="h-3 w-8 rounded border" style={{ backgroundColor: elevated, borderColor: line }} />
          <span className="h-3 w-5 rounded" style={{ backgroundColor: accent }} />
        </span>
      </span>
    </span>
  )
}

/**
 * The application theme as preview tiles, light and dark ones on two tabs. The tab of the theme in use is shown
 * first; choosing a tile applies it at once.
 */
export function ThemePicker({ value, onChange }: { value: ApplicationThemeId; onChange: (theme: ApplicationThemeId) => void }): JSX.Element {
  const current = getApplicationTheme(value)
  const [mode, setMode] = useState<'light' | 'dark'>(current.mode)
  const themes = mode === 'light' ? LIGHT_THEMES : DARK_THEMES
  return (
    <div className="space-y-3" data-testid="theme-picker">
      <div role="tablist" aria-label="Theme mode" className="inline-flex gap-0.5 rounded-lg bg-hover p-0.5">
        {([['light', 'Light', Sun], ['dark', 'Dark', Moon]] as const).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={mode === id}
            data-testid={`theme-mode-${id}`}
            onClick={() => setMode(id)}
            className={cn(
              'flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-3 text-[12.5px] transition-colors',
              mode === id ? 'bg-elevated font-medium text-fg shadow-sm ring-1 ring-line' : 'text-fg-muted hover:text-fg',
            )}
          >
            <Icon aria-hidden className="h-3.5 w-3.5" />
            {label}
          </button>
        ))}
      </div>
      <div role="radiogroup" aria-label={`${mode === 'light' ? 'Light' : 'Dark'} themes`} className="grid grid-cols-[repeat(auto-fill,minmax(10.5rem,1fr))] gap-3">
        {themes.map((theme) => {
          const on = theme.id === value
          return (
            <button
              key={theme.id}
              type="button"
              role="radio"
              aria-checked={on}
              data-testid={`theme-option-${theme.id}`}
              onClick={() => onChange(theme.id)}
              className={cn(
                'cursor-pointer overflow-hidden rounded-lg border text-left transition-shadow',
                on ? 'border-transparent ring-2 ring-accent' : 'border-line hover:ring-1 hover:ring-line-strong',
              )}
            >
              <ThemePreview theme={theme} />
              <span className={cn('flex items-center justify-between gap-2 border-t border-line bg-elevated px-2.5 py-1.5 text-[12px]', on ? 'font-medium text-fg' : 'text-fg-muted')}>
                <span className="truncate">{theme.label}</span>
                {on && <Check aria-hidden className="h-3.5 w-3.5 shrink-0 text-accent" />}
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
