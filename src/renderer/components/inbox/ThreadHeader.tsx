import { useState, type ReactNode } from 'react'
import { Bot, CalendarClock, Copy, Ellipsis, FolderGit2, FolderX, GitBranch, GitFork, LoaderCircle, PenLine, RefreshCw } from 'lucide-react'
import type { InboxThread } from '@shared/types'
import { InboxStatusBadge, useInboxClock } from '@/components/InboxPanel'
import { CompactChatToggle } from '@/components/inbox/CompactChatToggle'
import { InboxProjectsDialog } from '@/components/inbox/InboxProjectsDialog'
import { ProjectIcon } from '@/components/inbox/ProjectIcon'
import { ThreadListToggle } from '@/components/inbox/ThreadListToggle'
import { ThreadRenameDialog, useThreadRename } from '@/components/inbox/ThreadRename'
import { OpenFolderMenu } from '@/components/OpenFolderButtons'
import { Button } from '@/components/ui/button'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from '@/components/ui/context-menu'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { inboxFolderLabel, inboxThreadFolder, inboxThreadHome, sessionAge, sessionDate } from '@/lib/inbox'
import { worktreeKey } from '@/lib/inbox-worktrees'
import { notifyActionError, openThreadFromToast, threadDisplayTitle } from '@/lib/toasts'
import { cn } from '@/lib/utils'
import { useInboxChat } from '@/store/inbox-chat'
import { useInboxAutomations } from '@/store/inbox-automations'
import { inboxChangesKey, useInboxChanges } from '@/store/inbox-changes'
import { useWorkspace } from '@/store/workspace'

/** One quiet fact about the thread: an icon and a few words, shown while there is room and always in its tooltip. */
function Fact({
  icon,
  title,
  testId,
  className,
  children
}: {
  icon: ReactNode
  title: string
  testId?: string
  className?: string
  children: ReactNode
}): JSX.Element {
  return (
    <span data-testid={testId} title={title} className={cn('flex shrink-0 items-center gap-1', className)}>
      {icon}
      <span className="min-w-0 max-w-[14rem] truncate">{children}</span>
    </span>
  )
}

const ICON = 'h-3.5 w-3.5 shrink-0'

/**
 * Where the thread was forked from, with the one thing worth knowing about forks in its tooltip. A link when the
 * original is still in the Inbox.
 */
function ForkedFrom({ source }: { source: string }): JSX.Element {
  const original = useWorkspace((state) => state.inboxThreads.find((item) => item.id === source))
  const select = useWorkspace((state) => state.selectInboxThread)
  const explanation =
    'This thread works in the same folder as the one it was forked from, so file changes made by either show up in both.'
  const name = original ? (original.customTitle ?? original.title) : null
  const label = name ? `Forked from ${name}` : 'Forked from a thread that is no longer in the Inbox'
  const body = (
    <>
      <GitFork aria-hidden className={ICON} />
      <span className="min-w-0 max-w-[14rem] truncate">{label}</span>
    </>
  )
  const className = '@max-[56rem]/thread:hidden flex shrink-0 items-center gap-1'
  if (!original) {
    return <span data-testid="inbox-forked-from" title={explanation} className={className}>{body}</span>
  }
  return (
    <button
      type="button"
      data-testid="inbox-forked-from"
      onClick={() => select(original.id)}
      title={`Open ${name}. ${explanation}`}
      className={cn(className, 'rounded hover:text-fg')}
    >
      {body}
    </button>
  )
}

/** "Started by <thread>": an agent asked MDE for this thread through the MDE MCP. */
/** Says that an automation started the thread, and leads to it while it still exists. */
function StartedByAutomation({ automationId }: { automationId: string }): JSX.Element {
  const exists = useInboxAutomations((state) => state.automations.some((item) => item.id === automationId))
  const openManager = useInboxAutomations((state) => state.openManager)
  const body = (
    <>
      <CalendarClock aria-hidden className={ICON} />
      <span className="min-w-0 max-w-[14rem] truncate">Started by an automation</span>
    </>
  )
  const className = '@max-[56rem]/thread:hidden flex shrink-0 items-center gap-1'
  if (!exists) {
    return <span data-testid="inbox-started-by-automation" title="An automation started this thread on its schedule." className={className}>{body}</span>
  }
  return (
    <button
      type="button"
      data-testid="inbox-started-by-automation"
      onClick={() => openManager(automationId)}
      title="Open the automation that started this thread on its schedule."
      className={cn(className, 'rounded hover:text-fg')}
    >
      {body}
    </button>
  )
}

