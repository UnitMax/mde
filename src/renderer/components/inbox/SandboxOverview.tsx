import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowDownToLine, Box, LoaderCircle, MessageSquare, MessageSquarePlus, Play, RefreshCw, Settings, ShieldAlert, Square, Trash2 } from 'lucide-react'
import {
  formatSandboxRules,
  parseSandboxRules,
  type SandboxDecision,
  type SandboxDiskUsage,
  type SandboxQuestion,
  type SandboxState,
  type SandboxSummary,
  sandboxStackLabel,
  sandboxStackShortLabel,
} from '@shared/sandbox'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { SandboxNetworkWarning } from '@/components/inbox/SandboxNetworkWarning'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { ProjectIcon } from '@/components/inbox/ProjectIcon'
import { NetworkLog, QuestionCard, bytes } from '@/components/inbox/SandboxChip'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { notify, notifyActionError, threadDisplayTitle } from '@/lib/toasts'
import { cn } from '@/lib/utils'
import { optionsKey, useInboxChat } from '@/store/inbox-chat'
import { useInboxDrafts } from '@/store/inbox-drafts'
import { useSandboxOverview } from '@/store/sandbox-overview'
import { useSandboxRecipeNames } from '@/store/sandbox-recipes'
import { useWorkspace } from '@/store/workspace'
import { useSandboxBringBack } from '@/components/inbox/SandboxBringBack'

/** How often the open overview asks Docker again, for containers that changed outside MDE. */
const REFRESH_MS = 5000

type Tone = 'ok' | 'warn' | 'danger' | 'muted'

/** One line for what MDE knows and what Docker says, which differ after MDE restarts with sandboxes still running. */
export function sandboxStatusLabel(summary: Pick<SandboxSummary, 'status' | 'containers'>): { label: string; tone: Tone; detail: string } {
  if (summary.status === 'starting') return { label: 'Starting', tone: 'warn', detail: 'MDE is starting the sandbox.' }
  if (summary.status === 'failed') return { label: 'Failed', tone: 'danger', detail: 'The last start failed.' }
  if (summary.containers === 'missing') return { label: 'Missing', tone: 'danger', detail: 'Its Docker containers are gone, so it cannot start again. Delete it.' }
  if (summary.containers === 'unknown') return { label: summary.status === 'running' ? 'Running' : 'Unknown', tone: 'muted', detail: 'Docker did not answer.' }
  if (summary.status === 'running') {
    return summary.containers === 'running'
      ? { label: 'Running', tone: 'ok', detail: 'Running, and MDE watches its network.' }
      : { label: 'Broken', tone: 'danger', detail: 'MDE thinks it runs, but its containers stopped. Stop it, then start it again.' }
  }
  if (summary.containers === 'running' || summary.containers === 'partly') {
    return { label: 'Running, not watched', tone: 'warn', detail: 'Its containers kept running while MDE was closed. Connect watches it again; Stop stops it.' }
  }
  return { label: 'Stopped', tone: 'muted', detail: 'Stopped. Sending a message in one of its threads starts it.' }
}

const TONE_CLASS: Record<Tone, string> = { ok: 'text-ok', warn: 'text-warn', danger: 'text-danger', muted: 'text-fg-subtle' }
const DOT_CLASS: Record<Tone, string> = { ok: 'bg-ok', warn: 'bg-warn', danger: 'bg-danger', muted: 'bg-fg-subtle/60' }

