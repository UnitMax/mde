import * as React from 'react'
import { cn } from '@/lib/utils'
import { Highlight, SettingsCardContext, SettingsQueryContext, settingsMatch } from '@/components/settings/settings-ui'

/** The track and thumb of a switch, for a button that already carries `role="switch"`. */
export function SwitchTrack({ checked }: { checked: boolean }): JSX.Element {
  return (
    <span
      aria-hidden="true"
      className={cn('relative h-5 w-9 shrink-0 rounded-full transition-colors', checked ? 'bg-accent' : 'bg-line-strong')}
    >
      <span
        className={cn(
          // `left-0` pins the thumb: without it its place follows the button's text alignment.
          'absolute left-0 top-0.5 h-4 w-4 rounded-full bg-white transition-transform',
          checked ? 'translate-x-4' : 'translate-x-0.5'
        )}
      />
    </span>
  )
}

export interface SwitchProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'onChange' | 'role'> {
  checked: boolean
  onCheckedChange: (checked: boolean) => void
}

/** A bare on/off switch. Give it an `aria-label` or put it inside a labelled row. */
export const Switch = React.forwardRef<HTMLButtonElement, SwitchProps>(
  ({ checked, onCheckedChange, className, disabled, ...props }, ref) => (
    <button
      ref={ref}
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onCheckedChange(!checked)}
      className={cn('inline-flex shrink-0 items-center rounded-full disabled:cursor-not-allowed disabled:opacity-50', className)}
      {...props}
    >
      <SwitchTrack checked={checked} />
    </button>
  )
)
Switch.displayName = 'Switch'

/**
 * A settings row that is a switch as a whole: the name and a line on what it does on the left, the switch on the
 * right. In a card of rows it is drawn flush; on its own it is a card itself. While Settings is searched it shows
 * only when it matches, with the words marked.
 */
export function SwitchRow({
  checked,
  label,
  description,
  keywords,
  testId,
  disabled,
  onClick,
}: {
  checked: boolean
  label: string
  description: string
  /** Other words someone might search the setting by. */
  keywords?: string
  testId: string
  disabled?: boolean
  onClick: () => void
}): JSX.Element | null {
  const query = React.useContext(SettingsQueryContext)
  const inCard = React.useContext(SettingsCardContext)
  if (!settingsMatch(query, [label, description, keywords])) return null
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      data-testid={testId}
      data-setting-match=""
      data-setting={label}
      onClick={onClick}
      className={cn(
        'flex w-full items-center gap-6 px-4 py-3 text-left transition-colors hover:bg-hover/60 disabled:cursor-not-allowed disabled:opacity-60',
        !inCard && 'rounded-xl border border-line bg-elevated',
      )}
    >
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-medium text-fg"><Highlight text={label} /></span>
        <span className="mt-0.5 block text-[12px] leading-snug text-fg-muted"><Highlight text={description} /></span>
      </span>
      <SwitchTrack checked={checked} />
    </button>
  )
}
