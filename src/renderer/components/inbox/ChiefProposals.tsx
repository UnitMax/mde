import { useEffect, useState } from 'react'
import { ArrowUpRight, Check, GitBranch, LoaderCircle, MessageSquare, Plus, ScanSearch, X } from 'lucide-react'
import { CHIEF_PROPOSAL_TEXT_LIMIT, type ChiefOutcome, type ChiefProposal } from '@shared/chief'
import type { InboxThread } from '@shared/types'
import { ChipPlaceContext } from '@/components/inbox/composer-toolbar'
import { ModelPicker } from '@/components/inbox/ModelPicker'
import { PermissionModePicker } from '@/components/inbox/PermissionModePicker'
import { ProjectIcon } from '@/components/inbox/ProjectIcon'
import { useHold } from '@/components/ToastCard'
import { Button } from '@/components/ui/button'
import { modelName } from '@/lib/chat'
import { decideProposal, forgetSettledEdits, useProposalEdits, type ProposalEdit } from '@/lib/chief'
import { inboxThreadFolder } from '@/lib/inbox'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { threadDisplayTitle } from '@/lib/toasts'
import { cn } from '@/lib/utils'
import { optionsKey, useInboxChat } from '@/store/inbox-chat'
import { useWorkspace } from '@/store/workspace'

const NONE: readonly never[] = []

/**
 * Something the chief of staff wants done, as a card: the whole text, which can be changed first, and what it would run
 * with. The buttons wait a moment after the card came or moved, so that a click meant for something else approves nothing.
 */
export function ChiefProposalCard({ proposal, above }: {
  proposal: ChiefProposal
  /** What is drawn above it, as text: when it changes, the card may have moved under the pointer. */
  above: string
}): JSX.Element {
  const folders = useInboxChat((state) => state.folders)
  const target = useWorkspace((state) => (proposal.kind !== 'start' ? state.inboxThreads.find((thread) => thread.id === proposal.threadId) : undefined))
  const project = proposal.kind === 'start' ? folders.find((folder) => folder.id === proposal.folderId) : target && inboxThreadFolder(target, folders)
  const folderId = proposal.kind !== 'message' && project ? project.id : undefined
  const options = useInboxChat((state) => (folderId ? state.options[optionsKey({ folderId })] : undefined))
  const loadOptions = useInboxChat((state) => state.loadOptions)
  // For the models' names, and those a reviewer can be.
  useEffect(() => { if (folderId) void loadOptions({ folderId }) }, [folderId, loadOptions])
  const edit = useProposalEdits((state) => state[proposal.id])
  const [pending, setPending] = useState<'approve' | 'reject' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const holding = useHold(above)
  const text = edit?.text ?? proposal.text
  const mode = edit?.mode ?? (proposal.kind === 'start' ? proposal.permissionMode : undefined) ?? 'default'
  const reviewer = proposal.kind === 'review' ? edit?.model ?? proposal.model ?? null : null
  const change = (next: ProposalEdit): void => {
    useProposalEdits.setState({ [proposal.id]: { ...edit, ...next } })
  }
  const decide = async (approve: boolean): Promise<void> => {
    setPending(approve ? 'approve' : 'reject')
    setError(null)
    try {
      await decideProposal(proposal, approve, edit)
    } catch (reason) {
      setError(ipcErrorMessage(reason, 'Could not carry this out.'))
      setPending(null)
    }
  }
  const starts = proposal.kind === 'start'
  const reviews = proposal.kind === 'review'
  const gone = !project && starts ? 'This project is no longer in the Inbox.' : !target && !starts ? 'This thread no longer exists.' : null
  const place = starts ? project?.name ?? 'Unknown project' : target ? threadDisplayTitle(target) : 'Unknown thread'
  const busy = target?.status === 'working' || target?.status === 'attention'
  const same = reviews && reviewer && target?.model?.id === reviewer.id && target.model.providerId === reviewer.providerId
  const Icon = starts ? Plus : reviews ? ScanSearch : MessageSquare
  return (
    <section
      data-testid="chief-proposal"
      data-proposal={proposal.id}
      aria-label={starts ? `Proposed thread in ${place}` : reviews ? `Proposed review of ${place}` : `Proposed message to ${place}`}
      className="overflow-hidden rounded-[14px] border border-accent/40 bg-panel"
    >
      <h3 className="flex min-w-0 items-center gap-2 px-3.5 pt-2.5 text-[12px] font-normal text-fg-muted">
        <Icon aria-hidden className="h-[round(0.875rem,var(--device-pixel,1px))] w-[round(0.875rem,var(--device-pixel,1px))] shrink-0 text-accent" />
        {starts ? 'Start a thread' : reviews ? 'Have a second model check' : 'Send a message'}
      </h3>
      <div className="flex min-w-0 items-center gap-2 px-3.5 pt-1.5">
        <ProjectIcon icon={project?.icon} name={project?.name} />
        {target ? (
          <button type="button" className="min-w-0 cursor-pointer truncate text-[13px] font-medium text-fg hover:underline" title={`Open ${place}`} data-testid="chief-proposal-thread" onClick={() => useWorkspace.getState().selectInboxThread(target.id)}>{place}</button>
        ) : <span className="min-w-0 truncate text-[13px] font-medium text-fg" title={project?.directory}>{place}</span>}
      </div>
      <div className="px-3.5 pb-3 pt-2">
        <textarea
          data-testid="chief-proposal-text"
          aria-label={starts ? 'First message of the thread' : reviews ? 'What to look at' : 'Message'}
          className="block max-h-72 min-h-16 w-full resize-y rounded-lg border border-line bg-bg px-2.5 py-2 text-[13px] leading-[19px] text-fg outline-none [field-sizing:content] focus-visible:border-accent"
          value={text}
          maxLength={CHIEF_PROPOSAL_TEXT_LIMIT}
          disabled={pending !== null}
          onChange={(event) => change({ text: event.target.value })}
        />
        <div className="mt-2 flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px] text-fg-subtle">
          {proposal.kind === 'start' && <>
            <ChipPlaceContext.Provider value="status">
              <PermissionModePicker named className="-ml-1.5" value={mode} disabled={pending !== null} onChange={(next) => change({ mode: next })} />
            </ChipPlaceContext.Provider>
            <span className="min-w-0 truncate" data-testid="chief-proposal-model">{modelName(options?.status === 'ready' ? options.value.models : NONE, proposal.model)}{proposal.agent !== 'build' && ` · ${proposal.agent}`}</span>
            {proposal.base && (
              <span className="flex min-w-0 items-center gap-1" data-testid="chief-proposal-worktree">
                <GitBranch aria-hidden className="h-3 w-3 shrink-0" />
                <span className="min-w-0 truncate">New worktree from {proposal.base}</span>
              </span>
            )}
          </>}
          {reviews && <>
            <ModelPicker models={options?.status === 'ready' ? options.value.models : []} value={reviewer} disabled={options?.status !== 'ready' || pending !== null} onChange={(model) => change({ model })} />
            <span data-testid="chief-proposal-review">Only reads. Its provider gets the request, the answer and the changes.</span>
            {same && <span className="text-warn" data-testid="chief-proposal-same-model">The thread used this model too. Another one is more likely to see its mistakes.</span>}
          </>}
          {busy && !reviews && <span data-testid="chief-proposal-busy">Its agent is busy and gets this when it is done.</span>}
        </div>
        {(error || gone) && <p role="alert" className="mt-2 text-[12.5px] text-danger" data-testid="chief-proposal-error">{error ?? gone}</p>}
        <div className="mt-2.5 flex flex-wrap gap-2">
          <Button size="sm" data-testid="chief-proposal-approve" disabled={holding || pending !== null || gone !== null || !text.trim() || (reviews && !reviewer)} onClick={() => void decide(true)}>
            {pending === 'approve' && <LoaderCircle aria-hidden className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />}
            {starts ? 'Start thread' : reviews ? 'Start review' : 'Send message'}
          </Button>
          <Button size="sm" variant="ghost" data-testid="chief-proposal-reject" disabled={holding || pending !== null} onClick={() => void decide(false)}>Reject</Button>
        </div>
      </div>
    </section>
  )
}

