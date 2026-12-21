import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  Bot,
  Box,
  CalendarClock,
  Car,
  Clock3,
  FileDiff,
  FolderGit2,
  FolderOpen,
  FolderX,
  GitBranch,
  GitFork,
  Layers,
  MonitorSmartphone,
  PenLine,
  Pin,
  Sparkles,
  TriangleAlert,
  type LucideIcon,
} from 'lucide-react'
import type { InboxFolder, InboxThread } from '@shared/types'
import { threadPermissionModeInfo } from '@shared/permission-modes'
import { ElapsedTime } from '@/components/ElapsedTime'
import { ProjectIcon } from '@/components/inbox/ProjectIcon'
import { PERMISSION_MODE_ICONS, permissionModeTone } from '@/components/inbox/PermissionModePicker'
import { StatusMark, statusGlyph } from '@/components/inbox/StatusMark'
import { automationScheduleInSentence, automationTitle } from '@/lib/automations'
import {
  inboxFolderLabel,
  inboxModelLabel,
  inboxSnoozeTime,
  inboxStatusChip,
  inboxThreadHome,
  isInboxThreadUnread,
  sessionAge,
  sessionDate,
} from '@/lib/inbox'
import { sandboxStatusLabel } from '@/lib/sandbox-status'
import { cn } from '@/lib/utils'
import { useInboxAutomations } from '@/store/inbox-automations'
import { inboxChangesKey, useInboxChanges } from '@/store/inbox-changes'
import { useSandboxStackLabel } from '@/store/sandbox-recipes'
import { useSandboxSummary } from '@/store/sandbox-status'
import { useWorkspace } from '@/store/workspace'

/** Long enough that running the pointer down the list opens nothing; the changes chip's own list opens sooner. */
const OPEN_DELAY_MS = 325
const CARD_WIDTH = 328
const GAP = 10
const MARGIN = 8

/** Only one card is up at a time: opening one closes any other. */
let closeOpenCard: (() => void) | null = null

const TONE_DOT: Record<string, string> = { ok: 'bg-ok', warn: 'bg-warn', danger: 'bg-danger', muted: 'bg-fg-subtle/70' }
const TONE_TEXT: Record<string, string> = { ok: 'text-ok', warn: 'text-warn', danger: 'text-danger', muted: 'text-fg-muted' }

/**
 * A card beside a row of the thread list, after the pointer rests on the row (or keyboard focus does): everything the
 * thread is, in words, including what the row only draws as an icon (its permissions, a fork, who started it, a draft).
 * It repeats what the row says on purpose, so it reads on its own. It is only a look: it takes no pointer and no
 * focus, says nothing to a screen reader (each icon in the row carries its own label), and goes as soon as the pointer
 * leaves the row, a key is pressed or the list scrolls. Resting on the changes chip opens that list instead.
 */
export function ThreadHoverCard({
  thread,
  anchor,
  project,
  branch,
  hasDraft,
}: {
  thread: InboxThread
  /** The row: what is hovered, and what the card sits beside. */
  anchor: HTMLElement | null
  project: InboxFolder | null | undefined
  branch: string | null
  hasDraft: boolean
}): JSX.Element | null {
  const [open, setOpen] = useState(false)
  const timer = useRef<number | undefined>(undefined)

  useEffect(() => {
    if (!anchor) return undefined
    const close = (): void => {
      window.clearTimeout(timer.current)
      timer.current = undefined
      setOpen(false)
    }
    const schedule = (): void => {
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => {
        closeOpenCard?.()
        closeOpenCard = close
        setOpen(true)
      }, OPEN_DELAY_MS)
    }
    const onChanges = (target: EventTarget | null): boolean =>
      target instanceof Element && target.closest('[data-testid^="inbox-changes-"]') !== null
    const onMove = (event: PointerEvent): void => {
      if (event.pointerType === 'touch') return
      // The changes chip has a list of its own; the card stays out of its way.
      if (onChanges(event.target)) close()
      else if (!open && timer.current === undefined) schedule()
    }
    const onEnter = (event: PointerEvent): void => {
      if (event.pointerType !== 'touch' && !onChanges(event.target)) schedule()
    }
    const onLeave = close
    const onFocus = (event: FocusEvent): void => {
      if (event.target instanceof Element && event.target.matches(':focus-visible') && !onChanges(event.target)) schedule()
    }
    const onBlur = (event: FocusEvent): void => {
      if (!(event.relatedTarget instanceof Node && anchor.contains(event.relatedTarget))) onLeave()
    }
    anchor.addEventListener('pointerenter', onEnter)
    anchor.addEventListener('pointermove', onMove)
    anchor.addEventListener('pointerleave', onLeave)
    anchor.addEventListener('focusin', onFocus)
    anchor.addEventListener('focusout', onBlur)
    return () => {
      anchor.removeEventListener('pointerenter', onEnter)
      anchor.removeEventListener('pointermove', onMove)
      anchor.removeEventListener('pointerleave', onLeave)
      anchor.removeEventListener('focusin', onFocus)
      anchor.removeEventListener('focusout', onBlur)
      window.clearTimeout(timer.current)
      if (closeOpenCard === close) closeOpenCard = null
    }
  }, [anchor, open])

  // Anything the person does goes ahead of a look: a press, a key, a scroll, a menu, leaving the window.
  useEffect(() => {
    if (!open) return undefined
    const close = (): void => {
      window.clearTimeout(timer.current)
      timer.current = undefined
      setOpen(false)
    }
    const events = ['pointerdown', 'keydown', 'wheel', 'contextmenu'] as const
    for (const name of events) window.addEventListener(name, close, true)
    window.addEventListener('scroll', close, true)
    window.addEventListener('blur', close)
    return () => {
      for (const name of events) window.removeEventListener(name, close, true)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('blur', close)
    }
  }, [open])

  if (!open || !anchor) return null
  return createPortal(
    <Placed anchor={anchor}>
      <ThreadHoverCardBody thread={thread} project={project} branch={branch} hasDraft={hasDraft} />
    </Placed>,
    document.body,
  )
}