function SpawnedBy({ parentId }: { parentId?: string }): JSX.Element {
  const parent = useWorkspace((state) => (parentId ? state.inboxThreads.find((item) => item.id === parentId) : undefined))
  const select = useWorkspace((state) => state.selectInboxThread)
  const explanation = 'An agent started this thread through the MDE MCP.'
  const name = parent ? (parent.customTitle ?? parent.title) : null
  const label = name ? `Started by ${name}` : parentId ? 'Started by a thread that is no longer in the Inbox' : 'Started by an agent'
  const body = (
    <>
      <Bot aria-hidden className={ICON} />
      <span className="min-w-0 max-w-[14rem] truncate">{label}</span>
    </>
  )
  const className = '@max-[56rem]/thread:hidden flex shrink-0 items-center gap-1'
  if (!parent) {
    return <span data-testid="inbox-spawned-by" title={explanation} className={className}>{body}</span>
  }
  return (
    <button
      type="button"
      data-testid="inbox-spawned-by"
      onClick={() => select(parent.id)}
      title={`Open ${name}. ${explanation}`}
      className={cn(className, 'rounded hover:text-fg')}
    >
      {body}
    </button>
  )
}

/**
 * The open thread's header: one row. The title is the only strong text; the folder, the branch and a fork's origin
 * sit beside it in muted type and drop out, last one first, as the pane narrows. Opening the folder and compact
 * mode are buttons; what is done to the thread itself (new title, rename, fork) is in the menu at the end. The
 * title's right-click menu repeats the two title actions.
 */