/** What was decided since the chief's last turn: one line each, until its next message tells it. */
function Outcome({ outcome }: { outcome: ChiefOutcome }): JSX.Element {
  const thread = useWorkspace((state) => state.inboxThreads.find((item) => item.id === (outcome.threadId ?? outcome.reviewOf)))
  const project = useInboxChat((state) => state.folders.find((folder) => folder.id === outcome.folderId))
  const approved = outcome.decision === 'approved'
  const Icon = approved ? Check : X
  const said = outcome.kind === 'review' ? (approved ? 'Started a review:' : 'Rejected a review of') : outcome.kind === 'start' ? (approved ? 'Started' : 'Rejected a thread in') : approved ? 'Sent to' : 'Rejected a message to'
  return (
    <li className="flex min-w-0 items-center gap-1.5 text-[12.5px] text-fg-muted" data-testid="chief-outcome">
      <Icon aria-hidden className={cn('h-3.5 w-3.5 shrink-0', approved ? 'text-ok' : 'text-fg-subtle')} />
      <span className="shrink-0">{said}</span>
      {thread ? (
        <button type="button" className="flex min-w-0 cursor-pointer items-center gap-0.5 text-fg hover:underline" onClick={() => useWorkspace.getState().selectInboxThread(thread.id)}>
          <span className="min-w-0 truncate">{threadDisplayTitle(thread)}</span>
          <ArrowUpRight aria-hidden className="h-3 w-3 shrink-0" />
        </button>
      ) : <span className="min-w-0 truncate">{project?.name ?? (outcome.kind === 'start' && !approved ? 'a deleted project' : 'a deleted thread')}</span>}
    </li>
  )
}

/** The end of the chief's conversation: what it proposed and still waits for, under what was decided already. */
export function ChiefProposals({ chief }: { chief: InboxThread }): JSX.Element | null {
  const proposals = chief.proposals ?? NONE
  const outcomes = chief.outcomes ?? NONE
  useEffect(() => forgetSettledEdits(proposals), [proposals])
  if (proposals.length + outcomes.length === 0) return null
  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="chief-proposals">
      {outcomes.length > 0 && <ul className="flex min-w-0 flex-col gap-1">{outcomes.map((outcome) => <Outcome key={outcome.id} outcome={outcome} />)}</ul>}
      {proposals.map((proposal, index) => (
        <ChiefProposalCard key={proposal.id} proposal={proposal} above={[...outcomes, ...proposals.slice(0, index)].map((item) => item.id).join()} />
      ))}
    </div>
  )
}
