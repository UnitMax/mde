import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import {
  AlarmClock,
  AlarmClockOff,
  Check,
  ArrowLeft,
  ArrowRight,
  Bot,
  Box,
  CalendarClock,
  ChevronDown,
  ChevronRight,
  Code,
  Copy,
  FolderGit2,
  FolderOpen,
  FolderX,
  GitBranch,
  GitFork,
  Image as ImageIcon,
  Inbox,
  LoaderCircle,
  MonitorSmartphone,
  PenLine,
  Pin,
  PinOff,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  SquareParking,
  Split,
  Wrench,
  type LucideIcon,
} from 'lucide-react'
import type { InboxThread } from '@shared/types'
import { InboxStatusBadge } from '@/components/InboxPanel'
import { ChatViewMenu } from '@/components/inbox/ChatViewMenu'
import { InboxProjectsDialog } from '@/components/inbox/InboxProjectsDialog'
import { HeaderPeek } from '@/components/inbox/HeaderPeek'
import { ForkLineageDialog, useForkLineageCount } from '@/components/inbox/ForkLineageDialog'
import { InboxSavedPermissions } from '@/components/inbox/InboxSavedPermissions'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { useSavedPermissionCount } from '@/store/inbox-saved-permissions'
import { ProjectIcon } from '@/components/inbox/ProjectIcon'
import { ThreadListToggle } from '@/components/inbox/ThreadListToggle'
import { useOpenFolder } from '@/components/OpenFolderMenu'
import { Button } from '@/components/ui/button'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from '@/components/ui/context-menu'
import { DropdownMenu, DropdownMenuContent, DropdownMenuHint, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { ipcErrorMessage } from '@/lib/ipc-error'
import {
  inboxFolderLabel,
  inboxSnoozeOptions,
  inboxThreadFolder,
  inboxThreadHome,
  isInboxThreadSnoozed,
  sessionAge,
  sessionDate,
} from '@/lib/inbox'
import { worktreeKey } from '@/lib/inbox-worktrees'
import { subagentTally } from '@/lib/subagent-list'
import { threadImages } from '@/lib/chat-images'
import { toolTally } from '@/lib/tool-review'
import { notifyActionError, openThreadFromToast, threadDisplayTitle } from '@/lib/toasts'
import { cn } from '@/lib/utils'
import { useInboxAutomations } from '@/store/inbox-automations'
import { inboxChangesKey, useInboxChanges } from '@/store/inbox-changes'
import { optionsKey, useInboxChat } from '@/store/inbox-chat'
import { useInboxFind } from '@/store/inbox-find'
import { useInboxHistory, useInboxHistoryAvailable } from '@/store/inbox-history'
import { SlashCommandIcon } from '@/components/inbox/SlashCommandIcon'
import { sideChatList } from '@/lib/side-chats'
import { panelSqueezedOut, useInboxRoom } from '@/store/inbox-room'
import { hideSideChats, useSideChats } from '@/store/side-chats'
import { useInboxView, type InboxPinnableView } from '@/store/inbox-view'
import { useUnreportedSubagents } from '@/store/subagent-unreported'
import { useWorkspace } from '@/store/workspace'
import { useShortcutLabel } from '@/store/shortcuts'

/** How much room the floating header takes at the top of the conversation; the transcript starts below it. */
export const THREAD_HEADER_SPACE = '3.25rem'

const ICON = 'h-3.5 w-3.5 shrink-0'

/**
 * The thread's state drawn around its project icon: a turning arc while it works, a full ring in the state's color
 * (the same as its status mark's) where the person is wanted or it failed, nothing once it is done. The label beside the title says it in words.
 */
function StatusRing({ thread, children }: { thread: InboxThread; children: ReactNode }): JSX.Element {
  const tone = thread.status === 'working' ? 'working'
    : thread.status === 'attention' ? 'attention'
      : thread.status === 'error' ? 'error'
        : thread.woke ? 'woke' : null
  return (
    <span className="thread-ring relative flex h-[1.625rem] w-[1.625rem] shrink-0 items-center justify-center" data-ring={tone ?? undefined} data-testid="inbox-thread-ring">
      {tone && (
        <svg aria-hidden="true" viewBox="0 0 26 26" className={cn('absolute inset-0', tone === 'working' && 'animate-spin [animation-duration:1.6s] motion-reduce:animate-none')}>
          {tone === 'working' && <circle cx="13" cy="13" r="11.75" fill="none" strokeWidth="1.5" className="stroke-line" />}
          <circle
            cx="13"
            cy="13"
            r="11.75"
            fill="none"
            strokeWidth="1.75"
            strokeLinecap="round"
            className="thread-ring-arc"
            {...(tone === 'working' ? { strokeDasharray: '22 100', transform: 'rotate(-90 13 13)' } : {})}
          />
        </svg>
      )}
      {children}
    </span>
  )
}

/** The small mark on the icon's corner: how the thread came to be, or where it runs when that is unusual. */
function originBadge(thread: InboxThread): { icon: LucideIcon; label: string } | null {
  if (thread.worktreeRemovedAt !== undefined) return { icon: FolderX, label: 'Its worktree was deleted' }
  if (thread.target.kind === 'sandbox') return { icon: Box, label: 'Runs in a sandbox' }
  if (thread.automationId) return { icon: CalendarClock, label: 'Started by an automation' }
  if (thread.spawnedBy) return { icon: Bot, label: 'Started by an agent' }
  if (thread.forkedFrom) return { icon: GitFork, label: 'Forked from another thread' }
  return null
}

/**
 * Back and Forward through the threads opened in the Inbox, and in a subagent's view up its trail and down it again
 * (`backTitle` then names where Back goes).
 */
export function HistoryButtons({ backTitle }: { backTitle?: string }): JSX.Element {
  const available = useInboxHistoryAvailable()
  const back = useShortcutLabel('back')
  const forward = useShortcutLabel('forward')
  return (
    <span className="flex items-center @max-[34rem]/thread:hidden">
      <Button
        variant="ghost"
        size="icon"
        aria-label="Back"
        title={backTitle ? `${backTitle} (Esc${back.text && `, ${back.text}`})` : `Back to the thread opened before${back.hint}`}
        data-testid="inbox-history-back"
        disabled={!available.back}
        className="text-fg-subtle hover:text-fg disabled:opacity-35"
        onClick={() => useInboxHistory.getState().goBack()}
      >
        <ArrowLeft className="h-4 w-4" />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        aria-label="Forward"
        title={`Forward${forward.hint}`}
        data-testid="inbox-history-forward"
        disabled={!available.forward}
        className="text-fg-subtle hover:text-fg disabled:opacity-35"
        onClick={() => useInboxHistory.getState().goForward()}
      >
        <ArrowRight className="h-4 w-4" />
      </Button>
    </span>
  )
}

/**
 * What a count in the header opens: the peek card under it, or, once the view is pinned into the right-hand sidebar,
 * that view there. Pressed again, it closes the peek, or hides the sidebar showing it.
 */
function useCountTarget(view: InboxPinnableView): { shown: boolean; toggle: () => void } {
  const pinned = useInboxView((state) => state.pinned.includes(view))
  const peek = useInboxView((state) => state.peek)
  const tab = useInboxChanges((state) => state.tab)
  const collapsed = useWorkspace((state) => state.fileTreeCollapsed)
  const shown = pinned ? !collapsed && tab === view : peek === view
  const toggle = (): void => {
    if (!pinned) {
      useInboxView.getState().setPeek(shown ? null : view)
      return
    }
    if (shown) {
      useWorkspace.getState().toggleFileTree()
      return
    }
    useInboxChanges.getState().setTab(view)
    if (useWorkspace.getState().fileTreeCollapsed) useWorkspace.getState().toggleFileTree()
  }
  return { shown, toggle }
}

const COUNT_BUTTON = 'flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs font-semibold tabular-nums transition-colors hover:bg-hover'

/** The thread's changes, opening them in a peek (or in the right-hand sidebar, pinned there). */
function ChangesButton({ threadId }: { threadId: string }): JSX.Element | null {
  const changes = useInboxChanges((state) => state.entries[inboxChangesKey(threadId)]?.value)
  const { shown, toggle } = useCountTarget('changes')
  if (!changes?.available || changes.fileCount === 0) return null
  const files = `${changes.fileCount} ${changes.fileCount === 1 ? 'file' : 'files'}`
  return (
    <button
      type="button"
      data-testid="inbox-thread-changes"
      data-peek-anchor="changes"
      aria-pressed={shown}
      aria-label={`Changes: ${files}, ${changes.additions} lines added, ${changes.deletions} removed`}
      title={`${files} changed. ${shown ? 'Hide' : 'Show'} the changes.`}
      onClick={toggle}
      className={cn(COUNT_BUTTON, shown && 'bg-active hover:bg-active')}
    >
      <span className="text-ok">+{compactCount(changes.additions)}</span>
      <span className="text-danger @max-[40rem]/thread:hidden">−{compactCount(changes.deletions)}</span>
    </button>
  )
}

/** How many tools the agent called in the thread, opening the list of them in a peek (or pinned, in the sidebar). */
function ToolsButton({ threadId }: { threadId: string }): JSX.Element | null {
  const messages = useInboxChat((state) => state.threads[threadId]?.messages)
  const tally = useMemo(() => toolTally(messages ?? []), [messages])
  const { shown, toggle } = useCountTarget('tools')
  if (tally.all === 0) return null
  const calls = `${tally.all} tool ${tally.all === 1 ? 'call' : 'calls'}`
  const detail = `${calls}: ${tally.actions} commands and MCP calls${tally.failed > 0 ? `, ${tally.failed} failed` : ''}`
  return (
    <button
      type="button"
      data-testid="inbox-thread-tools-count"
      data-peek-anchor="tools"
      aria-pressed={shown}
      aria-label={detail}
      title={`${detail}. ${shown ? 'Hide' : 'Show'} the tool calls.`}
      onClick={toggle}
      className={cn(COUNT_BUTTON, 'font-medium text-fg-muted hover:text-fg', shown && 'bg-active text-fg hover:bg-active')}
    >
      <Wrench aria-hidden className="h-3.5 w-3.5" />
      {compactCount(tally.all)}
      {tally.failed > 0 && <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-danger" />}
    </button>
  )
}

/**
 * How many subagents the agent started in the thread, opening the list of them in a peek (or pinned, in the sidebar).
 * While one works its mark spins, so work going on out of sight shows from anywhere in the thread.
 */
function SubagentsButton({ threadId }: { threadId: string }): JSX.Element | null {
  const messages = useInboxChat((state) => state.threads[threadId]?.messages)
  const unreported = useUnreportedSubagents(threadId)
  const tally = useMemo(() => subagentTally(messages ?? [], unreported), [messages, unreported])
  const { shown, toggle } = useCountTarget('subagents')
  if (tally.all === 0) return null
  const count = `${tally.all} ${tally.all === 1 ? 'subagent' : 'subagents'}`
  const detail = `${count}${tally.active > 0 ? `, ${tally.active} working` : ''}${tally.failed > 0 ? `, ${tally.failed} failed` : ''}`
  return (
    <button
      type="button"
      data-testid="inbox-thread-subagents-count"
      data-peek-anchor="subagents"
      data-active={tally.active > 0 ? '' : undefined}
      aria-pressed={shown}
      aria-label={detail}
      title={`${detail}. ${shown ? 'Hide' : 'Show'} the subagents.`}
      onClick={toggle}
      className={cn(COUNT_BUTTON, 'font-medium text-fg-muted hover:text-fg', shown && 'bg-active text-fg hover:bg-active')}
    >
      {tally.active > 0
        ? <LoaderCircle aria-hidden className="h-3.5 w-3.5 animate-spin text-accent motion-reduce:animate-none" />
        : <Split aria-hidden className="h-3.5 w-3.5" />}
      {compactCount(tally.all)}
      {tally.failed > 0 && <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-danger" />}
    </button>
  )
}

/** How many pictures the thread has, opening them in a peek (or pinned, in the sidebar). */
function ImagesButton({ threadId, directory }: { threadId: string; directory: string | null }): JSX.Element | null {
  const messages = useInboxChat((state) => state.threads[threadId]?.messages)
  // As many as the peek lists, which knows the folder.
  const count = useMemo(() => threadImages(messages ?? [], { threadId, directory }).length, [messages, threadId, directory])
  const { shown, toggle } = useCountTarget('images')
  if (count === 0) return null
  const detail = `${count} ${count === 1 ? 'image' : 'images'}`
  return (
    <button
      type="button"
      data-testid="inbox-thread-images-count"
      data-peek-anchor="images"
      aria-pressed={shown}
      aria-label={detail}
      title={`${detail}. ${shown ? 'Hide' : 'Show'} the images.`}
      onClick={toggle}
      className={cn(COUNT_BUTTON, 'font-medium text-fg-muted hover:text-fg', shown && 'bg-active text-fg hover:bg-active')}
    >
      <ImageIcon aria-hidden className="h-3.5 w-3.5" />
      {compactCount(count)}
    </button>
  )
}

/** The line between the counts and the tools, while there is a count. */
/** How many side chats the thread has, opening them in the right-hand sidebar; pressed again, it puts them away. */
function SideChatsButton({ threadId }: { threadId: string }): JSX.Element | null {
  const state = useSideChats((store) => store.threads[threadId])
  const count = useMemo(() => (state ? sideChatList(state.turns, state.asking).length : 0), [state])
  const onTab = useInboxChanges((store) => store.tab === 'side')
  const collapsed = useWorkspace((store) => store.fileTreeCollapsed)
  const squeezed = useInboxRoom(panelSqueezedOut)
  const shown = onTab && !collapsed && !squeezed
  if (count === 0) return null
  const label = `${count} side ${count === 1 ? 'chat' : 'chats'}`
  return (
    <button
      type="button"
      data-testid="inbox-thread-side-chats"
      aria-pressed={shown}
      aria-label={label}
      title={`${label} (/btw). ${shown ? 'Hide' : 'Show'} them.`}
      onClick={() => shown ? hideSideChats() : useSideChats.getState().show(threadId)}
      className={cn(COUNT_BUTTON, 'font-medium text-fg-muted hover:text-fg', shown && 'bg-active text-fg hover:bg-active')}
    >
      <SlashCommandIcon name="btw" className={cn('h-3.5 w-3.5', state!.unseen.length > 0 && 'text-accent')} />
      {count}
    </button>
  )
}

function CountsSeparator({ threadId }: { threadId: string }): JSX.Element | null {
  const sideChats = useSideChats((store) => { const state = store.threads[threadId]; return Boolean(state && (state.turns.length > 0 || Object.keys(state.asking).length > 0)) })
  const changes = useInboxChanges((state) => state.entries[inboxChangesKey(threadId)]?.value)
  const calls = useInboxChat((state) => state.threads[threadId]?.messages.some((message) => message.kind === 'assistant' && message.parts.some((part) => part.kind === 'tool')))
  const pictures = useInboxChat((state) => state.threads[threadId]?.messages.some((message) => message.kind === 'user' && message.attachments?.some((file) => file.mime.startsWith('image/'))))
  if (!(changes?.available && changes.fileCount > 0) && !calls && !pictures && !sideChats) return null
  return <span aria-hidden="true" className="mx-0.5 h-4 w-px shrink-0 bg-line" />
}

/** 26026 as "26,026", and past 99,999 as "126k", so the count keeps its size. */
function compactCount(value: number): string {
  return value >= 100_000 ? `${Math.round(value / 1000)}k` : value.toLocaleString('en-US')
}

/** Opens the folder in the file manager; where MDE can hand it to VS Code, a chevron beside it adds that choice. */
export function OpenButton({ thread }: { thread: InboxThread }): JSX.Element {
  const wsl = thread.target.kind === 'wsl' ? thread.target.distro : undefined
  const kind = thread.target.kind === 'wsl' ? 'wsl' : 'native'
  const { canOpenInVsCode, openInVsCode, reveal } = useOpenFolder(thread.id, kind, wsl)
  return (
    <span className="flex shrink-0 items-center" data-testid="open-folder-menu">
      <span aria-hidden="true" className="mx-0.5 h-4 w-px shrink-0 bg-line" />
      <Button
        variant="ghost"
        size="sm"
        className={cn('h-7 gap-1.5 px-2 text-fg-muted hover:text-fg', canOpenInVsCode && 'rounded-r-none pr-1.5')}
        onClick={reveal}
        title="Open the folder in File Explorer"
        aria-label="Open folder in File Explorer"
      >
        <FolderOpen className="h-3.5 w-3.5" />
        <span className="@max-[44rem]/thread:hidden">Open</span>
      </Button>
      {canOpenInVsCode && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="w-5 rounded-l-none text-fg-subtle" aria-label="More ways to open the folder" title="More ways to open the folder">
              <ChevronDown className="h-3 w-3" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={reveal}>
              <FolderOpen />
              Open folder in File Explorer
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={openInVsCode}>
              <Code />
              Open folder in VS Code
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </span>
  )
}

/**
 * The open thread's header, drawn over the top of the conversation, which fades out beneath it. Left: the thread
 * list's button and Back/Forward. Middle: the capsule, the project icon ringed with the thread's state, its title and
 * the state in words; it opens the inspector, which holds everything about the thread and everything done to it.
 * Right: one cluster of tools (the changes, find, the layout, open the folder) and the right-hand sidebar's button.
 */
export function ThreadHeader({ thread }: { thread: InboxThread }): JSX.Element {
  const regeneration = useInboxChat((state) => state.titleRegenerations[thread.id])
  const regenerateTitle = useInboxChat((state) => state.regenerateTitle)
  const project = useInboxChat((state) => inboxThreadFolder(thread, state.folders))
  const capsule = useRef<HTMLButtonElement>(null)
  const [inspecting, setInspecting] = useState<{ rename: boolean } | null>(null)
  const removed = thread.worktreeRemovedAt !== undefined
  const title = thread.customTitle ?? thread.title
  const pendingTitle = regeneration?.pending === true
  const badge = originBadge(thread)

  // The changes count stays current while the thread is open.
  useEffect(() => {
    if (!removed) return useInboxChanges.getState().watch(thread.id)
  }, [thread.id, removed])
  // Another thread opened in this place closes the inspector and the peek of the one before.
  useEffect(() => {
    setInspecting(null)
    useInboxView.getState().setPeek(null)
  }, [thread.id])

  const find = (): void => useInboxFind.getState().ask({ threadId: thread.id, query: '' })

  return (
    <header
      className="thread-header @container/thread pointer-events-none absolute inset-x-0 top-0 z-30 grid grid-cols-[minmax(max-content,1fr)_minmax(0,auto)_minmax(max-content,1fr)] items-center gap-2 pb-2 pl-[calc(0.75rem+var(--lights-inset))] pr-[calc(0.75rem+var(--controls-inset))]"
      style={{ height: THREAD_HEADER_SPACE }}
      data-testid="inbox-thread-view"
    >
      <div className="pointer-events-auto flex min-w-0 items-center gap-0.5 justify-self-start">
        <ThreadListToggle className="-mr-0.5" />
        <HistoryButtons />
      </div>

      {/* The title is where people reach to change it: right-click gives the title actions. */}
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <button
            ref={capsule}
            type="button"
            data-testid="inbox-thread-capsule"
            data-state={inspecting ? 'open' : 'closed'}
            data-status={thread.status}
            aria-haspopup="dialog"
            aria-expanded={inspecting !== null}
            title={`${title}\nLast activity ${sessionAge(thread.lastActivityAt, Date.now()).toLowerCase()} · ${sessionDate(thread.lastActivityAt)}`}
            // The second click of a double-click is the double-click's: it asks for the name instead of closing.
            onClick={(event) => { if (event.detail < 2) setInspecting((open) => (open ? null : { rename: false })) }}
            onDoubleClick={() => setInspecting({ rename: true })}
            className="thread-capsule soft-card pointer-events-auto flex h-9 min-w-0 max-w-[min(40rem,100%)] items-center gap-2 justify-self-center rounded-full border bg-elevated py-0 pl-1.5 pr-3 text-left transition-colors hover:bg-hover data-[state=open]:bg-hover"
          >
            <StatusRing thread={thread}>
              {thread.chief ? <Bot aria-hidden className="h-4 w-4 text-accent" /> : <ProjectIcon icon={project?.icon} name={project?.name} size="md" testId="inbox-thread-project-icon" />}
              {badge && (
                <span
                  title={badge.label}
                  data-testid="inbox-thread-origin-badge"
                  className="absolute -bottom-0.5 -right-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-elevated text-fg-muted ring-1 ring-line"
                >
                  <badge.icon aria-hidden className="h-2.5 w-2.5" strokeWidth={2.5} />
                </span>
              )}
            </StatusRing>
            <h2 className="min-w-0 truncate text-[13.5px] font-semibold text-fg" data-testid="inbox-thread-title">
              {title}
            </h2>
            {pendingTitle && (
              <span role="status" aria-label="Regenerating title" title="Regenerating the title…" className="shrink-0 text-fg-subtle">
                <LoaderCircle aria-hidden className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />
              </span>
            )}
            <span className="flex shrink-0 @max-[40rem]/thread:hidden">
              <InboxStatusBadge thread={thread} hideDone plain />
            </span>
            <ChevronDown aria-hidden className="h-3 w-3 shrink-0 text-fg-subtle" />
          </button>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem data-testid="thread-title-regenerate" disabled={pendingTitle} onSelect={() => void regenerateTitle(thread.id)}>
            <RefreshCw />
            Regenerate title
          </ContextMenuItem>
          <ContextMenuItem data-testid="thread-title-rename" onSelect={() => setInspecting({ rename: true })}>
            <PenLine />
            Rename
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>

      <div className="pointer-events-auto relative flex min-w-0 items-center gap-1.5 justify-self-end">
        <div className="soft-card flex h-[2.125rem] shrink-0 items-center rounded-[10px] border bg-elevated px-[3px]" data-testid="inbox-thread-tools">
          <ChangesButton threadId={thread.id} />
          <ToolsButton threadId={thread.id} />
          <SubagentsButton threadId={thread.id} />
          <ImagesButton threadId={thread.id} directory={thread.worktreeRemovedAt !== undefined ? null : thread.directory} />
          <SideChatsButton threadId={thread.id} />
          <CountsSeparator threadId={thread.id} />
          <Button variant="ghost" size="icon" aria-label="Find in the thread" title="Find in the thread" data-testid="inbox-thread-find" className="text-fg-muted" onClick={find}>
            <Search className="h-3.5 w-3.5" />
          </Button>
          <ChatViewMenu />
          {!removed && thread.target.kind !== 'sandbox' && <OpenButton thread={thread} />}
        </div>
        <HeaderPeek thread={thread} />
      </div>

      <ThreadInspector
        thread={thread}
        open={inspecting !== null}
        rename={inspecting?.rename === true}
        anchor={capsule}
        onClose={() => setInspecting(null)}
      />
    </header>
  )
}

/** Where the inspector sits: under the capsule, centred on it, kept inside the window. */
function useInspectorPlace(open: boolean, anchor: React.RefObject<HTMLElement | null>, width: number): CSSProperties | null {
  const [place, setPlace] = useState<CSSProperties | null>(null)
  const measure = useCallback(() => {
    const rect = anchor.current?.getBoundingClientRect()
    if (!rect) return
    const room = window.innerWidth
    const wide = Math.min(width, room - 24)
    const left = Math.min(Math.max(12, rect.left + rect.width / 2 - wide / 2), room - wide - 12)
    setPlace({ top: rect.bottom + 8, left, width: wide, maxHeight: `calc(100vh - ${rect.bottom + 20}px)` })
  }, [anchor, width])
  useLayoutEffect(() => {
    if (!open) return
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [open, measure])
  return place
}

interface FactAction {
  /** What the row does, shown at its end: "Copy", "Graph". */
  label: string
  icon?: LucideIcon
  title: string
  testId?: string
  onClick: () => void
}

const FACT_ROW = 'col-span-2 grid min-h-8 grid-cols-subgrid items-center rounded-lg text-left'

/**
 * One fact about the thread: its name on the left, the value on the right. A fact with something to do (copy the
 * folder, open the Git graph, manage the project) is one button across the whole row, saying what it does at its end.
 */
function Fact({ label, testId, title, action, children }: {
  label: string
  testId?: string
  title?: string
  action?: FactAction
  children: ReactNode
}): JSX.Element {
  const name = <span className="pl-2 text-fg-subtle">{label}</span>
  const value = <span className="flex min-w-0 items-center gap-1.5 pr-2" data-testid={testId} title={title}>{children}{action && (
    <span className="ml-auto flex shrink-0 items-center gap-1 pl-2 text-[11.5px] text-fg-subtle transition-colors group-hover/fact:text-fg">
      {action.icon && <action.icon aria-hidden className="h-3 w-3" />}
      {action.label}
      {!action.icon && <ChevronRight aria-hidden className="h-3 w-3" />}
    </span>
  )}</span>
  if (!action) return <div className={FACT_ROW}>{name}{value}</div>
  return (
    <button
      type="button"
      title={action.title}
      data-testid={action.testId}
      onClick={action.onClick}
      className={cn(FACT_ROW, 'group/fact transition-colors hover:bg-hover focus-visible:bg-hover focus-visible:outline-none')}
    >
      {name}
      {value}
    </button>
  )
}

/** A big square action at the foot of the inspector. */
function Action({ icon: Icon, label, testId, disabled, onClick }: { icon: LucideIcon; label: string; testId: string; disabled?: boolean; onClick?: () => void }): JSX.Element {
  return (
    <button
      type="button"
      data-testid={testId}
      disabled={disabled}
      onClick={onClick}
      className="flex flex-col items-center gap-1 rounded-lg border border-line bg-bg py-2 text-[11.5px] text-fg-muted transition-colors hover:bg-hover hover:text-fg disabled:pointer-events-none disabled:opacity-45"
    >
      <Icon aria-hidden className="h-4 w-4 text-fg" />
      {label}
    </button>
  )
}

/** A link to another thread from the origin line, or plain words when that thread is gone. */
function ThreadLink({ id, missing, onOpen }: { id: string | undefined; missing: string; onOpen: () => void }): JSX.Element {
  const other = useWorkspace((state) => (id ? state.inboxThreads.find((item) => item.id === id) : undefined))
  const select = useWorkspace((state) => state.selectInboxThread)
  if (!other) return <span className="min-w-0 truncate text-fg-muted">{missing}</span>
  return (
    <button
      type="button"
      className="min-w-0 truncate text-left text-fg underline decoration-line-strong underline-offset-[3px] hover:decoration-fg"
      onClick={() => {
        onOpen()
        select(other.id)
      }}
    >
      {other.customTitle ?? other.title}
    </button>
  )
}

/**
 * Everything about the open thread in one card under its capsule: the title to rename (or regenerate), how it is
 * going, the facts (project, folder, branch or worktree or sandbox, where it runs, the model, where it came from) with
 * what can be done with each, then Fork, Pin, Snooze and Park, and opening its folder.
 */
function ThreadInspector({
  thread,
  open,
  rename,
  anchor,
  onClose,
}: {
  thread: InboxThread
  open: boolean
  rename: boolean
  anchor: React.RefObject<HTMLButtonElement | null>
  onClose: () => void
}): JSX.Element {
  const place = useInspectorPlace(open, anchor, 440)
  const project = useInboxChat((state) => inboxThreadFolder(thread, state.folders))
  const regeneration = useInboxChat((state) => state.titleRegenerations[thread.id])
  const regenerateTitle = useInboxChat((state) => state.regenerateTitle)
  const forkThread = useInboxChat((state) => state.forkThread)
  const checkout = useInboxChanges((state) => state.entries[inboxChangesKey(thread.id)]?.value)
  const setCustomTitle = useWorkspace((state) => state.setInboxThreadCustomTitle)
  const setPinned = useWorkspace((state) => state.setInboxThreadPinned)
  const setArchived = useWorkspace((state) => state.setInboxThreadArchived)
  const setSnoozed = useWorkspace((state) => state.setInboxThreadSnoozed)
  const automationExists = useInboxAutomations((state) => state.automations.some((item) => item.id === thread.automationId))
  const openAutomation = useInboxAutomations((state) => state.openManager)
  const wsl = thread.target.kind === 'wsl' ? thread.target.distro : undefined
  const folder = useOpenFolder(thread.id, thread.target.kind === 'wsl' ? 'wsl' : 'native', wsl)
  const input = useRef<HTMLInputElement>(null)
  const card = useRef<HTMLDivElement>(null)
  const [name, setName] = useState('')
  const [forking, setForking] = useState(false)
  const [managing, setManaging] = useState<'projects' | 'worktrees' | null>(null)
  const [dialog, setDialog] = useState<'permissions' | 'lineage' | null>(null)
  const saved = useSavedPermissionCount(thread.id)
  const lineage = useForkLineageCount(thread.id)

  const title = thread.customTitle ?? thread.title
  const removed = thread.worktreeRemovedAt !== undefined
  const pendingTitle = regeneration?.pending === true
  const branch = checkout?.available ? checkout.branch : thread.branch ?? thread.worktree?.branch
  // The provider's and the model's own names, from the models the thread's OpenCode lists, else their IDs.
  const listed = useInboxChat((state) => {
    const options = state.options[optionsKey({ threadId: thread.id })]
    return options?.status === 'ready' && thread.model
      ? options.value.models.find((item) => item.id === thread.model!.id && item.providerId === thread.model!.providerId)
      : undefined
  })
  const model = thread.model
    ? {
        provider: listed?.providerName ?? thread.model.providerId,
        name: `${listed?.name ?? thread.model.id}${thread.model.variant ? ` · ${thread.model.variant}` : ''}`,
      }
    : null
  const snoozed = isInboxThreadSnoozed(thread)
  const where = thread.target.kind === 'wsl' ? `WSL · ${thread.target.distro}`
    : thread.target.kind === 'sandbox' ? `Sandbox · ${thread.target.sandbox}` : 'This computer'

  useEffect(() => {
    if (open) setName(title)
  }, [open, title])
  // Asked for the name (a double-click, Rename thread), the field takes the keyboard, also when the card was open.
  const openRef = useRef(false)
  openRef.current = open
  useEffect(() => {
    if (!open || !rename || !place) return
    // After Radix's own focus moves, which run in a timeout of their own.
    const timer = window.setTimeout(() => {
      input.current?.focus()
      input.current?.select()
    })
    return () => window.clearTimeout(timer)
  }, [open, rename, place])

  const actionError = (label: string, detail: string): void => {
    notifyActionError({
      key: `thread-action-error:${thread.id}`,
      label,
      title: threadDisplayTitle(thread),
      detail,
      onOpen: () => openThreadFromToast(thread.id),
    })
  }
  // A name the same as the one shown changes nothing; an empty one gives the title back to OpenCode.
  const saveName = (): void => {
    const next = name.trim()
    if (next === title) return
    const value = next === '' || next === thread.title ? null : next
    if (value === (thread.customTitle ?? null)) return
    setCustomTitle(thread.id, value).catch((reason: unknown) => actionError('Not renamed', ipcErrorMessage(reason, 'Could not change the thread name.')))
  }
  const startFork = (): void => {
    if (forking) return
    setForking(true)
    forkThread(thread.id).then(
      () => {
        setForking(false)
        onClose()
      },
      (reason: unknown) => {
        setForking(false)
        actionError('Not forked', ipcErrorMessage(reason, 'Could not fork the thread.'))
      }
    )
  }
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1500)
    return () => window.clearTimeout(timer)
  }, [copied])
  const copyPath = (): void => {
    navigator.clipboard.writeText(thread.directory).then(
      () => setCopied(true),
      () => actionError('Not copied', 'Could not copy the folder path.'),
    )
  }
  const act = (run: () => Promise<void>): void => {
    run().catch(() => undefined)
  }

  return (
    <>
      <DialogPrimitive.Root open={open && place !== null} modal={false} onOpenChange={(next) => { if (!next) onClose() }}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Content
            ref={card}
            data-testid="inbox-thread-inspector"
            aria-describedby={undefined}
            style={place ?? undefined}
            className="soft-card fixed z-50 flex flex-col overflow-y-auto overscroll-contain rounded-2xl border bg-elevated text-[12.5px] text-fg [animation:mde-menu-in_120ms_ease-out] focus:outline-none"
            onOpenAutoFocus={(event) => {
              event.preventDefault()
              if (!rename) card.current?.focus()
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault()
              // Radix gives the focus back a moment after closing; by then the card may be open again.
              if (!openRef.current) anchor.current?.focus({ preventScroll: true })
            }}
            onInteractOutside={(event) => {
              const target = event.target as Element | null
              // The capsule opens and closes it on its own; a menu opened from inside belongs to it; and focus given
              // back to nothing (a closing menu, such as the title's right-click menu that opened this) is not leaving.
              if (!target || target === document.body || anchor.current?.contains(target) ||
                target.closest('[data-radix-popper-content-wrapper], [role="menu"]')) {
                event.preventDefault()
              }
            }}
            tabIndex={-1}
          >
            <DialogPrimitive.Title className="sr-only">About this thread</DialogPrimitive.Title>
            <div className="flex flex-col gap-2 border-b border-line p-3.5">
              <form
                className="flex h-9 items-center gap-1 rounded-lg border border-line-strong bg-bg pl-2.5 pr-1 focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/20"
                onSubmit={(event) => {
                  event.preventDefault()
                  saveName()
                  input.current?.blur()
                }}
              >
                <input
                  ref={input}
                  id={`inbox-thread-name-${thread.id}`}
                  aria-label="Thread name"
                  value={name}
                  maxLength={512}
                  onChange={(event) => setName(event.target.value)}
                  onBlur={saveName}
                  className="min-w-0 flex-1 bg-transparent text-[14px] font-semibold text-fg outline-none placeholder:text-fg-subtle"
                  placeholder={thread.title}
                />
                <button
                  type="button"
                  data-testid="inbox-inspector-regenerate"
                  disabled={pendingTitle}
                  onClick={() => void regenerateTitle(thread.id)}
                  title="Regenerate the title from the conversation"
                  aria-label="Regenerate title"
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-fg-subtle transition-colors hover:bg-hover hover:text-fg disabled:opacity-50"
                >
                  {pendingTitle
                    ? <LoaderCircle aria-hidden className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />
                    : <Sparkles aria-hidden className="h-3.5 w-3.5" />}
                </button>
              </form>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted">
                <InboxStatusBadge thread={thread} elapsed />
                <span>Started {sessionDate(thread.createdAt)}</span>
                <span>Active {sessionAge(thread.lastActivityAt, Date.now()).toLowerCase()}</span>
                {thread.customTitle && (
                  <button
                    type="button"
                    className="ml-auto text-fg-subtle underline decoration-line-strong underline-offset-[3px] hover:text-fg"
                    title={`Use OpenCode's title: ${thread.title}`}
                    onClick={() => setCustomTitle(thread.id, null).catch((reason: unknown) => actionError('Not renamed', ipcErrorMessage(reason, 'Could not change the thread name.')))}
                  >
                    Use OpenCode’s title
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-y-0.5 px-2 py-2.5" data-testid="inbox-inspector-facts">
              {/* The chief of staff works in no project. */}
              {!thread.chief && <>
              <Fact label="Project" action={{ label: 'Manage', title: 'Open the projects', testId: 'inbox-inspector-project', onClick: () => setManaging('projects') }}>
                <ProjectIcon icon={project?.icon} name={project?.name} size="md" />
                <span className="min-w-0 truncate" data-testid="inbox-thread-folder" title={`${thread.directory}${wsl ? ` (${wsl})` : ''}`}>
                  {project?.name ?? inboxFolderLabel(inboxThreadHome(thread))}
                </span>
              </Fact>
              <Fact
                label="Folder"
                action={{ label: copied ? 'Copied' : 'Copy', icon: copied ? Check : Copy, title: 'Copy the folder path', testId: 'inbox-inspector-copy-path', onClick: copyPath }}
              >
                <span className={cn('min-w-0 truncate font-mono text-xs', removed && 'line-through text-fg-muted')} title={thread.directory}>{thread.directory}</span>
              </Fact>
              {thread.sandbox ? (
                <Fact label="Sandbox" testId="inbox-thread-sandbox">
                  <Box aria-hidden className={cn(ICON, 'text-fg-subtle')} />
                  <span className="min-w-0 truncate">{thread.sandbox.branch}</span>
                  <span className="shrink-0 text-fg-subtle">from {thread.sandbox.base}</span>
                </Fact>
              ) : thread.worktree ? (
                <Fact label="Worktree" action={{ label: 'Manage', title: 'Manage worktrees', testId: 'thread-manage-worktree', onClick: () => setManaging('worktrees') }}>
                  {removed ? <FolderX aria-hidden className={cn(ICON, 'text-warn')} /> : <FolderGit2 aria-hidden className={cn(ICON, 'text-fg-subtle')} />}
                  <span
                    data-testid="inbox-thread-worktree"
                    data-removed={removed ? '' : undefined}
                    className={cn('min-w-0 truncate', removed && 'line-through')}
                    title={removed
                      ? `Its worktree was deleted. It ran in a worktree of ${thread.worktree.repository}, started from ${thread.worktree.base}.`
                      : `Runs in a worktree of ${thread.worktree.repository}, started from ${thread.worktree.base}: ${thread.directory}.`}
                  >
                    {branch ?? thread.worktree.branch}
                  </span>
                  <span className="shrink-0 text-fg-subtle">from {thread.worktree.base}</span>
                </Fact>
              ) : (
                <Fact
                  label="Branch"
                  {...(removed ? {} : {
                    action: {
                      label: 'Graph',
                      title: 'Open the Git graph',
                      testId: 'inbox-inspector-graph',
                      onClick: () => {
                        onClose()
                        useInboxChanges.getState().openGraph(thread.id)
                      },
                    },
                  })}
                >
                  <GitBranch aria-hidden className={cn(ICON, 'text-fg-subtle')} />
                  {branch
                    ? <span className="min-w-0 truncate" data-testid="inbox-thread-branch">{branch}</span>
                    : <span className="text-fg-muted">Not on a branch</span>}
                </Fact>
              )}
              </>}
              <Fact label="Runs on">
                <MonitorSmartphone aria-hidden className={cn(ICON, 'text-fg-subtle')} />
                <span className="min-w-0 truncate">{where}</span>
              </Fact>
              <Fact label="Model" testId="inbox-thread-model">
                {model ? (
                  <span className="min-w-0 truncate" title={thread.model ? `${thread.model.providerId}/${thread.model.id}` : undefined}>
                    <span className="text-fg-muted">{model.provider}</span>
                    <span className="text-fg-subtle"> / </span>
                    {model.name}
                  </span>
                ) : <span className="text-fg-muted">Not known yet</span>}
              </Fact>
              {thread.forkedFrom && (
                <Fact
                  label="Origin"
                  testId="inbox-forked-from"
                  title="This thread works in the same folder as the one it was forked from, so file changes made by either show up in both."
                >
                  <GitFork aria-hidden className={cn(ICON, 'text-fg-subtle')} />
                  <span className="shrink-0">Forked from</span>
                  <ThreadLink id={thread.forkedFrom} missing="a thread that is no longer in the Inbox" onOpen={onClose} />
                </Fact>
              )}
              {thread.spawnedBy && (
                <Fact label="Origin" testId="inbox-spawned-by">
                  <Bot aria-hidden className={cn(ICON, 'text-fg-subtle')} />
                  <span className="shrink-0">Started by</span>
                  <ThreadLink id={thread.spawnedBy.threadId} missing={thread.spawnedBy.threadId ? 'a thread that is no longer in the Inbox' : 'an agent'} onOpen={onClose} />
                </Fact>
              )}
              {thread.automationId && (
                <Fact label="Origin" testId="inbox-started-by-automation">
                  <CalendarClock aria-hidden className={cn(ICON, 'text-fg-subtle')} />
                  {automationExists ? (
                    <button
                      type="button"
                      className="min-w-0 truncate text-left underline decoration-line-strong underline-offset-[3px] hover:decoration-fg"
                      onClick={() => {
                        onClose()
                        openAutomation(thread.automationId!)
                      }}
                    >
                      Started by an automation
                    </button>
                  ) : <span>Started by an automation that was deleted</span>}
                </Fact>
              )}
              {lineage > 1 && (
                <Fact
                  label="Lineage"
                  action={{ label: 'Show', title: 'Show the tree of forks this thread belongs to', testId: 'inbox-inspector-lineage', onClick: () => { onClose(); setDialog('lineage') } }}
                >
                  <GitFork aria-hidden className={cn(ICON, 'text-fg-subtle')} />
                  <span className="min-w-0 truncate">{lineage} threads forked from one conversation</span>
                </Fact>
              )}
              {saved > 0 && (
                <Fact
                  label="Allowed"
                  action={{ label: 'Review', title: 'Review what OpenCode does without asking in this project', testId: 'inbox-inspector-permissions', onClick: () => { onClose(); setDialog('permissions') } }}
                >
                  <ShieldCheck aria-hidden className={cn(ICON, 'text-fg-subtle')} />
                  <span className="min-w-0 truncate">{saved} always allowed in this project</span>
                </Fact>
              )}
              {removed && (
                <p className="col-span-2 m-0 mx-2 mt-1 rounded-md bg-warn/10 px-2 py-1.5 text-xs text-warn">
                  Read only: its worktree was deleted, so there is nothing left to open or fork.
                </p>
              )}
            </div>

            {!thread.chief && <div className="grid grid-cols-4 gap-1.5 border-t border-line px-3.5 py-3">
              <Action icon={GitFork} label={forking ? 'Forking…' : 'Fork'} testId="inbox-inspector-fork" disabled={forking || removed} onClick={startFork} />
              <Action
                icon={thread.pinned ? PinOff : Pin}
                label={thread.pinned ? 'Unpin' : 'Pin'}
                testId="inbox-inspector-pin"
                onClick={() => act(() => setPinned(thread.id, !thread.pinned))}
              />
              {snoozed ? (
                <Action
                  icon={AlarmClockOff}
                  label="Unsnooze"
                  testId="inbox-inspector-unsnooze"
                  onClick={() => act(() => setSnoozed(thread.id, null))}
                />
              ) : (
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      data-testid="inbox-inspector-snooze"
                      className="flex flex-col items-center gap-1 rounded-lg border border-line bg-bg py-2 text-[11.5px] text-fg-muted transition-colors hover:bg-hover hover:text-fg data-[state=open]:bg-hover"
                    >
                      <AlarmClock aria-hidden className="h-4 w-4 text-fg" />
                      Snooze
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="center">
                    {inboxSnoozeOptions().map((option) => (
                      <DropdownMenuItem
                        key={option.id}
                        data-testid={`inbox-inspector-snooze-${option.id}`}
                        onSelect={() => {
                          // Worked out again on the click, so "1 hour" is an hour from then.
                          const until = inboxSnoozeOptions().find((choice) => choice.id === option.id)!.until
                          act(() => setSnoozed(thread.id, until))
                          onClose()
                        }}
                      >
                        {option.label}
                        <DropdownMenuHint>{option.detail}</DropdownMenuHint>
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
              <Action
                icon={thread.archived ? Inbox : SquareParking}
                label={thread.archived ? 'To Inbox' : 'Park'}
                testId="inbox-inspector-park"
                onClick={() => {
                  act(() => setArchived(thread.id, !thread.archived))
                  onClose()
                }}
              />
            </div>}

            {!removed && !thread.chief && thread.target.kind !== 'sandbox' && (
              <div className="flex gap-2 px-3.5 pb-3.5">
                <button
                  type="button"
                  data-testid="inbox-inspector-reveal"
                  onClick={() => { folder.reveal(); onClose() }}
                  className="flex h-8 flex-1 items-center justify-center gap-2 rounded-lg bg-fg text-[12.5px] font-medium text-bg transition-opacity hover:opacity-90"
                >
                  <FolderOpen aria-hidden className="h-3.5 w-3.5" />
                  Open in File Explorer
                </button>
                {folder.canOpenInVsCode && (
                  <button
                    type="button"
                    data-testid="inbox-inspector-vscode"
                    onClick={() => { folder.openInVsCode(); onClose() }}
                    className="flex h-8 flex-1 items-center justify-center gap-2 rounded-lg border border-line text-[12.5px] font-medium transition-colors hover:bg-hover"
                  >
                    <span aria-hidden="true" className="flex h-4 w-4 items-center justify-center rounded-[4px] bg-[#2f7fd6] text-white">
                      <Code className="h-2.5 w-2.5" strokeWidth={2.75} />
                    </span>
                    Open in VS Code
                  </button>
                )}
              </div>
            )}
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
      {dialog === 'lineage' && <ForkLineageDialog threadId={thread.id} open onOpenChange={(next) => { if (!next) setDialog(null) }} />}
      {dialog === 'permissions' && (
        <Dialog open onOpenChange={(next) => { if (!next) setDialog(null) }}>
          <DialogContent className="flex max-h-[min(36rem,var(--dialog-room))] max-w-lg flex-col gap-0 overflow-hidden p-0" data-testid="inbox-permissions-dialog">
            <div className="flex items-start gap-3 border-b border-line px-5 py-4">
              <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-hover text-fg-muted">
                <ShieldCheck aria-hidden className="h-4 w-4" />
              </span>
              <div className="min-w-0 space-y-0.5">
                <DialogTitle>Always allowed</DialogTitle>
                <DialogDescription>{saved === 1 ? '1 approval' : `${saved} approvals`} saved for this project.</DialogDescription>
              </div>
            </div>
            <InboxSavedPermissions thread={thread} />
          </DialogContent>
        </Dialog>
      )}
      {managing && <InboxProjectsDialog
        open
        onOpenChange={(next) => { if (!next) setManaging(null) }}
        start={{
          ...(project ? { projectId: project.id } : {}),
          ...(managing === 'worktrees' && thread.worktree && !removed ? { worktree: worktreeKey({ target: thread.target, root: thread.worktree.root }) } : {}),
        }}
      />}
    </>
  )
}
