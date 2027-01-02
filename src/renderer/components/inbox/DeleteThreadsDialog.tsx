import { useEffect, useState, type ReactNode } from 'react'
import type { InboxThread } from '@shared/types'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle
} from '@/components/ui/alert-dialog'
import { inboxThreadWorking, inboxWorktreeShared } from '@/lib/inbox'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { useSideChats } from '@/store/side-chats'
import { useInboxChat } from '@/store/inbox-chat'
import { useInboxDrafts } from '@/store/inbox-drafts'
import { useInboxView } from '@/store/inbox-view'
import { useSandboxStatus } from '@/store/sandbox-status'
import { useWorkspace } from '@/store/workspace'

const name = (thread: InboxThread): string => thread.customTitle ?? thread.title
const counted = (count: number, one: string, many = `${one}s`): string => count === 1 ? one : `${count} ${many}`

/** What goes from MDE with a single thread, naming only what there is. */
function removedWith(draft: boolean, sideChats: number): string {
  const parts = ['the thread', ...(draft ? ['its unsent message'] : []), ...(sideChats ? [sideChats === 1 ? 'its side chat' : `its ${sideChats} side chats`] : [])]
  const last = parts.pop()!
  return parts.length ? `${parts.join(', ')} and ${last}` : last
}

function Choice({ checked, disabled, onChange, label, testId, children }: {
  checked: boolean
  disabled: boolean
  onChange: (checked: boolean) => void
  label: string
  testId: string
  children: ReactNode
}): JSX.Element {
  return (
    <label className="mt-3.5 flex items-start gap-2 text-xs">
      <input
        type="checkbox"
        data-testid={testId}
        className="mt-0.5"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>
        <span className="text-fg">{label}</span>
        <span className="mt-0.5 block text-pretty leading-relaxed text-fg-muted">{children}</span>
      </span>
    </label>
  )
}

/**
 * Asks before one thread, or several, are deleted, and whether their conversations go from OpenCode too, which nothing
 * brings back; Settings → Stored data says how that box starts. It stays open until all are gone, so that a refusal (Git
 * keeping a worktree, OpenCode not reachable) can be read and tried again with the threads that are left.
 */
