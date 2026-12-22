import { Box, X } from 'lucide-react'
import type { SandboxSummary } from '@shared/sandbox'
import { cn } from '@/lib/utils'
import { useSandboxOverview } from '@/store/sandbox-overview'

/**
 * One line under the search while any sandbox runs, so that one left running is seen without scrolling to its thread.
 * Pressed, it narrows the list to the threads of those sandboxes; pressed again, the whole list is back.
 */
export function RunningSandboxesLine({ count, active, onActiveChange }: {
  count: number
  active: boolean
  onActiveChange: (active: boolean) => void
}): JSX.Element {
  return (
    <button
      type="button"
      aria-pressed={active}
      data-testid="inbox-running-sandboxes"
      title={active ? 'Show all threads again' : 'Show only the threads whose sandbox is running'}
      onClick={() => onActiveChange(!active)}
      className={cn(
        'mx-0.5 flex h-[30px] shrink-0 items-center gap-2 rounded-lg px-2 text-left text-[12.5px] transition-colors focus-visible:-outline-offset-2',
        active ? 'bg-ok/14 font-medium text-ok hover:bg-ok/18' : 'bg-ok/7 text-fg hover:bg-ok/12',
      )}
    >
      <Box aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ok" />
      <span className="min-w-0 flex-1 truncate">{count} {count === 1 ? 'sandbox' : 'sandboxes'} running</span>
      {active
        ? <X aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
        : <span aria-hidden="true" className="shrink-0 text-[11.5px] text-fg-muted">Show</span>}
    </button>
  )
}

/** Running sandboxes no thread is left for, which the narrowed list could not show otherwise: they open in Sandboxes. */
export function ThreadlessSandboxes({ sandboxes }: { sandboxes: readonly SandboxSummary[] }): JSX.Element | null {
  const show = useSandboxOverview((state) => state.show)
  if (!sandboxes.length) return null
  return (
    <button
      type="button"
      data-testid="inbox-threadless-sandboxes"
      onClick={() => show(sandboxes[0]!.sandboxId)}
      className="mt-1 flex h-[30px] w-full items-center gap-2 rounded-md pl-[17px] pr-2 text-left text-[12.5px] text-fg-muted hover:bg-hover hover:text-fg focus-visible:-outline-offset-2"
    >
      <span className="min-w-0 flex-1 truncate">{sandboxes.length} without a thread</span>
      <span aria-hidden="true" className="shrink-0 text-[11.5px]">Open</span>
    </button>
  )
}
