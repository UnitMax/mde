import { sandboxStatusLabel, TONE_CLASS, DOT_CLASS } from '@/lib/sandbox-status'
import { refreshSandboxStatus, useSandboxSummary } from '@/store/sandbox-status'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { ArrowDownToLine, Box, Globe, KeyRound, LayoutList, LoaderCircle, MessageSquarePlus, Play, ShieldAlert, Square, SquareTerminal } from 'lucide-react'
import type { InboxThread } from '@shared/types'
import { type SandboxDecision, type SandboxNetworkEvent, type SandboxQuestion, type SandboxState } from '@shared/sandbox'
import { SandboxNetworkWarning } from '@/components/inbox/SandboxNetworkWarning'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSwitchItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { RequestCard } from '@/components/inbox/ChatRequestCards'
import { bringBackSandbox } from '@/components/inbox/SandboxBringBack'
import { HoverChevron, useChipClass, useChipPlace, useComposerSize } from '@/components/inbox/composer-toolbar'
import { atLeast } from '@/lib/composer-size'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { notifyActionError } from '@/lib/toasts'
import { sandboxConnectionAllowable, sandboxConnections, sandboxHostSummaries, type SandboxHostSummary } from '@/lib/sandbox-network'
import { cn } from '@/lib/utils'
import { useInboxDrafts } from '@/store/inbox-drafts'
import { useSandboxOverview } from '@/store/sandbox-overview'
import { useSandboxStackLabel } from '@/store/sandbox-recipes'
import { useInboxChat } from '@/store/inbox-chat'
import { useInboxTerminal } from '@/store/inbox-terminal'
import { inboxThreadFolder } from '@/lib/inbox'

/**
 * A sandbox's state as main reports it: read when the thread opens, then kept by its change events. Null reads
 * nothing (a thread that runs in no sandbox).
 */
