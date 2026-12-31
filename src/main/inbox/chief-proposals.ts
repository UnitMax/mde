import { randomUUID } from 'node:crypto'
import {
  CHIEF_OUTCOME_LIMIT,
  CHIEF_PROPOSAL_LIMIT,
  CHIEF_PROPOSAL_TEXT_LIMIT,
  type ChiefDecision,
  type ChiefFollow,
  type ChiefOutcome,
  type ChiefProposal,
} from '@shared/chief'
import { HIDDEN_CHARACTER_CLASS } from '@shared/hidden-characters'
import { cleanPromptText, PROMPT_CONTROL_CHARACTERS } from '@shared/prompt-text'
import { isThreadPermissionMode, type ThreadPermissionMode } from '@shared/permission-modes'
import type { ChatCreateRequest, ChatSendRequest, InboxFolder, InboxThread } from '@shared/types'
import { serviceTargetKey } from '../opencode/service/discovery'
import type { InboxRecorder } from './recorder'
import type { InboxStore } from './store'

/**
 * What the chief of staff would like done: start a thread or send one a message. Its tools only write a proposal into its
 * record; `decide` is the one place that carries one out, and only the window calls it, when the person clicked. It works
 * from the copy kept here, never from one the window or the agent sends along.
 */

export type ChiefProposalInput =
  | { kind: 'start'; folder: InboxFolder; text: string; worktree: boolean; permissionMode?: ThreadPermissionMode }
  | { kind: 'message' | 'review'; thread: InboxThread; text: string }

export interface ChiefProposalsDependencies {
  store: InboxStore
  recorder: InboxRecorder
  branch(folder: InboxFolder): Promise<string | null>
  create(request: ChatCreateRequest, chiefId: string): Promise<InboxThread>
  send(request: ChatSendRequest): Promise<unknown>
  /** The first message of a reviewer: what to look at, and the thread's work. */
  reviewText(thread: InboxThread, focus: string): Promise<string>
  now(): number
  createId?(): string
}

const HIDDEN = new RegExp(HIDDEN_CHARACTER_CLASS, 'gu')

/** The text as the card shows it: without characters that show as nothing, so that what is approved is what is sent. */
export function proposalText(text: string): string {
  return cleanPromptText(text).replace(/\r\n?/g, '\n').replace(HIDDEN, '').trim()
}

/** Whether the chief's OpenCode runs this thread and something can still be sent to it. */
export function chiefCanReach(chief: InboxThread, thread: InboxThread): boolean {
  return !thread.chief && serviceTargetKey(thread.target) === serviceTargetKey(chief.target) && thread.worktreeRemovedAt === undefined
}

export class ChiefProposals {
  /** Being carried out: a second click, or one on the same card elsewhere, must not do it twice. */
  private readonly deciding = new Set<string>()

  constructor(private readonly dependencies: ChiefProposalsDependencies) {}

  private chief(): InboxThread | undefined {
    return this.dependencies.store.list().find((thread) => thread.chief)
  }