/** Beside the row, on whichever side has room, its top level with the row's and kept inside the window. */
function Placed({ anchor, children }: { anchor: HTMLElement; children: ReactNode }): JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const box = anchor.getBoundingClientRect()
    const height = element.offsetHeight
    const right = box.right + GAP
    const left = right + CARD_WIDTH <= window.innerWidth - MARGIN ? right : Math.max(MARGIN, box.left - GAP - CARD_WIDTH)
    const top = Math.max(MARGIN, Math.min(box.top - 4, window.innerHeight - MARGIN - height))
    setPlace({ left, top })
  }, [anchor])
  return (
    <div
      ref={ref}
      aria-hidden="true"
      data-testid="inbox-thread-hover-card"
      className="soft-card pointer-events-none fixed z-50 overflow-hidden rounded-lg border bg-elevated text-left [animation:mde-menu-in_120ms_ease-out]"
      style={{ width: CARD_WIDTH, left: place?.left ?? -9999, top: place?.top ?? -9999, visibility: place ? 'visible' : 'hidden' }}
    >
      {children}
    </div>
  )
}

/** What the card says; exported for tests and for drawing it on its own. */
export function ThreadHoverCardBody({
  thread,
  project,
  branch,
  hasDraft,
}: {
  thread: InboxThread
  project: InboxFolder | null | undefined
  branch: string | null
  hasDraft: boolean
}): JSX.Element {
  const now = Date.now()
  const chip = inboxStatusChip(thread)
  const unread = isInboxThreadUnread(thread)
  const parent = useWorkspace((state) => (thread.forkedFrom ? state.inboxThreads.find((item) => item.id === thread.forkedFrom) : undefined))
  const caller = useWorkspace((state) => (thread.spawnedBy?.threadId ? state.inboxThreads.find((item) => item.id === thread.spawnedBy?.threadId) : undefined))
  const automation = useInboxAutomations((state) => (thread.automationId ? state.automations.find((item) => item.id === thread.automationId) : undefined))
  const changes = useInboxChanges((state) => state.entries[inboxChangesKey(thread.id)]?.value)
  const sandboxId = thread.target.kind === 'sandbox' ? thread.target.sandbox : null
  const sandbox = useSandboxSummary(sandboxId)
  const stack = useSandboxStackLabel(thread.sandbox?.stack)
  const title = thread.customTitle ?? thread.title
  const projectName = project?.name ?? inboxFolderLabel(inboxThreadHome(thread))
  const model = inboxModelLabel(thread.model)
  const mode = thread.permissionMode ?? 'default'
  const modeInfo = threadPermissionModeInfo(mode)
  const ModeIcon = PERMISSION_MODE_ICONS[mode]
  const sandboxState = sandbox ? sandboxStatusLabel(sandbox) : null

  const where = thread.target.kind === 'wsl'
    ? `WSL · ${thread.target.distro}`
    : thread.target.kind === 'sandbox' ? `Sandbox · ${thread.target.sandbox}` : 'This computer'

  // What the row only draws as an icon, said in words.
  const notes: Array<{ icon: LucideIcon; text: ReactNode; tone?: string; testId: string }> = []
  if (thread.forkedFrom) {
    notes.push({
      icon: GitFork,
      testId: 'fork',
      text: parent ? <>Forked from <Quoted>{parent.customTitle ?? parent.title}</Quoted></> : 'Forked from a thread that has since been removed',
    })
  }
  if (thread.spawnedBy) {
    notes.push({
      icon: Bot,
      testId: 'agent',
      text: caller
        ? <>Started by the agent in <Quoted>{caller.customTitle ?? caller.title}</Quoted></>
        : 'Started by an agent through the MDE MCP',
    })
  }
  if (thread.automationId) {
    notes.push({
      icon: CalendarClock,
      testId: 'automation',
      text: automation
        ? <>Started by the automation <Quoted>{automationTitle(automation.text, 48)}</Quoted>, {automationScheduleInSentence(automation.schedule)}</>
        : 'Started by an automation that has since been deleted',
    })
  }
  if (thread.worktreeRemovedAt !== undefined) {
    notes.push({ icon: FolderX, testId: 'read-only', tone: 'text-warn', text: `Read only: its worktree was deleted ${sessionAge(thread.worktreeRemovedAt, now).toLowerCase()}` })
  }
  if (thread.pinned) notes.push({ icon: Pin, testId: 'pinned', text: 'Pinned to the top of the list' })
  if (hasDraft) notes.push({ icon: PenLine, testId: 'draft', text: 'An unsent message waits in its box' })
  if (thread.archived) notes.push({ icon: Car, testId: 'parked', text: 'Parked, out of the main list' })
  if (thread.snoozedUntil !== undefined) {
    notes.push({ icon: Clock3, testId: 'snoozed', text: `Snoozed, back ${inboxSnoozeTime(thread.snoozedUntil, now)}` })
  }
  if (thread.backgroundTasks !== undefined && thread.backgroundTasks > 0) {
    notes.push({ icon: Layers, testId: 'background', text: `${thread.backgroundTasks} ${thread.backgroundTasks === 1 ? 'task runs' : 'tasks run'} in the background` })
  }

  return (
    <>
      <div className="space-y-1.5 px-3.5 pb-3 pt-3">
        <div className="flex min-w-0 items-center gap-1.5 text-[11.5px] text-fg-muted">
          <ProjectIcon icon={project?.icon} name={project?.name} />
          <span className="min-w-0 truncate">{projectName}</span>
          {chip && (
            <StatusMark
              tone={chip.tone}
              glyph={thread.woke && chip.tone === 'accent' && thread.status !== 'attention' ? 'alarm' : statusGlyph(thread.status)}
              className="ml-auto shrink-0"
            >
              {chip.label}
              {thread.status === 'working' && thread.workingSince !== undefined && (
                <>
                  <span aria-hidden="true" className="opacity-50">·</span>
                  <ElapsedTime since={thread.workingSince} className="font-normal opacity-75" />
                </>
              )}
            </StatusMark>
          )}
        </div>
        <p className={cn('line-clamp-3 break-words text-[14px] leading-snug text-fg', unread ? 'font-bold' : 'font-semibold')}>
          {unread && <span aria-hidden="true" className="mb-0.5 mr-1.5 inline-block h-2 w-2 rounded-full bg-accent align-middle" />}
          {title}
        </p>
        <p className="text-[11px] text-fg-subtle">
          Active {sessionAge(thread.lastActivityAt, now).toLowerCase()} · started {sessionDate(thread.createdAt)}
        </p>
        {thread.sendError && (
          <p className="flex items-start gap-1.5 rounded-md bg-danger/10 px-2 py-1.5 text-[11.5px] text-danger">
            <TriangleAlert aria-hidden="true" className="mt-px h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 break-words">{thread.sendError}</span>
          </p>
        )}
      </div>

      <dl className="grid grid-cols-[14px_76px_minmax(0,1fr)] items-baseline gap-x-2 gap-y-2.5 border-t border-line px-3.5 py-3 text-[12px]">
        <Fact icon={MonitorSmartphone} label="Runs on" testId="where">
          <span>{where}</span>
        </Fact>
        {/* The worktree by its own folder's name, which is what tells two worktrees apart (their branches may not). */}
        {thread.worktree ? (
          <Fact icon={FolderGit2} label="Worktree" testId="worktree">
            <Code strong>{folderName(thread.worktree.root)}</Code>
            <Detail mono><Path value={thread.worktree.root} /></Detail>
            {thread.directory !== thread.worktree.root && <Detail>Works in <Code><Path value={thread.directory} /></Code></Detail>}
            <Detail>Cut from <Code>{thread.worktree.base}</Code>; its changes stay apart from the project folder.</Detail>
          </Fact>
        ) : (
          <Fact icon={FolderOpen} label="Folder" testId="worktree">
            <Code strong>{folderName(thread.directory)}</Code>
            <Detail mono><Path value={thread.directory} /></Detail>
            <Detail>{thread.sandbox ? 'Inside its sandbox container.' : 'No worktree: it changes the project’s own files.'}</Detail>
          </Fact>
        )}
        {thread.sandbox ? (
          <Fact icon={Box} label="Sandbox" testId="sandbox">
            <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">
              <span className="min-w-0 truncate">{stack.split(' (')[0]}</span>
              {sandboxState && (
                <span className={cn('flex items-center gap-1', TONE_TEXT[sandboxState.tone])}>
                  <span aria-hidden="true" className={cn('h-1.5 w-1.5 rounded-full', TONE_DOT[sandboxState.tone])} />
                  {sandboxState.label}
                </span>
              )}
            </span>
            <Detail>
              Works on <Code>{thread.sandbox.branch}</Code>, started from <Code>{thread.sandbox.base}</Code>.
              {sandbox && sandbox.questions > 0 ? ` ${sandbox.questions} ${sandbox.questions === 1 ? 'connection waits' : 'connections wait'} for your answer.` : ''}
            </Detail>
          </Fact>
        ) : (
          <Fact icon={GitBranch} label="Branch" testId="branch">
            {branch ? <Code>{branch}</Code> : <span className="text-fg-muted">Not on a branch</span>}
          </Fact>
        )}
        <Fact icon={Sparkles} label="Model" testId="model">
          {model ? <span>{model}</span> : <span className="text-fg-muted">Not known yet</span>}
          {thread.model && <Detail mono>{thread.model.providerId}/{thread.model.id}</Detail>}
        </Fact>
        <Fact icon={ModeIcon} iconClass={permissionModeTone(mode)} label="Permissions" testId="permissions">
          <span>{modeInfo.label}</span>
          <Detail>{modeInfo.description}</Detail>
        </Fact>
        {changes?.available && changes.fileCount > 0 && (
          <Fact icon={FileDiff} label="Changes" testId="changes">
            <span className="tabular-nums">
              {changes.fileCount} {changes.fileCount === 1 ? 'file' : 'files'}
              <span className="ml-2 text-ok">+{changes.additions}</span>
              <span className="ml-1.5 text-danger">−{changes.deletions}</span>
            </span>
          </Fact>
        )}
      </dl>

      {notes.length > 0 && (
        <ul className="space-y-1.5 border-t border-line bg-panel/60 px-3.5 py-2.5 text-[11.5px] text-fg-muted">
          {notes.map((note) => (
            <li key={note.testId} className="flex items-start gap-2" data-testid={`inbox-thread-hover-${note.testId}`}>
              <note.icon aria-hidden="true" className={cn('mt-px h-3.5 w-3.5 shrink-0', note.tone ?? 'text-fg-subtle')} />
              <span className="min-w-0 break-words">{note.text}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}

function Fact({
  icon: Icon,
  iconClass,
  label,
  testId,
  children,
}: {
  icon: LucideIcon
  iconClass?: string
  label: string
  testId: string
  children: ReactNode
}): JSX.Element {
  return (
    <>
      <Icon aria-hidden="true" className={cn('h-3.5 w-3.5 translate-y-0.5 self-start text-fg-subtle', iconClass)} />
      <dt className="text-[11.5px] text-fg-subtle">{label}</dt>
      <dd className="flex min-w-0 flex-col gap-0.5 text-fg" data-testid={`inbox-thread-hover-${testId}`}>
        {children}
      </dd>
    </>
  )
}

function Detail({ mono = false, children }: { mono?: boolean; children: ReactNode }): JSX.Element {
  return (
    <span className={cn('break-words text-[11px] leading-snug text-fg-muted', mono && 'inbox-code-font break-all text-[10.5px]')}>
      {children}
    </span>
  )
}

function Code({ strong = false, children }: { strong?: boolean; children: ReactNode }): JSX.Element {
  return <span className={cn('inbox-code-font break-all', strong ? 'text-[12px] text-fg' : 'text-[11px]')}>{children}</span>
}

/** A path that wraps only after a separator, never inside a folder's name. */
function Path({ value }: { value: string }): JSX.Element {
  const parts = value.split(/(?<=[\\/])/)
  return (
    <span className="[word-break:normal]">
      {parts.map((part, index) => (
        // Each folder's name holds together (a hyphen is no place to break); one longer than the card still wraps.
        <span key={index}>
          <span className="whitespace-nowrap [overflow-wrap:anywhere]">{part}</span>
          {index < parts.length - 1 && <wbr />}
        </span>
      ))}
    </span>
  )
}

/** The last part of a path, in either separator: the name a worktree's or a project's folder goes by. */
function folderName(path: string): string {
  return path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path
}

function Quoted({ children }: { children: ReactNode }): JSX.Element {
  return <span className="text-fg">“{children}”</span>
}
