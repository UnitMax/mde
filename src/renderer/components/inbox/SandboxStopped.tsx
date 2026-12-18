import { useState } from 'react'
import { Box, LoaderCircle, Play } from 'lucide-react'
import type { InboxThread } from '@shared/types'
import { useSandboxState } from '@/components/inbox/SandboxChip'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { cn } from '@/lib/utils'
import { refreshSandboxStatus } from '@/store/sandbox-status'
import { useSandboxOverview } from '@/store/sandbox-overview'

/** Where a sandbox thread's sandbox stands, for the thread view: whether it must be started first, and the way to start it. */
export interface SandboxGate {
  /** The sandbox is stopped, failed or starting: the thread can be neither read nor written until it runs. */
  shut: boolean
  starting: boolean
  error: string | null
  start: () => void
}

/**
 * A sandbox thread's conversation and models come from the OpenCode inside its sandbox, so while the sandbox is
 * stopped neither loads. Opening the thread never starts it (Stop stays stopped); this is the one place that does,
 * and once it runs the thread reloads by itself through `onStarted`.
 */
export function useSandboxGate(thread: InboxThread, onStarted: () => void): SandboxGate {
  const sandboxed = thread.target.kind === 'sandbox'
  const [state] = useSandboxState(sandboxed ? thread.id : null)
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const status = sandboxed ? state?.status : undefined
  const shut = status === 'stopped' || status === 'failed' || status === 'starting' || starting
  const start = (): void => {
    if (starting) return
    setStarting(true)
    setError(null)
    window.api.sandbox.start({ threadId: thread.id })
      .then(() => onStarted())
      .catch((reason) => setError(ipcErrorMessage(reason, 'Could not start the sandbox.')))
      .finally(() => {
        setStarting(false)
        refreshSandboxStatus()
      })
  }
  return { shut, starting: starting || status === 'starting', error, start }
}

/** The empty conversation of a thread whose sandbox is not running: why it is empty, and Start. */
export function SandboxStoppedState({ thread, gate }: { thread: InboxThread; gate: SandboxGate }): JSX.Element {
  const sandboxId = thread.target.kind === 'sandbox' ? thread.target.sandbox : null
  const name = thread.sandbox?.branch.replace(/^mde\/sandbox-/, '') ?? sandboxId?.slice(0, 8)
  return (
    <div data-testid="sandbox-stopped" className="flex flex-col items-center px-6 py-16 text-center">
      <span className="relative mb-3.5 flex h-11 w-11 items-center justify-center rounded-xl bg-hover text-fg-muted">
        <Box aria-hidden className="h-[22px] w-[22px]" />
        <span
          aria-hidden
          className={cn(
            'absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-bg',
            gate.starting ? 'bg-warn' : gate.error ? 'bg-danger' : 'bg-fg-subtle',
          )}
        />
      </span>
      <h2 className="text-[15px] font-semibold text-fg">
        {gate.starting ? 'Starting the sandbox…' : 'The sandbox is stopped'}
      </h2>
      {gate.error ? (
        <p role="alert" className="mt-1.5 max-w-[26rem] text-[13px] leading-relaxed text-danger">{gate.error}</p>
      ) : (
        <p className="mt-1.5 max-w-[26rem] text-[13px] leading-relaxed text-fg-muted">
          {gate.starting
            ? 'Usually a few seconds. The conversation appears as soon as it is up.'
            : <>This thread’s conversation and tools live in sandbox {name && <span className="inbox-code-font text-[12px]">{name}</span>}. Start it to see the conversation and carry on.</>}
        </p>
      )}
      <div className="mt-4.5 flex items-center gap-2">
        <button
          type="button"
          data-testid="sandbox-stopped-start"
          disabled={gate.starting}
          onClick={gate.start}
          className="flex h-8 cursor-pointer items-center gap-1.5 rounded-lg bg-fg px-3.5 text-[13px] font-medium text-bg transition-opacity hover:opacity-90 disabled:cursor-default disabled:opacity-70"
        >
          {gate.starting
            ? <LoaderCircle aria-hidden className="h-3.5 w-3.5 motion-safe:animate-spin" />
            : <Play aria-hidden className="h-3.5 w-3.5 fill-current" />}
          {gate.starting ? 'Starting…' : gate.error ? 'Try again' : 'Start sandbox'}
        </button>
        {!gate.starting && sandboxId && (
          <button
            type="button"
            data-testid="sandbox-stopped-details"
            onClick={() => useSandboxOverview.getState().show(sandboxId)}
            className="flex h-8 cursor-pointer items-center rounded-lg border border-line px-3.5 text-[13px] font-medium text-fg-muted transition-colors hover:bg-hover hover:text-fg"
          >
            Sandbox details
          </button>
        )}
      </div>
    </div>
  )
}
