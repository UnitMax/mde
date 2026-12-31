import { memo, useEffect, useMemo, useRef, useState, type ComponentProps, type MouseEvent } from 'react'
import {
  AlarmClock,
  AlarmClockOff,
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
  SquareParking,
  Trash2,
  X
} from 'lucide-react'
import type { ChatSearchHit, InboxThread } from '@shared/types'
import type { SearchTerms } from '@shared/text-search'
import { AutomationThreadMark } from '@/components/inbox/AutomationThreadMark'
import { ElapsedTime } from '@/components/ElapsedTime'
import { InboxChangesBadge } from '@/components/inbox/InboxChanges'
import { SandboxThreadMark } from '@/components/inbox/SandboxThreadMark'
import { RunningSandboxesLine, ThreadlessSandboxes } from '@/components/inbox/RunningSandboxes'
import { sandboxRunning } from '@/lib/sandbox-status'
import { notifyActionError } from '@/lib/toasts'
import { refreshSandboxStatus, useRunningSandboxes, useSandboxStatus, useSandboxSummary } from '@/store/sandbox-status'
import { DeleteThreadsDialog } from '@/components/inbox/DeleteThreadsDialog'
import { InboxDraftsSection, SECTION_HEADER } from '@/components/inbox/InboxDrafts'
import { InboxSearchResults, type SearchRow } from '@/components/inbox/InboxSearchResults'
import { InboxChiefRow } from '@/components/inbox/InboxChief'
import { InboxToolbar } from '@/components/inbox/InboxToolbar'
import { SearchMarks } from '@/components/inbox/SearchMarks'
import { RowActionMark, StatusMark, statusGlyph } from '@/components/inbox/StatusMark'
import { ThreadHoverCard } from '@/components/inbox/ThreadHoverCard'
import { ProjectIcon } from '@/components/inbox/ProjectIcon'
import { ThreadRenameDialog, useThreadRename } from '@/components/inbox/ThreadRename'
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
  inboxThreadNeedsYou,
  type InboxFilter
} from '@/lib/inbox'
import { inTodo } from '@/lib/todo'
import { draftProject, draftsInProject, visibleDrafts } from '@/lib/inbox-drafts'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { useInboxLock } from '@/lib/inbox-root'
import { findQuery, rowPassage } from '@/lib/inbox-search'
import { cn } from '@/lib/utils'
import { useInboxChat } from '@/store/inbox-chat'
import { useInboxChanges, threadChangesKey } from '@/store/inbox-changes'
import { useInboxDrafts } from '@/store/inbox-drafts'
import { useInboxFind } from '@/store/inbox-find'
import { useInboxSearch, useInboxSearching } from '@/store/inbox-search'
import { useInboxView } from '@/store/inbox-view'
import { useWorkspace } from '@/store/workspace'
import { isShortcut } from '@/store/shortcuts'
import { getTerminalSettings, subscribeTerminalSettings } from '@/terminal/terminal-settings'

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
      glyph={plain ? 'none' : statusGlyph(thread)}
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
  roomy = false,
  preview,
  onSelect,
  onFork,
  onDelete,
  resultId,
  active = false,
  terms = null,
  hint,
  hit,
  hitCount = 0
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
  /** More than one project is in view, so the row says which is its own. */
  showProject: boolean
  /** A thread of the last week, or a pinned one: the title has a line to itself, under one with the project, the marks and the time or state. */
  roomy?: boolean
  /** The row shows the start of the thread's last reply under the title. */
  preview: boolean
  /** `hit` is the message a search found, to open the thread at. */
  onSelect: (thread: InboxThread, event: MouseEvent<HTMLButtonElement>, hit?: ChatSearchHit) => void
  onFork: (thread: InboxThread) => void
  /** Asks about deleting the thread, or all selected ones when it is one of them. */
  onDelete: (thread: InboxThread) => void
  /** Set for a result of the search: the element ID of its button. The card beside the results stands in for the hover card. */
  resultId?: string
  /** The highlighted result. */
  active?: boolean
  terms?: SearchTerms | null
  /** What a result was found by, when its title does not say it. */
  hint?: string
  /** The message a result was found by, shown under the title. */
  hit?: ChatSearchHit
  /** How many messages of the thread were found. */
  hitCount?: number
}): JSX.Element {
  const result = resultId !== undefined
  // A thread can be in both tiers of the results, so the second one's test IDs say which it is.
  const testId = hit ? `inbox-search-hit-${thread.id}` : `inbox-thread-${thread.id}`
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
  const ParkIcon = thread.archived ? Inbox : SquareParking
  const unread = isInboxThreadUnread(thread)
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
  // Done is what a thread normally is, so it is said only while it is news; anything else is said where the time is (a
  // finished thread back from a snooze too).
  const news = roomy && unread
  const showStatus = inboxStatusChip(thread) !== null && thread.status !== 'idle' && (thread.status !== 'completed' || Boolean(thread.woke) || news)
  const title = thread.customTitle ?? thread.title
  const [rowElement, setRowElement] = useState<HTMLDivElement | null>(null)

  // What a row must not hide about the thread. It follows the title, so that the end of a roomy row's first line has
  // only the time or the state, in one straight column.
  const marks = (
    <span className="flex shrink-0 items-center gap-1.5 text-fg-subtle empty:hidden" data-testid={`inbox-thread-marks-${thread.id}`}>
      {roomy && thread.pinned && (
        <span title="Pinned" data-testid={`inbox-thread-pin-mark-${thread.id}`}>
          <Pin role="img" aria-label="Pinned" className="h-3 w-3 shrink-0" />
        </span>
      )}
      {thread.automationId && <AutomationThreadMark threadId={thread.id} automationId={thread.automationId} />}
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
  )
  // What goes at the end of the row's first line, whichever that is.
  const aside = (
    <>
      {/* Unread is a dot by the time and a heavier title, nothing more, so that what waits for you stands out. A row that
          says "Done" for it needs no dot. */}
      {unread && (showStatus
        ? <span className="sr-only">Unread</span>
        : <span role="img" aria-label="Unread" className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />)}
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
          <InboxStatusBadge thread={thread} elapsed short hideDone={!news} />
        </span>
      ) : (
        <time
          dateTime={new Date(thread.lastActivityAt).toISOString()}
          title={sessionDate(thread.lastActivityAt)}
          className={cn('shrink-0 text-[11.5px] tabular-nums group-hover:hidden group-focus-within:hidden', unread ? 'font-medium text-fg' : roomy ? 'text-fg-muted' : 'text-fg-subtle')}
        >
          {shortAge(thread.lastActivityAt, now)}
        </time>
      )}
    </>
  )
  const projectIcon = showProject && (
    <span title={project?.name ?? inboxFolderLabel(inboxThreadHome(thread))} className="flex shrink-0">
      <ProjectIcon
        icon={project?.icon}
        name={project?.name}
        size="md"
        testId={`inbox-thread-project-icon-${thread.id}`}
        // Under Older the pictures step back too; the color is back on the row being looked at.
        className={cn('text-fg-muted', !roomy && !result && !selected && 'opacity-55 grayscale group-hover:opacity-100 group-hover:grayscale-0')}
      />
    </span>
  )
  // The time and the marks make room for the button that shows on hover.
  const hoverRoom = thread.archived ? 'group-hover:pr-[5.5rem] group-focus-within:pr-[5.5rem]' : 'group-hover:pr-16 group-focus-within:pr-16'
  const projectLine = roomy && showProject

  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger asChild>
          {/* The open thread is a flat card with a hairline (`.selected-row`); every row keeps a clear border of the same
              width, so opening one moves nothing. */}
          <div
            ref={setRowElement}
            data-search-row={result || undefined}
            className={cn(
              'group relative rounded-lg border',
              multiSelected
                ? 'border-transparent bg-active ring-1 ring-inset ring-accent'
                : (result ? active : selected)
                  ? 'selected-row'
                  : 'border-transparent hover:bg-hover',
            )}
          >
          {!multiSelected && !result && <ThreadHoverCard thread={thread} anchor={rowElement} project={project} branch={branch} hasDraft={hasDraft} />}
          {/* The title, where it runs when that is not the project's own checkout, and what is going on in it or how long
              ago it last did something. Everything else about the thread is in the hover card. */}
          <button
            type="button"
            data-testid={testId}
            {...(result ? { id: resultId, role: 'option', 'aria-selected': active, tabIndex: -1 } : {})}
            data-unread={unread || undefined}
            aria-current={selected || undefined}
            aria-label={multiSelected ? `${title}, selected` : undefined}
            onClick={(event) => onSelect(thread, event, hit)}
            className={cn('flex w-full min-w-0 cursor-pointer flex-col justify-center rounded-lg px-2.5 text-left', hit ? 'pb-[7px] pt-1' : roomy ? projectLine ? 'pb-[9px] pt-2' : 'pb-2.5 pt-[9px]' : 'h-[30px]')}
          >
            {projectLine && (
              <span className={cn('mb-[5px] flex h-[18px] w-full min-w-0 items-center gap-2', hoverRoom)}>
                {projectIcon}
                <span data-testid={`inbox-thread-project-${thread.id}`} className="min-w-0 flex-1 truncate text-xs text-fg-muted">
                  {project?.name ?? inboxFolderLabel(inboxThreadHome(thread))}
                </span>
                {aside}
              </span>
            )}
            <span className={cn('flex w-full min-w-0 items-center gap-2', !projectLine && hoverRoom)}>
              {!projectLine && projectIcon}
              <span
                data-testid={`inbox-thread-title-${thread.id}`}
                className={cn(
                  'min-w-0 flex-1 truncate',
                  roomy ? 'text-sm leading-5' : 'text-[13px]',
                  // A thread that is read and rests steps back, so that the ones with something going on stand out.
                  selected || unread || result || showStatus ? 'text-fg' : 'text-(--title-rest)',
                  unread ? 'font-bold' : selected ? 'font-medium' : 'font-normal'
                )}
              >
                {terms ? <SearchMarks text={title} terms={terms} /> : title}
              </span>
              {hint && (
                <span className="min-w-0 max-w-[45%] shrink-[2] truncate text-[11.5px] text-fg-subtle" title={hint}>
                  <SearchMarks text={hint} terms={terms} />
                </span>
              )}
              {hitCount > 1 && (
                <span title={`${hitCount} messages`} data-testid={`inbox-search-count-${thread.id}`} className="shrink-0 rounded-full bg-fg/7 px-[5px] text-[11px] leading-4 tabular-nums text-fg-subtle">
                  {hitCount}
                </span>
              )}
              {marks}
              {!projectLine && aside}
            </span>
            {hit && (
              <span data-testid={`inbox-search-text-${thread.id}`} className={cn('search-passage mt-px line-clamp-2 w-full text-[12.5px] leading-[17.5px] [overflow-wrap:anywhere]', showProject && 'pl-6')}>
                {hit.role === 'user' && <span className="font-medium text-fg-subtle">You: </span>}
                <SearchMarks text={rowPassage(hit)} terms={terms} />
              </span>
            )}
            {/* What the thread last said. One with nothing said yet keeps the line, so that no row changes its height. */}
            {preview && (
              <span
                data-testid={`inbox-thread-preview-${thread.id}`}
                className="mt-[3px] block w-full min-w-0 truncate text-[12.5px] leading-[17px] text-fg-muted"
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
              // It lies over the row's first line, whichever that is, so that its mark is just where the state's was.
              'row-action-button absolute right-2.5 flex cursor-pointer items-center opacity-0 group-focus-within:opacity-100 group-hover:opacity-100',
              hit ? 'top-1 h-[19px]' : projectLine ? 'top-2 h-[18px]' : roomy ? 'top-[9px] h-5' : 'top-0 h-[30px]',
            )}
          >
            <RowActionMark sign={thread.archived ? 'tray' : 'park'}>{thread.archived ? 'To Inbox' : 'Park'}</RowActionMark>
          </button>
          {inboxCueActive(cueAt) && (
            <span
              key={cueAt}
              aria-hidden="true"
              data-testid={`inbox-thread-cue-${thread.id}`}
              className="inbox-cue pointer-events-none absolute inset-0 rounded-lg"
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
          </>}
          <ContextMenuSeparator />
          <ContextMenuItem destructive disabled={multiSelected && bulkPending} onSelect={() => onDelete(thread)}>
            <Trash2 />
            Delete…
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>

      {nameError && !renaming && <p role="alert" className="px-2 text-xs text-danger">{nameError}</p>}
      <ThreadRenameDialog thread={thread} rename={rename} />
    </>
  )
})