function dateLabel(time: number): string {
  return new Date(time).toLocaleString([], { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

/** Sandboxes can outlive all their threads, including across app restarts. */
export function SandboxOverviewButton(): JSX.Element {
  const show = useSandboxOverview((state) => state.show)
  return (
    <button
      type="button"
      data-testid="sandbox-overview-button"
      aria-label="Sandboxes"
      title="Sandboxes"
      onClick={() => show()}
      className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-fg-subtle transition-colors hover:bg-hover hover:text-fg"
    >
      <Box className="h-3.5 w-3.5" aria-hidden="true" />
    </button>
  )
}

function Section({ title, children, aside }: { title: string; children: React.ReactNode; aside?: React.ReactNode }): JSX.Element {
  return (
    <section className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <h3 className="text-[11px] font-medium uppercase tracking-wide text-fg-subtle">{title}</h3>
        <span className="flex-1" />
        {aside}
      </div>
      {children}
    </section>
  )
}

/** The rules of one sandbox only, as lines; the rules of every sandbox are in Settings. */
function SandboxRules({ summary }: { summary: SandboxSummary }): JSX.Element {
  const saved = formatSandboxRules(summary.allow)
  const [text, setText] = useState(saved)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => { setText(saved); setError(null) }, [summary.sandboxId, saved])
  const parsed = useMemo(() => parseSandboxRules(text), [text])
  const changed = text.trim() !== saved.trim()
  const save = (): void => {
    if (parsed.problem) return
    setBusy(true)
    setError(null)
    window.api.sandbox.setRules({ sandboxId: summary.sandboxId, allow: parsed.rules }).then(
      () => setText(formatSandboxRules(parsed.rules)),
      (failure) => setError(ipcErrorMessage(failure, 'Could not save the rules.')),
    ).finally(() => setBusy(false))
  }
  return (
    <div className="flex flex-col gap-1">
      <textarea
        value={text}
        onChange={(event) => setText(event.target.value)}
        rows={Math.min(8, Math.max(3, text.split('\n').length + 1))}
        spellCheck={false}
        data-testid="sandbox-overview-rules"
        aria-label="Hosts this sandbox may reach"
        placeholder="None of its own yet. Hosts allowed with “In this sandbox” show up here."
        className="block w-full resize-y rounded border border-line-strong bg-bg px-2.5 py-1.5 font-mono text-[12px] text-fg placeholder:text-fg-subtle focus:border-accent focus:outline-none"
      />
      <SandboxNetworkWarning hosts={parsed.rules.map((rule) => rule.host)} />
      <div className="flex items-center gap-2">
        <p className={cn('min-w-0 flex-1 text-[11px]', parsed.problem || error ? 'text-danger' : 'text-fg-subtle')} role={parsed.problem || error ? 'alert' : undefined}>
          {parsed.problem ?? error ?? 'Enter one host per line. Use host, host:port or *.domain. Add “private” to allow a local address.'}
        </p>
        {changed && (
          <>
            <Button size="sm" variant="ghost" onClick={() => setText(saved)} disabled={busy}>Undo</Button>
            <Button size="sm" onClick={save} disabled={busy || !!parsed.problem} data-testid="sandbox-overview-rules-save">
              {busy && <LoaderCircle aria-hidden className="mr-1 h-3 w-3 motion-safe:animate-spin" />}
              Save
            </Button>
          </>
        )}
      </div>
    </div>
  )
}

/**
 * The sandbox's switch for reaching model hosts around the broker (P1.29). Off, they are reached only through the
 * broker, which always sends the person's key; on, a direct connection could carry any key to any account.
 */
function DirectModelAccess({ sandboxId, on }: { sandboxId: string; on: boolean }): JSX.Element {
  const [busy, setBusy] = useState(false)
  const toggle = (next: boolean): void => {
    setBusy(true)
    window.api.sandbox.setDirectModel({ sandboxId, on: next })
      .catch((failure) => notifyActionError({ label: 'Sandbox', title: ipcErrorMessage(failure, next ? 'Could not turn on direct model access.' : 'Could not turn off direct model access.') }))
      .finally(() => setBusy(false))
  }
  return (
    <div className="flex flex-col gap-1">
      <label className={cn('flex cursor-pointer items-center gap-2 text-[12.5px]', on ? 'text-danger' : 'text-fg')}>
        <input type="checkbox" checked={on} disabled={busy} onChange={(event) => toggle(event.target.checked)} className="accent-[var(--color-danger)]" data-testid="sandbox-overview-direct-model" />
        <ShieldAlert aria-hidden className="h-3.5 w-3.5 shrink-0" />
        Direct model access
        {busy && <LoaderCircle aria-hidden className="h-3 w-3 motion-safe:animate-spin" />}
      </label>
      <p className="text-[11px] text-fg-subtle">
        {on
          ? 'On: the sandbox can reach your model hosts around the broker, with any API key, so it could send your code to another account. Your network rules still decide. Turning it off cuts every open connection.'
          : 'Off: your model hosts are reached only through the broker, which always sends your own key. A direct connection asks with a warning first.'}
      </p>
    </div>
  )
}

function diskSize(value: number | null): string {
  if (value === null) return 'Unavailable'
  if (value < 1000) return `${value} B`
  const power = Math.min(4, Math.floor(Math.log10(value) / 3))
  return `${(value / 1000 ** power).toFixed(1)} ${['B', 'KB', 'MB', 'GB', 'TB'][power]}`
}

function DiskUsage({ sandboxId }: { sandboxId: string }): JSX.Element {
  const [usage, setUsage] = useState<SandboxDiskUsage | null>(null)
  const [loading, setLoading] = useState(true)
  const [refresh, setRefresh] = useState(0)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    window.api.sandbox.diskUsage({ sandboxId }).then(
      (result) => { if (!cancelled) setUsage(result) },
      () => { if (!cancelled) setUsage(null) },
    ).finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [sandboxId, refresh])

  const total = usage && usage.workspace !== null && usage.home !== null && usage.settings !== null && usage.containers !== null
    ? usage.workspace + usage.home + usage.settings + usage.containers
    : null

  return (
    <Section title="Disk usage" aside={(
      <Button size="sm" variant="secondary" disabled={loading} onClick={() => setRefresh((n) => n + 1)}
        aria-label="Refresh disk usage" data-testid="sandbox-overview-refresh-disk">
        <RefreshCw aria-hidden className={cn('mr-1 h-3 w-3', loading && 'motion-safe:animate-spin')} />
        Refresh
      </Button>
    )}>
      <div role="status" className="text-[12px] text-fg-muted" data-testid="sandbox-overview-disk">
        {loading ? 'Measuring disk usage…' : !usage ? 'Docker could not measure disk usage. Try refreshing.' : (
          <>
            <p className="font-medium tabular-nums text-fg">{total === null ? 'Total unavailable' : `About ${diskSize(total)} total`}</p>
            <dl className="my-1 grid grid-cols-2 gap-x-4 gap-y-0.5">
              <div className="flex justify-between"><dt>Workspace</dt><dd>{diskSize(usage.workspace)}</dd></div>
              <div className="flex justify-between"><dt>Agent data</dt><dd>{diskSize(usage.home)}</dd></div>
              <div className="flex justify-between"><dt>Settings and seed</dt><dd>{diskSize(usage.settings)}</dd></div>
              <div className="flex justify-between"><dt>Container changes</dt><dd>{diskSize(usage.containers)}</dd></div>
            </dl>
            <p className="text-fg-subtle">Excludes shared images and Docker logs. Stopping keeps these files. Deleting the sandbox removes them.</p>
          </>
        )}
      </div>
    </Section>
  )
}

function SandboxDetail({ summary, onChanged, onRemoved }: { summary: SandboxSummary; onChanged: () => void; onRemoved: () => void }): JSX.Element {
  const folder = useInboxChat((state) => state.folders.find((item) => item.id === summary.folderId))
  const threads = useWorkspace((state) => state.inboxThreads)
  const selectThread = useWorkspace((state) => state.selectInboxThread)
  const forgetThreads = useWorkspace((state) => state.forgetInboxThreads)
  const close = useSandboxOverview((state) => state.close)
  const recipes = useSandboxRecipeNames()
  const [state, setState] = useState<SandboxState | null>(null)
  const [busy, setBusy] = useState<'start' | 'stop' | 'export' | 'remove' | 'models' | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [removeError, setRemoveError] = useState<string | null>(null)
  const [refusedOnly, setRefusedOnly] = useState(false)

  useEffect(() => {
    let cancelled = false
    setState(null)
    const off = window.api.sandbox.onChanged((next) => { if (!cancelled && next.sandboxId === summary.sandboxId) setState(next) })
    window.api.sandbox.state({ sandboxId: summary.sandboxId }).then((value) => { if (!cancelled) setState(value) }, () => undefined)
    return () => { cancelled = true; off() }
  }, [summary.sandboxId])

  const currentStatus = state?.status ?? summary.status
  const policyWarning = state ? state.policyWarning : summary.policyWarning
  const status = sandboxStatusLabel({ status: currentStatus, containers: summary.containers })
  const running = currentStatus === 'running'
  const containersUp = summary.containers === 'running' || summary.containers === 'partly'
  const inSandbox = threads.filter((thread) => summary.threadIds.includes(thread.id))
  const pending = busy !== null || currentStatus === 'starting'

  const act = (kind: 'start' | 'stop', call: () => Promise<void>, failure: string): void => {
    setBusy(kind)
    call().catch((error) => notifyActionError({ label: 'Sandbox', title: ipcErrorMessage(error, failure) })).finally(() => { setBusy(null); onChanged() })
  }
  const restart = containersUp || running
  const updateModels = async (): Promise<void> => {
    const { sandboxId } = summary
    setBusy('models')
    try {
      await window.api.sandbox.updateModels({ sandboxId, restart })
      useSandboxOverview.setState({ modelsUpdated: { sandboxId } })
      // A stopped sandbox has no service to query. Its threads reload on open or reconnect.
      if (!restart) {
        useInboxChat.setState((chat) => {
          const options = { ...chat.options }
          for (const threadId of summary.threadIds) delete options[optionsKey({ threadId })]
          return { options }
        })
      } else {
        const chat = useInboxChat.getState()
        for (const threadId of summary.threadIds) {
          if (chat.options[optionsKey({ threadId })]) void chat.loadOptions({ threadId }, true)
        }
      }
      notify({ tone: 'ok', icon: 'done', label: 'Sandbox', title: 'Models updated from Settings' })
    } catch (error) {
      notifyActionError({ label: 'Sandbox', title: ipcErrorMessage(error, 'Could not update the sandbox models.') })
    } finally {
      setBusy(null)
      onChanged()
    }
  }
  const bringBack = (): void => {
    setRemoveError(null)
    setBusy('export')
    window.api.sandbox.exportChanges({ sandboxId: summary.sandboxId }).then(
      (result) => {
        // The branch was in use: the shared dialog asks about a new one and reports the outcome itself.
        if (result.status === 'conflict') {
          useSandboxBringBack.setState({ pending: { ref: { sandboxId: summary.sandboxId }, conflict: result } })
          return
        }
        // Exporting is a separate choice. Deletion always requires a fresh confirmation.
        setConfirming(false)
        notify({ tone: 'ok', icon: 'done', label: 'Changes brought back', title: `Branch ${result.branch}`, detail: `At ${result.commit.slice(0, 10)}.` })
      },
      (failure) => {
        const message = ipcErrorMessage(failure, 'Could not bring the changes back.')
        if (confirming) setRemoveError(message)
        else notifyActionError({ label: 'Sandbox', title: message })
      },
    ).finally(() => { setBusy(null); onChanged() })
  }
  const remove = async (): Promise<void> => {
    setBusy('remove')
    setRemoveError(null)
    try {
      // Main removes the sandbox first and its threads after, so a refusal (Docker not reachable) keeps them all.
      forgetThreads(await window.api.sandbox.remove({ sandboxId: summary.sandboxId }))
      setConfirming(false)
      onRemoved()
    } catch (error) {
      setRemoveError(ipcErrorMessage(error, 'Could not delete the sandbox.'))
    } finally {
      setBusy(null)
    }
  }
  const decide = (question: SandboxQuestion, decision: SandboxDecision): Promise<void> =>
    window.api.sandbox.decide({ sandboxId: summary.sandboxId, id: question.id, decision })
      .catch((failure) => notifyActionError({ label: 'Sandbox', title: ipcErrorMessage(failure, 'Could not answer.') }))
      .finally(onChanged)

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4" data-testid="sandbox-overview-detail">
      <div className="flex flex-col gap-1">
        <div className="flex min-w-0 items-center gap-2">
          <ProjectIcon icon={folder?.icon} size="md" className="text-fg-muted" />
          <h2 className="min-w-0 truncate text-[15px] font-medium text-fg">{folder?.name ?? 'Removed project'}</h2>
          <span className="shrink-0 text-[13px] text-fg-muted">· {sandboxStackLabel(summary.stack, recipes)}</span>
        </div>
        <p className="truncate font-mono text-[12px] text-fg-muted" title={`Started from ${summary.base}`}>{summary.branch}</p>
        <p className="text-[12px] text-fg-subtle" data-testid="sandbox-overview-status">
          <span aria-hidden className={cn('mr-1.5 inline-block h-2 w-2 rounded-full align-middle', DOT_CLASS[status.tone])} />
          <span className={cn('whitespace-nowrap', TONE_CLASS[status.tone])}>{status.label}</span>
          {' · '}{status.detail}
        </p>
        {(state?.error ?? summary.error) && <p role="alert" className="text-[12px] text-danger">{state?.error ?? summary.error}</p>}
        {policyWarning && <p role="alert" className="text-[12px] text-danger">{policyWarning}</p>}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {!running && summary.containers !== 'missing' && (
          <Button size="sm" variant="secondary" disabled={busy !== null || summary.status === 'starting'} onClick={() => act('start', () => window.api.sandbox.start({ sandboxId: summary.sandboxId }), 'Could not start the sandbox.')} data-testid="sandbox-overview-start">
            {busy === 'start' || summary.status === 'starting' ? <LoaderCircle aria-hidden className="mr-1 h-3.5 w-3.5 motion-safe:animate-spin" /> : <Play aria-hidden className="mr-1 h-3.5 w-3.5" />}
            {containersUp ? 'Connect' : 'Start'}
          </Button>
        )}
        {(running || containersUp) && (
          <Button size="sm" variant="secondary" disabled={busy !== null} onClick={() => act('stop', () => window.api.sandbox.stop({ sandboxId: summary.sandboxId }), 'Could not stop the sandbox.')} data-testid="sandbox-overview-stop">
            {busy === 'stop' ? <LoaderCircle aria-hidden className="mr-1 h-3.5 w-3.5 motion-safe:animate-spin" /> : <Square aria-hidden className="mr-1 h-3 w-3" />}
            Stop
          </Button>
        )}
        {summary.containers !== 'missing' && (
          <Button size="sm" variant="secondary" disabled={busy !== null} onClick={bringBack} data-testid="sandbox-overview-export" title={`Bring the sandbox's work back to the project as the branch ${summary.branch}, including what is not committed. Your checkout is not changed. Starts the sandbox when it is stopped.`}>
            {busy === 'export' ? <LoaderCircle aria-hidden className="mr-1 h-3.5 w-3.5 motion-safe:animate-spin" /> : <ArrowDownToLine aria-hidden className="mr-1 h-3.5 w-3.5" />}
            Bring back
          </Button>
        )}
        {summary.containers !== 'missing' && folder && (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => { close(); void useInboxDrafts.getState().openInSandbox(summary.folderId, summary.sandboxId) }}
            data-testid="sandbox-overview-new-thread"
            title="Open the new-thread page with this sandbox chosen. The thread shares its files and branch."
          >
            <MessageSquarePlus aria-hidden className="mr-1 h-3.5 w-3.5" />
            New thread here
          </Button>
        )}
        <span className="flex-1" />
        <Button size="sm" variant="danger" disabled={pending} onClick={() => { setRemoveError(null); setConfirming(true) }} data-testid="sandbox-overview-delete">
          <Trash2 aria-hidden className="mr-1 h-3.5 w-3.5" />
          Delete sandbox
        </Button>
      </div>

      {state && state.questions.length > 0 && (
        <Section title="Waiting for an answer">
          {state.questions.map((question) => (
            <QuestionCard key={question.id} question={question} onDecide={(decision) => decide(question, decision)} />
          ))}
        </Section>
      )}

      <Section title={inSandbox.length === 1 ? 'Thread' : `Threads (${inSandbox.length})`}>
        {inSandbox.length === 0 ? (
          <p className="text-[12px] text-fg-subtle">No Inbox threads use this sandbox.</p>
        ) : (
          <ul className="flex flex-col">
            {inSandbox.map((thread) => (
              <li key={thread.id}>
                <button
                  type="button"
                  onClick={() => { selectThread(thread.id); close() }}
                  className="flex w-full min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-left text-[12.5px] text-fg hover:bg-hover"
                  data-testid={`sandbox-overview-thread-${thread.id}`}
                >
                  <MessageSquare aria-hidden className="h-3.5 w-3.5 shrink-0 text-fg-subtle" />
                  <span className="min-w-0 truncate">{threadDisplayTitle(thread)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <DiskUsage sandboxId={summary.sandboxId} />

      <Section title="Allowed for this sandbox">
        <SandboxRules summary={summary} />
      </Section>

      {summary.containers !== 'missing' && (
        <Section title="Models">
          <p className="text-[12px] text-fg-muted">
            This sandbox keeps its own model list. Update it from Settings for all threads in this sandbox.
            {restart && ' This restarts the agent and interrupts running tasks and terminals. Save your work first.'}
          </p>
          <Button size="sm" variant="secondary" className="self-start" disabled={pending || summary.containers === 'unknown'}
            onClick={() => void updateModels()} data-testid="sandbox-overview-update-models">
            {busy === 'models' && <LoaderCircle aria-hidden className="mr-1 h-3.5 w-3.5 motion-safe:animate-spin" />}
            {restart ? 'Update models from Settings and restart agent' : 'Update models from Settings'}
          </Button>
        </Section>
      )}

      <Section title="Model hosts">
        <DirectModelAccess sandboxId={summary.sandboxId} on={state ? state.directModel : summary.directModel} />
      </Section>

      <Section
        title="Network"
        aside={(
          <span className="flex items-center gap-3 text-[11px] text-fg-subtle">
            {state && state.uploaded > 0 && <span>Sent out so far: {bytes(state.uploaded)}</span>}
            <label className="flex cursor-pointer items-center gap-1.5">
              <input type="checkbox" checked={refusedOnly} onChange={(event) => setRefusedOnly(event.target.checked)} className="accent-[var(--color-accent)]" data-testid="sandbox-overview-refused-only" />
              Refused only
            </label>
          </span>
        )}
      >
        <div className="rounded-md border border-line px-1 py-0.5">
          {state ? <NetworkLog events={state.events} refusedOnly={refusedOnly} /> : <p className="px-1 py-1 text-[12px] text-fg-subtle">Reading…</p>}
        </div>
        <p className="text-[11px] text-fg-subtle">Kept by the sandbox's proxy since the sandbox last started, also while MDE is closed.</p>
      </Section>

      <Section title="Details">
        <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-[12px]">
          <dt className="text-fg-subtle">Started from</dt><dd className="min-w-0 truncate font-mono text-fg-muted">{summary.base}</dd>
          <dt className="text-fg-subtle">Made</dt><dd className="text-fg-muted">{dateLabel(summary.createdAt)}</dd>
          <dt className="text-fg-subtle">Runs in</dt><dd className="text-fg-muted">{summary.host}</dd>
          <dt className="text-fg-subtle">Containers</dt><dd className="text-fg-muted">{summary.containers}</dd>
          <dt className="text-fg-subtle">ID</dt><dd className="font-mono text-fg-muted">{summary.sandboxId}</dd>
        </dl>
      </Section>

      <AlertDialog open={confirming} onOpenChange={(next) => { if (!next && busy === null) setConfirming(false) }}>
        <AlertDialogContent>
          <AlertDialogTitle>Delete sandbox {summary.branch} permanently?</AlertDialogTitle>
          <AlertDialogDescription>
            This permanently deletes the sandbox’s containers, files and OpenCode conversations.{' '}
            {summary.threadIds.length === 1 && 'Its remaining Inbox thread will also be deleted. '}
            {summary.threadIds.length > 1 && `All ${summary.threadIds.length} remaining Inbox threads will also be deleted. `}
            Any work you haven’t brought back will be lost.
          </AlertDialogDescription>
          {summary.containers !== 'missing' && (
            <Button
              size="sm"
              variant="secondary"
              className="mt-3"
              disabled={pending}
              onClick={bringBack}
              data-testid="sandbox-overview-delete-export"
            >
              {busy === 'export' ? <LoaderCircle aria-hidden className="h-3.5 w-3.5 animate-spin" /> : <ArrowDownToLine aria-hidden className="h-3.5 w-3.5" />}
              Bring back changes and keep sandbox
            </Button>
          )}
          {removeError && <p role="alert" className="mt-3 text-xs text-danger">{removeError}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy !== null}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              data-testid="sandbox-overview-delete-confirm"
              disabled={pending}
              onClick={(event) => {
                event.preventDefault()
                void remove()
              }}
            >
              {busy === 'remove' ? 'Deleting…' : 'Delete sandbox'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

/**
 * Every sandbox at a glance: how each is doing (what MDE knows and what Docker says), its threads, the connections
 * waiting for an answer, its own rules, its network log, and starting, stopping, bringing back and deleting it.
 */
export function SandboxOverviewDialog(): JSX.Element {
  const open = useSandboxOverview((state) => state.open)
  const wanted = useSandboxOverview((state) => state.sandboxId)
  const close = useSandboxOverview((state) => state.close)
  const folders = useInboxChat((state) => state.folders)
  const recipes = useSandboxRecipeNames()
  const openSettings = useWorkspace((state) => state.openSettings)
  const [summaries, setSummaries] = useState<SandboxSummary[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)

  const refresh = useCallback(() => {
    setRefreshing(true)
    return window.api.sandbox.list().then(
      (list) => { setSummaries(list); setError(null) },
      (failure) => setError(ipcErrorMessage(failure, 'Could not read the sandboxes.')),
    ).finally(() => setRefreshing(false))
  }, [])

  useEffect(() => {
    if (!open) return
    setSelected(wanted)
    void refresh()
    const timer = setInterval(() => { void refresh() }, REFRESH_MS)
    // What MDE itself changes (a start, a question, an answer) shows at once, without asking Docker.
    const off = window.api.sandbox.onChanged((state) => {
      setSummaries((list) => list?.map((item) => item.sandboxId === state.sandboxId
        ? { ...item, status: state.status, error: state.error, policyWarning: state.policyWarning, questions: state.questions.length, uploaded: state.uploaded, allow: state.allow, directModel: state.directModel }
        : item) ?? list)
    })
    return () => { clearInterval(timer); off() }
  }, [open, wanted, refresh])

  const current = summaries?.find((item) => item.sandboxId === selected) ?? summaries?.[0] ?? null

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) close() }}>
      <DialogContent className="flex h-[min(44rem,calc(100vh-2rem))] max-w-4xl flex-col gap-0 overflow-hidden p-0" data-testid="sandbox-overview">
        <div className="flex items-center gap-2 border-b border-line px-5 py-3 pr-12">
          <Box aria-hidden className="h-4 w-4 text-accent" />
          <DialogTitle className="text-[14px]">Sandboxes</DialogTitle>
          <DialogDescription className="sr-only">Every sandbox, how it is doing, and what it may reach.</DialogDescription>
          <span className="flex-1" />
          <Button size="sm" variant="ghost" onClick={() => void refresh()} disabled={refreshing} aria-label="Refresh" title="Ask Docker again">
            <RefreshCw aria-hidden className={cn('h-3.5 w-3.5', refreshing && 'motion-safe:animate-spin')} />
          </Button>
          <Button size="sm" variant="ghost" onClick={() => { close(); openSettings('sandboxes') }} data-testid="sandbox-overview-settings">
            <Settings aria-hidden className="mr-1 h-3.5 w-3.5" />
            Settings for all sandboxes
          </Button>
        </div>
        <div className="flex min-h-0 flex-1">
          <nav aria-label="Sandboxes" className="flex w-64 shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-line p-2">
            {error && <p role="alert" className="px-2 py-1 text-[12px] text-danger">{error}</p>}
            {!summaries && !error && <p className="px-2 py-1 text-[12px] text-fg-subtle">Reading…</p>}
            {summaries?.length === 0 && <p className="px-2 py-1 text-[12px] text-fg-subtle">No sandboxes. Choose Sandbox on the New thread page to make one.</p>}
            {summaries?.map((summary) => {
              const folder = folders.find((item) => item.id === summary.folderId)
              const status = sandboxStatusLabel(summary)
              const active = summary.sandboxId === current?.sandboxId
              return (
                <button
                  key={summary.sandboxId}
                  type="button"
                  aria-current={active ? 'true' : undefined}
                  onClick={() => setSelected(summary.sandboxId)}
                  data-testid={`sandbox-overview-row-${summary.sandboxId}`}
                  className={cn('flex w-full min-w-0 flex-col gap-0.5 rounded-md px-2 py-1.5 text-left', active ? 'bg-hover' : 'hover:bg-hover/60')}
                >
                  <span className="flex min-w-0 items-center gap-1.5 text-[12.5px] text-fg">
                    <span aria-hidden className={cn('h-2 w-2 shrink-0 rounded-full', DOT_CLASS[status.tone])} />
                    <span className="min-w-0 truncate">{folder?.name ?? 'Removed project'}</span>
                    <span className="shrink-0 text-fg-subtle">· {sandboxStackShortLabel(summary.stack, recipes)}</span>
                    {summary.questions > 0 && (
                      <span className="ml-auto shrink-0 rounded-full bg-warn/20 px-1.5 text-[10.5px] text-warn" title="Connections waiting for an answer">{summary.questions}</span>
                    )}
                  </span>
                  <span className="truncate pl-3.5 font-mono text-[11px] text-fg-subtle">{summary.branch}</span>
                  <span className={cn('pl-3.5 text-[11px]', TONE_CLASS[status.tone])}>
                    {status.label}
                    {summary.policyWarning && <span className="text-danger"> · Check network rules</span>}
                    <span className="text-fg-subtle"> · {summary.threadIds.length} {summary.threadIds.length === 1 ? 'thread' : 'threads'}</span>
                  </span>
                </button>
              )
            })}
          </nav>
          {current ? (
            <SandboxDetail key={current.sandboxId} summary={current} onChanged={() => void refresh()} onRemoved={() => { setSelected(null); void refresh() }} />
          ) : <div className="flex-1" />}
        </div>
      </DialogContent>
    </Dialog>
  )
}
