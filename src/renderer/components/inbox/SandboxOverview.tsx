import { type ReactNode, useEffect, useMemo, useState } from 'react'
import {
  ArrowDownToLine,
  Box,
  Globe,
  LoaderCircle,
  MessageSquare,
  Play,
  Plus,
  RefreshCw,
  Settings,
  Square,
  SquareTerminal,
  Trash2,
  TriangleAlert,
  X,
} from 'lucide-react'
import {
  type SandboxDecision,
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
import { Button, type ButtonProps } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { CopyButton } from '@/components/inbox/chat-ui'
import { ProjectIcon } from '@/components/inbox/ProjectIcon'
import { useSandboxBringBack } from '@/components/inbox/SandboxBringBack'
import { NetworkLog, QuestionCard, bytes, sandboxShortName } from '@/components/inbox/SandboxChip'
import { SandboxDisk } from '@/components/inbox/SandboxDisk'
import { DirectModelAccess, SandboxHosts } from '@/components/inbox/SandboxHosts'
import { StatusMark, statusGlyph } from '@/components/inbox/StatusMark'
import { inboxStatusChip, shortAge } from '@/lib/inbox'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { sandboxConnections } from '@/lib/sandbox-network'
import { DOT_CLASS, SANDBOX_GROUPS, sandboxGroup, sandboxStatusLabel, TONE_CLASS } from '@/lib/sandbox-status'
import { notify, notifyActionError, threadDisplayTitle } from '@/lib/toasts'
import { cn } from '@/lib/utils'
import { optionsKey, useInboxChat } from '@/store/inbox-chat'
import { useInboxDrafts } from '@/store/inbox-drafts'
import { useInboxTerminal } from '@/store/inbox-terminal'
import { useSandboxOverview } from '@/store/sandbox-overview'
import { useSandboxRecipeNames } from '@/store/sandbox-recipes'
import { refreshSandboxStatus as refresh, useSandboxStatus, watchSandboxStatus } from '@/store/sandbox-status'
import { useWorkspace } from '@/store/workspace'

const CONTAINERS: Record<SandboxSummary['containers'], string> = {
  running: 'Running', partly: 'Partly running', stopped: 'Stopped', missing: 'Missing', unknown: 'Unknown',
}

function dateLabel(time: number): string {
  return new Date(time).toLocaleString([], { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

/** A button of the dialog, with a spinner in its icon's place while what it started runs. */
function Action({ icon, busy = false, className, children, ...props }: ButtonProps & { icon: ReactNode; busy?: boolean }): JSX.Element {
  return (
    <Button size="sm" variant="secondary" className={cn('h-[30px] rounded-lg', className)} {...props}>
      {busy ? <LoaderCircle aria-hidden className="h-3.5 w-3.5 motion-safe:animate-spin" /> : icon}
      {children}
    </Button>
  )
}

function CloseButton({ className }: { className?: string }): JSX.Element {
  return (
    <DialogClose className={cn('flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-fg-subtle transition-colors hover:bg-hover hover:text-fg', className)} title="Close">
      <X aria-hidden className="h-4 w-4" />
      <span className="sr-only">Close</span>
    </DialogClose>
  )
}

/** A rule covers a refused destination by now, so its row need not offer to allow it. */
function covered(summary: SandboxSummary, host: string, port: number): boolean {
  return summary.allow.some((rule) => (!rule.port || rule.port === port)
    && (rule.host.startsWith('*.') ? host.endsWith(rule.host.slice(1)) : rule.host === host))
}

/** The branch the sandbox began with, joined to the one it works on, as the thread list's hover card draws them. */
function Branches({ base, branch }: { base: string; branch: string }): JSX.Element {
  return (
    <div className="min-w-0 flex-1 text-[12.5px] leading-[18px]">
      <p className="relative py-0.5 pl-[21px] text-fg-muted" title={`Started from ${base}`}>
        <span aria-hidden className="absolute left-0.5 top-[7px] h-2 w-2 rounded-full border-[1.5px] border-fg-subtle" />
        <span aria-hidden className="absolute -bottom-[7px] left-[5.25px] top-[15px] w-[1.5px] bg-fg/15" />
        <span className="sr-only">Started from </span>
        <span className="block truncate" data-testid="sandbox-overview-base">{base}</span>
      </p>
      <p className="relative py-0.5 pl-[21px] text-fg" title={`Works on ${branch}`}>
        <span aria-hidden className="absolute left-0.5 top-[7px] h-2 w-2 rounded-full bg-fg" />
        <span className="sr-only">Works on </span>
        <span className="block truncate font-mono text-[12px]">{branch}</span>
      </p>
    </div>
  )
}

function SandboxDetail({ summary, askSeconds, onChanged, onRemoved }: {
  summary: SandboxSummary
  askSeconds: number | null
  onChanged: () => void
  onRemoved: () => void
}): JSX.Element {
  const folder = useInboxChat((state) => state.folders.find((item) => item.id === summary.folderId))
  const threads = useWorkspace((state) => state.inboxThreads)
  const selectThread = useWorkspace((state) => state.selectInboxThread)
  const forgetThreads = useWorkspace((state) => state.forgetInboxThreads)
  const close = useSandboxOverview((state) => state.close)
  const recipes = useSandboxRecipeNames()
  const [state, setState] = useState<SandboxState | null>(null)
  const [busy, setBusy] = useState<'start' | 'stop' | 'terminal' | 'export' | 'remove' | 'models' | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [removeError, setRemoveError] = useState<string | null>(null)
  const [refusedOnly, setRefusedOnly] = useState(false)
  /** A refused destination on its way to the Allowed hosts field. */
  const [suggestion, setSuggestion] = useState<{ host: string } | null>(null)

  useEffect(() => {
    let cancelled = false
    setState(null)
    const off = window.api.sandbox.onChanged((next) => { if (!cancelled && next.sandboxId === summary.sandboxId) setState(next) })
    window.api.sandbox.state({ sandboxId: summary.sandboxId }).then((value) => { if (!cancelled) setState(value) }, () => undefined)
    return () => { cancelled = true; off() }
  }, [summary.sandboxId])

  const currentStatus = summary.status
  const policyWarning = state ? state.policyWarning : summary.policyWarning
  const status = sandboxStatusLabel(summary)
  const running = currentStatus === 'running'
  const containersUp = summary.containers === 'running' || summary.containers === 'partly'
  const inSandbox = threads.filter((thread) => summary.threadIds.includes(thread.id))
  const present = summary.containers !== 'missing'
  const error = state?.error ?? summary.error
  const refused = useMemo(() => sandboxConnections(state?.events ?? []).filter((row) => row.kind !== 'allowed').length, [state])
  const pending = busy !== null || currentStatus === 'starting'

  const act = (kind: 'start' | 'stop', call: () => Promise<void>, failure: string): void => {
    setBusy(kind)
    call().catch((error) => notifyActionError({ label: 'Sandbox', title: ipcErrorMessage(error, failure) })).finally(() => { setBusy(null); onChanged() })
  }
  const openTerminal = (): void => {
    setBusy('terminal')
    // A stopped sandbox is started first: its shell runs in the sandbox's container.
    const ready = running ? Promise.resolve() : window.api.sandbox.start({ sandboxId: summary.sandboxId })
    ready.then(() => {
      useInboxTerminal.getState().openSandbox(summary.sandboxId)
      close()
    }).catch((failure) => notifyActionError({ label: 'Sandbox', title: ipcErrorMessage(failure, 'Could not open a terminal in the sandbox.') }))
      .finally(() => { setBusy(null); onChanged() })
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
        // Retire Delete before handing off to the branch dialog, even if the user later cancels.
        setConfirming(false)
        if (result.status === 'conflict') {
          useSandboxBringBack.setState({ pending: { ref: { sandboxId: summary.sandboxId }, conflict: result } })
          return
        }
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

  const section = 'border-b border-line py-3 last:border-b-0'
  return (
    <div className="@container flex min-w-0 flex-1 flex-col" data-testid="sandbox-overview-detail">
      <header className="flex shrink-0 items-center gap-3 border-b border-line py-[18px] pl-6 pr-3">
        <span aria-hidden className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-fg/5 text-fg-muted">
          <ProjectIcon icon={folder?.icon} name={folder?.name} size="lg" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2.5">
            <h2 className="min-w-0 truncate text-[17px] font-semibold leading-[22px] tracking-tight text-fg">{folder?.name ?? 'Removed project'}</h2>
            <span className={cn('flex shrink-0 items-center gap-1.5 text-[12px] font-medium', status.tone === 'muted' ? 'text-fg-muted' : TONE_CLASS[status.tone])} data-testid="sandbox-overview-status">
              <span aria-hidden className={cn('h-[7px] w-[7px] rounded-full', DOT_CLASS[status.tone])} />
              {status.label}
            </span>
          </div>
          <p className="text-[12.5px] text-fg-muted" data-testid="sandbox-overview-about">{sandboxStackLabel(summary.stack, recipes)} · {status.detail}</p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {present && (
            <Action icon={<SquareTerminal aria-hidden className="h-[15px] w-[15px] text-fg-muted" />} busy={busy === 'terminal'} disabled={pending} onClick={openTerminal} data-testid="sandbox-overview-terminal"
              title={`A shell inside the sandbox, in a new pane of the Inbox terminal. It has the sandbox's network rules.${running ? '' : ' Starts the sandbox first.'}`}>
              Terminal
            </Action>
          )}
          {!running && present && (
            <Action variant="default" icon={<Play aria-hidden className="h-3.5 w-3.5" />} busy={busy === 'start' || currentStatus === 'starting'} disabled={pending} onClick={() => act('start', () => window.api.sandbox.start({ sandboxId: summary.sandboxId }), 'Could not start the sandbox.')} data-testid="sandbox-overview-start">
              {containersUp ? 'Connect' : 'Start'}
            </Action>
          )}
          {(running || containersUp) && (
            <Action icon={<Square aria-hidden className="h-3 w-3 text-fg-muted" />} busy={busy === 'stop'} disabled={busy !== null} onClick={() => act('stop', () => window.api.sandbox.stop({ sandboxId: summary.sandboxId }), 'Could not stop the sandbox.')} data-testid="sandbox-overview-stop">
              Stop
            </Action>
          )}
          <Button size="icon" variant="ghost" className="rounded-lg text-fg-subtle hover:bg-danger/10 hover:text-danger" disabled={pending} onClick={() => { setRemoveError(null); setConfirming(true) }} aria-label="Delete sandbox" title="Delete sandbox…" data-testid="sandbox-overview-delete">
            <Trash2 aria-hidden className="h-[15px] w-[15px]" />
          </Button>
          <CloseButton />
        </div>
      </header>

      {/* Side by side where there is room, each scrolling on its own; in a narrow window one under the other. */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto @[45rem]:flex-row @[45rem]:overflow-hidden">
        <div className="flex min-w-0 shrink-0 flex-col gap-5 px-6 py-5 @[45rem]:flex-1 @[45rem]:shrink @[45rem]:overflow-y-auto">
          {(error || policyWarning) && (
            <div className="flex shrink-0 items-start gap-2 rounded-xl bg-danger/10 px-3.5 py-2.5 text-[12px] leading-[18px] text-danger">
              <TriangleAlert aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <div className="min-w-0 [overflow-wrap:anywhere]">
                {error && <p role="alert">{error}</p>}
                {policyWarning && <p role="alert">{policyWarning}</p>}
              </div>
            </div>
          )}
          {state && state.questions.length > 0 && (
            <section aria-label="Waiting for an answer" className="flex shrink-0 flex-col gap-2">
              {state.questions.map((question) => (
                <QuestionCard key={question.id} question={question} onDecide={(decision) => decide(question, decision)} overview={{ askSeconds }} />
              ))}
            </section>
          )}

          <section aria-label="Branch" className="shrink-0">
            <div className="flex items-center gap-4 rounded-xl bg-fg/4 px-3.5 py-2.5">
              <Branches base={summary.base} branch={summary.branch} />
              <Action icon={<ArrowDownToLine aria-hidden className="h-3.5 w-3.5 text-fg-muted" />} busy={busy === 'export'} disabled={busy !== null} onClick={bringBack} data-testid="sandbox-overview-export"
                title={`Bring the sandbox's work back to the project as the branch ${summary.branch}, including what is not committed. Your checkout is not changed. A stopped sandbox stays stopped.`}>
                Bring back
              </Action>
            </div>
            <p className="px-3.5 pt-1.5 text-[11.5px] leading-snug text-fg-subtle">Puts all its work, even uncommitted, on this branch in your project, not in your checkout.</p>
          </section>

          <section aria-label="Threads" className="shrink-0">
            <div className="flex min-h-7 items-center gap-2">
              <h3 className="text-[13px] font-semibold text-fg">{inSandbox.length === 1 ? 'Thread' : 'Threads'}</h3>
              {inSandbox.length > 1 && <span className="text-[12.5px] tabular-nums text-fg-subtle">{inSandbox.length}</span>}
              <span className="flex-1" />
              {present && folder && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="-mr-2.5 rounded-lg"
                  onClick={() => { close(); void useInboxDrafts.getState().openInSandbox(summary.folderId, summary.sandboxId) }}
                  data-testid="sandbox-overview-new-thread"
                  title="Open the new-thread page with this sandbox chosen. The thread shares its files and branch."
                >
                  <Plus aria-hidden className="h-3.5 w-3.5" />
                  New thread here
                </Button>
              )}
            </div>
            {inSandbox.length === 0 ? (
              <p className="text-[12px] text-fg-subtle">No Inbox threads use this sandbox.</p>
            ) : (
              <ul className="-mx-2.5 mt-0.5 max-h-44 overflow-y-auto">
                {inSandbox.map((thread) => {
                  const chip = inboxStatusChip(thread)
                  return (
                    <li key={thread.id}>
                      <button
                        type="button"
                        onClick={() => { selectThread(thread.id); close() }}
                        className="flex h-[34px] w-full min-w-0 items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] text-fg hover:bg-fg/5 focus-visible:-outline-offset-2"
                        data-testid={`sandbox-overview-thread-${thread.id}`}
                      >
                        <MessageSquare aria-hidden className="h-3.5 w-3.5 shrink-0 text-fg-subtle" />
                        <span className="min-w-0 flex-1 truncate">{threadDisplayTitle(thread)}</span>
                        {chip && thread.status !== 'completed'
                          ? <StatusMark tone={chip.tone} glyph={thread.woke && chip.label === 'Woke up' ? 'alarm' : statusGlyph(thread.status)}>{chip.label}</StatusMark>
                          : <span className="shrink-0 text-[12px] tabular-nums text-fg-subtle">{shortAge(thread.lastActivityAt)}</span>}
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </section>

          <section aria-label="Network" className="flex shrink-0 flex-col @[45rem]:min-h-56 @[45rem]:flex-1">
            <div className="mb-2 flex min-h-[26px] items-center gap-2">
              <h3 className="text-[13px] font-semibold text-fg">Network</h3>
              {state && state.uploaded > 0 && <span className="text-[12px] tabular-nums text-fg-subtle">{bytes(state.uploaded)} sent out</span>}
              <span className="flex-1" />
              {state && state.events.length > 0 && (
                <div role="group" aria-label="Connections shown" className="flex rounded-lg bg-fg/6 p-0.5 text-[12px] tabular-nums">
                  {[false, true].map((only) => (
                    <button
                      key={String(only)}
                      type="button"
                      aria-pressed={refusedOnly === only}
                      onClick={() => setRefusedOnly(only)}
                      data-testid={only ? 'sandbox-overview-refused-only' : 'sandbox-overview-all-connections'}
                      className={cn('h-[22px] rounded-md px-2.5', refusedOnly === only ? 'bg-elevated font-medium text-fg shadow-sm' : 'text-fg-muted hover:text-fg')}
                    >
                      {only ? `Refused ${refused}` : 'All'}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className={cn('flex min-h-0 flex-col overflow-hidden rounded-xl border border-line', !!state?.events.length && '@[45rem]:flex-1')}>
              {state ? (
                <NetworkLog
                  events={state.events}
                  refusedOnly={refusedOnly}
                  className="max-h-72 @[45rem]:max-h-none"
                  onAllow={(host, port) => setSuggestion({ host: port ? `${host}:${port}` : host })}
                  isAllowed={(host, port) => covered(summary, host, port)}
                  empty={state.events.length ? undefined : (
                    <div className="flex flex-col items-center px-4 py-6 text-center">
                      <Globe aria-hidden strokeWidth={1.75} className="mb-2 h-[18px] w-[18px] text-fg-subtle" />
                      <p className="text-[13px] text-fg">No connections yet</p>
                      <p className="mt-0.5 text-[11.5px] text-fg-subtle">Every connection shows up here while the sandbox runs, refused ones too.</p>
                    </div>
                  )}
                />
              ) : <p className="px-3.5 py-3 text-[12px] text-fg-subtle">Reading…</p>}
            </div>
            <p className="mt-1.5 text-[11.5px] leading-snug text-fg-subtle">Kept by the sandbox’s proxy since it last started, also while MDE is closed.</p>
          </section>
        </div>

        <aside aria-label="Limits and details" className="shrink-0 border-t border-line bg-panel px-6 @[45rem]:w-[18.5rem] @[45rem]:overflow-y-auto @[45rem]:border-l @[45rem]:border-t-0 @[45rem]:px-5">
          <div className={cn(section, 'flex flex-col gap-3.5')}>
            <SandboxHosts summary={summary} suggestion={suggestion} />
            <DirectModelAccess sandboxId={summary.sandboxId} on={state ? state.directModel : summary.directModel} />
          </div>
          <div className={section}><SandboxDisk sandboxId={summary.sandboxId} /></div>
          {present && (
            <section aria-label="Models" className={section}>
              <div className="flex items-center gap-2">
                <h3 className="flex-1 text-[13px] font-semibold text-fg">Models</h3>
                <Action className="h-7" icon={<RefreshCw aria-hidden className="h-3 w-3 text-fg-muted" />} busy={busy === 'models'} disabled={pending || summary.containers === 'unknown'}
                  onClick={() => void updateModels()} title={restart ? 'Update the models from Settings and restart the agent' : 'Update the models from Settings'} data-testid="sandbox-overview-update-models">
                  {restart ? 'Update and restart' : 'Update from Settings'}
                </Action>
              </div>
              <p className="mt-1.5 text-[11.5px] leading-snug text-fg-subtle">
                {restart
                  ? 'It keeps its own model list. Taking the one from Settings restarts the agent and interrupts running tasks and terminals.'
                  : 'It keeps its own model list for all its threads.'}
              </p>
            </section>
          )}
          <section aria-label="Details" className={section}>
            <h3 className="mb-1.5 text-[13px] font-semibold text-fg">Details</h3>
            <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1 text-[12px] tabular-nums [&>dd]:text-right [&>dd]:text-fg [&>dt]:text-fg-muted">
              <dt>Made</dt><dd>{dateLabel(summary.createdAt)}</dd>
              <dt>Runs in</dt><dd>{summary.host}</dd>
              <dt>Containers</dt><dd>{CONTAINERS[summary.containers]}</dd>
              <dt>ID</dt>
              <dd className="flex items-center justify-end gap-1">
                <span className="min-w-0 truncate font-mono text-[11.5px]">{summary.sandboxId}</span>
                <CopyButton text={summary.sandboxId} label="Copy the ID" className="-my-0.5 -mr-1 shrink-0" />
              </dd>
            </dl>
          </section>
        </aside>
      </div>

      <AlertDialog open={confirming} onOpenChange={(next) => { if (!next && busy === null) setConfirming(false) }}>
        <AlertDialogContent>
          <AlertDialogTitle>Delete sandbox {summary.branch} permanently?</AlertDialogTitle>
          <AlertDialogDescription>
            This permanently deletes the sandbox’s containers, files and OpenCode conversations.{' '}
            {summary.threadIds.length === 1 && 'Its remaining Inbox thread will also be deleted. '}
            {summary.threadIds.length > 1 && `All ${summary.threadIds.length} remaining Inbox threads will also be deleted. `}
            Any work you haven’t brought back will be lost.
          </AlertDialogDescription>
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

/** One sandbox in the list: its project, then the name its branch carries, its image and how many threads use it. */
function SandboxRow({ summary, active, groupLabel, onSelect }: { summary: SandboxSummary; active: boolean; groupLabel: string; onSelect: () => void }): JSX.Element {
  const folder = useInboxChat((state) => state.folders.find((item) => item.id === summary.folderId))
  const recipes = useSandboxRecipeNames()
  const status = sandboxStatusLabel(summary)
  const said = status.label === groupLabel
  return (
    <button
      type="button"
      aria-current={active ? 'true' : undefined}
      onClick={onSelect}
      data-testid={`sandbox-overview-row-${summary.sandboxId}`}
      className={cn('flex w-full min-w-0 gap-2 rounded-lg px-2.5 py-[7px] text-left transition-colors focus-visible:-outline-offset-2', active ? 'bg-fg/7' : 'hover:bg-fg/4')}
    >
      <ProjectIcon icon={folder?.icon} name={folder?.name} size="md" className="mt-0.5 text-fg-muted" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-fg">{folder?.name ?? 'Removed project'}</span>
          {summary.questions > 0 && (
            <span className="shrink-0 rounded-full bg-warn/12 px-1.5 text-[11px] font-medium leading-[17px] tabular-nums text-warn" title="Connections waiting for an answer">{summary.questions} waiting</span>
          )}
        </span>
        <span className="truncate text-[11.5px] leading-[17px] text-fg-subtle" title={summary.branch}>
          <span className="font-mono text-[11px]">{sandboxShortName(summary.branch)}</span>
          {' · '}{sandboxStackShortLabel(summary.stack, recipes)}
          {' · '}{summary.threadIds.length} {summary.threadIds.length === 1 ? 'thread' : 'threads'}
        </span>
        {(!said || summary.policyWarning) && (
          <span className="truncate text-[11.5px] leading-[17px]">
            {!said && <span className={TONE_CLASS[status.tone]}>{status.label}</span>}
            {!said && summary.policyWarning && <span className="text-fg-subtle"> · </span>}
            {summary.policyWarning && <span className="text-danger">Check network rules</span>}
          </span>
        )}
      </span>
    </button>
  )
}

/**
 * Every sandbox at a glance, grouped by how it is doing (what MDE knows and what Docker says), and one of them in
 * full. In the middle is what goes on: the connections waiting for an answer, its branch and Bring back, its threads
 * and its network log. At the right are its limits and facts: the hosts it may reach, its disk use, models and details.
 */
export function SandboxOverviewDialog(): JSX.Element {
  const open = useSandboxOverview((state) => state.open)
  const wanted = useSandboxOverview((state) => state.sandboxId)
  const close = useSandboxOverview((state) => state.close)
  const openSettings = useWorkspace((state) => state.openSettings)
  const { summaries, error, refreshing } = useSandboxStatus()
  const [selected, setSelected] = useState<string | null>(null)
  const [askSeconds, setAskSeconds] = useState<number | null>(null)

  useEffect(() => open ? watchSandboxStatus('overview') : undefined, [open])
  useEffect(() => {
    setSelected(open ? wanted : null)
  }, [open, wanted])
  useEffect(() => {
    if (!open) return undefined
    let cancelled = false
    window.api.sandbox.settings().then((settings) => { if (!cancelled) setAskSeconds(settings.askSeconds ?? null) }, () => undefined)
    return () => { cancelled = true }
  }, [open])

  const groups = SANDBOX_GROUPS
    .map((group) => ({ ...group, items: (summaries ?? []).filter((item) => sandboxGroup(item) === group.id) }))
    .filter((group) => group.items.length > 0)
  const current = summaries?.find((item) => item.sandboxId === selected) ?? groups[0]?.items[0] ?? null
  // Held on to once shown: starting or stopping it moves it to another group, and the first one is then another.
  const currentId = current?.sandboxId ?? null
  useEffect(() => {
    // One asked for in the meantime (`wanted`) stays, as long as it is in the list.
    if (open && currentId) setSelected((id) => id && summaries?.some((item) => item.sandboxId === id) ? id : currentId)
  }, [open, currentId, summaries])

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) close() }}>
      <DialogContent
        showCloseButton={false}
        className="flex h-[min(50.5rem,var(--dialog-room))] w-[calc(100vw-3rem)] max-w-[70rem] gap-0 overflow-hidden rounded-2xl border-line p-0 focus:outline-none"
        data-testid="sandbox-overview"
        // The dialog itself takes the keyboard, so no button starts out marked.
        onOpenAutoFocus={(event) => { event.preventDefault(); (event.currentTarget as HTMLElement).focus() }}
      >
        <DialogDescription className="sr-only">Every sandbox, how it is doing, and what it may reach.</DialogDescription>
        <nav aria-label="Sandboxes" className="flex w-[14.75rem] shrink-0 flex-col border-r border-line bg-panel p-3">
          <div className="flex items-center gap-2 pl-2.5">
            <DialogTitle className="flex-1 text-[14px]">Sandboxes</DialogTitle>
            <Button size="icon" variant="ghost" className="rounded-lg text-fg-subtle" onClick={() => void refresh()} disabled={refreshing} aria-label="Refresh" title="Ask Docker again">
              <RefreshCw aria-hidden className={cn('h-3.5 w-3.5', refreshing && 'motion-safe:animate-spin')} />
            </Button>
          </div>
          <div className="-mx-1.5 min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
            {error && <p role="alert" className="px-2.5 pt-2 text-[12px] text-danger">{error}</p>}
            {!summaries && !error && <p className="px-2.5 pt-2 text-[12px] text-fg-subtle">Reading…</p>}
            {groups.map((group) => (
              <section key={group.id} aria-label={group.label}>
                <h3 className="flex items-center gap-2 px-2.5 pb-1.5 pt-3.5 text-[11px] font-medium text-fg-subtle">
                  <span aria-hidden className={cn('h-[7px] w-[7px] rounded-full', DOT_CLASS[group.tone])} />
                  {group.label}
                </h3>
                <div className="flex flex-col gap-0.5">
                  {group.items.map((summary) => (
                    <SandboxRow key={summary.sandboxId} summary={summary} active={summary.sandboxId === currentId} groupLabel={group.label} onSelect={() => setSelected(summary.sandboxId)} />
                  ))}
                </div>
              </section>
            ))}
          </div>
          <button
            type="button"
            onClick={() => { close(); openSettings('sandboxes') }}
            data-testid="sandbox-overview-settings"
            className="flex h-8 shrink-0 items-center gap-2.5 rounded-lg px-2.5 text-left text-[12.5px] text-fg-muted transition-colors hover:bg-fg/4 hover:text-fg"
          >
            <Settings aria-hidden className="h-[15px] w-[15px] shrink-0" />
            Settings for all sandboxes
          </button>
        </nav>
        {current ? (
          <SandboxDetail key={current.sandboxId} summary={current} askSeconds={askSeconds} onChanged={() => void refresh()} onRemoved={() => { setSelected(null); void refresh() }} />
        ) : (
          <div className="relative flex min-w-0 flex-1 flex-col items-center justify-center px-8 text-center">
            <CloseButton className="absolute right-3 top-3" />
            {summaries && (
              <>
                <Box aria-hidden strokeWidth={1.5} className="mb-3 h-7 w-7 text-fg-subtle" />
                <p className="text-[14px] font-medium text-fg">No sandboxes</p>
                <p className="mt-1 text-[12.5px] text-fg-muted">Choose Sandbox on the New thread page to make one.</p>
              </>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
