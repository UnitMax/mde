import { CHIEF_BRIEF_PROMPT } from '@shared/chief'
import type { InboxThread } from '@shared/types'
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
