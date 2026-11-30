import { useEffect, useMemo, useState } from 'react'
import { ArrowDownToLine, Box, ChevronDown, ChevronRight, Globe, LoaderCircle, ShieldAlert, Square, X } from 'lucide-react'
import type { InboxThread } from '@shared/types'
import { SANDBOX_STACK_LABELS, sandboxRuleIsWide, type SandboxDecision, type SandboxNetworkEvent, type SandboxQuestion, type SandboxState } from '@shared/sandbox'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { notify, notifyActionError } from '@/lib/toasts'
import { cn } from '@/lib/utils'
import { useSandboxOverview } from '@/store/sandbox-overview'

/** A sandbox's state as main reports it: read when the thread opens, then kept by its change events. */
function useSandboxState(threadId: string): [SandboxState | null, string | null] {
  const [state, setState] = useState<{ threadId: string; value: SandboxState | null; error: string | null } | null>(null)
  useEffect(() => {
    let cancelled = false
    let sandboxId: string | null = null
    const off = window.api.sandbox.onChanged((next) => {
      if (!cancelled && next.sandboxId === sandboxId) setState({ threadId, value: next, error: null })
    })
    window.api.sandbox.state({ threadId }).then(
      (value) => {
        if (cancelled) return
        sandboxId = value.sandboxId
        setState({ threadId, value, error: null })
      },
      (error) => { if (!cancelled) setState({ threadId, value: null, error: ipcErrorMessage(error, 'Could not read the sandbox.') }) },
    )
    return () => {
      cancelled = true
      off()
    }
  }, [threadId])
  if (!state || state.threadId !== threadId) return [null, null]
  return [state.value, state.error]
}

export function hostPort(host: string, port: number): string {
  return port === 443 || port === 0 ? host : `${host}:${port}`
}

