import { memo, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import {
  AlarmClock,
  AlarmClockOff,
  Car,
  ChevronDown,
  ChevronRight,
  FolderX,
  GitBranch,
  GitFork,
  Inbox,
  LoaderCircle,
  Lock,
  Mail,
  MailOpen,
  PenLine,
  Pin,
  PinOff,
  Square,
  Trash2,
  X
} from 'lucide-react'
import type { InboxThread } from '@shared/types'
import { ElapsedTime } from '@/components/ElapsedTime'
import { InboxChangesBadge } from '@/components/inbox/InboxChanges'
import { SandboxThreadMark } from '@/components/inbox/SandboxThreadMark'
import { RunningSandboxesLine, ThreadlessSandboxes } from '@/components/inbox/RunningSandboxes'
import { sandboxRunning } from '@/lib/sandbox-status'
import { notifyActionError } from '@/lib/toasts'
import { refreshSandboxStatus, useRunningSandboxes, useSandboxStatus, useSandboxSummary } from '@/store/sandbox-status'
import { InboxDraftsSection, SECTION_HEADER } from '@/components/inbox/InboxDrafts'
import { InboxToolbar } from '@/components/inbox/InboxToolbar'
import { StatusMark, statusGlyph } from '@/components/inbox/StatusMark'
import { ThreadHoverCard } from '@/components/inbox/ThreadHoverCard'
import { ThreadEffect } from '@/components/ThreadEffect'
import { ProjectIcon } from '@/components/inbox/ProjectIcon'
import { ThreadRenameDialog, useThreadRename } from '@/components/inbox/ThreadRename'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle
} from '@/components/ui/alert-dialog'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuHint,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import {
  INBOX_CLOCK_MS,
  countUnreadInboxThreads,
  inboxFolderLabel,
  inboxProjectSummaries,
  inboxProjects,
  inboxThreadFolder,
  inboxThreadHome,
  inboxThreadsInProject,
  inboxWorktreeShared,
  inboxThreadWorking,
  inboxCueActive,
  inboxStatusChip,
  inboxSnoozeOptions,
  inboxSnoozeTime,
  inboxThreadListed,
  isInboxThreadSnoozed,
  isInboxThreadUnread,
  shortAge,
  sessionDate,
  snoozedInboxThreads,
  visibleInboxThreads,
  inboxThreadGroups,
  type InboxFilter
} from '@/lib/inbox'
import { inTodo } from '@/lib/todo'
import { draftProject, draftsInProject, visibleDrafts } from '@/lib/inbox-drafts'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { useInboxLock } from '@/lib/inbox-root'
import { cn } from '@/lib/utils'
import { useInboxChat } from '@/store/inbox-chat'
import { useInboxChanges, threadChangesKey } from '@/store/inbox-changes'
import { useInboxDrafts } from '@/store/inbox-drafts'
import { useInboxView } from '@/store/inbox-view'
import { useWorkspace } from '@/store/workspace'
import { isShortcut } from '@/store/shortcuts'

/** Re-renders on an interval so "5m ago" labels stay current. */
export function useInboxClock(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), INBOX_CLOCK_MS)
    return () => window.clearInterval(timer)
  }, [])
  return now
}

/** `elapsed` adds how long a working thread has been going, counting up. */
export function InboxStatusBadge({
  thread,
  elapsed = false,
  hideDone = false,
  plain = false,
  short = false
}: {
  thread: InboxThread
  elapsed?: boolean
  /** For a one-line row: a working thread shows only the spinner and, with `elapsed`, how long it has been going. */
  short?: boolean
  /** Leaves out the glyph, for a place that shows the state another way (the thread header's ring). */
  plain?: boolean
  /** Leaves out "Done", for a place where finished is what a thread normally is. */
  hideDone?: boolean
}): JSX.Element | null {
  const chip = inboxStatusChip(thread)
  const cueAt = useWorkspace((state) => state.inboxCues[thread.id])
  // A finished thread back from a snooze still says it woke up.
  if (!chip || (hideDone && thread.status === 'completed' && !thread.woke)) return null
  const cued = inboxCueActive(cueAt)
  const background = thread.status === 'working' && thread.backgroundTasks !== undefined && thread.backgroundTasks > 0
  if (short && thread.status === 'working') {
    return (
      <StatusMark
        tone={chip.tone}
        glyph="spinner"
        data-testid="inbox-status-chip"
        title={background ? `Working; waits for ${thread.backgroundTasks} in background` : 'Working'}
        className="tabular-nums"
      >
        {elapsed && thread.workingSince !== undefined ? <ElapsedTime since={thread.workingSince} /> : <span className="sr-only">Working</span>}
      </StatusMark>
    )
  }
  return (
    <StatusMark
      // A new key replays the pop each time something new happens in the thread being read.
      key={cued ? cueAt : 'still'}
      tone={chip.tone}
      glyph={plain ? 'none' : thread.woke && chip.tone === 'accent' && thread.status !== 'attention' ? 'alarm' : statusGlyph(thread.status)}
      data-testid="inbox-status-chip"
      data-cue={cued || undefined}
      className={cn(cued && 'inbox-cue-pop')}
    >
      {chip.label}
      {background && (
        <>
          <span aria-hidden="true" className="opacity-50">
            ·
          </span>
          <span
            data-testid="inbox-status-background"
            className="font-normal opacity-75"
            title="The agent's turn is over; it waits for work it started in the background."
          >
            {thread.backgroundTasks} in background
          </span>
        </>
      )}
      {elapsed && thread.status === 'working' && thread.workingSince !== undefined && (
        <>
          <span aria-hidden="true" className="opacity-50">
            ·
          </span>
          <ElapsedTime since={thread.workingSince} className="font-normal opacity-75" />
        </>
      )}
    </StatusMark>
  )
}