/** The Drafts section; while something is searched for, only with the drafts that have it, and not at all without any. */
function SearchableDrafts({ drafts, ...section }: ComponentProps<typeof InboxDraftsSection>): JSX.Element | null {
  const query = useInboxSearch((state) => state.query)
  const shown = visibleDrafts(drafts, null, section.folders, query)
  return shown.length > 0 ? <InboxDraftsSection drafts={shown} {...section} /> : null
}

/** `project` is the name of the project the Inbox is narrowed to, if it is. */
function emptyMessage(filter: InboxFilter, project?: string): string {
  const where = project ? ` in ${project}` : ''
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
  onSelect: (thread: InboxThread, event: MouseEvent<HTMLButtonElement>) => void
  onFork: (thread: InboxThread) => void
  onDelete: (thread: InboxThread) => void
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
  onSelect,
  onFork,
  onDelete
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
        <span>{title}</span>
        <span data-testid={`inbox-${id}-count`} className="ml-auto tabular-nums">
          {threads.length}
        </span>
        <Chevron aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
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
                  preview={false}
                  onSelect={onSelect}
                  onFork={onFork}
                  onDelete={onDelete}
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
function InboxSnoozedSection(rows: ThreadSectionRows): JSX.Element {
  const open = useInboxView((state) => state.snoozedOpen)
  const setOpen = useInboxView((state) => state.setSnoozedOpen)
  return (
    <InboxThreadSection
      id="snoozed"
      title="Snoozed"
      label="Snoozed threads"
      open={open}
      onOpenChange={setOpen}
      empty="No threads are snoozed."
      {...rows}
    />
  )
}

/**
 * The Inbox tab of the sidebar: pinned threads first, then by the last action. Memoized, so what changes around it
 * (the sidebar's width, say) does not draw it again.
 */
export const InboxPanel = memo(function InboxPanel(): JSX.Element {
  const allThreads = useWorkspace((state) => state.inboxThreads)
  // The chief of staff has a row of its own above the list.
  const threads = useMemo(() => allThreads.filter((thread) => !thread.chief), [allThreads])
  useEffect(() => useInboxChanges.getState().prune(allThreads.map((thread) => thread.id)), [allThreads])
  const selectedId = useWorkspace((state) => state.selectedInboxThreadId)
  const selectThread = useWorkspace((state) => state.selectInboxThread)
  const lock = useInboxLock()
  const now = useInboxClock()
  const forkThread = useInboxChat((state) => state.forkThread)
  const [filter, setFilter] = useState<InboxFilter>('all')
  const searching = useInboxSearching()
  const [searchParked, setSearchParked] = useState(() => getTerminalSettings().searchParkedThreads)
  useEffect(() => subscribeTerminalSettings(() => setSearchParked(getTerminalSettings().searchParkedThreads)), [])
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
  // Another search, another list: what was selected in it is let go. With the panel, the search goes too.
  useEffect(() => useInboxSearch.subscribe((state, previous) => {
    if (state.query !== previous.query) clearSelection()
  }), [])
  useEffect(() => () => useInboxSearch.getState().setQuery(''), [])
  // Ctrl+F goes to the search field from the thread list, and from the new-thread page, which has nothing else to search.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const field = searchRef.current
      if (!field || lock || event.defaultPrevented || !isShortcut(event, 'find') || document.querySelector('[role="dialog"], [role="alertdialog"]')) return
      if (useInboxView.getState().threadListHidden && !field.closest('[data-peek]')) return
      const from = document.activeElement
      const here = from?.closest('[data-testid="sidebar"]') || (selectedId === null && (!from || from === document.body || from.closest('[data-testid="inbox-new-thread"]')))
      if (!here) return
      event.preventDefault()
      event.stopPropagation()
      field.focus()
      field.select()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [lock, selectedId])
  // Read when the panel opens and whenever another thread is opened: the one left may have unsent text in its box.
  useEffect(() => {
    void loadDrafts()
  }, [loadDrafts, selectedId])
  // A new thread being written for the first time is not listed until its page is left; one taken from the list stays in it.
  const onNewThread = selectedId === null && !page.opened
  const projectDrafts = draftsInProject(drafts, project, folders)
  const listedDrafts = visibleDrafts(projectDrafts, onNewThread ? page.id : null, folders)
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
    ? visibleInboxThreads(projectThreads.filter(inRunning), 'any')
    : visibleInboxThreads(projectThreads, filter)
  const workingGroup = useInboxView((state) => state.workingGroup)
  const groups = inboxThreadGroups(visible, workingGroup, now)
  // Pinned threads need no heading, their rows are marked; Recent has one only to end the Working group above it.
  const hasWorking = groups.some((group) => group.id === 'working')
  const olderOpen = useInboxView((state) => state.olderOpen)
  const setOlderOpen = useInboxView((state) => state.setOlderOpen)
  // Older folds up, unless the list was narrowed to find something or has nothing else to show.
  const olderFolds = filter === 'all' && !narrowed && groups.length > 1
  // What a search can find: the same, and with nothing narrowed the snoozed threads and, if wanted, the parked ones too.
  const searchable = !searching ? visible : narrowed || filter !== 'all' ? visible : projectThreads.filter((thread) => searchParked || !thread.archived)
  // A project's icon only tells rows apart when more than one project is in view, among the threads and the drafts.
  const showProject = !project && new Set([
    ...searchable.map((thread) => inboxThreadFolder(thread, folders)?.id ?? `gone:${inboxThreadHome(thread)}`),
    ...listedDrafts.map((draft) => draftProject(draft, folders)?.id ?? `gone:${draft.folderId}`),
  ]).size > 1
  const previews = useInboxView((state) => state.previews)
  // While the preview line is on, the roomy rows' threads that have no preview yet have theirs read, each once per run of
  // MDE. (App tells the main process whether the line is on at all.)
  const missingPreviews = previews
    ? groups.filter((group) => group.id !== 'older').flatMap((group) => group.threads)
      .filter((thread) => thread.preview === undefined).slice(0, 200).map((thread) => thread.id).join(' ')
    : ''
  useEffect(() => {
    if (missingPreviews) void window.api.inbox.previews({ enabled: true, ids: missingPreviews.split(' ') }).catch(() => undefined)
  }, [missingPreviews])
  const snoozed = snoozedInboxThreads(projectThreads)
  const selectedThreads = threads.filter((thread) => selectedIds.has(thread.id))
  /** The threads the dialog asks about deleting, or null while it is closed. */
  const [deleting, setDeleting] = useState<InboxThread[] | null>(null)
  const clearSelection = (): void => { setSelectedIds((current) => (current.size > 0 ? new Set() : current)); setBulkError(null) }
  const openThread = (thread: InboxThread, hit?: ChatSearchHit): void => {
    clearSelection()
    selectThread(thread.id)
    if (hit) useInboxFind.getState().ask({ threadId: thread.id, query: findQuery(useInboxSearch.getState().query, hit), messageId: hit.messageId })
  }
  const selectRow = (thread: InboxThread, event: MouseEvent<HTMLButtonElement>, hit?: ChatSearchHit): void => {
    if (bulkPending) return
    if (event.ctrlKey || event.metaKey) {
      setSelectedIds((previous) => {
        const next = new Set(previous)
        if (previous.size === 0 && selectedId && selectedId !== thread.id && (searching ? searchable : [...visible, ...snoozed]).some((item) => item.id === selectedId)) next.add(selectedId)
        if (next.has(thread.id)) next.delete(thread.id)
        else next.add(thread.id)
        return next
      })
      setBulkError(null)
    } else {
      openThread(thread, hit)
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
  const askDelete = (thread: InboxThread): void => setDeleting(selectedIds.has(thread.id) ? selectedThreads : [thread])
  const actions = useRef({ runBulk, updateSelected, selectRow, openThread, startFork, askDelete })
  actions.current = { runBulk, updateSelected, selectRow, openThread, startFork, askDelete }
  const rowHandlers = useMemo(() => ({
    onBulk: (action: BulkAction, value: boolean) => void actions.current.runBulk(action, value),
    onBulkSnooze: (until: number | null) => void actions.current.updateSelected((thread) => useWorkspace.getState().setInboxThreadSnoozed(thread.id, until)),
    onSelect: (thread: InboxThread, event: MouseEvent<HTMLButtonElement>, hit?: ChatSearchHit) => actions.current.selectRow(thread, event, hit),
    onOpen: (thread: InboxThread, hit?: ChatSearchHit) => actions.current.openThread(thread, hit),
    onFork: (thread: InboxThread) => actions.current.startFork(thread),
    onDelete: (thread: InboxThread) => actions.current.askDelete(thread),
  }), [])
  const sectionRows = {
    selectedId,
    selectedIds,
    bulkPending,
    ...rowHandlers,
    now,
    forking: fork.pending,
    showProject,
  }

  const groupRow = (thread: InboxThread, roomy: boolean): JSX.Element => (
    <InboxThreadRow
      key={thread.id}
      thread={thread}
      selected={thread.id === selectedId}
      multiSelected={selectedIds.has(thread.id)}
      bulkPending={bulkPending}
      onBulk={rowHandlers.onBulk}
      onBulkSnooze={rowHandlers.onBulkSnooze}
      now={now}
      forking={fork.pending}
      showProject={showProject}
      roomy={roomy}
      preview={previews && roomy}
      onSelect={rowHandlers.onSelect}
      onFork={rowHandlers.onFork}
      onDelete={rowHandlers.onDelete}
    />
  )

  const renderResult = (thread: InboxThread, { id, ...row }: SearchRow): JSX.Element => (
    <InboxThreadRow
      key={id}
      thread={thread}
      selected={thread.id === selectedId}
      multiSelected={selectedIds.has(thread.id)}
      bulkPending={bulkPending}
      onBulk={rowHandlers.onBulk}
      onBulkSnooze={rowHandlers.onBulkSnooze}
      now={now}
      forking={fork.pending}
      showProject={showProject}
      preview={false}
      onSelect={rowHandlers.onSelect}
      onFork={rowHandlers.onFork}
      onDelete={rowHandlers.onDelete}
      resultId={id}
      {...row}
    />
  )

  if (lock) return <InboxLockedNotice compact />

  return (
    <div className="flex h-full min-h-0 flex-col gap-1.5">
      <InboxToolbar
        newThreadActive={onNewThread}
        // From a thread this opens the blank page; on the page itself it sets aside what is typed there.
        onNewThread={() => (selectedId === null ? void startFresh() : selectThread(null))}
        searchRef={searchRef}
        filter={filter}
        onFilterChange={(value) => { clearSelection(); setFilter(value); setOnlyRunning(false) }}
        summaries={projectSummaries}
        project={project}
        total={threads.filter(inboxThreadListed).length}
        unread={countUnreadInboxThreads(threads)}
        onProjectChange={(value) => { clearSelection(); setProjectFilter(value) }}
      />
      <InboxChiefRow threads={allThreads} now={now} />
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
      {/* The results lie over the list, which stays laid out under them without being drawn: clearing the search brings it
          back at once and where it was, however many threads it has. */}
      <div className={cn('relative min-h-16 flex-1', searching && 'last:-mb-2')}>
        <div
          aria-hidden={searching || undefined}
          className={cn('inbox-thread-list h-full overflow-y-auto', searching && '[content-visibility:hidden]', threadListHovered && 'inbox-thread-list-hovered')}
          data-testid="inbox-thread-list"
          onPointerEnter={() => setThreadListHovered(true)}
          onPointerLeave={() => setThreadListHovered(false)}
        >
          {visible.length === 0 ? (
            <div className="px-2 py-1 text-xs text-fg-subtle">
              <p>{narrowed ? 'No thread uses a running sandbox.' : emptyMessage(filter, project?.name)}</p>
              {projectThreads.length === 0 && (
                <p className="mt-1">
                  Start one with New thread.
                </p>
              )}
            </div>
          ) : (
            groups.map((group, index) => {
              const older = group.id === 'older'
              const folds = older && olderFolds
              // Folded, it still shows what must stay in sight: the open thread, the selected ones, and any that is unread
              // or needs the person.
              const shown = folds && !olderOpen
                ? group.threads.filter((thread) => thread.id === selectedId || selectedIds.has(thread.id) || isInboxThreadUnread(thread) || inboxThreadNeedsYou(thread))
                : group.threads
              const Chevron = olderOpen ? ChevronDown : ChevronRight
              return (
                <div key={group.id} role="group" aria-label={group.label} data-testid={`inbox-group-${group.id}`} className={older ? 'pb-1' : 'pb-[3px]'}>
                  {folds ? (
                    <button
                      type="button"
                      data-testid={`inbox-group-${group.id}-header`}
                      aria-expanded={olderOpen}
                      onClick={() => setOlderOpen(!olderOpen)}
                      className={cn(SECTION_HEADER, 'mb-px mt-1.5')}
                    >
                      {group.label}
                      <span className="ml-auto tabular-nums">{group.threads.length}</span>
                      <Chevron aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                    </button>
                  ) : (older || hasWorking) && group.id !== 'pinned' && (
                    <div
                      aria-hidden="true"
                      data-testid={`inbox-group-${group.id}-header`}
                      className={cn('flex items-center gap-1.5 px-[11px] pb-1.5 text-[11.5px] font-medium text-fg-subtle', index === 0 ? 'pt-1' : 'pt-4')}
                    >
                      {group.label}
                      {group.threads.length > 1 && <span className="font-normal opacity-80">{group.threads.length}</span>}
                    </div>
                  )}
                  <div className={cn('flex flex-col', older ? 'gap-px' : 'gap-[3px]')}>{shown.map((thread) => groupRow(thread, !older))}</div>
                </div>
              )
            })
          )}
          {narrowed && (
            <ThreadlessSandboxes sandboxes={runningSandboxes.filter((item) => !threads.some((thread) => thread.target.kind === 'sandbox' && thread.target.sandbox === item.sandboxId))} />
          )}
        </div>
        {searching && (
          <InboxSearchResults
            fieldRef={searchRef}
            threads={searchable}
            only={narrowed || filter !== 'all' || project !== null}
            includeParked={narrowed || filter === 'archived' || searchParked}
            folders={folders}
            place={project?.name}
            renderRow={renderResult}
            onOpen={rowHandlers.onOpen}
          />
        )}
      </div>
      {!narrowed && listedDrafts.length > 0 && (
        <SearchableDrafts
          drafts={listedDrafts}
          folders={folders}
          selectedId={selectedId === null && page.opened ? page.id : null}
          now={now}
          showProject={showProject}
          onOpen={openDraft}
        />
      )}
      {!narrowed && !searching && snoozed.length > 0 && <InboxSnoozedSection threads={snoozed} {...sectionRows} />}
      {deleting && <DeleteThreadsDialog threads={deleting} onClose={() => setDeleting(null)} />}
    </div>
  )
})