export function bytes(value: number): string {
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${(value / 1024 / 1024).toFixed(1)} MB`
}

function Seconds({ until }: { until: number }): JSX.Element {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return <span className="tabular-nums">{Math.max(0, Math.ceil((until - now) / 1000))} s</span>
}

/** One connection the proxy holds until the person answers, or refuses on its own once the time runs out. */
export function QuestionCard({ question, onDecide }: { question: SandboxQuestion; onDecide: (decision: SandboxDecision) => Promise<void> }): JSX.Element {
  const [busy, setBusy] = useState(false)
  const wide = sandboxRuleIsWide(question.host)
  const answer = (decision: SandboxDecision): void => {
    setBusy(true)
    onDecide(decision).finally(() => setBusy(false))
  }
  const button = 'h-6 rounded-md px-2 text-[12px] outline-none transition-colors focus-visible:ring-1 focus-visible:ring-accent/60 disabled:opacity-50'
  return (
    <div role="alert" data-testid="sandbox-question" className="flex flex-col gap-1.5 rounded-lg border border-warn/40 bg-warn/10 px-3 py-2">
      <div className="flex items-center gap-2 text-[12.5px]">
        <ShieldAlert aria-hidden className="h-3.5 w-3.5 shrink-0 text-warn" />
        <span className="min-w-0 flex-1">
          The sandbox wants to connect to <span className="font-medium text-fg">{hostPort(question.host, question.port)}</span>
        </span>
        <span className="shrink-0 text-[11px] text-fg-subtle" title="Refused when the time runs out">
          <Seconds until={question.expiresAt} />
        </span>
      </div>
      {wide && (
        <p className="text-[11.5px] text-fg-muted">
          Anyone can put files on this host. Allowing it lets the sandbox send your code there.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-1">
        <button type="button" disabled={busy} onClick={() => answer('once')} data-testid="sandbox-allow-once" className={cn(button, 'bg-accent/15 text-accent hover:bg-accent/25')}>Allow once</button>
        <button type="button" disabled={busy} onClick={() => answer('sandbox')} data-testid="sandbox-allow-sandbox" className={cn(button, 'text-fg hover:bg-hover')} title="Allow this host and port for this sandbox from now on">In this sandbox</button>
        <button type="button" disabled={busy} onClick={() => answer('always')} data-testid="sandbox-allow-always" className={cn(button, 'text-fg hover:bg-hover')} title="Allow this host and port in every sandbox (Settings, Sandboxes)">Always</button>
        <span className="flex-1" />
        <button type="button" disabled={busy} onClick={() => answer('deny')} data-testid="sandbox-deny" className={cn(button, 'text-danger hover:bg-danger/10')}>Deny</button>
        <button type="button" disabled={busy} onClick={() => answer('deny-always')} data-testid="sandbox-deny-always" className={cn(button, 'text-fg-muted hover:bg-hover')} title="Refuse this host and port in every sandbox without asking">Always deny</button>
      </div>
    </div>
  )
}

const KIND_LABEL: Record<SandboxNetworkEvent['kind'], string> = {
  allow: 'Allowed',
  block: 'Refused',
  ask: 'Asked',
  end: 'Closed',
  limit: 'Limit',
}

export function NetworkLog({ events }: { events: SandboxNetworkEvent[] }): JSX.Element {
  const shown = useMemo(() => events.filter((event) => event.kind !== 'ask').slice(-80).reverse(), [events])
  if (!shown.length) return <p className="px-1 py-1 text-[12px] text-fg-subtle">No connections yet.</p>
  return (
    <ol data-testid="sandbox-network-log" className="max-h-48 overflow-y-auto text-[11.5px]">
      {shown.map((event) => (
        <li key={event.seq} className="flex items-center gap-2 px-1 py-0.5">
          <span className="shrink-0 whitespace-nowrap tabular-nums text-fg-subtle">{new Date(event.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span>
          <span className={cn('w-14 shrink-0', event.kind === 'block' || event.kind === 'limit' ? 'text-danger' : event.kind === 'allow' ? 'text-ok' : 'text-fg-muted')}>{KIND_LABEL[event.kind]}</span>
          <span className="min-w-0 flex-1 truncate text-fg" title={event.reason}>
            {event.provider ? (
              <>
                Model endpoint {event.provider}
                {event.host && <span className="text-fg-muted"> · {hostPort(event.host, event.port ?? 0)}</span>}
              </>
            ) : event.host ? hostPort(event.host, event.port ?? 0) : event.reason ?? ''}
          </span>
          {event.kind === 'end' && (event.sent !== undefined || event.received !== undefined) && (
            <span className="shrink-0 tabular-nums text-fg-subtle">↑{bytes(event.sent ?? 0)} ↓{bytes(event.received ?? 0)}</span>
          )}
        </li>
      ))}
    </ol>
  )
}

/**
 * The strip above a sandbox thread's box: what the sandbox is, connections waiting for an answer, its network log,
 * and bringing its work back to the project as its branch.
 */
export function SandboxBar({ thread }: { thread: InboxThread }): JSX.Element | null {
  const [state, error] = useSandboxState(thread.id)
  const [logOpen, setLogOpen] = useState(false)
  const [exporting, setExporting] = useState(false)
  const showOverview = useSandboxOverview((store) => store.show)
  const info = thread.sandbox
  if (!info) return null

  const decide = async (question: SandboxQuestion, decision: SandboxDecision): Promise<void> => {
    try {
      await window.api.sandbox.decide({ threadId: thread.id, id: question.id, decision })
    } catch (failure) {
      notifyActionError({ label: 'Sandbox', title: ipcErrorMessage(failure, 'Could not answer.') })
    }
  }
  const bringBack = (): void => {
    setExporting(true)
    window.api.sandbox.exportChanges({ threadId: thread.id }).then(
      (result) => notify({ tone: 'ok', icon: 'done', label: 'Changes brought back', title: `Branch ${result.branch}`, detail: `At ${result.commit.slice(0, 10)}. Your checkout was not changed.` }),
      (failure) => notifyActionError({ label: 'Sandbox', title: ipcErrorMessage(failure, 'Could not bring the changes back.') }),
    ).finally(() => setExporting(false))
  }
  const stop = (): void => {
    window.api.sandbox.stop({ threadId: thread.id }).catch((failure) => notifyActionError({ label: 'Sandbox', title: ipcErrorMessage(failure, 'Could not stop the sandbox.') }))
  }
  const status = state?.status ?? 'stopped'
  const refused = state?.events.filter((event) => event.kind === 'block').length ?? 0

  return (
    <section role="region" aria-label="Sandbox" data-testid="sandbox-bar" className="mb-2 flex flex-col gap-1.5">
      {state?.questions.map((question) => (
        <QuestionCard key={question.id} question={question} onDecide={(decision) => decide(question, decision)} />
      ))}
      <div className="rounded-lg border border-line bg-panel/60 px-2 py-1">
        <div className="flex min-w-0 items-center gap-1.5 text-[12px] text-fg-muted">
          <button
            type="button"
            onClick={() => showOverview(thread.target.kind === 'sandbox' ? thread.target.sandbox : undefined)}
            data-testid="sandbox-open-overview"
            className="flex min-w-0 items-center gap-1.5 rounded-md px-0.5 hover:text-fg"
            title={`Started from ${info.base}; works on ${info.branch}. Open the sandbox overview.`}
          >
            <Box aria-hidden className="h-3.5 w-3.5 shrink-0 text-accent" />
            <span className="truncate">Sandbox · {SANDBOX_STACK_LABELS[info.stack]} · {info.branch}</span>
          </button>
          <span data-testid="sandbox-status" className={cn('shrink-0 text-[11px]', status === 'failed' ? 'text-danger' : status === 'running' ? 'text-ok' : 'text-fg-subtle')}>
            {status === 'starting' ? <LoaderCircle aria-label="Starting" className="h-3 w-3 motion-safe:animate-spin" /> : status === 'running' ? 'running' : status === 'failed' ? 'failed' : 'stopped'}
          </span>
          <span className="flex-1" />
          <button
            type="button"
            onClick={() => setLogOpen((open) => !open)}
            aria-expanded={logOpen}
            data-testid="sandbox-network-toggle"
            className="flex h-6 items-center gap-1 rounded-md px-1.5 hover:bg-hover hover:text-fg"
            title="Every connection the sandbox made or tried"
          >
            {logOpen ? <ChevronDown aria-hidden className="h-3 w-3" /> : <ChevronRight aria-hidden className="h-3 w-3" />}
            <Globe aria-hidden className="h-3.5 w-3.5" />
            Network{refused ? <span className="text-danger"> · {refused} refused</span> : null}
          </button>
          <button
            type="button"
            onClick={bringBack}
            disabled={exporting}
            data-testid="sandbox-export"
            className="flex h-6 items-center gap-1 rounded-md px-1.5 hover:bg-hover hover:text-fg disabled:opacity-60"
            title={`Bring the sandbox's work back to the project as the branch ${info.branch}, including what is not committed. Your checkout is not changed.`}
          >
            {exporting ? <LoaderCircle aria-hidden className="h-3.5 w-3.5 motion-safe:animate-spin" /> : <ArrowDownToLine aria-hidden className="h-3.5 w-3.5" />}
            Bring back
          </button>
          {status === 'running' && (
            <button type="button" onClick={stop} data-testid="sandbox-stop" aria-label="Stop the sandbox" title="Stop the sandbox. Sending a message starts it again." className="flex h-6 w-6 items-center justify-center rounded-md hover:bg-hover hover:text-fg">
              <Square aria-hidden className="h-3 w-3" />
            </button>
          )}
        </div>
        {(state?.error || error) && (
          <p role="alert" className="flex items-center gap-1 px-1 pb-1 text-[11.5px] text-danger">
            <X aria-hidden className="h-3 w-3 shrink-0" />
            {state?.error ?? error}
          </p>
        )}
        {logOpen && state && (
          <div className="border-t border-line pt-1">
            <NetworkLog events={state.events} />
            {state.uploaded > 0 && <p className="px-1 pb-0.5 text-[11px] text-fg-subtle">Sent out so far: {bytes(state.uploaded)}</p>}
          </div>
        )}
      </div>
    </section>
  )
}
