import { Box } from 'lucide-react'
import type { InboxThread } from '@shared/types'
import { sandboxStatusLabel } from '@/lib/sandbox-status'
import { cn } from '@/lib/utils'
import { useSandboxStackLabel } from '@/store/sandbox-recipes'
import { useSandboxSummary } from '@/store/sandbox-status'

/**
 * A sandbox thread's mark in its row of the thread list: a box, with which sandbox it runs in and how that is doing in
 * its tooltip. Connections waiting for an answer turn it amber and count them, since they hold the agent up.
 */
export function SandboxThreadMark({ thread }: { thread: InboxThread }): JSX.Element | null {
  const sandboxId = thread.target.kind === 'sandbox' ? thread.target.sandbox : null
  const entry = useSandboxSummary(sandboxId)
  const stackLabel = useSandboxStackLabel(thread.sandbox?.stack)
  if (!sandboxId || !thread.sandbox) return null
  const status = entry ? sandboxStatusLabel(entry) : null
  const waiting = entry?.questions ?? 0
  const title = [
    `Runs in sandbox ${sandboxId} (${stackLabel}), started from ${thread.sandbox.base}`,
    status ? `${status.label}. ${status.detail}` : null,
    waiting > 0 ? `${waiting} ${waiting === 1 ? 'connection waits' : 'connections wait'} for an answer` : null,
  ].filter(Boolean).join('\n')
  return (
    <span
      data-testid={`inbox-thread-sandbox-${thread.id}`}
      data-status={status?.label}
      title={title}
      className={cn('flex shrink-0 items-center gap-0.5 text-[11px]', waiting > 0 ? 'font-medium text-warn' : 'text-fg-subtle')}
    >
      <Box role="img" aria-label="Sandbox" className="h-3 w-3 shrink-0" />
      {waiting > 0 && <span data-testid={`inbox-thread-sandbox-questions-${thread.id}`}>{waiting}</span>}
    </span>
  )
}
