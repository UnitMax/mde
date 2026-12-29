import { defaultWorktreeBase } from '@/lib/inbox'
import { requestInboxComposerFocus } from '@/lib/inbox-composer-focus'
import { useInboxChanges } from '@/store/inbox-changes'
import { useInboxChat } from '@/store/inbox-chat'
import { useInboxDrafts } from '@/store/inbox-drafts'
import { useTerminalPlace } from '@/store/terminal-place'
import { useWorkspace } from '@/store/workspace'

/** After the page that was opened has been drawn, which is where the message box is. */
export function focusComposer(): void {
  requestAnimationFrame(() => requestAnimationFrame(requestInboxComposerFocus))
}

/** Opens a thread to go on with it: nothing lies over it, and the message box has the keyboard. */
export function goToThread(threadId: string): void {
  useTerminalPlace.getState().uncover()
  useWorkspace.getState().selectInboxThread(threadId)
  focusComposer()
}

/** Opens the new-thread page, on a folder when one is named; what was typed there is set aside. */
export async function newThread(folderId?: string): Promise<void> {
  useTerminalPlace.getState().uncover()
  // From a thread this is the blank page; on the page itself what is typed there is set aside first.
  if (useWorkspace.getState().selectedInboxThreadId === null) await useInboxDrafts.getState().startFresh()
  else useWorkspace.getState().selectInboxThread(null)
  if (folderId !== undefined) useInboxChat.getState().setComposer({ folderId })
  focusComposer()
}

/** The new-thread page for a project with "New worktree" chosen, cut from the branch its folder is on. */
export async function newThreadInWorktree(folderId: string): Promise<void> {
  const base = defaultWorktreeBase(await window.api.inbox.gitInfo({ folderId }))
  if (!base) throw new Error('This project has no branch to start a worktree from yet.')
  useTerminalPlace.getState().uncover()
  await useInboxDrafts.getState().openInWorktree(folderId, base)
  focusComposer()
}

/** Opens a thread with the Git graph of its checkout over it. */
export function showGitGraph(threadId: string): void {
  useTerminalPlace.getState().uncover()
  useInboxChanges.getState().openGraph(threadId)
}
