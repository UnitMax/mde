import { create } from 'zustand'
import { CHIEF_BRIEF_PROMPT, type ChiefProposal } from '@shared/chief'
import type { ThreadPermissionMode } from '@shared/permission-modes'
import type { InboxThread, OpenCodeModelRef } from '@shared/types'
import { notifyActionError } from '@/lib/toasts'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { useInboxChat } from '@/store/inbox-chat'
import { useInboxDialogs } from '@/store/inbox-dialogs'
import { useWorkspace } from '@/store/workspace'

export function chiefThread(): InboxThread | undefined {
  return useWorkspace.getState().inboxThreads.find((thread) => thread.chief)
}

/** Opens the chief of staff's thread, or its setup when there is none yet. */
export function openChief(): void {
  const chief = chiefThread()
  if (chief) useWorkspace.getState().selectInboxThread(chief.id)
  else useInboxDialogs.getState().setChief(true)
}

/** Opens it and asks for a briefing; one at work already is only opened. */
export async function briefMe(): Promise<void> {
  openChief()
  const chief = chiefThread()
  if (!chief || chief.status === 'working' || chief.status === 'attention') return
  try {
    await useInboxChat.getState().send(chief.id, CHIEF_BRIEF_PROMPT, { keepDraft: true })
  } catch (reason) {
    notifyActionError({ label: 'Chief of staff', title: ipcErrorMessage(reason, 'Could not ask for a briefing.') })
  }
}

/** What the person changed on a proposal's card. */
export interface ProposalEdit {
  text?: string
  mode?: ThreadPermissionMode
  /** The reviewer. */
  model?: OpenCodeModelRef
}

/** By proposal, kept while the window is open: its card in the thread and the one in Needs you show the same. */
export const useProposalEdits = create<Record<string, ProposalEdit>>(() => ({}))

/** Forgets the changes to proposals that no longer wait. */
export function forgetSettledEdits(waiting: readonly ChiefProposal[]): void {
  const edits = Object.entries(useProposalEdits.getState())
  const kept = edits.filter(([id]) => waiting.some((proposal) => proposal.id === id))
  if (kept.length < edits.length) useProposalEdits.setState(Object.fromEntries(kept), true)
}

/** Approves a proposal as its card shows it, or rejects it. Rejects with the reason when it could not be carried out. */
export async function decideProposal(proposal: ChiefProposal, approve: boolean, edit: ProposalEdit = {}): Promise<void> {
  const thread = await window.api.chat.decideChief({
    proposalId: proposal.id,
    approve,
    ...(approve && edit.text !== undefined && edit.text !== proposal.text ? { text: edit.text } : {}),
    ...(approve && proposal.kind === 'start' && edit.mode ? { permissionMode: edit.mode } : {}),
    ...(approve && proposal.kind === 'review' && edit.model ? { model: edit.model } : {}),
  })
  if (!thread) return
  useWorkspace.getState().upsertInboxThread(thread)
  // The thread is there, with the text in its box: the card is done, and this is what is left to do.
  if (proposal.kind !== 'message' && thread.sendError) notifyActionError({ label: 'Chief of staff', title: thread.sendError })
}
