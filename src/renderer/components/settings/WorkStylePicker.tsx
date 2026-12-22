import { Check } from 'lucide-react'
import { WorkMark } from '@/components/inbox/WorkMark'
import type { WorkPattern } from '@/lib/chat-tools'
import type { InboxWorkStyle } from '@/lib/inbox-settings'
import { cn } from '@/lib/utils'

const LOOKS: readonly { id: InboxWorkStyle; label: string }[] = [
  { id: 'stroke', label: 'M, drawn in light' },
  { id: 'morph', label: 'M, changing shape' },
  { id: 'dots', label: 'Dots' },
]

const PATTERNS: readonly WorkPattern[] = ['think', 'run', 'read', 'write']

/** The looks of running work as tiles, each playing its four patterns: thinking, running, reading and writing. */
export function WorkStylePicker({ value, onChange }: { value: InboxWorkStyle; onChange: (look: InboxWorkStyle) => void }): JSX.Element {
  return (
    <div role="radiogroup" aria-label="Working animation" className="grid grid-cols-[repeat(auto-fit,minmax(10.5rem,1fr))] gap-3">
      {LOOKS.map(({ id, label }) => {
        const on = id === value
        return (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={on}
            data-testid={`work-style-${id}`}
            onClick={() => onChange(id)}
            className={cn(
              'cursor-pointer overflow-hidden rounded-lg border text-left transition-shadow',
              on ? 'border-transparent ring-2 ring-accent' : 'border-line hover:ring-1 hover:ring-line-strong',
            )}
          >
            <span className="flex h-[68px] items-center justify-evenly bg-bg">
              {PATTERNS.map((pattern) => <WorkMark key={pattern} pattern={pattern} look={id} large />)}
            </span>
            <span className={cn('flex items-center justify-between gap-2 border-t border-line bg-elevated px-2.5 py-1.5 text-[12px]', on ? 'font-medium text-fg' : 'text-fg-muted')}>
              <span className="truncate">{label}</span>
              {on && <Check aria-hidden className="h-3.5 w-3.5 shrink-0 text-accent" />}
            </span>
          </button>
        )
      })}
    </div>
  )
}
