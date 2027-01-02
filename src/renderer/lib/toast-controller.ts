import type { InboxThread } from '@shared/types'
import { toastAsks } from '@shared/desktop-toasts'
import { inboxThreadListed } from './inbox'
import { useInboxChat } from '@/store/inbox-chat'
import { useInboxTerminal } from '@/store/inbox-terminal'
import { useToasts } from '@/store/toasts'
import { useWorkspace } from '@/store/workspace'
import { loadToastDetails, recheckRequest, requestSettled } from './toast-details'
import { ALERT_SETTINGS_CHANGE_EVENT, getAlertSettings } from './alert-settings'
import { automationThreadToast, notify, spawnedThreadToast, threadDisplayTitle, threadToast, threadToastKey, titleErrorToastKey } from './toasts'

function projectName(thread: InboxThread): string | undefined {
  return useInboxChat.getState().folders.find((folder) => folder.id === thread.folderId)?.name
}

/** Takes away the toast that says a thread waits for an answer. One answered from the toast itself goes on its own. */
function withdrawRequest(key: string): void {
  const toast = useToasts.getState().toasts.find((item) => item.key === key && !item.leaving)
  if (toast && toastAsks(toast) && !toast.details?.state) useToasts.getState().dismiss(toast.id)
}

/**
 * Starts showing toasts for the Inbox threads: one finished, failed, needs input or woke up, or an agent started
 * one, or an automation did. Other toasts (a chat started in the background, a terminal an agent opened) come from where those happen.
 * Returns what stops it.
 */
export function startToasts(): () => void {
  const unsubscribe = useWorkspace.subscribe((state, previousState) => {
    if (state.inboxThreads === previousState.inboxThreads) return
    // The first list is what was there before MDE started, not news.
    if (!previousState.ready || !state.ready) return
    const before = new Map<string, InboxThread>(previousState.inboxThreads.map((thread) => [thread.id, thread]))
    for (const thread of state.inboxThreads) {
      const previous = before.get(thread.id)
      if (previous === thread) continue
      const project = projectName(thread)
      if (previous) {
        // OpenCode can still rename the thread after the request for it gave up waiting; the new title answers it.
        if (previous.title !== thread.title) useToasts.getState().dismissKey(titleErrorToastKey(thread.id))
        const toast = threadToast(previous, thread, { project })
        if (toast) {
          notify(toast)
          loadToastDetails(thread)
        }
        // OpenCode names a new thread a moment after it answers, so a "Done" toast can be up with the placeholder
        // title; the name it gets then goes on the toast already shown.
        else if (threadDisplayTitle(previous) !== threadDisplayTitle(thread)) {
          useToasts.getState().retitle(threadToastKey(thread.id), threadDisplayTitle(thread))
        }
        // Answered in the conversation or elsewhere: a toast that still asks would be out of date.
        if (!toast) {
          const asks = new Set(thread.links?.asks?.map((ask) => ask.id))
          if (inboxThreadListed(previous) && !inboxThreadListed(thread)) withdrawRequest(threadToastKey(thread.id))
          else if ((previous.status === 'attention' && thread.status !== 'attention') || previous.links?.asks?.some((ask) => !asks.has(ask.id))) recheckRequest(thread.id)
        }
        continue
      }
      const parentId = thread.spawnedBy?.threadId
      const parent = parentId ? state.inboxThreads.find((item) => item.id === parentId) : undefined
      const toast = spawnedThreadToast(thread, Date.now(), { project, ...(parent ? { parentTitle: threadDisplayTitle(parent) } : {}) })
        ?? automationThreadToast(thread, Date.now(), { project })
      if (toast) notify(toast)
    }
    const now = new Set(state.inboxThreads.map((thread) => thread.id))
    for (const id of before.keys()) if (!now.has(id)) withdrawRequest(threadToastKey(id))
  })

  // One of several requests can be answered in the conversation without the thread's state changing.
  const unsubscribeChat = useInboxChat.subscribe((state, previousState) => {
    if (state.threads === previousState.threads) return
    for (const [id, thread] of Object.entries(state.threads)) {
      const before = previousState.threads[id]?.requests
      if (!before || before === thread.requests) continue
      const left = new Set([...thread.requests.permissions, ...thread.requests.forms].map((request) => request.id))
      for (const request of [...before.permissions, ...before.forms]) if (!left.has(request.id)) requestSettled(id, request.id)
    }
  })

  // A command an agent asked to run was answered in its terminal, or the terminal was closed.
  const unsubscribeTerminal = useInboxTerminal.subscribe((state, previousState) => {
    if (state.agentCommands === previousState.agentCommands) return
    for (const id of Object.keys(previousState.agentCommands)) if (!state.agentCommands[id]) withdrawRequest(`terminal:${id}`)
  })

  const settingsChanged = (): void => {
    const settings = getAlertSettings()
    const { toasts, clear, setDetails } = useToasts.getState()
    if (!settings.toasts) clear()
    else if (!settings.toastDetails) for (const toast of toasts) if (toast.details) setDetails(toast.id, undefined)
  }
  window.addEventListener(ALERT_SETTINGS_CHANGE_EVENT, settingsChanged)

  return () => {
    unsubscribe()
    unsubscribeChat()
    unsubscribeTerminal()
    window.removeEventListener(ALERT_SETTINGS_CHANGE_EVENT, settingsChanged)
  }
}