  /** Keeps the proposal for the person. Throws with a reason the chief reads. */
  async propose(input: ChiefProposalInput): Promise<ChiefProposal> {
    const text = proposalText(input.text)
    if (!text) throw new Error('The text must say what the thread should do.')
    if (text.length > CHIEF_PROPOSAL_TEXT_LIMIT) throw new Error(`The text is longer than ${CHIEF_PROPOSAL_TEXT_LIMIT} characters.`)
    let base: string | null = null
    if (input.kind === 'start' && input.worktree) {
      if (input.folder.worktree) throw new Error('That project is a Git worktree already. Propose the thread without `worktree`.')
      base = await this.dependencies.branch(input.folder)
      if (!base) throw new Error('That project has no current branch to start a worktree from. Propose the thread without `worktree`.')
    }
    // Looked up after the wait, and written with none in between, so that proposals arriving together all count.
    const chief = this.chief()
    if (!chief) throw new Error('There is no chief of staff.')
    const waiting = chief.proposals ?? []
    const head = { id: `prp_${(this.dependencies.createId ?? randomUUID)()}`, text, at: this.dependencies.now() }
    let proposal: ChiefProposal
    if (input.kind === 'start') {
      const composer = this.dependencies.store.composer()
      const model = composer.model ?? chief.model
      if (!model) throw new Error('MDE does not know which model a new thread should use. The user has to start one first.')
      proposal = { ...head, kind: 'start', folderId: input.folder.id, model, agent: composer.agent ?? 'build', ...(base ? { base } : {}), ...(input.permissionMode ? { permissionMode: input.permissionMode } : {}) }
    } else if (input.kind === 'review') {
      this.reviewFolder(input.thread)
      proposal = { ...head, kind: 'review', threadId: input.thread.id, ...(chief.chiefReviewer ? { model: chief.chiefReviewer } : {}) }
    } else proposal = { ...head, kind: 'message', threadId: input.thread.id }
    const place = (item: ChiefProposal): string => (item.kind === 'start' ? item.folderId : item.threadId)
    const same = waiting.find((item) => item.kind === proposal.kind && (item.kind === 'review' || item.text === text) && place(item) === place(proposal))
    const options = (item: ChiefProposal): string => (item.kind === 'start' ? JSON.stringify([item.base, item.permissionMode, item.agent, item.model])  : item.text)
    if (same && (options(same) === options(proposal) || this.deciding.has(same.id))) throw new Error('The same proposal already waits for the user.')
    // Asked for again with other permissions, say: the new one takes its place.
    const others = waiting.filter((item) => item !== same)
    if (others.length >= CHIEF_PROPOSAL_LIMIT) throw new Error(`${CHIEF_PROPOSAL_LIMIT} proposals already wait for the user. Ask them to decide on those first.`)
    this.dependencies.recorder.updateChief(chief.id, { proposals: [...others, proposal] })
    return proposal
  }

  /** The person's answer. A failure leaves the proposal waiting, and says why. */
  async decide(decision: ChiefDecision): Promise<InboxThread | null> {
    const chief = this.chief()
    const proposal = chief?.proposals?.find((item) => item.id === decision.proposalId)
    if (!chief || !proposal || this.deciding.has(proposal.id)) throw new Error('This proposal is no longer waiting.')
    if (!decision.approve) {
      this.settle(chief.id, proposal, { decision: 'rejected' })
      return null
    }
    const text = decision.text ?? proposal.text
    if (!text.trim() || text.length > CHIEF_PROPOSAL_TEXT_LIMIT || PROMPT_CONTROL_CHARACTERS.test(text)) throw new Error('The text is empty, too long or holds control characters.')
    if (decision.permissionMode !== undefined && !isThreadPermissionMode(decision.permissionMode)) throw new Error('Choose a permission mode.')
    this.deciding.add(proposal.id)
    const at = this.dependencies.now()
    try {
      const thread = proposal.kind === 'start'
        ? await this.start(chief, proposal, text, decision)
        : proposal.kind === 'review' ? await this.review(chief, proposal, text, decision)
          : await this.message(chief, proposal, text)
      this.settle(chief.id, proposal, { decision: 'approved', threadId: thread.id, ...(text !== proposal.text ? { edited: true as const } : {}) },
        // One whose first message did not go out has nothing to report.
        thread.sendError ? undefined : { threadId: thread.id, at })
      return thread
    } finally {
      this.deciding.delete(proposal.id)
    }
  }

  private async start(chief: InboxThread, proposal: Extract<ChiefProposal, { kind: 'start' }>, text: string, decision: ChiefDecision): Promise<InboxThread> {
    const folder = this.dependencies.store.folder(proposal.folderId)
    if (!folder || serviceTargetKey(folder.target) !== serviceTargetKey(chief.target)) throw new Error('This project is no longer in the Inbox.')
    const permissionMode = decision.permissionMode ?? proposal.permissionMode
    return this.dependencies.create({
      folderId: folder.id, text, agent: proposal.agent, model: proposal.model,
      ...(permissionMode ? { permissionMode } : {}),
      ...(proposal.base ? { worktree: { base: proposal.base } } : {}),
    }, chief.id)
  }