export function useSandboxState(threadId: string | null): [SandboxState | null, string | null] {
  const [state, setState] = useState<{ threadId: string; value: SandboxState | null; error: string | null } | null>(null)
  useEffect(() => {
    if (threadId === null) return undefined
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
  if (!state || threadId === null || state.threadId !== threadId) return [null, null]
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

function useSecondsLeft(until: number): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return Math.max(0, Math.ceil((until - now) / 1000))
}

function Seconds({ until }: { until: number }): JSX.Element {
  return <span className="tabular-nums">{useSecondsLeft(until)} s</span>
}

/** The time left to answer as a line along the foot of the card. */
function TimeLeft({ until, total, danger }: { until: number; total: number; danger: boolean }): JSX.Element {
  const left = Math.min(1, useSecondsLeft(until) / total)
  return (
    <span
      aria-hidden
      className={cn('absolute bottom-0 left-0 h-0.5 w-full origin-left', danger ? 'bg-danger/60' : 'bg-warn/60', 'transition-transform duration-1000 ease-linear motion-reduce:transition-none')}
      style={{ transform: `scaleX(${left})` }}
    />
  )
}

/**
 * One connection the proxy holds until the person answers, or refuses on its own once the time runs out. Drawn like
 * OpenCode's permission requests, in the same place: everything the thread waits on looks alike. In the overview
 * (`overview`) the time left stands in the title's line, and as a line along the foot when `askSeconds`, the time a
 * question gets, is known; allowing is on the left and refusing on the right.
 */
export function QuestionCard({ question, onDecide, overview }: {
  question: SandboxQuestion
  onDecide: (decision: SandboxDecision) => Promise<void>
  overview?: { askSeconds: number | null }
}): JSX.Element {
  const [pending, setPending] = useState<SandboxDecision | null>(null)
  const answer = (decision: SandboxDecision): void => {
    setPending(decision)
    onDecide(decision).finally(() => setPending(null))
  }
  const spinner = (decision: SandboxDecision) => pending === decision && <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
  const refusal = <>Refused in <span className="text-fg" title="Refused when the time runs out"><Seconds until={question.expiresAt} /></span></>
  const frame = overview && {
    className: 'relative overflow-hidden rounded-xl px-4 py-3.5 [&_button]:rounded-lg',
    aside: <span className="shrink-0 text-[12px] font-normal text-fg-muted" title="Without an answer">{refusal}</span>,
  }
  const foot = !!overview?.askSeconds && <TimeLeft until={question.expiresAt} total={overview.askSeconds} danger={question.model === true} />
  const refusing = overview ? 'ml-auto flex gap-1.5' : 'contents'
  if (question.api) {
    // The broker passes inference on its own. Anything else would use the person's key for another purpose, so it
    // is asked about once at a time: a rule names a host, not a call.
    const { provider, method, path } = question.api
    const complete = provider && method && path
    const details = [!complete && provider, method, path].filter(Boolean).join(' ')
    const title = complete ? `API call: ${provider} · ${method} ${path}` : `Unrecognized API request · ${hostPort(question.host, question.port)}`
    return (
      <RequestCard {...frame} testId="sandbox-api-question" icon={<KeyRound className="h-4 w-4 text-warn" />} title={title}>
        <p className="mb-1.5 text-[13px] text-fg-muted">
          The sandbox wants to use your API key for something other than a model request.
          {!complete && ' MDE could not identify all the request details.'}
          {details && <span className="block break-all font-mono text-[12px] text-fg">{details}</span>}
          {' '}<span className="text-warn">This can cost money, read or change data in your account, or create keys.</span>
        </p>
        {!overview && <p className="mb-2 text-[12px] text-fg-muted">{refusal} without an answer.</p>}
        <SandboxNetworkWarning hosts={[question.host]} prompt />
        <div className="flex flex-wrap gap-1.5">
          <Button size="sm" disabled={pending !== null} onClick={() => answer('once')} data-testid="sandbox-api-allow-once">{spinner('once')}Allow once</Button>
          <span className={refusing}>
            <Button size="sm" variant="danger" disabled={pending !== null} onClick={() => answer('deny')} data-testid="sandbox-api-deny">{spinner('deny')}Deny</Button>
          </span>
        </div>
        {foot}
      </RequestCard>
    )
  }
  if (question.model) {
    // The broker always sends the person's own key. A direct connection could carry any key, so the code could
    // end up in someone else's account. Rules cannot open it: only the sandbox's switch can, and this card sets it.
    return (
      <RequestCard {...frame} testId="sandbox-model-question" tone="danger" icon={<ShieldAlert className="h-4 w-4 text-danger" />} title={`Direct connection to your model host: ${hostPort(question.host, question.port)}`}>
        <p className="mb-1.5 text-[13px] text-fg">
          This skips the broker, so it can use a different API key and send your code to another account.
          {' '}<span className="font-medium text-danger">MDE cannot tell whether you or the agent started it.</span> Allow only if you just ran it yourself.
        </p>
        <p className="mb-2 text-[12px] text-fg-muted">
          Allowing turns on direct model access for this sandbox until you turn it off in the sandbox menu.
          {!overview && <>{' '}{refusal} without an answer.</>}
        </p>
        <SandboxNetworkWarning hosts={[question.host]} prompt />
        <div className="flex flex-wrap gap-1.5">
          <Button size="sm" disabled={pending !== null} onClick={() => answer('deny')} data-testid="sandbox-model-deny">{spinner('deny')}Deny</Button>
          <Button size="sm" variant="danger" disabled={pending !== null} onClick={() => answer('model')} data-testid="sandbox-model-allow">{spinner('model')}Allow and turn on direct model access</Button>
        </div>
        {foot}
      </RequestCard>
    )
  }
  return (
    <RequestCard {...frame} testId="sandbox-question" icon={<Globe className="h-4 w-4 shrink-0 text-warn" />} title={`${overview ? 'Wants to connect to' : 'Network:'} ${hostPort(question.host, question.port)}`}>
      {!overview && (
        <p className="mb-2 text-[13px] text-fg-muted">
          The sandbox wants to connect to <span className="font-mono text-[12px] text-fg">{hostPort(question.host, question.port)}</span>.
          {' '}{refusal} without an answer.
        </p>
      )}
      <SandboxNetworkWarning hosts={[question.host]} prompt />
      <div className="flex flex-wrap gap-1.5">
        <Button size="sm" disabled={pending !== null} onClick={() => answer('once')} data-testid="sandbox-allow-once">{spinner('once')}Allow once</Button>
        <Button size="sm" variant="secondary" disabled={pending !== null} onClick={() => answer('sandbox')} data-testid="sandbox-allow-sandbox" title="Allow this host and port for this sandbox from now on">{spinner('sandbox')}Allow in this sandbox</Button>
        <Button size="sm" variant="secondary" disabled={pending !== null} onClick={() => answer('always')} data-testid="sandbox-allow-always" title="Allow this host and port in every sandbox (Settings, Sandboxes)">{spinner('always')}Always allow</Button>
        <span className={refusing}>
          <Button size="sm" variant={overview ? 'ghost' : 'danger'} className={cn(overview && 'text-danger hover:bg-danger/10 hover:text-danger')} disabled={pending !== null} onClick={() => answer('deny')} data-testid="sandbox-deny">{spinner('deny')}Deny</Button>
          <Button size="sm" variant="ghost" className={cn(overview && '-mr-2.5')} disabled={pending !== null} onClick={() => answer('deny-always')} data-testid="sandbox-deny-always" title="Refuse this host and port in every sandbox without asking">{spinner('deny-always')}Always deny</Button>
        </span>
      </div>
      {foot}
    </RequestCard>
  )
}

function clock(time: number): string {
  return new Date(time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

/** The host as a person reads it: a model endpoint by its name, anything else by host (and port when not 443). */
function Destination({ host, port, provider, short = false }: { host?: string; port?: number; provider?: string; short?: boolean }): JSX.Element {
  if (provider) {
    return (
      <>
        {host ? hostPort(host, port ?? 0) : provider}
        <span className="text-fg-subtle" title={`Model endpoint ${provider}`}> · {short ? 'model' : 'model endpoint'}</span>
      </>
    )
  }
  return <>{host ? hostPort(host, port ?? 0) : ''}</>
}

/**
 * What the sandbox talks to, each host once: the refused ones first, then the ones it reached, with how many
 * connections, how much went each way and when last. The chip's menu shows this; the overview has every connection.
 */
export function NetworkHosts({ events }: { events: SandboxNetworkEvent[] }): JSX.Element {
  const hosts = useMemo(() => sandboxHostSummaries(events), [events])
  if (!hosts.length) return <p className="px-1 py-1 text-[12px] text-fg-subtle">No connections yet.</p>
  const refused = hosts.filter((host) => host.refused)
  const reached = hosts.filter((host) => !host.refused)
  const row = (host: SandboxHostSummary): JSX.Element => (
    <li key={host.key} className="flex items-center gap-2 px-1 py-0.5" data-testid="sandbox-network-host">
      <span className={cn('min-w-0 flex-1 truncate', host.refused ? 'text-danger' : 'text-fg')} title={host.host}>
        <Destination host={host.host} port={host.port} short {...(host.provider ? { provider: host.provider } : {})} />
        {host.reviewer && <span className="text-fg-subtle" title="Sent by MDE's tool reviewer from outside the sandbox" data-testid="sandbox-network-host-reviewer"> · tool reviewer</span>}
      </span>
      <span className="w-9 shrink-0 text-right tabular-nums text-fg-muted" title={`${host.count} ${host.count === 1 ? 'connection' : 'connections'}${host.open ? `, ${host.open} open` : ''}`}>
        {host.open > 0 && <span aria-hidden className="mr-1 inline-block h-1.5 w-1.5 rounded-full bg-ok align-middle" />}
        {host.count}×
      </span>
      {!host.refused && (
        <span className="w-32 shrink-0 text-right tabular-nums text-fg-subtle" title="Sent and received">↑{bytes(host.sent)} ↓{bytes(host.received)}</span>
      )}
      <span className="shrink-0 whitespace-nowrap tabular-nums text-fg-subtle" title="Last time">{clock(host.last)}</span>
    </li>
  )
  return (
    <div data-testid="sandbox-network-hosts" className="flex max-h-56 flex-col gap-1 overflow-y-auto text-[11.5px]">
      {refused.length > 0 && (
        <div>
          <p className="px-1 text-[10.5px] font-medium uppercase tracking-wide text-danger">Refused</p>
          <ol>{refused.map(row)}</ol>
        </div>
      )}
      {reached.length > 0 && (
        <div>
          {refused.length > 0 && <p className="px-1 text-[10.5px] font-medium uppercase tracking-wide text-fg-subtle">Reached</p>}
          <ol>{reached.map(row)}</ol>
        </div>
      )}
    </div>
  )
}

/**
 * Every connection, newest first: its opening and its end as one row, refusals in red. A destination that was refused
 * only because nobody allowed it offers `onAllow`, unless `isAllowed` says a rule covers it by now.
 */
export function NetworkLog({ events, refusedOnly = false, empty, className, onAllow, isAllowed }: {
  events: SandboxNetworkEvent[]
  refusedOnly?: boolean
  /** Shown while there is nothing to list. */
  empty?: ReactNode
  className?: string
  onAllow?: (host: string, port: number) => void
  isAllowed?: (host: string, port: number) => boolean
}): JSX.Element {
  const shown = useMemo(() => {
    const rows = sandboxConnections(events)
    return (refusedOnly ? rows.filter((row) => row.kind !== 'allowed') : rows).slice(-200).reverse()
  }, [events, refusedOnly])
  if (!shown.length) return <>{empty ?? <p className="px-3.5 py-3 text-[12px] text-fg-subtle">{refusedOnly ? 'Nothing refused.' : 'No connections yet.'}</p>}</>
  return (
    <ol data-testid="sandbox-network-log" className={cn('overflow-y-auto py-1 text-[12px] tabular-nums', className)}>
      {shown.map((row) => {
        const allowable = onAllow && sandboxConnectionAllowable(row) && !isAllowed?.(row.host!, row.port ?? 0)
        return (
          <li key={`${row.id}:${row.time}`} className="group flex min-h-[29px] items-center gap-3 px-3.5 hover:bg-fg/4" title={row.reason}>
            <span className="shrink-0 whitespace-nowrap text-fg-subtle">{clock(row.time)}</span>
            <span className={cn('w-12 shrink-0', row.kind === 'allowed' ? (row.open ? 'text-ok' : 'text-fg-muted') : 'text-danger')}>
              {row.kind === 'refused' ? 'Refused' : row.kind === 'limit' ? 'Limit' : row.open ? 'Open' : 'Done'}
            </span>
            <span className="min-w-0 flex-1 truncate text-fg">
              {row.host || row.provider ? <Destination {...(row.host ? { host: row.host } : {})} {...(row.port !== undefined ? { port: row.port } : {})} {...(row.provider && !(row.reviewer && row.host) ? { provider: row.provider } : {})} /> : row.reason ?? ''}
              {row.call && <span className="font-mono text-[11px] text-warn" data-testid="sandbox-network-call"> · {row.call}</span>}
              {row.reviewer && <span className="text-fg-subtle" title="Sent by MDE's tool reviewer from outside the sandbox" data-testid="sandbox-network-reviewer"> · tool reviewer</span>}
            </span>
            {allowable && (
              <button
                type="button"
                onClick={() => onAllow(row.host!, row.port ?? 0)}
                aria-label={`Allow ${hostPort(row.host!, row.port ?? 0)}…`}
                title="Puts this host in the Allowed hosts field, where you confirm it"
                className="shrink-0 rounded px-1 font-medium text-accent opacity-0 hover:underline focus-visible:opacity-100 group-hover:opacity-100"
              >
                Allow…
              </button>
            )}
            {(row.sent !== undefined || row.received !== undefined) && (
              <span className="shrink-0 text-fg-subtle">↑{bytes(row.sent ?? 0)} ↓{bytes(row.received ?? 0)}</span>
            )}
          </li>
        )
      })}
    </ol>
  )
}

/** The connections a sandbox thread waits on, as cards among the thread's other requests. */
export function SandboxQuestions({ thread }: { thread: InboxThread }): JSX.Element | null {
  const [state] = useSandboxState(thread.id)
  if (!state?.questions.length) return null
  const decide = (question: SandboxQuestion, decision: SandboxDecision): Promise<void> =>
    window.api.sandbox.decide({ threadId: thread.id, id: question.id, decision })
      .catch((failure) => notifyActionError({ label: 'Sandbox', title: ipcErrorMessage(failure, 'Could not answer.') }))
  return (
    <>
      {state.questions.map((question) => (
        <QuestionCard key={question.id} question={question} onDecide={(decision) => decide(question, decision)} />
      ))}
    </>
  )
}

/** What the sandbox menu needs, shared by the message box's chip and the floating sidebar's row. */
export interface SandboxMenuModel {
  state: SandboxState | null
  error: string | null
  status: { label: string; dot: string; text: string }
  refused: number
  busy: SandboxMenuAction | null
  run: (kind: SandboxMenuAction) => void
}

type SandboxMenuAction = 'export' | 'start' | 'stop' | 'terminal' | 'direct-model'

/** A sandbox thread's sandbox as main reports it, with Bring back, Start, Stop and a terminal in it. */
export function useSandboxMenu(thread: InboxThread): SandboxMenuModel {
  const [state, error] = useSandboxState(thread.id)
  const summary = useSandboxSummary(thread.target.kind === 'sandbox' ? thread.target.sandbox : null)
  const { label, tone } = sandboxStatusLabel(summary ?? { status: state?.status ?? 'stopped', containers: 'unknown' })
  const [busy, setBusy] = useState<SandboxMenuModel['busy']>(null)
  const run = (kind: SandboxMenuAction): void => {
    setBusy(kind)
    if (kind === 'export') {
      void bringBackSandbox({ threadId: thread.id }).finally(() => setBusy(null))
      return
    }
    const ref = { threadId: thread.id }
    if (kind === 'direct-model') {
      const on = !state?.directModel
      window.api.sandbox.setDirectModel({ ...ref, on })
        .catch((reason) => notifyActionError({ label: 'Sandbox', title: ipcErrorMessage(reason, on ? 'Could not turn on direct model access.' : 'Could not turn off direct model access.') }))
        .finally(() => setBusy(null))
      return
    }
    if (kind === 'terminal') {
      // A stopped sandbox is started first: its shell runs in the sandbox's container.
      const sandboxId = thread.target.kind === 'sandbox' ? thread.target.sandbox : null
      const ready = state?.status === 'running' ? Promise.resolve() : window.api.sandbox.start(ref)
      ready.then(() => {
        if (!sandboxId) throw new Error('This thread does not run in a sandbox.')
        useInboxTerminal.getState().openSandbox(sandboxId)
      }).catch((reason) => notifyActionError({ label: 'Sandbox', title: ipcErrorMessage(reason, 'Could not open a terminal in the sandbox.') }))
        .finally(() => { setBusy(null); refreshSandboxStatus() })
      return
    }
    const call = kind === 'start' ? window.api.sandbox.start(ref) : window.api.sandbox.stop(ref)
    const failure = kind === 'start' ? 'Could not start the sandbox.' : 'Could not stop the sandbox.'
    call.catch((reason) => notifyActionError({ label: 'Sandbox', title: ipcErrorMessage(reason, failure) })).finally(() => { setBusy(null); refreshSandboxStatus() })
  }
  return {
    state,
    error,
    status: { label, dot: DOT_CLASS[tone], text: TONE_CLASS[tone] },
    refused: state?.events.filter((event) => event.kind === 'block').length ?? 0,
    busy,
    run,
  }
}

/** The short name a sandbox goes by: the eight characters its branch mde/sandbox-<name> also carries. */
export function sandboxShortName(branch: string): string {
  return branch.replace(/^mde\/sandbox-/, '')
}

/**
 * The sandbox menu: what the sandbox is (name, type, state, the project folder and branch it was made from), its
 * network, Bring back, Stop or Start, a new thread in it and the overview of every sandbox. The message box's chip
 * and the floating sidebar's Sandbox row open this same menu.
 */
export function SandboxMenuContent({
  thread,
  model,
  side = 'top',
  align = 'end',
}: {
  thread: InboxThread
  model: SandboxMenuModel
  side?: 'top' | 'bottom' | 'left' | 'right'
  align?: 'start' | 'center' | 'end'
}): JSX.Element | null {
  const showOverview = useSandboxOverview((store) => store.show)
  const folder = useInboxChat((store) => inboxThreadFolder(thread, store.folders)?.directory)
  const stackLabel = useSandboxStackLabel(thread.sandbox?.stack)
  const info = thread.sandbox
  if (!info) return null
  const { state, error, status, refused, busy, run } = model
  return (
    <DropdownMenuContent side={side} align={align} sideOffset={8} collisionPadding={8} className="w-[28rem] max-w-[calc(100vw-2rem)]" data-testid="sandbox-menu">
      <div className="flex flex-col gap-1 px-[9px] py-1.5">
        <span className="flex items-center gap-1.5 text-[12.5px] text-fg">
          Sandbox <span className="font-mono text-[12px] text-fg-muted" data-testid="sandbox-menu-name">{sandboxShortName(info.branch)}</span>
          <span className="text-fg-subtle">·</span>
          <span data-testid="sandbox-menu-stack">{stackLabel}</span>
          <span className={cn('ml-auto flex items-center gap-1 text-[11.5px]', status.text)} data-testid="sandbox-status">
            <span aria-hidden className={cn('h-1.5 w-1.5 rounded-full', status.dot)} />
            {status.label}
          </span>
        </span>
        <dl className="grid min-w-0 grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-[11.5px]">
          {folder && (
            <>
              <dt className="text-fg-subtle">Made from</dt>
              <dd className="truncate font-mono text-[11px] text-fg-muted" title={folder} data-testid="sandbox-menu-folder">{folder}</dd>
            </>
          )}
          <dt className="text-fg-subtle">Source branch</dt>
          <dd className="truncate font-mono text-[11px] text-fg-muted" data-testid="sandbox-menu-base">{info.base}</dd>
          <dt className="text-fg-subtle">Works on</dt>
          <dd className="truncate font-mono text-[11px] text-fg-muted" data-testid="sandbox-menu-branch">{info.branch}</dd>
        </dl>
        {(state?.error || error) && <span role="alert" className="text-[11.5px] text-danger">{state?.error ?? error}</span>}
        {state?.policyWarning && <span role="alert" className="text-[11.5px] text-danger">{state.policyWarning}</span>}
      </div>
      <DropdownMenuSeparator />
      <div className="px-1 pb-1">
        <div className="flex items-center px-1 pb-0.5 pt-1 text-[11px] text-fg-subtle">
          <span>Network{refused ? <span className="text-danger"> · {refused} refused</span> : null}</span>
          {state && state.uploaded > 0 && <span className="ml-auto">Sent out: {bytes(state.uploaded)}</span>}
        </div>
        {state ? <NetworkHosts events={state.events} /> : <p className="px-1 py-1 text-[12px] text-fg-subtle">Reading…</p>}
      </div>
      <DropdownMenuSeparator />
      <DropdownMenuSwitchItem
        tall
        checked={state?.directModel === true}
        disabled={!state || busy !== null}
        onSelect={() => run('direct-model')}
        data-testid="sandbox-direct-model"
        title="Lets the sandbox reach your model hosts directly, not only through the broker. A direct connection can use any API key, so it could send your code to another account. Turning it off cuts every open connection of the sandbox."
        trailing={busy === 'direct-model' ? <LoaderCircle aria-hidden className="mt-0.5 motion-safe:animate-spin" /> : undefined}
      >
        <ShieldAlert aria-hidden className={cn('mt-0.5', state?.directModel && 'text-danger')} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className={cn(state?.directModel && 'text-danger')}>Direct model access</span>
          <span className="text-[11px] leading-snug text-fg-subtle">{state?.directModel ? 'On: model hosts can be reached around the broker' : 'Off: model hosts only through the broker'}</span>
        </span>
      </DropdownMenuSwitchItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem disabled={busy !== null} onSelect={() => run('export')} data-testid="sandbox-export" title={`Bring the sandbox's work back to the project as the branch ${info.branch}, including what is not committed. Your checkout is not changed.`}>
        <ArrowDownToLine aria-hidden />
        Bring back to {info.branch}
      </DropdownMenuItem>
      {state?.status === 'running' ? (
        <DropdownMenuItem disabled={busy !== null} onSelect={() => run('stop')} data-testid="sandbox-stop" title="Stop the sandbox. Sending a message starts it again.">
          <Square aria-hidden />
          Stop
        </DropdownMenuItem>
      ) : (
        <DropdownMenuItem disabled={busy !== null || state?.status === 'starting'} onSelect={() => run('start')} data-testid="sandbox-start">
          <Play aria-hidden />
          Start
        </DropdownMenuItem>
      )}
      {thread.target.kind === 'sandbox' && (
        <DropdownMenuItem
          disabled={busy !== null}
          onSelect={() => run('terminal')}
          data-testid="sandbox-open-terminal"
          title="A shell inside the sandbox, in a new pane of the Inbox terminal. It has the sandbox's network rules."
        >
          <SquareTerminal aria-hidden />
          Open terminal in sandbox
        </DropdownMenuItem>
      )}
      {thread.target.kind === 'sandbox' && (
        <DropdownMenuItem
          onSelect={() => { if (thread.target.kind === 'sandbox') void useInboxDrafts.getState().openInSandbox(thread.folderId, thread.target.sandbox) }}
          data-testid="sandbox-new-thread"
          title="A new thread in this sandbox: it shares the files and the branch"
        >
          <MessageSquarePlus aria-hidden />
          New thread in this sandbox
        </DropdownMenuItem>
      )}
      <DropdownMenuItem onSelect={() => showOverview(thread.target.kind === 'sandbox' ? thread.target.sandbox : undefined)} data-testid="sandbox-open-overview">
        <LayoutList aria-hidden />
        All sandboxes…
      </DropdownMenuItem>
    </DropdownMenuContent>
  )
}

/**
 * Where a sandbox thread runs, as a chip in the message box's toolbar: a box wearing the sandbox's state as a dot,
 * "Sandbox" when there is room, and the count of refused connections. It opens the sandbox menu.
 */
export function SandboxChip({ thread }: { thread: InboxThread }): JSX.Element | null {
  const size = useComposerSize()
  const place = useChipPlace()
  const chip = useChipClass()
  const model = useSandboxMenu(thread)
  if (!thread.sandbox) return null
  const { state, error, status, refused, busy } = model
  const labelled = atLeast(size, place === 'status' ? 'narrow' : 'medium')
  const direct = state?.directModel === true
  const description = [
    `Sandbox: ${status.label.toLowerCase()}`,
    ...(direct ? ['direct model access on'] : []),
    ...(refused ? [`${refused} refused`] : []),
    ...(state?.error || error ? [state?.error ?? error ?? ''] : []),
  ].join(' · ')

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={description}
          title={description}
          data-testid="sandbox-chip"
          data-status={state?.status ?? 'stopped'}
          data-direct-model={direct || undefined}
          className={cn(chip, 'shrink-0', labelled ? (place === 'status' ? 'px-1.5' : 'px-2') : place === 'status' ? 'w-6 justify-center px-0' : 'w-7 justify-center px-0', direct && 'text-danger')}
        >
          <span className="relative flex">
            {state?.status === 'starting' || busy
              ? <LoaderCircle aria-hidden="true" className={cn(place === 'status' ? 'h-3.5 w-3.5' : 'h-4 w-4', 'motion-safe:animate-spin')} />
              : <Box aria-hidden="true" className={place === 'status' ? 'h-3.5 w-3.5' : 'h-4 w-4'} />}
            <span aria-hidden="true" className={cn('absolute -right-0.5 -top-0.5 h-[7px] w-[7px] rounded-full ring-[1.5px]', place === 'status' ? 'ring-bg' : 'ring-elevated', status.dot)} />
          </span>
          {labelled && <span>Sandbox</span>}
          {labelled && direct && (
            <span className="flex items-center gap-0.5 text-[11px] text-danger" data-testid="sandbox-chip-direct-model">
              <ShieldAlert aria-hidden className="h-3.5 w-3.5" />
              Direct model
            </span>
          )}
          {labelled && refused > 0 && <span className="tabular-nums text-danger" data-testid="sandbox-chip-refused">{refused}</span>}
          {labelled && <HoverChevron />}
        </button>
      </DropdownMenuTrigger>
      <SandboxMenuContent thread={thread} model={model} />
    </DropdownMenu>
  )
}
