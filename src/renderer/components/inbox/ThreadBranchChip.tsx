import { ClipboardCopy, FolderGit2, GitBranch, GitGraph } from 'lucide-react'
import type { InboxThread } from '@shared/types'
import { HoverChevron, statusChip } from '@/components/inbox/composer-toolbar'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { notifyActionError } from '@/lib/toasts'
import { inboxChangesKey, useInboxChanges } from '@/store/inbox-changes'

/**
 * The branch an open thread works on, at the left under its message box, where the new-thread page has the choice of
 * where to work. The place cannot be changed any more; the menu opens the branch's Git graph or copies its name.
 */
export function ThreadBranchChip({ thread }: { thread: InboxThread }): JSX.Element | null {
  const checkout = useInboxChanges((state) => state.entries[inboxChangesKey(thread.id)]?.value)
  const openGraph = useInboxChanges((state) => state.openGraph)
  const branch = checkout?.available ? checkout.branch : thread.branch ?? thread.worktree?.branch
  if (!branch) return null
  const Icon = thread.worktree ? FolderGit2 : GitBranch
  const description = thread.worktree ? `Works in a worktree, on ${branch}` : `Works on ${branch}`
  const copy = (): void => {
    navigator.clipboard.writeText(branch).catch(() => notifyActionError({ label: 'Not copied', title: 'Could not copy the branch name.' }))
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className={statusChip} aria-label={description} title={description} data-testid="chat-thread-branch">
          <Icon aria-hidden className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{branch}</span>
          <HoverChevron />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" sideOffset={8} className="w-56">
        <DropdownMenuItem onSelect={() => openGraph(thread.id)} data-testid="chat-thread-branch-graph">
          <GitGraph aria-hidden />
          Open the Git graph
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={copy} data-testid="chat-thread-branch-copy">
          <ClipboardCopy aria-hidden />
          Copy branch name
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