export function DeleteThreadsDialog({ threads: asked, onClose }: { threads: InboxThread[]; onClose: () => void }): JSX.Element {
  const removeThread = useWorkspace((state) => state.removeInboxThread)
  const allThreads = useWorkspace((state) => state.inboxThreads)
  const reloadFolders = useInboxChat((state) => state.reloadFolders)
  const summaries = useSandboxStatus((state) => state.summaries)
  const [left, setLeft] = useState(asked)
  const [ticked, setTicked] = useState(() => useInboxView.getState().deleteConversation)
  const [alsoWorktree, setAlsoWorktree] = useState(false)
  const [progress, setProgress] = useState<{ done: number; of: number } | null>(null)
  const [error, setError] = useState<string | null>(null)

  // What is known now, not when the dialog opened: a thread can start working or lose its worktree meanwhile.
  const threads = left.map((thread) => allThreads.find((item) => item.id === thread.id) ?? thread)
  const single = threads.length === 1 ? threads[0]! : null
  const draft = useInboxDrafts((state) => single !== null && state.threadDrafts.includes(single.id))
  const sideChats = useSideChats((state) => single ? new Set(state.threads[single.id]?.turns.map((turn) => turn.chatId)).size : 0)
  const loadSideChats = useSideChats((state) => state.load)
  useEffect(() => { if (single) void loadSideChats(single.id) }, [single?.id, loadSideChats])

  // A sandbox's OpenCode only answers while its containers run, and deleting a thread does not start them.
  const reachable = (thread: InboxThread): boolean => {
    if (thread.target.kind !== 'sandbox') return true
    const { sandbox } = thread.target
    return summaries?.find((item) => item.sandboxId === sandbox)?.containers === 'running'
  }
  const within = threads.filter(reachable)
  const without = threads.length - within.length
  const conversations = ticked && within.length > 0
  const forks = allThreads.filter((thread) => within.some((item) => item.id === thread.forkedFrom) && !threads.some((item) => item.id === thread.id))
  const working = threads.filter(inboxThreadWorking).length
  const worktree = single?.worktree && single.worktreeRemovedAt === undefined && !inboxWorktreeShared(single, allThreads) ? single.worktree : null
  const worktrees = single ? 0 : threads.filter((thread) => thread.worktree && thread.worktreeRemovedAt === undefined).length
  const busy = progress !== null
  const gone = new Set(threads.map((thread) => thread.id))
  const undelivered = allThreads.filter((thread) => !gone.has(thread.id))
    .flatMap((thread) => thread.links?.mail ?? []).filter((mail) => mail.kind === 'message' && gone.has(mail.threadId)).length

  const remove = async (): Promise<void> => {
    const removeWorktree = alsoWorktree && worktree !== null
    setError(null)
    const failed: InboxThread[] = []
    let reason: unknown
    // One after another: they often share one OpenCode, and the count says how far it is.
    for (const [index, thread] of threads.entries()) {
      setProgress({ done: index, of: threads.length })
      const deleteConversation = conversations && reachable(thread)
      const options = { ...(removeWorktree ? { removeWorktree } : {}), ...(deleteConversation ? { deleteConversation } : {}) }
      try {
        await removeThread(thread.id, Object.keys(options).length ? options : undefined)
      } catch (failure) {
        if (failed.length === 0) reason = failure
        failed.push(thread)
      }
    }
    setProgress(null)
    // The worktree's entry in the folder chooser went with it, also when only the step after it failed.
    const kept = useWorkspace.getState().inboxThreads.find((thread) => thread.id === failed[0]?.id)
    if (removeWorktree && (!failed.length || kept?.worktreeRemovedAt !== undefined)) void reloadFolders()
    if (failed.length === 0) {
      onClose()
      return
    }
    const message = ipcErrorMessage(reason, 'Could not delete the thread.')
    setError(threads.length === 1 ? message : `${failed.length} of ${threads.length} threads could not be deleted. ${message}`)
    setLeft(failed)
  }

  return (
    <AlertDialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
      <AlertDialogContent className="max-w-[25rem]" data-testid="inbox-delete-dialog">
        <AlertDialogTitle className="[overflow-wrap:anywhere]">
          {single ? `Delete “${name(single)}”?` : `Delete ${threads.length} threads?`}
        </AlertDialogTitle>
        <AlertDialogDescription className="text-pretty">
          {single
            ? `Removes ${removedWith(draft, sideChats)} from MDE.`
            : 'Removes the threads from MDE, with their unsent messages and side chats.'}
          {worktrees > 0 && ` Their ${counted(worktrees, 'worktree', 'worktrees')} ${worktrees === 1 ? 'is' : 'are'} kept.`}
          {undelivered > 0 && ` ${undelivered === 1 ? 'A message' : `${undelivered} messages`} to other threads that ${undelivered === 1 ? 'was' : 'were'} not delivered yet ${undelivered === 1 ? 'goes' : 'go'} too.`}
        </AlertDialogDescription>

        <Choice
          testId="inbox-delete-conversation"
          label={single ? 'Also delete the conversation in OpenCode' : 'Also delete the conversations in OpenCode'}
          checked={conversations}
          disabled={busy || within.length === 0}
          onChange={setTicked}
        >
          {within.length === 0 ? (
            single
              ? 'Its sandbox is not running. Start it first, or delete the whole sandbox under Sandboxes.'
              : 'Their sandboxes are not running. Start them first, or delete them under Sandboxes.'
          ) : (
            <>
              All messages, with those of subagents. This can’t be undone.
              {forks.length === 1 && ` The fork “${name(forks[0]!)}” is kept.`}
              {forks.length > 1 && ` ${forks.length} forks are kept.`}
              {without > 0 && ` ${without} in sandboxes that are not running ${without === 1 ? 'is' : 'are'} kept.`}
            </>
          )}
        </Choice>

        {worktree && (
          <Choice testId="inbox-remove-worktree" label="Also remove the worktree" checked={alsoWorktree} disabled={busy} onChange={setAlsoWorktree}>
            Deletes the checkout folder. Git refuses while it has uncommitted changes. The branch {worktree.branch} is kept.
          </Choice>
        )}

        {working > 0 && (
          <p className="mt-3.5 text-xs text-warn" data-testid="inbox-delete-working">
            {single ? 'The agent is still working' : `${working} ${working === 1 ? 'agent is' : 'agents are'} still working`}
            {conversations ? '. Deleting the conversation stops it.' : ' and will go on in OpenCode.'}
          </p>
        )}
        {error && <p role="alert" className="mt-3 text-xs text-danger [overflow-wrap:anywhere]">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            data-testid="inbox-delete-confirm"
            disabled={busy}
            onClick={(event) => {
              event.preventDefault()
              void remove()
            }}
          >
            {progress ? progress.of > 1 ? `Deleting ${progress.done + 1} of ${progress.of}…` : 'Deleting…'
              : conversations ? 'Delete permanently' : 'Delete from MDE'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