export function ThreadHeader({ thread }: { thread: InboxThread }): JSX.Element {
  const now = useInboxClock()
  const regeneration = useInboxChat((state) => state.titleRegenerations[thread.id])
  const regenerateTitle = useInboxChat((state) => state.regenerateTitle)
  const forkThread = useInboxChat((state) => state.forkThread)
  const project = useInboxChat((state) => inboxThreadFolder(thread, state.folders))
  const checkout = useInboxChanges((state) => state.entries[inboxChangesKey(thread.id)]?.value)
  const rename = useThreadRename(thread)
  const [forking, setForking] = useState(false)
  const [managing, setManaging] = useState(false)
  // Its worktree was deleted: kept to read, with nothing left to open or fork.
  const removed = thread.worktreeRemovedAt !== undefined

  const title = thread.customTitle ?? thread.title
  const home = inboxThreadHome(thread)
  const wsl = thread.target.kind === 'wsl' ? thread.target.distro : undefined
  // Match the sidebars' live checkout; a successful detached HEAD read has no branch.
  const branch = checkout?.available ? checkout.branch : thread.branch ?? thread.worktree?.branch
  const pendingTitle = regeneration?.pending === true

  // What fails here is told in a toast: it is about one thing just asked for, not about the thread.
  const actionError = (label: string, detail: string): void => {
    notifyActionError({
      key: `thread-action-error:${thread.id}`,
      label,
      title: threadDisplayTitle(thread),
      detail,
      onOpen: () => openThreadFromToast(thread.id),
    })
  }
  const startFork = (): void => {
    if (forking) return
    setForking(true)
    forkThread(thread.id).then(
      () => setForking(false),
      (reason: unknown) => {
        setForking(false)
        actionError('Not forked', ipcErrorMessage(reason, 'Could not fork the thread.'))
      }
    )
  }
  const copyPath = (): void => {
    navigator.clipboard.writeText(thread.directory).catch(() => actionError('Not copied', 'Could not copy the folder path.'))
  }

  return (
    <header className="@container/thread shrink-0 border-b border-line pl-3 pr-5" data-testid="inbox-thread-view">
      <div className="flex h-11 min-w-0 items-center gap-3">
        <ThreadListToggle className="-mr-1.5" />
        {/* The title is where people reach to change it: right-click gives the two title actions of the menu. */}
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <h2
              className="min-w-0 shrink truncate text-sm font-semibold text-fg"
              data-testid="inbox-thread-title"
              title={`${title}\nLast activity ${sessionAge(thread.lastActivityAt, now).toLowerCase()} · ${sessionDate(thread.lastActivityAt)}`}
              onDoubleClick={rename.start}
            >
              {title}
            </h2>
          </ContextMenuTrigger>
          <ContextMenuContent>
            <ContextMenuItem
              data-testid="thread-title-regenerate"
              disabled={pendingTitle}
              onSelect={() => void regenerateTitle(thread.id)}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Regenerate title
            </ContextMenuItem>
            <ContextMenuItem data-testid="thread-title-rename" onSelect={rename.start}>
              <PenLine className="h-3.5 w-3.5" />
              Rename thread
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
        {pendingTitle && (
          <span role="status" aria-label="Regenerating title" title="Regenerating the title…" className="shrink-0 text-fg-subtle">
            <LoaderCircle aria-hidden className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />
          </span>
        )}
        <InboxStatusBadge thread={thread} hideDone />
        {/* With no room left the facts are clipped before the title is shortened, hence the larger shrink factor. */}
        <div className="flex min-w-0 shrink-[4] items-center gap-3 overflow-hidden text-xs text-fg-subtle">
          <Fact
            testId="inbox-thread-folder"
            title={`${thread.directory}${wsl ? ` (${wsl})` : ''}`}
            icon={<ProjectIcon icon={project?.icon} name={project?.name} />}
            className="@max-[30rem]/thread:hidden"
          >
            {project?.name ?? inboxFolderLabel(home)}
          </Fact>
          {branch && thread.worktree ? (
            // The worktree's own place: the manager, with this one shown first.
            <button
              type="button"
              data-testid="inbox-thread-worktree"
              data-removed={removed ? '' : undefined}
              onClick={() => setManaging(true)}
              title={
                removed
                  ? `Its worktree was deleted. It ran in a worktree of ${thread.worktree.repository}, started from ${thread.worktree.base}.`
                  : `Runs in a worktree of ${thread.worktree.repository}, started from ${thread.worktree.base}: ${thread.directory}. Click to manage worktrees.`
              }
              className="flex shrink-0 items-center gap-1 rounded px-1 -mx-1 hover:bg-hover hover:text-fg @max-[44rem]/thread:hidden"
            >
              {removed ? <FolderX aria-hidden className={ICON} /> : <FolderGit2 aria-hidden className={ICON} />}
              <span className="sr-only">{removed ? 'Deleted worktree ' : 'Worktree '}</span>
              <span className={cn('min-w-0 max-w-[14rem] truncate', removed && 'line-through')}>{branch}</span>
            </button>
          ) : branch && (
            <Fact
              testId="inbox-thread-branch"
              title={`Branch ${branch}`}
              icon={<GitBranch aria-hidden className={ICON} />}
              className="@max-[44rem]/thread:hidden"
            >
              {branch}
            </Fact>
          )}
          {thread.forkedFrom && <ForkedFrom source={thread.forkedFrom} />}
          {thread.spawnedBy && <SpawnedBy parentId={thread.spawnedBy.threadId} />}
          {thread.automationId && <StartedByAutomation automationId={thread.automationId} />}
        </div>
        <div className="min-w-2 flex-1" />
        <div className="flex shrink-0 items-center gap-0.5">
          {!removed && thread.target.kind !== 'sandbox' && (
            <OpenFolderMenu
              target={{ inboxId: thread.id }}
              kind={thread.target.kind}
              distro={wsl}
            />
          )}
          <CompactChatToggle />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label="Thread actions" title="Thread actions" data-testid="thread-actions">
                <Ellipsis className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem disabled={pendingTitle} onSelect={() => void regenerateTitle(thread.id)}>
                <RefreshCw className="h-3.5 w-3.5" />
                Regenerate title
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={rename.start}>
                <PenLine className="h-3.5 w-3.5" />
                Rename thread
              </DropdownMenuItem>
              <DropdownMenuItem disabled={forking || removed} onSelect={startFork}>
                <GitFork className="h-3.5 w-3.5" />
                Fork thread
              </DropdownMenuItem>
              {thread.worktree && (
                <DropdownMenuItem data-testid="thread-manage-worktree" onSelect={() => setManaging(true)}>
                  <FolderGit2 className="h-3.5 w-3.5" />
                  Manage worktrees…
                </DropdownMenuItem>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={copyPath}>
                <Copy className="h-3.5 w-3.5" />
                Copy folder path
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      <ThreadRenameDialog thread={thread} rename={rename} />
      {thread.worktree && (
        <InboxProjectsDialog
          open={managing}
          onOpenChange={setManaging}
          start={{ tab: 'worktrees', ...(removed ? {} : { focus: worktreeKey({ target: thread.target, root: thread.worktree.root }) }) }}
        />
      )}
    </header>
  )
}
