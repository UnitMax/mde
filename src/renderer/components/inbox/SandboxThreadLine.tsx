import { useEffect } from 'react'
import { Box } from 'lucide-react'
import type { InboxThread } from '@shared/types'
import { sandboxStatusLabel } from '@/components/inbox/SandboxOverview'
import { cn } from '@/lib/utils'
import { useSandboxStackLabel } from '@/store/sandbox-recipes'
import { useSandboxStatus } from '@/store/sandbox-status'

const DOT: Record<string, string> = { ok: 'bg-ok', warn: 'bg-warn', danger: 'bg-danger', muted: 'bg-fg-subtle/70' }
const TEXT: Record<string, string> = { ok: 'text-ok/90', warn: 'text-warn', danger: 'text-danger', muted: 'text-fg-subtle' }

/** The short form of a sandbox's status for a list row; the long one is its tooltip. */
function shortLabel(label: string): string {
  return label === 'Running, not watched' ? 'Running' : label
}

/**
 * A line in a sandbox thread's row of the thread list: which sandbox it runs in (its stack and the short name its
 * branch also carries) and how that is doing, with connections waiting for an answer counted.
 */
export function SandboxThreadLine({ thread, indent }: { thread: InboxThread; indent: boolean }): JSX.Element | null {
  const sandboxId = thread.target.kind === 'sandbox' ? thread.target.sandbox : null
  const entry = useSandboxStatus((state) => (sandboxId ? state.byId[sandboxId] : undefined))
  const load = useSandboxStatus((state) => state.load)
  const stackLabel = useSandboxStackLabel(thread.sandbox?.stack)
  useEffect(() => { load() }, [load])
  if (!sandboxId || !thread.sandbox) return null

  // The branch is mde/sandbox-<name>; the same eight characters name the sandbox here.
  const name = thread.sandbox.branch.replace(/^mde\/sandbox-/, '')
  const stack = stackLabel.split(' (')[0]
  const status = entry ? sandboxStatusLabel(entry) : null
  return (
    <span
      data-testid={`inbox-thread-sandbox-${thread.id}`}
      className={cn('flex w-full min-w-0 items-center gap-1 text-[11px] text-fg-muted', indent && 'pl-5')}
      title={`Runs in sandbox ${sandboxId} (${stackLabel}), started from ${thread.sandbox.base}${status ? `. ${status.detail}` : ''}`}
    >
      <Box aria-hidden="true" className="h-3 w-3 shrink-0 text-accent/80" />
      <span className="shrink-0">Sandbox</span>
      <span className="min-w-0 truncate text-fg-subtle">· {stack} · <span className="font-mono text-[10.5px]">{name}</span></span>
      {status && (
        <span className={cn('ml-auto flex shrink-0 items-center gap-1 pl-1', TEXT[status.tone])} data-testid={`inbox-thread-sandbox-status-${thread.id}`}>
          <span aria-hidden="true" className={cn('h-1.5 w-1.5 rounded-full', DOT[status.tone])} />
          {shortLabel(status.label)}
        </span>
      )}
      {entry && entry.questions > 0 && (
        <span
          className="shrink-0 rounded-full bg-warn/15 px-1.5 text-[10.5px] text-warn"
          title="Connections waiting for an answer"
          data-testid={`inbox-thread-sandbox-questions-${thread.id}`}
        >
          {entry.questions} waiting
        </span>
      )}
    </span>
  )
}