export function InboxLockedNotice({ compact = false }: { compact?: boolean }): JSX.Element {
  return (
    <div
      data-testid="inbox-locked"
      className={cn(
        'flex flex-col items-center text-center',
        compact ? 'gap-2 px-2 py-4' : 'h-full justify-center gap-3 px-6'
      )}
    >
      <Lock className={cn('text-fg-subtle', compact ? 'h-4 w-4' : 'h-6 w-6')} />
      <div>
        <p className="text-[13px] text-fg-muted">Inbox is not available here</p>
        <p className="mt-1 text-xs text-fg-subtle">
          The Inbox talks to OpenCode’s background service, which MDE can reach on macOS and in WSL
          on Windows.
        </p>
      </div>
    </div>
  )
}

type BulkAction = 'pin' | 'read' | 'park'

/** The Snooze menu's times. A component of its own, so they are worked out only while a menu that shows them is open. */
function SnoozeMenuItems({ now, onSnooze }: { now: number; onSnooze: (until: number) => void }): JSX.Element {
  return (
    <>
      {inboxSnoozeOptions(now).map((option) => (
        <ContextMenuItem
          key={option.id}
          data-testid={`inbox-snooze-${option.id}`}
          // Worked out again on the click, so "1 hour" is an hour from then, however long the menu was open.
          onSelect={() => onSnooze(inboxSnoozeOptions().find((choice) => choice.id === option.id)!.until)}
        >
          {option.label}
          <ContextMenuHint>{option.detail}</ContextMenuHint>
        </ContextMenuItem>
      ))}
    </>
  )
}

/**
 * One row of the list. Memoized: the list can hold hundreds of rows, and drawing them all again for every change in the
 * window (another thread opened, a sidebar resized) is what made those slow. So its props must keep their identity
 * while nothing about them changed, the handlers included.
 */
