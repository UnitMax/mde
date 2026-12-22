import { useEffect, useState } from 'react'
import { Check } from 'lucide-react'
import { SwapWords } from '@/components/inbox/SwapWords'
import { WorkMark } from '@/components/inbox/WorkMark'
import type { WorkPattern } from '@/lib/chat-tools'
import type { InboxStepTransition } from '@/lib/inbox-settings'
import { cn } from '@/lib/utils'

const TRANSITIONS: readonly { id: InboxStepTransition; label: string }[] = [
  { id: 'sweep', label: 'Sweep' },
  { id: 'roll', label: 'Roll' },
  { id: 'dissolve', label: 'Dissolve' },
]

/** What the previews say, one after the other: with and without a word that stays. */
const STEPS: readonly { work: WorkPattern; verb: string; subject: string | null }[] = [
  { work: 'think', verb: 'Thinking', subject: null },
  { work: 'run', verb: 'Running', subject: 'npm test' },
  { work: 'run', verb: 'Running', subject: 'git status' },
  { work: 'write', verb: 'Writing', subject: 'notes.md' },
]
const STEP_MS = 1800

/** The ways a line of activity goes from one step to the next, as tiles that each play a few steps. */
export function StepTransitionPicker({ value, onChange }: { value: InboxStepTransition; onChange: (transition: InboxStepTransition) => void }): JSX.Element {
  const [at, setAt] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => setAt((last) => (last + 1) % STEPS.length), STEP_MS)
    return () => clearInterval(timer)
  }, [])
  const step = STEPS[at]!
  return (
    <div role="radiogroup" aria-label="Step transition" className="grid grid-cols-[repeat(auto-fit,minmax(10.5rem,1fr))] gap-3">
      {TRANSITIONS.map(({ id, label }) => {
        const on = id === value
        return (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={label}
            data-testid={`step-transition-${id}`}
            onClick={() => onChange(id)}
            className={cn(
              'cursor-pointer overflow-hidden rounded-lg border text-left transition-shadow',
              on ? 'border-transparent ring-2 ring-accent' : 'border-line hover:ring-1 hover:ring-line-strong',
            )}
          >
            <span aria-hidden className="flex h-[52px] items-center gap-2 bg-bg px-4 text-[13px] leading-5">
              <WorkMark pattern={step.work} transition={id} />
              <SwapWords
                transition={id}
                className="flex-1"
                words={[{ text: step.verb, className: 'shrink-0 chat-shimmer' }, step.subject ? { text: step.subject, className: 'min-w-0 truncate text-fg-muted' } : null]}
              />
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
