import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

const NAV = 'flex h-8 w-full shrink-0 items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] transition-colors'

/** A row of the list of pages at the left of a dialog. */
export function NavRow({ current = false, icon, label, end, testId, title, onClick }: {
  current?: boolean
  icon: ReactNode
  label: string
  end?: ReactNode
  testId: string
  title?: string
  onClick: () => void
}): JSX.Element {
  return (
    <button type="button" data-nav data-testid={testId} aria-current={current ? 'page' : undefined} title={title} onClick={onClick} className={cn(NAV, current ? 'bg-active text-fg' : 'text-fg-muted hover:bg-hover hover:text-fg')}>
      {icon}
      <span data-testid={`${testId}-name`} className="min-w-0 flex-1 truncate">{label}</span>
      {end}
    </button>
  )
}