const InboxThreadRow = memo(function InboxThreadRow({
  thread,
  selected,
  multiSelected,
  bulkPending,
  onBulk,
  onBulkSnooze,
  now,
  forking,
  showProject,
  preview,
  onSelect,
  onFork
}: {
  thread: InboxThread
  selected: boolean
  multiSelected: boolean
  bulkPending: boolean
  onBulk: (action: BulkAction, value: boolean) => void
  /** Snoozes the selected threads until then, or brings them back with null. */
  onBulkSnooze: (until: number | null) => void
  now: number
  /** A fork is being made, so another one waits. */
  forking: boolean
  /** More than one project is in view, so the row says which is its own, with the project's icon. */
  showProject: boolean
  /** The row has a second line with the start of the thread's last reply. */
  preview: boolean
  onSelect: (thread: InboxThread, event: MouseEvent<HTMLButtonElement>) => void
  onFork: (thread: InboxThread) => void
}): JSX.Element {
  const setRead = useWorkspace((state) => state.setInboxThreadRead)
  const setArchived = useWorkspace((state) => state.setInboxThreadArchived)
  const setPinned = useWorkspace((state) => state.setInboxThreadPinned)
  const setSnoozed = useWorkspace((state) => state.setInboxThreadSnoozed)
  const snoozed = isInboxThreadSnoozed(thread)
  const snooze = (until: number | null): void => {
    if (multiSelected) onBulkSnooze(until)
    else void setSnoozed(thread.id, until).catch(() => undefined)
  }
  const rename = useThreadRename(thread)
  const { saving: savingName, error: nameError, renaming } = rename
  const pinLabel = thread.pinned ? 'Unpin' : 'Pin'
  const PinIcon = thread.pinned ? PinOff : Pin
  const parkLabel = thread.archived ? 'Move to Inbox' : 'Park'
  const ParkIcon = thread.archived ? Inbox : Car
  const removeThread = useWorkspace((state) => state.removeInboxThread)
  const reloadFolders = useInboxChat((state) => state.reloadFolders)
  const [confirmingRemove, setConfirmingRemove] = useState(false)
  const [alsoRemoveWorktree, setAlsoRemoveWorktree] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [removeError, setRemoveError] = useState<string | null>(null)
  // A worktree another thread (a fork of this one, say) still runs in is not offered for removal.
  const ownsWorktree = useWorkspace((state) => Boolean(thread.worktree) && thread.worktreeRemovedAt === undefined && !inboxWorktreeShared(thread, state.inboxThreads))
  const unread = isInboxThreadUnread(thread)
  // Fancy mode lights the row: a storm while it is unread, digital rain while it works (unread comes first).
  const effect = unread ? 'unread' : inboxThreadWorking(thread) ? 'working' : null
  // The project's own name and icon; once it has been removed from the Inbox, the folder's name and the plain folder.
  const project = useInboxChat((state) => inboxThreadFolder(thread, state.folders))
  const showChanges = useInboxChanges((state) => state.sidebarChanges)
  const checkout = useInboxChanges((state) => state.entries[threadChangesKey(thread)]?.value)
  const branch = checkout?.available ? checkout.branch : thread.branch
  const cueAt = useWorkspace((state) => state.inboxCues[thread.id])
  // A sandbox thread's conversation is in its container: while that is not running there is no reply to show.
  const sandbox = useSandboxSummary(preview && thread.target.kind === 'sandbox' ? thread.target.sandbox : null)
  const sandboxDown = preview && thread.target.kind === 'sandbox' && sandbox?.containers !== 'running'
  // How many threads share this thread's running sandbox, itself included; 0 when it has none or it is not running.
  const inRunningSandbox = useSandboxStatus((state) => {
    if (thread.target.kind !== 'sandbox') return 0
    const { sandbox: id } = thread.target
    const summary = state.summaries?.find((item) => item.sandboxId === id)
    return summary && sandboxRunning(summary) ? Math.max(1, summary.threadIds.length) : 0
  })
  const [stopping, setStopping] = useState(false)
  const stopSandbox = (): void => {
    if (thread.target.kind !== 'sandbox') return
    setStopping(true)
    window.api.sandbox.stop({ sandboxId: thread.target.sandbox })
      .catch((reason) => notifyActionError({ label: 'Sandbox', title: ipcErrorMessage(reason, 'Could not stop the sandbox.') }))
      .finally(() => { setStopping(false); refreshSandboxStatus() })
  }
  // Once it runs again, a thread still without a preview has it read.
  const sandboxUp = preview && thread.target.kind === 'sandbox' && sandbox?.containers === 'running'
  useEffect(() => {
    if (sandboxUp && thread.preview === undefined) void window.api.inbox.previews({ enabled: true, ids: [thread.id] }).catch(() => undefined)
  }, [sandboxUp, thread.preview, thread.id])
  // An unsent message waits in this thread's box. The open thread is left out: its box is right there.
  const hasDraft = useInboxDrafts((state) => !selected && state.threadDrafts.includes(thread.id))
  // Done is what a thread normally is; anything else is said where the time is (a finished thread back from a snooze too).
  const showStatus = inboxStatusChip(thread) !== null && thread.status !== 'idle' && (thread.status !== 'completed' || Boolean(thread.woke))
  const title = thread.customTitle ?? thread.title
  const [rowElement, setRowElement] = useState<HTMLDivElement | null>(null)

  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger asChild>
          {/* The open thread is a raised card with a hairline and a soft lift (as the message box); every row keeps a
              clear border of the same width, so opening one moves nothing. */}
          <div
            ref={setRowElement}
            className={cn(
              'group relative isolate rounded-md border',
              multiSelected
                ? 'border-transparent bg-active ring-1 ring-inset ring-accent'
                : selected
                  ? 'soft-card bg-elevated'
                  : 'border-transparent hover:bg-hover',
            )}
          >
          {effect && <ThreadEffect kind={effect} seed={thread.id} />}
          {!multiSelected && <ThreadHoverCard thread={thread} anchor={rowElement} project={project} branch={branch} hasDraft={hasDraft} />}
          {/* One line: the title, where it runs when that is not the project's own checkout, and what is going on in it or
              how long ago it last did something. Everything else about the thread is in the hover card. */}
          <button
            type="button"
            data-testid={`inbox-thread-${thread.id}`}
            data-unread={unread || undefined}
            aria-current={selected || undefined}
            aria-label={multiSelected ? `${title}, selected` : undefined}
            onClick={(event) => onSelect(thread, event)}
            className={cn('flex w-full min-w-0 cursor-pointer flex-col justify-center rounded pl-4 pr-2 text-left', preview ? 'gap-px py-1.5' : 'h-[30px]')}
          >
            <span
              className={cn(
                'relative flex w-full min-w-0 items-center gap-2',
                thread.archived
                  ? 'group-hover:pr-28 group-focus-within:pr-28'
                  : 'group-hover:pr-14 group-focus-within:pr-14',
              )}
            >
              {/* Unread is a dot in the margin and a heavier title, nothing more, so that what waits for you stands out. */}
              {unread && (
                <span aria-label="Unread" className="absolute -left-[11px] top-1/2 h-1.5 w-1.5 -translate-y-1/2 rounded-full bg-accent" />
              )}
              {showProject && (
                <span title={project?.name ?? inboxFolderLabel(inboxThreadHome(thread))} className="flex shrink-0">
                  <ProjectIcon icon={project?.icon} name={project?.name} size="md" testId={`inbox-thread-project-icon-${thread.id}`} className="text-fg-muted" />
                </span>
              )}
              <span
                data-testid={`inbox-thread-title-${thread.id}`}
                className={cn(
                  'min-w-0 flex-1 truncate text-[13.5px]',
                  unread || selected ? 'text-fg' : 'text-fg/90',
                  unread ? 'font-semibold' : 'font-normal'
                )}
              >
                {title}
              </span>
              <span className="flex shrink-0 items-center gap-1.5 text-fg-subtle empty:hidden" data-testid={`inbox-thread-marks-${thread.id}`}>
                {thread.sandbox && <SandboxThreadMark thread={thread} />}
                {thread.worktree && thread.worktreeRemovedAt === undefined && (
                  <span title={`In a worktree on ${branch ?? thread.worktree.branch}`} data-testid={`inbox-thread-worktree-mark-${thread.id}`}>
                    <GitBranch role="img" aria-label="In a worktree" className="h-3 w-3 shrink-0" />
                  </span>
                )}
                {thread.worktreeRemovedAt !== undefined && (
                  <span title="Its worktree was deleted; kept to read" data-testid={`inbox-thread-read-only-mark-${thread.id}`}>
                    <FolderX role="img" aria-label="Read only: its worktree was deleted" className="h-3 w-3 shrink-0" />
                  </span>
                )}
                {hasDraft && (
                  <span title="There is an unsent message in this thread’s box" data-testid={`inbox-thread-draft-${thread.id}`}>
                    <PenLine role="img" aria-label="Unsent message" className="h-3 w-3 shrink-0" />
                  </span>
                )}
              </span>
              {snoozed && thread.snoozedUntil !== undefined ? (
                // A snoozed thread says when it comes back instead of when it last did something.
                <time
                  dateTime={new Date(thread.snoozedUntil).toISOString()}
                  title={`Snoozed until ${sessionDate(thread.snoozedUntil)}`}
                  data-testid={`inbox-thread-snoozed-until-${thread.id}`}
                  className="flex shrink-0 items-center gap-1 text-[11.5px] text-fg-muted group-hover:hidden group-focus-within:hidden"
                >
                  <AlarmClock aria-hidden="true" className="h-3 w-3" />
                  {inboxSnoozeTime(thread.snoozedUntil, now)}
                </time>
              ) : showStatus ? (
                // While something is going on or wanted, that takes the time's place; Done gives it back. The time stays in
                // the tooltip.
                <span
                  className="flex shrink-0 items-center text-[11.5px] group-hover:hidden group-focus-within:hidden"
                  title={`Last activity ${sessionDate(thread.lastActivityAt)}`}
                >
                  <InboxStatusBadge thread={thread} elapsed short hideDone />
                </span>
              ) : (
                <time
                  dateTime={new Date(thread.lastActivityAt).toISOString()}
                  title={sessionDate(thread.lastActivityAt)}
                  className={cn('shrink-0 text-[11.5px] tabular-nums group-hover:hidden group-focus-within:hidden', unread ? 'font-semibold text-fg' : 'text-fg-muted')}
                >
                  {shortAge(thread.lastActivityAt, now)}
                </time>
              )}
            </span>
            {preview && (
              // What the thread last said tells apart threads with the same title; a thread with nothing said yet keeps
              // the line, so every row is as tall as the others.
              <span
                data-testid={`inbox-thread-preview-${thread.id}`}
                className={cn('block w-full min-w-0 truncate text-[12.5px] leading-[17px] text-fg-muted', showProject && 'pl-6')}
              >
                {thread.preview ?? (sandboxDown
                  ? <span className="text-fg-subtle" data-testid={`inbox-thread-preview-sandbox-${thread.id}`}>Start the sandbox to see its last reply</span>
                  : '\u00a0')}
              </span>
            )}
          </button>
          {showChanges && <InboxChangesBadge threadId={thread.id} />}
          <button
            type="button"
            data-testid={`inbox-thread-park-${thread.id}`}
            aria-label={parkLabel}
            title={parkLabel}
            onClick={() => void setArchived(thread.id, !thread.archived)}
            className={cn(
              'absolute right-1.5 top-[5px] flex h-5 cursor-pointer items-center justify-center gap-1 whitespace-nowrap rounded px-1.5 text-[11px] text-fg-muted opacity-0 transition-opacity hover:text-fg group-focus-within:opacity-100 group-hover:opacity-100',
              selected ? 'hover:bg-hover focus-visible:bg-hover' : 'hover:bg-active focus-visible:bg-active',
            )}
          >
            <ParkIcon aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
            <span>{parkLabel}</span>
          </button>
          {inboxCueActive(cueAt) && (
            <span
              key={cueAt}
              aria-hidden="true"
              data-testid={`inbox-thread-cue-${thread.id}`}
              className="inbox-cue pointer-events-none absolute inset-0 rounded"
            />
          )}
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent onCloseAutoFocus={(event) => event.preventDefault()}>
          <ContextMenuItem disabled={multiSelected && bulkPending} onSelect={() => multiSelected ? onBulk('pin', !thread.pinned) : void setPinned(thread.id, !thread.pinned)}>
            <PinIcon aria-hidden="true" />
            {pinLabel}
          </ContextMenuItem>
          <ContextMenuItem disabled={multiSelected && bulkPending} onSelect={() => multiSelected ? onBulk('read', unread) : void setRead(thread.id, unread)}>
            {unread ? <MailOpen /> : <Mail />}
            {unread ? 'Mark as read' : 'Mark as unread'}
          </ContextMenuItem>
          {snoozed ? (
            <ContextMenuItem
              data-testid={`inbox-thread-unsnooze-${thread.id}`}
              disabled={multiSelected && bulkPending}
              onSelect={() => snooze(null)}
            >
              <AlarmClockOff aria-hidden="true" />
              Unsnooze
            </ContextMenuItem>
          ) : (
            <ContextMenuSub>
              <ContextMenuSubTrigger data-testid={`inbox-thread-snooze-${thread.id}`} disabled={multiSelected && bulkPending}>
                <AlarmClock aria-hidden="true" />
                Snooze
              </ContextMenuSubTrigger>
              <ContextMenuSubContent>
                <SnoozeMenuItems now={now} onSnooze={snooze} />
              </ContextMenuSubContent>
            </ContextMenuSub>
          )}
          <ContextMenuItem disabled={multiSelected && bulkPending} onSelect={() => multiSelected ? onBulk('park', !thread.archived) : void setArchived(thread.id, !thread.archived)}>
            <ParkIcon aria-hidden="true" />
            {parkLabel}
          </ContextMenuItem>
          {!multiSelected && inRunningSandbox > 0 && (
            <ContextMenuItem disabled={stopping} onSelect={stopSandbox} data-testid={`inbox-thread-stop-sandbox-${thread.id}`}>
              <Square aria-hidden="true" />
              Stop sandbox
              {/* Stopping it stops the others' agents too. */}
              {inRunningSandbox > 1 && <ContextMenuHint>{inRunningSandbox} threads</ContextMenuHint>}
            </ContextMenuItem>
          )}
          {!multiSelected && <>
          <ContextMenuSeparator />
          <ContextMenuItem disabled={savingName} onSelect={rename.start}>
            <PenLine aria-hidden="true" />
            Rename
          </ContextMenuItem>
          {thread.customTitle && (
            <ContextMenuItem disabled={savingName} onSelect={() => void rename.save(null)}>
              <X aria-hidden="true" />
              Clear custom name
            </ContextMenuItem>
          )}
          <ContextMenuItem disabled={forking} onSelect={() => onFork(thread)}>
            <GitFork />
            Fork
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem destructive onSelect={() => setConfirmingRemove(true)}>
            <Trash2 />
            Delete…
          </ContextMenuItem>
          </>}
        </ContextMenuContent>
      </ContextMenu>

      {nameError && !renaming && <p role="alert" className="px-2 text-xs text-danger">{nameError}</p>}
      <ThreadRenameDialog thread={thread} rename={rename} />
      <AlertDialog
        open={confirmingRemove}
        onOpenChange={(open) => {
          setConfirmingRemove(open)
          if (!open) {
            setAlsoRemoveWorktree(false)
            setRemoveError(null)
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogTitle>Delete “{thread.customTitle ?? thread.title}” from the Inbox?</AlertDialogTitle>
          <AlertDialogDescription>
            This removes the thread and any unsent draft from MDE’s Inbox.{' '}
            {thread.sandbox
              ? 'The sandbox keeps its files and OpenCode conversation. You can still manage it from Sandboxes in the Inbox toolbar.'
              : 'The OpenCode conversation is kept, and later activity will not restore it to the Inbox.'}
          </AlertDialogDescription>
          {ownsWorktree && (
            <label className="mt-3 flex items-start gap-2 text-xs">
              <input
                type="checkbox"
                data-testid="inbox-remove-worktree"
                className="mt-0.5"
                checked={alsoRemoveWorktree}
                disabled={removing}
                onChange={(event) => setAlsoRemoveWorktree(event.target.checked)}
              />
              <span>
                <span className="text-fg">Also remove the worktree</span>
                <span className="block text-fg-muted">
                  Deletes the checkout folder. Git refuses while it has uncommitted changes. The branch{' '}
                  {thread.worktree?.branch} is kept.
                </span>
              </span>
            </label>
          )}
          {removeError && <p role="alert" className="mt-3 text-xs text-danger">{removeError}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={removing}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={removing}
              onClick={(event) => {
                // Stay open until Git has answered, so a refusal can be shown and tried again.
                event.preventDefault()
                setRemoving(true)
                setRemoveError(null)
                const removeWorktree = alsoRemoveWorktree && ownsWorktree
                removeThread(thread.id, removeWorktree ? { removeWorktree: true } : undefined)
                  .then(() => {
                    setConfirmingRemove(false)
                    // The worktree's entry in the folder chooser went with it.
                    if (removeWorktree) void reloadFolders()
                  })
                  .catch((reason) => setRemoveError(ipcErrorMessage(reason, 'Could not delete the thread.')))
                  .finally(() => setRemoving(false))
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
})

/** `project` is the name of the project the Inbox is narrowed to, if it is. */
function emptyMessage(filter: InboxFilter, query: string, project?: string): string {
  const where = project ? ` in ${project}` : ''
  if (query.trim()) return project ? `No threads in ${project} match your search.` : 'No threads match your search.'
  if (filter === 'unread') return `No unread threads${where}.`
  if (filter === 'archived') return `No parked threads${where}.`
  return project ? `No threads in ${project} yet.` : 'No threads yet.'
}

interface ThreadSectionRows {
  threads: InboxThread[]
  selectedId: string | null
  selectedIds: Set<string>
  bulkPending: boolean
  onBulk: (action: BulkAction, value: boolean) => void
  onBulkSnooze: (until: number | null) => void
  now: number
  forking: boolean
  showProject: boolean
  preview: boolean
  onSelect: (thread: InboxThread, event: MouseEvent<HTMLButtonElement>) => void
  onFork: (thread: InboxThread) => void
}

/** A section of threads under the list that folds up to its header: Snoozed. */
function InboxThreadSection({
  id,
  title,
  label,
  open,
  onOpenChange,
  empty,
  threads,
  selectedId,
  selectedIds,
  bulkPending,
  onBulk,
  onBulkSnooze,
  now,
  forking,
  showProject,
  preview,
  onSelect,
  onFork
}: ThreadSectionRows & {
  /** Names the test IDs and the list's element ID: `inbox-${id}-section`, `-toggle`, `-count`, `-list`. */
  id: string
  title: string
  label: string
  open: boolean
  onOpenChange: (open: boolean) => void
  /** What the open section says when it has no threads. */
  empty: string
}): JSX.Element {
  const Chevron = open ? ChevronDown : ChevronRight
  return (
    <section
      data-testid={`inbox-${id}-section`}
      aria-label={label}
      // A direct child of the panel, so the percentage is of the panel; the list above keeps its own minimum.
      className="flex max-h-[45%] min-h-0 shrink flex-col border-t border-line pt-1"
    >
      <button
        type="button"
        data-testid={`inbox-${id}-toggle`}
        aria-expanded={open}
        aria-controls={`inbox-${id}-list`}
        onClick={() => onOpenChange(!open)}
        className={SECTION_HEADER}
      >
        <Chevron aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
        <span>{title}</span>
        <span data-testid={`inbox-${id}-count`} className="font-normal opacity-80">
          {threads.length}
        </span>
      </button>
      {open && (
        <div
          id={`inbox-${id}-list`}
          data-testid={`inbox-${id}-list`}
          className="mt-0.5 min-h-0 flex-1 overflow-y-auto"
        >
          {threads.length === 0 ? (
            <p className="px-2 py-1 text-xs text-fg-subtle">{empty}</p>
          ) : (
            <div className="flex flex-col gap-px">
              {threads.map((thread) => (
                <InboxThreadRow
                  key={thread.id}
                  thread={thread}
                  selected={thread.id === selectedId}
                  multiSelected={selectedIds.has(thread.id)}
                  bulkPending={bulkPending}
                  onBulk={onBulk}
                  onBulkSnooze={onBulkSnooze}
                  now={now}
                  forking={forking}
                  showProject={showProject}
                  preview={preview}
                  onSelect={onSelect}
                  onFork={onFork}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  )
}

/**
 * Snoozed threads, in a section under the list that starts folded up: out of the way until their time comes,
 * when they go back to the list unread. The first to come back is first.
 */
function InboxSnoozedSection({ searching, ...rows }: ThreadSectionRows & { searching: boolean }): JSX.Element {
  const open = useInboxView((state) => state.snoozedOpen)
  const setOpen = useInboxView((state) => state.setSnoozedOpen)
  return (
    <InboxThreadSection
      id="snoozed"
      title="Snoozed"
      label="Snoozed threads"
      open={open}
      onOpenChange={setOpen}
      empty={searching ? 'No snoozed threads match your search.' : 'No threads are snoozed.'}
      {...rows}
    />
  )
}

/**
 * The Inbox tab of the sidebar: pinned threads first, then most recent activity. Memoized, so what changes around it
 * (the sidebar's width, say) does not draw it again.
 */
export const InboxPanel = memo(function InboxPanel(): JSX.Element {
  const threads = useWorkspace((state) => state.inboxThreads)
  useEffect(() => useInboxChanges.getState().prune(threads.map((thread) => thread.id)), [threads])
  const selectedId = useWorkspace((state) => state.selectedInboxThreadId)
  const selectThread = useWorkspace((state) => state.selectInboxThread)
  const lock = useInboxLock()
  const now = useInboxClock()
  const forkThread = useInboxChat((state) => state.forkThread)
  const [filter, setFilter] = useState<InboxFilter>('all')
  const [query, setQuery] = useState('')
  const [threadListHovered, setThreadListHovered] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [bulkPending, setBulkPending] = useState(false)
  const [bulkError, setBulkError] = useState<string | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  // A fork is a request to the service and can fail; the menu has no place to say so.
  const [fork, setFork] = useState<{ pending: boolean; error: string | null }>({ pending: false, error: null })
  const folders = useInboxChat((state) => state.folders)
  const foldersLoaded = useInboxChat((state) => state.foldersLoaded)
  const projectId = useInboxView((state) => state.projectFilter)
  const setProjectFilter = useInboxView((state) => state.setProjectFilter)
  // The project the Inbox is narrowed to. One that has since been removed narrows nothing, and is forgotten once the list is known.
  const project = (projectId && inboxProjects(folders).find((folder) => folder.id === projectId)) || null
  useEffect(() => {
    if (projectId && foldersLoaded && !project) setProjectFilter(null)
  }, [projectId, foldersLoaded, project, setProjectFilter])
  const drafts = useInboxDrafts((state) => state.drafts)
  const page = useInboxDrafts((state) => state.page)
  const loadDrafts = useInboxDrafts((state) => state.load)
  const openDraft = useInboxDrafts((state) => state.open)
  const startFresh = useInboxDrafts((state) => state.startFresh)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        lock || event.defaultPrevented ||
        // In To Do the key starts a to-do.
        inTodo(event.target) ||
        event.repeat || !isShortcut(event, 'new-thread') || document.querySelector('[role="dialog"], [role="alertdialog"]')
      ) return
      event.preventDefault()
      event.stopPropagation()
      if (selectedId === null) void startFresh()
      else selectThread(null)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [lock, selectedId, selectThread, startFresh])
  // Read when the panel opens and whenever another thread is opened: the one left may have unsent text in its box.
  useEffect(() => {
    void loadDrafts()
  }, [loadDrafts, selectedId])
  // A new thread being written for the first time is not listed until its page is left; one taken from the list stays in it.
  const onNewThread = selectedId === null && !page.opened
  const projectDrafts = draftsInProject(drafts, project, folders)
  const listedDrafts = visibleDrafts(projectDrafts, onNewThread ? page.id : null, folders)
  const shownDrafts = query.trim() ? visibleDrafts(projectDrafts, onNewThread ? page.id : null, folders, query) : listedDrafts
  const projectThreads = inboxThreadsInProject(threads, project, folders)
  // The project's running sandboxes, and whether the list is narrowed to their threads.
  const allRunning = useRunningSandboxes(!lock)
  const runningSandboxes = project ? allRunning.filter((item) => item.folderId === project.id) : allRunning
  const [onlyRunning, setOnlyRunning] = useState(false)
  const narrowed = onlyRunning && runningSandboxes.length > 0
  // The last one stopped: the line is gone, and one started later must not narrow the list by itself.
  useEffect(() => {
    if (!runningSandboxes.length) setOnlyRunning(false)
  }, [runningSandboxes.length])
  const runningIds = new Set(runningSandboxes.map((item) => item.sandboxId))
  const inRunning = (thread: InboxThread): boolean => thread.target.kind === 'sandbox' && runningIds.has(thread.target.sandbox)
  // Narrowed, the list has parked and snoozed threads too: their sandbox runs all the same.
  const visible = narrowed
    ? visibleInboxThreads(projectThreads.filter(inRunning), 'any', query)
    : visibleInboxThreads(projectThreads, filter, query)
  const groups = inboxThreadGroups(visible, now)
  // A project's icon only tells rows apart when more than one project is in view, among the threads and the drafts.
  const showProject = !project && new Set([
    ...visible.map((thread) => inboxThreadFolder(thread, folders)?.id ?? `gone:${inboxThreadHome(thread)}`),
    ...shownDrafts.map((draft) => draftProject(draft, folders)?.id ?? `gone:${draft.folderId}`),
  ]).size > 1
  const previews = useInboxView((state) => state.previews)
  // While the preview line is on, the threads in view that have no preview yet have theirs read, each once per run of
  // MDE. (App tells the main process whether the line is on at all.)
  const missingPreviews = previews ? visible.filter((thread) => thread.preview === undefined).slice(0, 200).map((thread) => thread.id).join(' ') : ''
  useEffect(() => {
    if (missingPreviews) void window.api.inbox.previews({ enabled: true, ids: missingPreviews.split(' ') }).catch(() => undefined)
  }, [missingPreviews])
  const snoozed = snoozedInboxThreads(projectThreads, query)
  // Like the drafts, the section is there while anything in the project is snoozed, whatever the search finds.
  const anySnoozed = projectThreads.some(isInboxThreadSnoozed)
  const selectedThreads = threads.filter((thread) => selectedIds.has(thread.id))
  const clearSelection = (): void => { setSelectedIds(new Set()); setBulkError(null) }
  const selectRow = (thread: InboxThread, event: MouseEvent<HTMLButtonElement>): void => {
    if (bulkPending) return
    if (event.ctrlKey || event.metaKey) {
      setSelectedIds((previous) => {
        const next = new Set(previous)
        if (previous.size === 0 && selectedId && selectedId !== thread.id && [...visible, ...snoozed].some((item) => item.id === selectedId)) next.add(selectedId)
        if (next.has(thread.id)) next.delete(thread.id)
        else next.add(thread.id)
        return next
      })
      setBulkError(null)
    } else {
      clearSelection()
      selectThread(thread.id)
    }
  }
  const runBulk = (action: BulkAction, value: boolean): Promise<void> => {
    const workspace = useWorkspace.getState()
    return updateSelected((thread) => (
      action === 'pin' ? workspace.setInboxThreadPinned(thread.id, value)
        : action === 'read' ? workspace.setInboxThreadRead(thread.id, value)
          : workspace.setInboxThreadArchived(thread.id, value)
    ))
  }
  const updateSelected = async (update: (thread: InboxThread) => Promise<void>): Promise<void> => {
    setBulkPending(true)
    setBulkError(null)
    const results = await Promise.allSettled(selectedThreads.map(update))
    const failed = selectedThreads.filter((_, index) => results[index]?.status === 'rejected')
    setSelectedIds(new Set(failed.map((thread) => thread.id)))
    if (failed.length) setBulkError(`Could not update ${failed.length} ${failed.length === 1 ? 'thread' : 'threads'}. Try again.`)
    setBulkPending(false)
  }
  const projectSummaries = inboxProjectSummaries(threads, folders)
  const startFork = (thread: InboxThread): void => {
    if (fork.pending) return
    setFork({ pending: true, error: null })
    forkThread(thread.id).then(
      () => setFork({ pending: false, error: null }),
      (error: unknown) => setFork({ pending: false, error: ipcErrorMessage(error, 'Could not fork the thread.') })
    )
  }

  // The rows are memoized, so the handlers they get stay the same ones; what they do is always the latest.
  const actions = useRef({ runBulk, updateSelected, selectRow, startFork })
  actions.current = { runBulk, updateSelected, selectRow, startFork }
  const rowHandlers = useMemo(() => ({
    onBulk: (action: BulkAction, value: boolean) => void actions.current.runBulk(action, value),
    onBulkSnooze: (until: number | null) => void actions.current.updateSelected((thread) => useWorkspace.getState().setInboxThreadSnoozed(thread.id, until)),
    onSelect: (thread: InboxThread, event: MouseEvent<HTMLButtonElement>) => actions.current.selectRow(thread, event),
    onFork: (thread: InboxThread) => actions.current.startFork(thread),
  }), [])
  const sectionRows = {
    selectedId,
    selectedIds,
    bulkPending,
    ...rowHandlers,
    now,
    forking: fork.pending,
    showProject,
    preview: previews,
  }

  if (lock) return <InboxLockedNotice compact />

  return (
    <div className="flex h-full min-h-0 flex-col gap-1.5">
      <InboxToolbar
        newThreadActive={onNewThread}
        // From a thread this opens the blank page; on the page itself it sets aside what is typed there.
        onNewThread={() => (selectedId === null ? void startFresh() : selectThread(null))}
        query={query}
        onQueryChange={(value) => { clearSelection(); setQuery(value) }}
        searchRef={searchRef}
        filter={filter}
        onFilterChange={(value) => { clearSelection(); setFilter(value); setOnlyRunning(false) }}
        summaries={projectSummaries}
        project={project}
        total={threads.filter(inboxThreadListed).length}
        unread={countUnreadInboxThreads(threads)}
        onProjectChange={(value) => { clearSelection(); setProjectFilter(value) }}
      />
      {runningSandboxes.length > 0 && (
        <RunningSandboxesLine
          count={runningSandboxes.length}
          active={narrowed}
          onActiveChange={(active) => { clearSelection(); setOnlyRunning(active); if (active) setFilter('all') }}
        />
      )}
      {bulkError && <p role="alert" className="px-2 text-xs text-danger">{bulkError}</p>}
      {fork.pending && (
        <p role="status" data-testid="inbox-fork-status" className="mx-1 flex items-center gap-1.5 rounded bg-elevated px-2 py-1 text-[11px] text-fg-muted">
          <LoaderCircle aria-hidden="true" className="h-3 w-3 shrink-0 animate-spin text-accent motion-reduce:animate-none" />
          Forking thread…
        </p>
      )}
      {fork.error && (
        <div role="alert" data-testid="inbox-fork-error" className="mx-1 flex items-start gap-1.5 rounded bg-danger/10 px-2 py-1 text-[11px] text-danger">
          <span className="min-w-0 flex-1 break-words">{fork.error}</span>
          <button
            type="button"
            aria-label="Dismiss"
            onClick={() => setFork({ pending: false, error: null })}
            className="mt-px shrink-0 rounded text-danger/80 hover:text-danger"
          >
            <X aria-hidden="true" className="h-3 w-3" />
          </button>
        </div>
      )}
      <div
        className={cn('inbox-thread-list min-h-16 flex-1 overflow-y-auto', threadListHovered && 'inbox-thread-list-hovered')}
        data-testid="inbox-thread-list"
        onPointerEnter={() => setThreadListHovered(true)}
        onPointerLeave={() => setThreadListHovered(false)}
      >
        {visible.length === 0 ? (
          <div className="px-2 py-1 text-xs text-fg-subtle">
            <p>{narrowed && !query.trim() ? 'No thread uses a running sandbox.' : emptyMessage(filter, query, project?.name)}</p>
            {projectThreads.length === 0 && (
              <p className="mt-1">
                Start one with New thread.
              </p>
            )}
          </div>
        ) : (
          groups.map((group) => (
            <div key={group.id} role="group" aria-label={group.label} data-testid={`inbox-group-${group.id}`} className="pb-1">
              <div
                aria-hidden="true"
                data-testid={`inbox-group-${group.id}-header`}
                className={cn(
                  'flex items-center gap-1.5 pb-1 pl-[17px] pr-2 pt-2.5 text-[11.5px] font-medium',
                  group.id === 'needs' ? 'text-accent' : 'text-fg-subtle'
                )}
              >
                {group.label}
                {group.threads.length > 1 && <span className="font-normal opacity-80">{group.threads.length}</span>}
              </div>
              <div className="flex flex-col gap-px">
                {group.threads.map((thread) => (
                  <InboxThreadRow
                    key={thread.id}
                    thread={thread}
                    selected={thread.id === selectedId}
                    multiSelected={selectedIds.has(thread.id)}
                    bulkPending={bulkPending}
                    onBulk={sectionRows.onBulk}
                    onBulkSnooze={sectionRows.onBulkSnooze}
                    now={now}
                    forking={fork.pending}
                    showProject={showProject}
                    preview={previews}
                    onSelect={sectionRows.onSelect}
                    onFork={sectionRows.onFork}
                  />
                ))}
              </div>
            </div>
          ))
        )}
        {narrowed && !query.trim() && (
          <ThreadlessSandboxes sandboxes={runningSandboxes.filter((item) => !threads.some((thread) => thread.target.kind === 'sandbox' && thread.target.sandbox === item.sandboxId))} />
        )}
      </div>
      {!narrowed && listedDrafts.length > 0 && (
        <InboxDraftsSection
          drafts={shownDrafts}
          folders={folders}
          searching={query.trim() !== ''}
          selectedId={selectedId === null && page.opened ? page.id : null}
          now={now}
          showProject={showProject}
          onOpen={openDraft}
        />
      )}
      {!narrowed && anySnoozed && <InboxSnoozedSection threads={snoozed} searching={query.trim() !== ''} {...sectionRows} />}
    </div>
  )
})
