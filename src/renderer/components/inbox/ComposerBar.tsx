import type { ReactNode } from 'react'

/** A chip that opens a menu from a line of settings: small and flat. */
export const barTrigger =
  'flex h-6 min-w-0 items-center gap-1.5 rounded-md px-1.5 text-[12px] text-fg-muted transition-colors ' +
  'hover:bg-hover hover:text-fg disabled:pointer-events-none disabled:opacity-50 data-[state=open]:bg-hover data-[state=open]:text-fg'

/**
 * The quiet line under a message box, the same for a new thread and an open one, so nothing moves when the first
 * message is sent. Left: where the thread works (and what runs in the background). Right (`end`): how it runs, as icons
 * that only speak up in words when something is not as usual. The left side gives way first when it gets narrow.
 */
export function ComposerBar({ testId, end, children }: { testId: string; end?: ReactNode; children?: ReactNode }): JSX.Element {
  return (
    <div data-testid={testId} className="-mt-0.5 flex min-w-0 items-center gap-2 px-2">
      <div className="flex min-w-0 flex-1 items-center gap-0.5">{children}</div>
      <div className="flex shrink-0 items-center gap-0.5">{end}</div>
    </div>
  )
}