  /** Where a review reads: the folder the thread worked in, which is a project or one of its worktrees. */
  private reviewFolder(thread: InboxThread): InboxFolder {
    if (thread.status === 'working' || thread.status === 'attention') throw new Error('This thread is still at work. Review it when it is done.')
    const folder = this.dependencies.store.folders().find((item) => item.directory === thread.directory && serviceTargetKey(item.target) === serviceTargetKey(thread.target))
    if (!folder) throw new Error('The folder this thread worked in is no longer in the Inbox, so it cannot be reviewed.')
    return folder
  }

  private async review(chief: InboxThread, proposal: Extract<ChiefProposal, { kind: 'review' }>, text: string, decision: ChiefDecision): Promise<InboxThread> {
    const thread = this.dependencies.store.get(proposal.threadId)
    if (!thread || !chiefCanReach(chief, thread)) throw new Error('This thread can no longer be reviewed.')
    const model = decision.model ?? proposal.model
    if (!model) throw new Error('Choose the model that reviews.')
    const folder = this.reviewFolder(thread)
    const review = await this.dependencies.create({
      folderId: folder.id, text: await this.dependencies.reviewText(thread, text), agent: 'build', model, permissionMode: 'read-only',
    }, chief.id)
    this.dependencies.recorder.updateChief(chief.id, { chiefReviewer: model })
    return review
  }

  private async message(chief: InboxThread, proposal: Extract<ChiefProposal, { kind: 'message' }>, text: string): Promise<InboxThread> {
    const thread = this.dependencies.store.get(proposal.threadId)
    if (!thread || !chiefCanReach(chief, thread)) throw new Error('This thread can no longer be sent a message.')
    const busy = thread.status === 'working' || thread.status === 'attention'
    // A busy agent gets it when it is done, so that it does not turn it from what it is doing.
    await this.dependencies.send({ threadId: thread.id, text, keepDraft: true, ...(busy ? { delivery: 'queue' as const } : {}) })
    return this.dependencies.store.get(thread.id) ?? thread
  }

  private settle(chiefId: string, proposal: ChiefProposal, result: Pick<ChiefOutcome, 'decision' | 'threadId' | 'edited'>, follow?: ChiefFollow): void {
    // The chief may have proposed more, or been deleted, in the meantime.
    const chief = this.dependencies.store.get(chiefId)
    if (!chief) return
    const outcome: ChiefOutcome = {
      id: proposal.id, kind: proposal.kind, at: this.dependencies.now(),
      ...(proposal.kind === 'start' ? { folderId: proposal.folderId } : proposal.kind === 'review' ? { reviewOf: proposal.threadId } : { threadId: proposal.threadId }), ...result,
    }
    this.dependencies.recorder.updateChief(chiefId, {
      proposals: (chief.proposals ?? []).filter((item) => item.id !== proposal.id),
      outcomes: [...(chief.outcomes ?? []), outcome].slice(-CHIEF_OUTCOME_LIMIT),
      ...(follow ? { chiefWatch: { ...chief.chiefWatch, follows: [...(chief.chiefWatch?.follows ?? []).filter((item) => item.threadId !== follow.threadId), follow] } } : {}),
    })
  }

  /** What the person decided since the chief was last told, in words for it. */
  outcomeNote(outcomes: readonly ChiefOutcome[]): string {
    const lines = outcomes.map((outcome) => {
      const thread = outcome.threadId ? this.dependencies.store.get(outcome.threadId) : undefined
      const folder = outcome.folderId ? this.dependencies.store.folder(outcome.folderId) : undefined
      const edited = outcome.edited ? ', after changing the text' : ''
      const what = outcome.kind === 'start' ? `starting a thread in ${folder?.name ?? 'a project'}` : outcome.kind === 'review' ? `the review of thread ${outcome.reviewOf}` : `the message to thread ${outcome.threadId}`
      if (outcome.decision === 'rejected') return `- Rejected: ${what}. Nothing happened. Do not propose it again unless asked.`
      return `- Approved: ${what}${edited}.${outcome.kind === 'start' ? ` It is thread ${thread?.id ?? outcome.threadId}.` : outcome.kind === 'review' ? ` The reviewer is thread ${outcome.threadId}.` : ''}`
    })
    return `What the user decided on your proposals since your last turn:\n${lines.join('\n')}`
  }
}
